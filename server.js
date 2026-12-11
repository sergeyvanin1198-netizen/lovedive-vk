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
  'ставрополь': [45.0428, 41.9734], 'улан-удэ': [51.8272, 107.6063], 'тв
