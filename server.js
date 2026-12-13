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
    CREATE TABLE IF NOT EXISTS tg_users (tg_id BIGINT PRIMARY KEY, profile JSONB, last_active TIMESTAMPTZ DEFAULT now(), created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE IF NOT EXISTS tg_swipes (id SERIAL PRIMARY KEY, from_tg_id BIGINT NOT NULL, to_tg_id BIGINT NOT NULL, type TEXT NOT NULL CHECK (type IN ('like','skip')), created_at TIMESTAMPTZ DEFAULT now(), UNIQUE(from_tg_id,to_tg_id));
    CREATE TABLE IF NOT EXISTS tg_matches (id SERIAL PRIMARY KEY, user1_tg_id BIGINT NOT NULL, user2_tg_id BIGINT NOT NULL, created_at TIMESTAMPTZ DEFAULT now(), UNIQUE(user1_tg_id,user2_tg_id));
    CREATE TABLE IF NOT EXISTS tg_messages (id SERIAL PRIMARY KEY, from_tg_id BIGINT NOT NULL, to_tg_id BIGINT NOT NULL, text TEXT NOT NULL, read BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now());
    CREATE INDEX IF NOT EXISTS idx_tg_msg_pair ON tg_messages (from_tg_id, to_tg_id, id);
    CREATE INDEX IF NOT EXISTS idx_tg_msg_unread ON tg_messages (to_tg_id, read);
  `);
  console.log('✅ Telegram-таблицы готовы');
}

function verifyTelegramInitData(initData) {
  if (!TELEGRAM_BOT_TOKEN) return false;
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
  } catch (e) { return false; }
}

// 🔑 КЛЮЧЕВОЕ ИСПРАВЛЕНИЕ: извлечение tg_id из initData/initDataUnsafe
function extractTgId(initData, initDataUnsafe) {
  // 1. Пробуем initDataUnsafe (всегда доступен в Telegram Web App)
  if (initDataUnsafe) {
    try {
      const user = typeof initDataUnsafe === 'string' ? JSON.parse(initDataUnsafe) : initDataUnsafe;
      if (user && user.id) {
        const id = Number(user.id);
        if (id > 0) {
          console.log('✅ ID из initDataUnsafe:', id, 'username:', user.username);
          return id;
        }
      }
    } catch (e) { console.error('parse initDataUnsafe:', e); }
  }

  // 2. Пробуем распарсить user из initData (строка с параметрами)
  if (initData) {
    try {
      const urlParams = new URLSearchParams(initData);
      const userStr = urlParams.get('user');
      if (userStr) {
        const user = JSON.parse(decodeURIComponent(userStr));
        if (user && user.id) {
          const id = Number(user.id);
          if (id > 0) {
            console.log('✅ ID из initData.user:', id, 'username:', user.username);
            return id;
          }
        }
      }
    } catch (e) { console.error('parse initData:', e); }
  }

  // 3. Fallback: генерируем уникальный ID на основе хэша initData (если он есть)
  if (initData) {
    const hash = crypto.createHash('sha256').update(initData).digest('hex').slice(0, 12);
    const id = parseInt(hash, 16) % 1000000000;
    console.log('⚠️ Fallback ID из хэша initData:', id);
    return id;
  }

  // 4. Полный fallback: случайный ID (только для разработки)
  if (ALLOW_DEV) {
    const id = Math.floor(Math.random() * 900000000) + 100000000;
    console.log('🆘 Случайный ID (ALLOW_DEV):', id);
    return id;
  }

  return null;
}

function auth(req, res, next) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  if (!t) return res.status(401).json({ error: 'No token' });
  try {
    const decoded = jwt.verify(t, JWT_SECRET);
    req.tg_id = decoded.tg_id;
    next();
  } catch { res.status(401).json({ error: 'Invalid token' }); }
}

async function isMatch(a, b) {
  const r = await pool.query('SELECT 1 FROM tg_matches WHERE (user1_tg_id=$1 AND user2_tg_id=$2) OR (user1_tg_id=$2 AND user2_tg_id=$1)', [a, b]);
  return r.rows.length > 0;
}

server.get('/api/health', (req, res) => res.json({ ok: true, dev: ALLOW_DEV, hasToken: !!TELEGRAM_BOT_TOKEN, platform: 'telegram' }));

// 🔑 ИСПРАВЛЕННЫЙ эндпоинт авторизации
server.post('/api/auth', (req, res) => {
  const { initData, initDataUnsafe } = req.body;
  console.log('📥 Auth request:', {
    hasInitData: !!initData,
    hasInitDataUnsafe: !!initDataUnsafe,
    initDataLength: initData?.length || 0,
    initDataUnsafeType: typeof initDataUnsafe
  });

  const isValid = initData ? verifyTelegramInitData(initData) : false;
  if (!isValid && !ALLOW_DEV) {
    console.log('❌ Invalid initData и ALLOW_DEV=false');
    return res.status(403).json({ error: 'Invalid initData' });
  }

  const tg_id = extractTgId(initData, initDataUnsafe);
  if (!tg_id) {
    console.log('❌ Не удалось извлечь tg_id');
    return res.status(400).json({ error: 'Cannot extract user ID' });
  }

  console.log('✅ Auth success: tg_id=' + tg_id + ', valid=' + isValid);
  res.json({
    token: jwt.sign({ tg_id }, JWT_SECRET, { expiresIn: '30d' }),
    tg_id,
    dev: !isValid
  });
});

server.post('/api/init', auth, ah(async (req, res) => {
  console.log('📥 Init для tg_id=' + req.tg_id);
  const r = await pool.query('SELECT profile FROM tg_users WHERE tg_id=$1', [req.tg_id]);
  if (!r.rows.length) {
    await pool.query('INSERT INTO tg_users (tg_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.tg_id]);
  }
  res.json({ profile: r.rows[0]?.profile || null, tg_id: req.tg_id });
}));

server.post('/api/save-profile', auth, ah(async (req, res) => {
  const profile = req.body.profile;
  if (!profile) return res.status(400).json({ error: 'No profile' });
  console.log('💾 Save profile для tg_id=' + req.tg_id + ', name=' + profile.name);
  await pool.query(
    'INSERT INTO tg_users (tg_id, profile, last_active) VALUES ($1, $2, now()) ON CONFLICT (tg_id) DO UPDATE SET profile=$2, last_active=now()',
    [req.tg_id, JSON.stringify(profile)]
  );
  res.json({ success: true });
}));

server.delete('/api/me', auth, ah(async (req, res) => {
  await pool.query('UPDATE tg_users SET profile=NULL WHERE tg_id=$1', [req.tg_id]);
  res.json({ success: true });
}));

server.get('/api/feed', auth, ah(async (req, res) => {
  const r = await pool.query(`SELECT tg_id, profile, last_active FROM tg_users WHERE tg_id <> $1 AND profile IS NOT NULL AND tg_id NOT IN (SELECT to_tg_id FROM tg_swipes WHERE from_tg_id=$1) ORDER BY random() LIMIT 50`, [req.tg_id]);
  res.json({ cards: r.rows });
}));

server.post('/api/swipe', auth, ah(async (req, res) => {
  const { to_tg_id, type } = req.body;
  await pool.query('INSERT INTO tg_swipes (from_tg_id, to_tg_id, type) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [req.tg_id, to_tg_id, type]);
  let isM = false;
  if (type === 'like') {
    const m = await pool.query("SELECT 1 FROM tg_swipes WHERE from_tg_id=$1 AND to_tg_id=$2 AND type='like'", [to_tg_id, req.tg_id]);
    if (m.rows.length) {
      await pool.query('INSERT INTO tg_matches (user1_tg_id, user2_tg_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.tg_id, to_tg_id]);
      isM = true;
    }
  }
  res.json({ isMatch: isM });
}));

server.get('/api/matches', auth, ah(async (req, res) => {
  const r = await pool.query(`SELECT u.tg_id, u.profile, m.created_at FROM tg_matches m JOIN tg_users u ON u.tg_id = CASE WHEN m.user1_tg_id=$1 THEN m.user2_tg_id ELSE m.user1_tg_id END WHERE m.user1_tg_id=$1 OR m.user2_tg_id=$1 ORDER BY m.created_at DESC`, [req.tg_id]);
  res.json({ matches: r.rows });
}));

server.get('/api/stats', auth, ah(async (req, res) => {
  const a = await pool.query("SELECT count(*)::int AS n FROM tg_swipes WHERE from_tg_id=$1 AND type='like'", [req.tg_id]);
  const b = await pool.query("SELECT count(*)::int AS n FROM tg_swipes WHERE to_tg_id=$1 AND type='like'", [req.tg_id]);
  const c = await pool.query('SELECT count(*)::int AS n FROM tg_matches WHERE user1_tg_id=$1 OR user2_tg_id=$1', [req.tg_id]);
  res.json({ likes: a.rows[0].n, received: b.rows[0].n, matches: c.rows[0].n });
}));

server.get('/api/messages', auth, ah(async (req, res) => {
  const withId = Number(req.query.with);
  if (!withId) return res.status(400).json({ error: 'No with' });
  if (!(await isMatch(req.tg_id, withId))) return res.status(403).json({ error: 'Not a match' });
  const r = await pool.query(`SELECT id, from_tg_id, to_tg_id, text, created_at FROM tg_messages WHERE (from_tg_id=$1 AND to_tg_id=$2) OR (from_tg_id=$2 AND to_tg_id=$1) ORDER BY id DESC LIMIT 100`, [req.tg_id, withId]);
  res.json({ messages: r.rows.reverse() });
}));

server.post('/api/messages', auth, ah(async (req, res) => {
  const to = Number(req.body.to_tg_id);
  const text = String(req.body.text || '').trim().slice(0, 1000);
  if (!to || !text) return res.status(400).json({ error: 'Bad message' });
  if (!(await isMatch(req.tg_id, to))) return res.status(403).json({ error: 'Not a match' });
  const r = await pool.query('INSERT INTO tg_messages (from_tg_id, to_tg_id, text) VALUES ($1,$2,$3) RETURNING id, from_tg_id, to_tg_id, text, created_at', [req.tg_id, to, text]);
  res.json({ message: r.rows[0] });
}));

server.post('/api/messages/read', auth, ah(async (req, res) => {
  const withId = Number(req.body.with);
  await pool.query('UPDATE tg_messages SET read=true WHERE from_tg_id=$1 AND to_tg_id=$2 AND read=false', [withId, req.tg_id]);
  res.json({ success: true });
}));

server.get('/api/unread', auth, ah(async (req, res) => {
  const r = await pool.query('SELECT from_tg_id, count(*)::int AS n FROM tg_messages WHERE to_tg_id=$1 AND read=false GROUP BY from_tg_id', [req.tg_id]);
  res.json({ unread: r.rows });
}));

server.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

initDB().then(() => server.listen(PORT, () => console.log(`🚀 Порт ${PORT}`))).catch(e => { console.error(e); process.exit(1); });
