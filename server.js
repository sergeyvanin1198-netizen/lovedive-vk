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
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret';
const VK_APP_ID = process.env.VK_APP_ID;
const VK_SECURE = process.env.VK_SECURE;
const ALLOW_DEV = process.env.ALLOW_DEV === 'true';

server.use(cors());
server.use(express.json({ limit: '10mb' }));
server.use(express.static(path.join(__dirname, 'public')));

const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } });
const ah = fn => (req, res) => fn(req, res).catch(e => { console.error(e); res.status(500).json({ error: 'DB Error' }); });

async function initDB() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (vk_id BIGINT PRIMARY KEY, profile JSONB, last_active TIMESTAMPTZ DEFAULT now(), created_at TIMESTAMPTZ DEFAULT now());
    CREATE TABLE IF NOT EXISTS swipes (id SERIAL PRIMARY KEY, from_vk_id BIGINT NOT NULL, to_vk_id BIGINT NOT NULL, type TEXT NOT NULL CHECK (type IN ('like','skip')), created_at TIMESTAMPTZ DEFAULT now(), UNIQUE(from_vk_id,to_vk_id));
    CREATE TABLE IF NOT EXISTS matches (id SERIAL PRIMARY KEY, user1_vk_id BIGINT NOT NULL, user2_vk_id BIGINT NOT NULL, created_at TIMESTAMPTZ DEFAULT now(), UNIQUE(user1_vk_id,user2_vk_id));
    CREATE TABLE IF NOT EXISTS messages (id SERIAL PRIMARY KEY, from_vk_id BIGINT NOT NULL, to_vk_id BIGINT NOT NULL, text TEXT NOT NULL, read BOOLEAN DEFAULT false, created_at TIMESTAMPTZ DEFAULT now());
    CREATE INDEX IF NOT EXISTS idx_msg_pair ON messages (from_vk_id, to_vk_id, id);
    CREATE INDEX IF NOT EXISTS idx_msg_unread ON messages (to_vk_id, read);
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
  if (q.vk_sign && md5 === q.vk_sign) return true;
  return false;
}

function auth(req, res, next) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  if (!t) return res.status(401).json({ error: 'No token' });
  try { req.vk_id = jwt.verify(t, JWT_SECRET).vk_id; next(); }
  catch { res.status(401).json({ error: 'Invalid token' }); }
}

async function isMatch(a, b) {
  const r = await pool.query('SELECT 1 FROM matches WHERE (user1_vk_id=$1 AND user2_vk_id=$2) OR (user1_vk_id=$2 AND user2_vk_id=$1)', [a, b]);
  return r.rows.length > 0;
}

