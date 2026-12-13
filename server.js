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
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ALLOW_DEV = process.env.ALLOW_DEV === 'true';

server.use(cors());
server.use(express.json({ limit: '10mb' }));
server.use(express.static(path.join(__dirname, 'public')));

const pool = new Pool({ 
  connectionString: process.env.DATABASE_URL, 
  ssl: { rejectUnauthorized: false } 
});

const ah = fn => (req, res) => fn(req, res).catch(e => { 
  console.error(e); 
  res.status(500).json({ error: 'DB Error' }); 
});

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (tg_id BIGINT PRIMARY KEY, profile JSONB, last_active TIMESTAMPTZ DEFAULT now(), created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE IF NOT EXISTS swipes (id SERIAL PRIMARY KEY, from_tg_id BIGINT NOT NULL, to_tg_id BIGINT NOT NULL, type TEXT NOT NULL CHECK (type IN ('like','skip')), created_at TIMESTAMPTZ DEFAULT now(), UNIQUE(from_tg_id,to_tg_id));
    CREATE TABLE IF NOT EXISTS matches (id SERIAL PRIMARY KEY, user1_tg_id BIGINT NOT NULL, user2_tg_id BIGINT NOT NULL, created_at TIMESTAMPTZ DEFAULT now(), UNIQUE(user1_tg_id,user2_tg_id));
    CREATE TABLE IF NOT EXISTS messages (id SERIAL PRIMARY KEY, from_tg_id BIGINT NOT NULL, to_tg_id BIGINT NOT NULL, text TEXT NOT NULL, read BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now());
  `);
  console.log('✅ База данных готова');
}

// Проверка Telegram initData
function verifyTelegramInitData(initData, botToken) {
  const urlParams = new URLSearchParams(initData);
  const hash = urlParams.get('hash');
  urlParams.delete('hash');
  
  const dataCheckString = Array.from(urlParams.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  
  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const calculatedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');
  
  return calculatedHash === hash;
}

function auth(req, res, next) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  if (!t) return res.status(401).json({ error: 'No token' });
  try { 
    req.tg_id = jwt.verify(t, JWT_SECRET).tg_id; 
    next(); 
  } catch { 
    res.status(401).json({ error: 'Invalid token' }); 
  }
}

async function isMatch(a, b) {
  const r = await pool.query('SELECT 1 FROM matches WHERE (user1_tg_id=$1 AND user2_tg_id=$2) OR (user1_tg_id=$2 AND user2_tg_id=$1)', [a, b]);
  return r.rows.length > 0;
}

server.get('/api/health', (req, res) => res.json({ ok: true, dev: ALLOW_DEV, platform: 'telegram' }));

// Вход через Telegram Web App
server.post('/api/auth', (req, res) => {
  const { initData } = req.body;
  
  if (!initData) {
    if (ALLOW_DEV) {
      // Демо-режим
      const tg_id = 999999;
      return res.json({ 
        token: jwt.sign({ tg_id }, JWT_SECRET, { expiresIn: '30d' }), 
        tg_id, 
        dev: true 
      });
    }
    return res.status(403).json({ error: 'No initData' });
  }
  
  const isValid = verifyTelegramInitData(initData, TELEGRAM_BOT_TOKEN);
  
  if (!isValid && !ALLOW_DEV) {
    return res.status(403).json({ error: 'Invalid initData' });
  }
  
  const urlParams = new URLSearchParams(initData);
  const userStr = urlParams.get('user');
  const user = userStr ? JSON.parse(userStr) : null;
  const tg_id = user?.id || 999999;
  
  res.json({ 
    token: jwt.sign({ tg_id }, JWT_SECRET, { expiresIn: '30d' }), 
    tg_id, 
    user,
    dev: !isValid 
  });
});

server.post('/api/init', auth, ah(async (req, res) => {
  const r = await pool.query('SELECT profile FROM users WHERE tg_id=$1', [req.tg_id]);
  if (!r.rows.length) {
    await pool.query('INSERT INTO users (tg_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.tg_id]);
  }
  res.json({ profile: r.rows[0]?.profile || null, tg_id: req.tg_id });
}));

server.post('/api/save-profile', auth, ah(async (req, res) => {
  await pool.query('UPDATE users SET profile=$1, last_active=now() WHERE tg_id=$2', [JSON.stringify(req.body.profile), req.tg_id]);
  res.json({ success: true });
}));

server.delete('/api/me', auth, ah(async (req, res) => {
  await pool.query('UPDATE users SET profile=NULL WHERE tg_id=$1', [req.tg_id]);
  res.json({ success: true });
}));

server.get('/api/feed', auth, ah(async (req, res) => {
  const r = await pool.query(`SELECT tg_id, profile, last_active FROM users
    WHERE tg_id <> $1 AND profile IS NOT NULL
      AND tg_id NOT IN (SELECT to_tg_id FROM swipes WHERE from_tg_id=$1)
    ORDER BY random() LIMIT 50`, [req.tg_id]);
  res.json({ cards: r.rows });
}));

server.post('/api/swipe', auth, ah(async (req, res) => {
  const { to_tg_id, type } = req.body;
  await pool.query('INSERT INTO swipes (from_tg_id,to_tg_id,type) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [req.tg_id, to_tg_id, type]);
  let isM = false;
  if (type === 'like') {
    const m = await pool.query("SELECT 1 FROM swipes WHERE from_tg_id=$1 AND to_tg_id=$2 AND type='like'", [to_tg_id, req.tg_id]);
    if (m.rows.length) {
      await pool.query('INSERT INTO matches (user1_tg_id,user2_tg_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.tg_id, to_tg_id]);
      isM = true;
    }
  }
  res.json({ isMatch: isM });
}));

server.get('/api/matches', auth, ah(async (req, res) => {
  const r = await pool.query(`SELECT u.tg_id, u.profile, m.created_at FROM matches m
    JOIN users u ON u.tg_id = CASE WHEN m.user1_tg_id=$1 THEN m.user2_tg_id ELSE m.user1_tg_id END
    WHERE m.user1_tg_id=$1 OR m.user2_tg_id=$1 ORDER BY m.created_at DESC`, [req.tg_id]);
  res.json({ matches: r.rows });
}));

server.get('/api/stats', auth, ah(async (req, res) => {
  const a = await pool.query("SELECT count(*)::int AS n FROM swipes WHERE from_tg_id=$1 AND type='like'", [req.tg_id]);
  const b = await pool.query("SELECT count(*)::int AS n FROM swipes WHERE to_tg_id=$1 AND type='like'", [req.tg_id]);
  const c = await pool.query('SELECT count(*)::int AS n FROM matches WHERE user1_tg_id=$1 OR user2_tg_id=$1', [req.tg_id]);
  res.json({ likes: a.rows[0].n, received: b.rows[0].n, matches: c.rows[0].n });
}));

server.get('/api/messages', auth, ah(async (req, res) => {
  const withId = Number(req.query.with);
  if (!withId) return res.status(400).json({ error: 'No with' });
  if (!(await isMatch(req.tg_id, withId))) return res.status(403).json({ error: 'Not a match' });
  const r = await pool.query(`SELECT id, from_tg_id, to_tg_id, text, created_at FROM messages
    WHERE (from_tg_id=$1 AND to_tg_id=$2) OR (from_tg_id=$2 AND to_tg_id=$1)
    ORDER BY id DESC LIMIT 100`, [req.tg_id, withId]);
  res.json({ messages: r.rows.reverse() });
}));

server.post('/api/messages', auth, ah(async (req, res) => {
  const to = Number(req.body.to_tg_id);
  const text = String(req.body.text || '').trim().slice(0, 1000);
  if (!to || !text) return res.status(400).json({ error: 'Bad message' });
  if (!(await isMatch(req.tg_id, to))) return res.status(403).json({ error: 'Not a match' });
  const r = await pool.query('INSERT INTO messages (from_tg_id,to_tg_id,text) VALUES ($1,$2,$3) RETURNING id, from_tg_id, to_tg_id, text, created_at', [req.tg_id, to, text]);
  res.json({ message: r.rows[0] });
}));

server.post('/api/messages/read', auth, ah(async (req, res) => {
  const withId = Number(req.body.with);
  await pool.query('UPDATE messages SET read=true WHERE from_tg_id=$1 AND to_tg_id=$2 AND read=false', [withId, req.tg_id]);
  res.json({ success: true });
}));

server.get('/api/unread', auth, ah(async (req, res) => {
  const r = await pool.query('SELECT from_tg_id, count(*)::int AS n FROM messages WHERE to_tg_id=$1 AND read=false GROUP BY from_tg_id', [req.tg_id]);
  res.json({ unread: r.rows });
}));

// Тестовые анкеты
server.post('/api/seed', async (req, res) => {
  const testUsers = [
    { tg_id: 100001, profile: { name: 'Анна', age: 25, gender: 'female', city: 'Москва', bio: 'Люблю кофе и книги', interests: ['Кофе', 'Книги'], photos: ['https://picsum.photos/seed/anna1/800/1000'], looking: 'all' } },
    { tg_id: 100002, profile: { name: 'Дмитрий', age: 28, gender: 'male', city: 'Санкт-Петербург', bio: 'Фотограф', interests: ['Фото'], photos: ['https://picsum.photos/seed/dmitry1/800/1000'], looking: 'all' } },
    { tg_id: 100003, profile: { name: 'Елена', age: 24, gender: 'female', city: 'Казань', bio: 'Танцую сальсу', interests: ['Танцы'], photos: ['https://picsum.photos/seed/elena1/800/1000'], looking: 'serious' } }
  ];
  for (const user of testUsers) {
    await pool.query('INSERT INTO users (tg_id, profile, last_active) VALUES ($1, $2, now()) ON CONFLICT (tg_id) DO UPDATE SET profile=$2', [user.tg_id, JSON.stringify(user.profile)]);
  }
  res.json({ success: true, count: testUsers.length });
});

initDB()
  .then(() => server.listen(PORT, () => console.log(`🚀 Telegram Mini App запущен на порту ${PORT}`)))
  .catch(e => { console.error('DB init failed', e); process.exit(1); });
