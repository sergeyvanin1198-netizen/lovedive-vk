import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import pg from 'pg';
import jwt from 'jsonwebtoken';
import path from 'path';
import { fileURLToPath } from 'url';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const server = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-lovedive-2026';
const VK_APP_ID = process.env.VK_APP_ID;
const VK_SECURE = process.env.VK_SECURE;
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const ALLOW_DEV = process.env.ALLOW_DEV === 'true';

server.use(cors());
server.use(express.json({ limit: '10mb' }));
server.use(express.static(path.join(__dirname, 'public')));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

const ah = fn => (req, res) => fn(req, res).catch(e => {
  console.error('❌ API error:', e.message);
  res.status(500).json({ error: 'DB Error: ' + e.message });
});

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (vk_id BIGINT PRIMARY KEY, profile JSONB, last_active TIMESTAMPTZ DEFAULT now(), created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE IF NOT EXISTS swipes (id SERIAL PRIMARY KEY, from_vk_id BIGINT NOT NULL, to_vk_id BIGINT NOT NULL, type TEXT NOT NULL CHECK (type IN ('like','skip')), created_at TIMESTAMPTZ DEFAULT now(), UNIQUE(from_vk_id,to_vk_id));
    CREATE TABLE IF NOT EXISTS matches (id SERIAL PRIMARY KEY, user1_vk_id BIGINT NOT NULL, user2_vk_id BIGINT NOT NULL, created_at TIMESTAMPTZ DEFAULT now(), UNIQUE(user1_vk_id,user2_vk_id));
    CREATE TABLE IF NOT EXISTS messages (id SERIAL PRIMARY KEY, from_vk_id BIGINT NOT NULL, to_vk_id BIGINT NOT NULL, text TEXT NOT NULL, read BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now());
    
    CREATE TABLE IF NOT EXISTS tg_users (tg_id BIGINT PRIMARY KEY, profile JSONB, last_active TIMESTAMPTZ DEFAULT now(), created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE IF NOT EXISTS tg_swipes (id SERIAL PRIMARY KEY, from_tg_id BIGINT NOT NULL, to_tg_id BIGINT NOT NULL, type TEXT NOT NULL CHECK (type IN ('like','skip')), created_at TIMESTAMPTZ DEFAULT now(), UNIQUE(from_tg_id,to_tg_id));
    CREATE TABLE IF NOT EXISTS tg_matches (id SERIAL PRIMARY KEY, user1_tg_id BIGINT NOT NULL, user2_tg_id BIGINT NOT NULL, created_at TIMESTAMPTZ DEFAULT now(), UNIQUE(user1_tg_id,user2_tg_id));
    CREATE TABLE IF NOT EXISTS tg_messages (id SERIAL PRIMARY KEY, from_tg_id BIGINT NOT NULL, to_tg_id BIGINT NOT NULL, text TEXT NOT NULL, read BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now());
  `);
  console.log('✅ БД готова');
}

function vkSignOk(q) {
  if (!VK_SECURE) return false;
  const keys = Object.keys(q).filter(k => k.startsWith('vk_')).sort();
  const qs = keys.map(k => k + '=' + encodeURIComponent(q[k])).join('&');
  const hmac = crypto.createHmac('sha256', VK_SECURE).update(qs).digest('base64url');
  if (q.sign && hmac === q.sign) return true;
  const raw = keys.map(k => k + '=' + q[k]).join('');
  const md5 = crypto.createHash('md5').update(raw + VK_SECURE).digest('hex');
  return q.vk_sign && md5 === q.vk_sign;
}

function verifyTelegramInitData(initData) {
  if (!TELEGRAM_BOT_TOKEN) return ALLOW_DEV;
  try {
    const urlParams = new URLSearchParams(initData);
    const hash = urlParams.get('hash');
    if (!hash) return false;
    urlParams.delete('hash');
    const dataCheckString = Array.from(urlParams.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
    const secretKey = crypto.createHmac('sha256', 'WebAppData').update(TELEGRAM_BOT_TOKEN).digest();
    const calculatedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
    return calculatedHash === hash;
  } catch (e) {
    return false;
  }
}

function auth(req, res, next) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  if (!t) return res.status(401).json({ error: 'No token' });
  try {
    const decoded = jwt.verify(t, JWT_SECRET);
    req.vk_id = decoded.vk_id;
    req.tg_id = decoded.tg_id;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
}

async function isMatch(a, b) {
  const r = await pool.query('SELECT 1 FROM matches WHERE (user1_vk_id=$1 AND user2_vk_id=$2) OR (user1_vk_id=$2 AND user2_vk_id=$1)', [a, b]);
  return r.rows.length > 0;
}

async function isTgMatch(a, b) {
  const r = await pool.query('SELECT 1 FROM tg_matches WHERE (user1_tg_id=$1 AND user2_tg_id=$2) OR (user1_tg_id=$2 AND user2_tg_id=$1)', [a, b]);
  return r.rows.length > 0;
}

server.get('/api/health', (req, res) => res.json({ ok: true, dev: ALLOW_DEV, hasToken: !!TELEGRAM_BOT_TOKEN }));

server.post('/api/guest-login', (req, res) => {
  if (!ALLOW_DEV) return res.status(403).json({ error: 'Guest login disabled' });
  const vk_id = Math.floor(Math.random() * 900000) + 100000;
  res.json({ token: jwt.sign({ vk_id }, JWT_SECRET, { expiresIn: '30d' }), vk_id, dev: true });
});

server.post('/api/auth', (req, res) => {
  const q = req.body || {};
  
  // Telegram
  if (q.initData) {
    const isValid = verifyTelegramInitData(q.initData);
    if (!isValid && !ALLOW_DEV) return res.status(403).json({ error: 'Invalid initData' });
    let tg_id = 999999;
    try {
      const urlParams = new URLSearchParams(q.initData);
      const userStr = urlParams.get('user');
      if (userStr) {
        const user = JSON.parse(decodeURIComponent(userStr));
        tg_id = Number(user.id) || 999999;
      }
    } catch (e) {}
    return res.json({ token: jwt.sign({ tg_id }, JWT_SECRET, { expiresIn: '30d' }), tg_id, dev: !isValid });
  }
  
  // VK
  const trusted = vkSignOk(q) && String(q.vk_app_id) === String(VK_APP_ID);
  let vk_id = 0;
  if (trusted) vk_id = Number(q.vk_user_id) || 0;
  else if (ALLOW_DEV) vk_id = Number(q.vk_user_id) || 999999;
  if (!vk_id) return res.status(403).json({ error: 'Bad sign' });
  res.json({ token: jwt.sign({ vk_id }, JWT_SECRET, { expiresIn: '30d' }), vk_id, dev: !trusted });
});

server.post('/api/init', auth, ah(async (req, res) => {
  if (req.tg_id) {
    const r = await pool.query('SELECT profile FROM tg_users WHERE tg_id=$1', [req.tg_id]);
    if (!r.rows.length) await pool.query('INSERT INTO tg_users (tg_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.tg_id]);
    return res.json({ profile: r.rows[0]?.profile || null, tg_id: req.tg_id });
  }
  const r = await pool.query('SELECT profile FROM users WHERE vk_id=$1', [req.vk_id]);
  if (!r.rows.length) await pool.query('INSERT INTO users (vk_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.vk_id]);
  res.json({ profile: r.rows[0]?.profile || null, vk_id: req.vk_id });
}));

server.post('/api/save-profile', auth, ah(async (req, res) => {
  if (req.tg_id) {
    await pool.query('INSERT INTO tg_users (tg_id, profile, last_active) VALUES ($1, $2, now()) ON CONFLICT (tg_id) DO UPDATE SET profile=$2, last_active=now()', [req.tg_id, JSON.stringify(req.body.profile)]);
    return res.json({ success: true });
  }
  await pool.query('UPDATE users SET profile=$1, last_active=now() WHERE vk_id=$2', [JSON.stringify(req.body.profile), req.vk_id]);
  res.json({ success: true });
}));

server.delete('/api/me', auth, ah(async (req, res) => {
  if (req.tg_id) {
    await pool.query('UPDATE tg_users SET profile=NULL WHERE tg_id=$1', [req.tg_id]);
    return res.json({ success: true });
  }
  await pool.query('UPDATE users SET profile=NULL WHERE vk_id=$1', [req.vk_id]);
  res.json({ success: true });
}));

server.get('/api/feed', auth, ah(async (req, res) => {
  if (req.tg_id) {
    const r = await pool.query(`SELECT tg_id, profile, last_active FROM tg_users WHERE tg_id <> $1 AND profile IS NOT NULL AND tg_id NOT IN (SELECT to_tg_id FROM tg_swipes WHERE from_tg_id=$1) ORDER BY random() LIMIT 50`, [req.tg_id]);
    return res.json({ cards: r.rows });
  }
  const r = await pool.query(`SELECT vk_id, profile, last_active FROM users WHERE vk_id <> $1 AND profile IS NOT NULL AND vk_id NOT IN (SELECT to_vk_id FROM swipes WHERE from_vk_id=$1) ORDER BY random() LIMIT 50`, [req.vk_id]);
  res.json({ cards: r.rows });
}));

server.post('/api/swipe', auth, ah(async (req, res) => {
  const { to_vk_id, to_tg_id, type } = req.body;
  if (req.tg_id) {
    await pool.query('INSERT INTO tg_swipes (from_tg_id, to_tg_id, type) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [req.tg_id, to_tg_id, type]);
    let isM = false;
    if (type === 'like') {
      const m = await pool.query("SELECT 1 FROM tg_swipes WHERE from_tg_id=$1 AND to_tg_id=$2 AND type='like'", [to_tg_id, req.tg_id]);
      if (m.rows.length) {
        await pool.query('INSERT INTO tg_matches (user1_tg_id, user2_tg_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.tg_id, to_tg_id]);
        isM = true;
      }
    }
    return res.json({ isMatch: isM });
  }
  await pool.query('INSERT INTO swipes (from_vk_id, to_vk_id, type) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [req.vk_id, to_vk_id, type]);
  let isM = false;
  if (type === 'like') {
    const m = await pool.query("SELECT 1 FROM swipes WHERE from_vk_id=$1 AND to_vk_id=$2 AND type='like'", [to_vk_id, req.vk_id]);
    if (m.rows.length) {
      await pool.query('INSERT INTO matches (user1_vk_id, user2_vk_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.vk_id, to_vk_id]);
      isM = true;
    }
  }
  res.json({ isMatch: isM });
}));

server.get('/api/matches', auth, ah(async (req, res) => {
  if (req.tg_id) {
    const r = await pool.query(`SELECT u.tg_id, u.profile, m.created_at FROM tg_matches m JOIN tg_users u ON u.tg_id = CASE WHEN m.user1_tg_id=$1 THEN m.user2_tg_id ELSE m.user1_tg_id END WHERE m.user1_tg_id=$1 OR m.user2_tg_id=$1 ORDER BY m.created_at DESC`, [req.tg_id]);
    return res.json({ matches: r.rows });
  }
  const r = await pool.query(`SELECT u.vk_id, u.profile, m.created_at FROM matches m JOIN users u ON u.vk_id = CASE WHEN m.user1_vk_id=$1 THEN m.user2_vk_id ELSE m.user1_vk_id END WHERE m.user1_vk_id=$1 OR m.user2_vk_id=$1 ORDER BY m.created_at DESC`, [req.vk_id]);
  res.json({ matches: r.rows });
}));

server.get('/api/stats', auth, ah(async (req, res) => {
  if (req.tg_id) {
    const a = await pool.query("SELECT count(*)::int AS n FROM tg_swipes WHERE from_tg_id=$1 AND type='like'", [req.tg_id]);
    const b = await pool.query("SELECT count(*)::int AS n FROM tg_swipes WHERE to_tg_id=$1 AND type='like'", [req.tg_id]);
    const c = await pool.query('SELECT count(*)::int AS n FROM tg_matches WHERE user1_tg_id=$1 OR user2_tg_id=$1', [req.tg_id]);
    return res.json({ likes: a.rows[0].n, received: b.rows[0].n, matches: c.rows[0].n });
  }
  const a = await pool.query("SELECT count(*)::int AS n FROM swipes WHERE from_vk_id=$1 AND type='like'", [req.vk_id]);
  const b = await pool.query("SELECT count(*)::int AS n FROM swipes WHERE to_vk_id=$1 AND type='like'", [req.vk_id]);
  const c = await pool.query('SELECT count(*)::int AS n FROM matches WHERE user1_vk_id=$1 OR user2_vk_id=$1', [req.vk_id]);
  res.json({ likes: a.rows[0].n, received: b.rows[0].n, matches: c.rows[0].n });
}));

server.get('/api/messages', auth, ah(async (req, res) => {
  const withId = Number(req.query.with);
  if (!withId) return res.status(400).json({ error: 'No with' });
  if (req.tg_id) {
    if (!(await isTgMatch(req.tg_id, withId))) return res.status(403).json({ error: 'Not a match' });
    const r = await pool.query(`SELECT id, from_tg_id, to_tg_id, text, created_at FROM tg_messages WHERE (from_tg_id=$1 AND to_tg_id=$2) OR (from_tg_id=$2 AND to_tg_id=$1) ORDER BY id DESC LIMIT 100`, [req.tg_id, withId]);
    return res.json({ messages: r.rows.reverse() });
  }
  if (!(await isMatch(req.vk_id, withId))) return res.status(403).json({ error: 'Not a match' });
  const r = await pool.query(`SELECT id, from_vk_id, to_vk_id, text, created_at FROM messages WHERE (from_vk_id=$1 AND to_vk_id=$2) OR (from_vk_id=$2 AND to_vk_id=$1) ORDER BY id DESC LIMIT 100`, [req.vk_id, withId]);
  res.json({ messages: r.rows.reverse() });
}));

server.post('/api/messages', auth, ah(async (req, res) => {
  const to = Number(req.body.to_vk_id || req.body.to_tg_id);
  const text = String(req.body.text || '').trim().slice(0, 1000);
  if (!to || !text) return res.status(400).json({ error: 'Bad message' });
  if (req.tg_id) {
    if (!(await isTgMatch(req.tg_id, to))) return res.status(403).json({ error: 'Not a match' });
    const r = await pool.query('INSERT INTO tg_messages (from_tg_id, to_tg_id, text) VALUES ($1,$2,$3) RETURNING id, from_tg_id, to_tg_id, text, created_at', [req.tg_id, to, text]);
    return res.json({ message: r.rows[0] });
  }
  if (!(await isMatch(req.vk_id, to))) return res.status(403).json({ error: 'Not a match' });
  const r = await pool.query('INSERT INTO messages (from_vk_id, to_vk_id, text) VALUES ($1,$2,$3) RETURNING id, from_vk_id, to_vk_id, text, created_at', [req.vk_id, to, text]);
  res.json({ message: r.rows[0] });
}));

server.post('/api/messages/read', auth, ah(async (req, res) => {
  const withId = Number(req.body.with);
  if (req.tg_id) {
    await pool.query('UPDATE tg_messages SET read=true WHERE from_tg_id=$1 AND to_tg_id=$2 AND read=false', [withId, req.tg_id]);
    return res.json({ success: true });
  }
  await pool.query('UPDATE messages SET read=true WHERE from_vk_id=$1 AND to_vk_id=$2 AND read=false', [withId, req.vk_id]);
  res.json({ success: true });
}));

server.get('/api/unread', auth, ah(async (req, res) => {
  if (req.tg_id) {
    const r = await pool.query('SELECT from_tg_id, count(*)::int AS n FROM tg_messages WHERE to_tg_id=$1 AND read=false GROUP BY from_tg_id', [req.tg_id]);
    return res.json({ unread: r.rows });
  }
  const r = await pool.query('SELECT from_vk_id, count(*)::int AS n FROM messages WHERE to_vk_id=$1 AND read=false GROUP BY from_vk_id', [req.vk_id]);
  res.json({ unread: r.rows });
}));

server.post('/api/seed', async (req, res) => {
  const testUsers = [
    { vk_id: 100001, profile: { name: 'Анна', age: 25, gender: 'female', city: 'Москва', bio: 'Люблю кофе и книги', interests: ['Кофе', 'Книги'], photos: ['https://picsum.photos/seed/anna1/800/1000'], looking: 'all' } },
    { vk_id: 100002, profile: { name: 'Дмитрий', age: 28, gender: 'male', city: 'Санкт-Петербург', bio: 'Фотограф', interests: ['Фото'], photos: ['https://picsum.photos/seed/dmitry1/800/1000'], looking: 'all' } },
    { vk_id: 100003, profile: { name: 'Елена', age: 24, gender: 'female', city: 'Казань', bio: 'Танцую сальсу', interests: ['Танцы'], photos: ['https://picsum.photos/seed/elena1/800/1000'], looking: 'serious' } }
  ];
  for (const user of testUsers) {
    await pool.query('INSERT INTO users (vk_id, profile, last_active) VALUES ($1, $2, now()) ON CONFLICT (vk_id) DO UPDATE SET profile=$2', [user.vk_id, JSON.stringify(user.profile)]);
  }
  res.json({ success: true, count: testUsers.length });
});

server.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

initDB()
  .then(() => server.listen(PORT, () => console.log(`🚀 Порт ${PORT}`)))
  .catch(e => { console.error('DB init failed', e); process.exit(1); });