const CITIES = {
  'москва': [55.7558, 37.6173], 'санкт-петербург': [59.9343, 30.3351], 'спб': [59.9343, 30.3351], 'питер': [59.9343, 30.3351],
  'казань': [55.7887, 49.1221], 'екатеринбург': [56.8389, 60.6057], 'новосибирск': [55.0084, 82.9357],
  'сочи': [43.6028, 39.7342], 'нижний новгород': [56.2965, 43.9361], 'самара': [53.2001, 50.1500],
  'омск': [54.9885, 73.3242], 'челябинск': [55.1644, 61.4368], 'ростов-на-дону': [47.2357, 39.7015],
  'уфа': [54.7388, 55.9721], 'красноярск': [56.0184, 92.8672], 'воронеж': [51.6720, 39.1843],
  'пермь': [58.0105, 56.2502], 'волгоград': [48.7080, 44.5133], 'краснодар': [45.0355, 38.9753],
  'саратов': [51.5924, 46.0348], 'тюмень': [57.1522, 65.5272], 'тольятти': [53.5303, 49.3461],
  'ижевск': [56.8527, 53.2045], 'барнаул': [53.3606, 83.7636], 'ульяновск': [54.3142, 48.4031],
  'иркутск': [52.2978, 104.2964], 'хабаровск': [48.4827, 135.0839], 'ярославль': [57.6261, 39.8845],
  'владивосток': [43.1155, 131.8855], 'махачкала': [42.9849, 47.5047], 'томск': [56.4977, 84.9744],
  'оренбург': [51.7727, 55.0988], 'кемерово': [55.3333, 86.0833], 'рязань': [54.6293, 39.7366],
  'астрахань': [46.3497, 48.0408], 'набережные челны': [55.7251, 52.4069], 'пенза': [53.2007, 45.0046],
  'липецк': [52.6031, 39.5708], 'киров': [58.6035, 49.6680], 'чебоксары': [56.1322, 47.2519],
  'тула': [54.2045, 37.6156], 'калининград': [54.7104, 20.4522], 'курск': [51.7373, 36.1873],
  'ставрополь': [45.0428, 41.9734], 'улан-удэ': [51.8272, 107.6063], 'тверь': [56.8587, 35.9176],
  'магнитогорск': [53.4117, 59.0459], 'иваново': [56.9977, 40.9736], 'брянск': [53.2521, 34.3717],
  'белгород': [50.5952, 36.5877], 'сургут': [61.2500, 73.4167], 'владимир': [56.1366, 40.3966],
  'архангельск': [64.5401, 40.5433], 'калуга': [54.5293, 36.2754], 'чита': [52.0299, 113.4691],
  'смоленск': [54.7818, 32.0401], 'саранск': [54.1838, 45.1749], 'мурманск': [68.9585, 33.0827],
  'якутск': [62.0355, 129.6755], 'грозный': [43.3181, 45.6986], 'вологда': [59.2239, 39.8847],
  'кострома': [57.7679, 40.9269], 'тамбов': [52.7214, 41.4523], 'петрозаводск': [61.7849, 34.3469],
  'симферополь': [44.9521, 34.1024], 'севастополь': [44.6167, 33.5254], 'новороссийск': [44.7230, 37.7686],
  'евпатория': [45.1904, 33.3668], 'алматы': [43.2220, 76.8512], 'минск': [53.9045, 27.5615]
};

