import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import pg from 'pg';
import jwt from 'jsonwebtoken';

const { Pool } = pg;
const app = express();

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-lovedive-2026';
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || '';
const ALLOW_DEV = process.env.ALLOW_DEV === 'true';

app.use(cors());
app.use(express.json({ limit: '10mb' }));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// Обёртка для async-обработчиков
const ah = fn => (req, res) => fn(req, res).catch(e => {
  console.error('❌ API error:', e.message);
  res.status(500).json({ error: 'DB Error: ' + e.message });
});

// Создание таблиц при первом запросе
let dbReady = false;
async function ensureDB() {
  if (dbReady) return;
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS tg_users (
        tg_id BIGINT PRIMARY KEY,
        profile JSONB,
        last_active TIMESTAMPTZ DEFAULT now(),
        created_at TIMESTAMPTZ DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS tg_swipes (
        id SERIAL PRIMARY KEY,
        from_tg_id BIGINT NOT NULL,
        to_tg_id BIGINT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('like','skip')),
        created_at TIMESTAMPTZ DEFAULT now(),
        UNIQUE(from_tg_id,to_tg_id)
      );
      CREATE TABLE IF NOT EXISTS tg_matches (
        id SERIAL PRIMARY KEY,
        user1_tg_id BIGINT NOT NULL,
        user2_tg_id BIGINT NOT NULL,
        created_at TIMESTAMPTZ DEFAULT now(),
        UNIQUE(user1_tg_id,user2_tg_id)
      );
      CREATE TABLE IF NOT EXISTS tg_messages (
        id SERIAL PRIMARY KEY,
        from_tg_id BIGINT NOT NULL,
        to_tg_id BIGINT NOT NULL,
        text TEXT NOT NULL,
        read BOOLEAN DEFAULT false,
        created_at TIMESTAMPTZ DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS idx_tg_msg_pair ON tg_messages (from_tg_id, to_tg_id, id);
      CREATE INDEX IF NOT EXISTS idx_tg_msg_unread ON tg_messages (to_tg_id, read);
    `);
    dbReady = true;
    console.log('✅ Tables created');
  } catch (e) {
    console.error('❌ DB init error:', e.message);
  }
}

// Проверка Telegram initData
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
  } catch (e) {
    return false;
  }
}

// Извлечение tg_id из initData
function extractTgId(initData, initDataUnsafe) {
  // 1. Из initDataUnsafe (всегда доступен в Telegram Web App)
  if (initDataUnsafe) {
    try {
      const user = typeof initDataUnsafe === 'string' ? JSON.parse(initDataUnsafe) : initDataUnsafe;
      if (user && user.id) {
        const id = Number(user.id);
        if (id > 0) return id;
      }
    } catch (e) {}
  }
  // 2. Из initData (парсим user из строки)
  if (initData) {
    try {
      const urlParams = new URLSearchParams(initData);
      const userStr = urlParams.get('user');
      if (userStr) {
        const user = JSON.parse(decodeURIComponent(userStr));
        if (user && user.id) {
          const id = Number(user.id);
          if (id > 0) return id;
        }
      }
    } catch (e) {}
  }
  // 3. Fallback для разработки
  if (ALLOW_DEV) return Math.floor(Math.random() * 900000000) + 100000000;
  return null;
}

// Middleware авторизации
function auth(req, res, next) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  if (!t) return res.status(401).json({ error: 'No token' });
  try {
    req.tg_id = Number(jwt.verify(t, JWT_SECRET).tg_id);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
}

// Проверка наличия пары
async function isMatch(a, b) {
  const r = await pool.query(
    'SELECT 1 FROM tg_matches WHERE (user1_tg_id=$1 AND user2_tg_id=$2) OR (user1_tg_id=$2 AND user2_tg_id=$1)',
    [a, b]
  );
  return r.rows.length > 0;
}

// ===== ЭНДПОИНТЫ =====

// Health check
app.get('/api', async (req, res) => {
  await ensureDB();
  res.json({ ok: true, dev: ALLOW_DEV, hasToken: !!TELEGRAM_BOT_TOKEN, platform: 'telegram' });
});

app.get('/api/health', async (req, res) => {
  await ensureDB();
  res.json({ ok: true, dev: ALLOW_DEV, hasToken: !!TELEGRAM_BOT_TOKEN, platform: 'telegram' });
});

// Авторизация
app.post('/api/auth', async (req, res) => {
  await ensureDB();
  const { initData, initDataUnsafe } = req.body;
  const isValid = initData ? verifyTelegramInitData(initData) : false;
  if (!isValid && !ALLOW_DEV) return res.status(403).json({ error: 'Invalid initData' });
  const tg_id = extractTgId(initData, initDataUnsafe);
  if (!tg_id) return res.status(400).json({ error: 'Cannot extract user ID' });
  console.log('✅ Auth: tg_id=' + tg_id);
  res.json({
    token: jwt.sign({ tg_id }, JWT_SECRET, { expiresIn: '30d' }),
    tg_id,
    dev: !isValid
  });
});

// Инициализация
app.post('/api/init', auth, ah(async (req, res) => {
  await ensureDB();
  const r = await pool.query('SELECT profile FROM tg_users WHERE tg_id=$1', [req.tg_id]);
  if (!r.rows.length) {
    await pool.query('INSERT INTO tg_users (tg_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.tg_id]);
  }
  res.json({ profile: r.rows[0]?.profile || null, tg_id: req.tg_id });
}));

// Сохранение профиля
app.post('/api/save-profile', auth, ah(async (req, res) => {
  await ensureDB();
  const profile = req.body.profile;
  if (!profile) return res.status(400).json({ error: 'No profile' });
  await pool.query(
    'INSERT INTO tg_users (tg_id, profile, last_active) VALUES ($1, $2, now()) ON CONFLICT (tg_id) DO UPDATE SET profile=$2, last_active=now()',
    [req.tg_id, JSON.stringify(profile)]
  );
  res.json({ success: true });
}));

// Удаление профиля
app.delete('/api/me', auth, ah(async (req, res) => {
  await ensureDB();
  await pool.query('UPDATE tg_users SET profile=NULL WHERE tg_id=$1', [req.tg_id]);
  res.json({ success: true });
}));

// Лента анкет
app.get('/api/feed', auth, ah(async (req, res) => {
  await ensureDB();
  const r = await pool.query(
    `SELECT tg_id, profile, last_active FROM tg_users
     WHERE tg_id <> $1 AND profile IS NOT NULL
       AND tg_id NOT IN (SELECT to_tg_id FROM tg_swipes WHERE from_tg_id=$1)
     ORDER BY random() LIMIT 50`,
    [req.tg_id]
  );
  res.json({ cards: r.rows });
}));

// Свайп
app.post('/api/swipe', auth, ah(async (req, res) => {
  await ensureDB();
  const { to_tg_id, type } = req.body;
  await pool.query(
    'INSERT INTO tg_swipes (from_tg_id, to_tg_id, type) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
    [req.tg_id, to_tg_id, type]
  );
  let isM = false;
  if (type === 'like') {
    const m = await pool.query(
      "SELECT 1 FROM tg_swipes WHERE from_tg_id=$1 AND to_tg_id=$2 AND type='like'",
      [to_tg_id, req.tg_id]
    );
    if (m.rows.length) {
      await pool.query(
        'INSERT INTO tg_matches (user1_tg_id, user2_tg_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [req.tg_id, to_tg_id]
      );
      isM = true;
    }
  }
  res.json({ isMatch: isM });
}));

// Пары
app.get('/api/matches', auth, ah(async (req, res) => {
  await ensureDB();
  const r = await pool.query(
    `SELECT u.tg_id, u.profile, m.created_at
     FROM tg_matches m
     JOIN tg_users u ON u.tg_id = CASE WHEN m.user1_tg_id=$1 THEN m.user2_tg_id ELSE m.user1_tg_id END
     WHERE m.user1_tg_id=$1 OR m.user2_tg_id=$1
     ORDER BY m.created_at DESC`,
    [req.tg_id]
  );
  res.json({ matches: r.rows });
}));

// Статистика
app.get('/api/stats', auth, ah(async (req, res) => {
  await ensureDB();
  const a = await pool.query("SELECT count(*)::int AS n FROM tg_swipes WHERE from_tg_id=$1 AND type='like'", [req.tg_id]);
  const b = await pool.query("SELECT count(*)::int AS n FROM tg_swipes WHERE to_tg_id=$1 AND type='like'", [req.tg_id]);
  const c = await pool.query('SELECT count(*)::int AS n FROM tg_matches WHERE user1_tg_id=$1 OR user2_tg_id=$1', [req.tg_id]);
  res.json({
    likes: a.rows[0].n,
    received: b.rows[0].n,
    matches: c.rows[0].n
  });
}));

// Сообщения (вся история)
app.get('/api/messages', auth, ah(async (req, res) => {
  await ensureDB();
  const withId = Number(req.query.with);
  if (!withId) return res.status(400).json({ error: 'No with' });
  if (!(await isMatch(req.tg_id, withId))) return res.status(403).json({ error: 'Not a match' });
  const r = await pool.query(
    `SELECT id, from_tg_id, to_tg_id, text, created_at
     FROM tg_messages
     WHERE (from_tg_id=$1 AND to_tg_id=$2) OR (from_tg_id=$2 AND to_tg_id=$1)
     ORDER BY id ASC LIMIT 200`,
    [req.tg_id, withId]
  );
  await pool.query(
    'UPDATE tg_messages SET read=true WHERE from_tg_id=$1 AND to_tg_id=$2 AND read=false',
    [withId, req.tg_id]
  );
  res.json({ messages: r.rows });
}));

// Быстрые обновления (только новые сообщения)
app.get('/api/messages/updates', auth, ah(async (req, res) => {
  await ensureDB();
  const withId = Number(req.query.with);
  const afterId = Number(req.query.after) || 0;
  if (!withId) return res.status(400).json({ error: 'No with' });
  if (!(await isMatch(req.tg_id, withId))) return res.status(403).json({ error: 'Not a match' });
  const r = await pool.query(
    `SELECT id, from_tg_id, to_tg_id, text, created_at
     FROM tg_messages
     WHERE ((from_tg_id=$1 AND to_tg_id=$2) OR (from_tg_id=$2 AND to_tg_id=$1))
       AND id > $3
     ORDER BY id ASC LIMIT 50`,
    [req.tg_id, withId, afterId]
  );
  await pool.query(
    'UPDATE tg_messages SET read=true WHERE from_tg_id=$1 AND to_tg_id=$2 AND read=false',
    [withId, req.tg_id]
  );
  res.json({ messages: r.rows, count: r.rows.length });
}));

// Отправка сообщения
app.post('/api/messages', auth, ah(async (req, res) => {
  await ensureDB();
  const to = Number(req.body.to_tg_id);
  const text = String(req.body.text || '').trim().slice(0, 1000);
  if (!to || !text) return res.status(400).json({ error: 'Bad message' });
  if (!(await isMatch(req.tg_id, to))) return res.status(403).json({ error: 'Not a match' });
  const r = await pool.query(
    'INSERT INTO tg_messages (from_tg_id, to_tg_id, text) VALUES ($1,$2,$3) RETURNING id, from_tg_id, to_tg_id, text, created_at',
    [req.tg_id, to, text]
  );
  res.json({ message: r.rows[0] });
}));

// Пометить как прочитанное
app.post('/api/messages/read', auth, ah(async (req, res) => {
  await ensureDB();
  const withId = Number(req.body.with);
  await pool.query(
    'UPDATE tg_messages SET read=true WHERE from_tg_id=$1 AND to_tg_id=$2 AND read=false',
    [withId, req.tg_id]
  );
  res.json({ success: true });
}));

// Непрочитанные
app.get('/api/unread', auth, ah(async (req, res) => {
  await ensureDB();
  const r = await pool.query(
    'SELECT from_tg_id, count(*)::int AS n FROM tg_messages WHERE to_tg_id=$1 AND read=false GROUP BY from_tg_id',
    [req.tg_id]
  );
  res.json({ unread: r.rows });
}));

// 404 для остальных /api/*
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// Экспорт приложения для Vercel
export default app;

// 🔧 ВАЖНО: увеличиваем таймаут функции до 30 секунд
export const config = {
  maxDuration: 30
};