function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180) * Math.cos(lat2*Math.PI/180) * Math.sin(dLon/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

function getCityCoords(city) {
  if (!city) return null;
  return CITIES[city.toLowerCase().trim().replace(/ё/g, 'е')] || null;
}

server.get('/api/health', (req, res) => res.json({ ok: true, dev: ALLOW_DEV }));

// Создание тестовых анкет
server.post('/api/seed', async (req, res) => {
  const testUsers = [
    { vk_id: 100001, profile: { name: 'Анна', age: 25, gender: 'female', city: 'Москва', bio: 'Люблю кофе и книги', interests: ['Кофе', 'Книги'], photos: ['https://picsum.photos/seed/anna1/800/1000', 'https://picsum.photos/seed/anna2/800/1000'], looking: 'all' } },
    { vk_id: 100002, profile: { name: 'Дмитрий', age: 28, gender: 'male', city: 'Санкт-Петербург', bio: 'Фотограф и путешественник', interests: ['Фото', 'Путешествия'], photos: ['https://picsum.photos/seed/dmitry1/800/1000'], looking: 'all' } },
    { vk_id: 100003, profile: { name: 'Елена', age: 24, gender: 'female', city: 'Казань', bio: 'Танцую сальсу', interests: ['Танцы', 'Музыка'], photos: ['https://picsum.photos/seed/elena1/800/1000', 'https://picsum.photos/seed/elena2/800/1000'], looking: 'serious' } },
    { vk_id: 100004, profile: { name: 'Александр', age: 30, gender: 'male', city: 'Екатеринбург', bio: 'Программист, люблю горы', interests: ['Спорт', 'Путешествия'], photos: ['https://picsum.photos/seed/alex1/800/1000'], looking: 'all' } },
    { vk_id: 100005, profile: { name: 'Мария', age: 26, gender: 'female', city: 'Сочи', bio: 'Йога и медитации', interests: ['Йога', 'Кофе'], photos: ['https://picsum.photos/seed/maria1/800/1000', 'https://picsum.photos/seed/maria2/800/1000'], looking: 'serious' } }
  ];
  
  for (const user of testUsers) {
    await pool.query(
      'INSERT INTO users (vk_id, profile, last_active) VALUES ($1, $2, now()) ON CONFLICT (vk_id) DO UPDATE SET profile=$2, last_active=now()',
      [user.vk_id, JSON.stringify(user.profile)]
    );
  }
  
  res.json({ success: true, count: testUsers.length });
});

server.post('/api/auth', (req, res) => {
  const q = req.body || {};
  const trusted = vkSignOk(q) && String(q.vk_app_id) === String(VK_APP_ID);
  let vk_id = 0;
  if (trusted) vk_id = Number(q.vk_user_id) || 0;
  else if (ALLOW_DEV) vk_id = Number(q.vk_user_id) || 999999;
  if (!vk_id) return res.status(403).json({ error: 'Bad sign' });
  res.json({ token: jwt.sign({ vk_id }, JWT_SECRET, { expiresIn: '30d' }), vk_id, dev: !trusted });
});

server.post('/api/init', auth, ah(async (req, res) => {
  const r = await pool.query('SELECT profile FROM users WHERE vk_id=$1', [req.vk_id]);
  if (!r.rows.length) await pool.query('INSERT INTO users (vk_id) VALUES ($1) ON CONFLICT DO NOTHING', [req.vk_id]);
  res.json({ profile: r.rows[0]?.profile || null, vk_id: req.vk_id });
}));

server.post('/api/save-profile', auth, ah(async (req, res) => {
  await pool.query('UPDATE users SET profile=$1, last_active=now() WHERE vk_id=$2', [JSON.stringify(req.body.profile), req.vk_id]);
  res.json({ success: true });
}));

server.delete('/api/me', auth, ah(async (req, res) => {
  await pool.query('UPDATE users SET profile=NULL WHERE vk_id=$1', [req.vk_id]);
  res.json({ success: true });
}));

server.get('/api/feed', auth, ah(async (req, res) => {
  const me = await pool.query('SELECT profile FROM users WHERE vk_id=$1', [req.vk_id]);
  const myCity = me.rows[0]?.profile?.city || null;
  const myCoords = getCityCoords(myCity);
  const r = await pool.query(`SELECT vk_id, profile, created_at, last_active FROM users
    WHERE vk_id <> $1 AND profile IS NOT NULL
      AND vk_id NOT IN (SELECT to_vk_id FROM swipes WHERE from_vk_id=$1)
    ORDER BY random() LIMIT 100`, [req.vk_id]);
  let cards = r.rows;
  if (myCoords && myCity) {
    const myCityNorm = myCity.toLowerCase().trim().replace(/ё/g, 'е');
    cards.sort((a, b) => {
      const aCity = a.profile?.city;
      const bCity = b.profile?.city;
      const aNorm = aCity ? aCity.toLowerCase().trim().replace(/ё/g, 'е') : '';
      const bNorm = bCity ? bCity.toLowerCase().trim().replace(/ё/g, 'е') : '';
      const aSame = aNorm === myCityNorm;
      const bSame = bNorm === myCityNorm;
      if (aSame && !bSame) return -1;
      if (!aSame && bSame) return 1;
      if (aSame && bSame) return 0;
      const aCoords = getCityCoords(aCity);
      const bCoords = getCityCoords(bCity);
      if (aCoords && bCoords) {
        const da = haversine(myCoords[0], myCoords[1], aCoords[0], aCoords[1]);
        const db = haversine(myCoords[0], myCoords[1], bCoords[0], bCoords[1]);
        return da - db;
      }
      if (aCoords) return -1;
      if (bCoords) return 1;
      return 0;
    });
  }
  res.json({ cards: cards.slice(0, 30) });
}));

server.post('/api/swipe', auth, ah(async (req, res) => {
  const { to_vk_id, type } = req.body;
  await pool.query('INSERT INTO swipes (from_vk_id,to_vk_id,type) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [req.vk_id, to_vk_id, type]);
  let isM = false;
  if (type === 'like') {
    const m = await pool.query("SELECT 1 FROM swipes WHERE from_vk_id=$1 AND to_vk_id=$2 AND type='like'", [to_vk_id, req.vk_id]);
    if (m.rows.length) {
      await pool.query('INSERT INTO matches (user1_vk_id,user2_vk_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.vk_id, to_vk_id]);
      isM = true;
    }
  }
  res.json({ isMatch: isM });
}));

server.delete('/api/swipe', auth, ah(async (req, res) => {
  const { to_vk_id } = req.body;
  await pool.query('DELETE FROM swipes WHERE from_vk_id=$1 AND to_vk_id=$2', [req.vk_id, to_vk_id]);
  await pool.query('DELETE FROM matches WHERE (user1_vk_id=$1 AND user2_vk_id=$2) OR (user1_vk_id=$2 AND user2_vk_id=$1)', [req.vk_id, to_vk_id]);
  res.json({ success: true });
}));

server.get('/api/matches', auth, ah(async (req, res) => {
  const r = await pool.query(`SELECT u.vk_id, u.profile, m.created_at FROM matches m
    JOIN users u ON u.vk_id = CASE WHEN m.user1_vk_id=$1 THEN m.user2_vk_id ELSE m.user1_vk_id END
    WHERE m.user1_vk_id=$1 OR m.user2_vk_id=$1 ORDER BY m.created_at DESC`, [req.vk_id]);
  res.json({ matches: r.rows });
}));

server.get('/api/me', auth, ah(async (req, res) => {
  const r = await pool.query('SELECT vk_id, profile FROM users WHERE vk_id=$1', [req.vk_id]);
  res.json(r.rows[0] || {});
}));

server.get('/api/stats', auth, ah(async (req, res) => {
  const a = await pool.query("SELECT count(*)::int AS n FROM swipes WHERE from_vk_id=$1 AND type='like'", [req.vk_id]);
  const b = await pool.query("SELECT count(*)::int AS n FROM swipes WHERE to_vk_id=$1 AND type='like'", [req.vk_id]);
  const c = await pool.query('SELECT count(*)::int AS n FROM matches WHERE user1_vk_id=$1 OR user2_vk_id=$1', [req.vk_id]);
  res.json({ likes: a.rows[0].n, received: b.rows[0].n, matches: c.rows[0].n });
}));

server.get('/api/messages', auth, ah(async (req, res) => {
  const withId = Number(req.query.with);
  if (!withId) return res.status(400).json({ error: 'No with' });
  if (!(await isMatch(req.vk_id, withId))) return res.status(403).json({ error: 'Not a match' });
  const r = await pool.query(`SELECT id, from_vk_id, to_vk_id, text, created_at FROM messages
    WHERE (from_vk_id=$1 AND to_vk_id=$2) OR (from_vk_id=$2 AND to_vk_id=$1)
    ORDER BY id DESC LIMIT 200`, [req.vk_id, withId]);
  res.json({ messages: r.rows.reverse() });
}));

server.post('/api/messages', auth, ah(async (req, res) => {
  const to = Number(req.body.to_vk_id);
  const text = String(req.body.text || '').trim().slice(0, 1000);
  if (!to || !text) return res.status(400).json({ error: 'Bad message' });
  if (!(await isMatch(req.vk_id, to))) return res.status(403).json({ error: 'Not a match' });
  const r = await pool.query('INSERT INTO messages (from_vk_id,to_vk_id,text) VALUES ($1,$2,$3) RETURNING id, from_vk_id, to_vk_id, text, created_at', [req.vk_id, to, text]);
  res.json({ message: r.rows[0] });
}));

server.post('/api/messages/read', auth, ah(async (req, res) => {
  const withId = Number(req.body.with);
  await pool.query('UPDATE messages SET read=true WHERE from_vk_id=$1 AND to_vk_id=$2 AND read=false', [withId, req.vk_id]);
  res.json({ success: true });
}));

server.get('/api/unread', auth, ah(async (req, res) => {
  const r = await pool.query('SELECT from_vk_id, count(*)::int AS n FROM messages WHERE to_vk_id=$1 AND read=false GROUP BY from_vk_id', [req.vk_id]);
  res.json({ unread: r.rows });
}));

server.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

initDB()
  .then(() => server.listen(PORT, () => console.log('🚀 Порт', PORT)))
  .catch(e => { console.error('DB init failed', e); process.exit(1); });
