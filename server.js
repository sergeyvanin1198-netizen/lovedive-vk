import http from 'node:http';
import crypto from 'node:crypto';
import pg from 'pg';

const PORT = process.env.PORT || 8080;
const VK_APP_SECRET = process.env.VK_APP_SECRET || '';
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';

const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  vk_id BIGINT PRIMARY KEY,
  profile JSONB,
  created_at TIMESTAMPTZ DEFAULT now(),
  last_active TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS users_last_active_idx ON users(last_active DESC);
CREATE TABLE IF NOT EXISTS seen (from_id BIGINT, to_id BIGINT, at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY(from_id,to_id));
CREATE TABLE IF NOT EXISTS likes (from_id BIGINT, to_id BIGINT, at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY(from_id,to_id));
CREATE TABLE IF NOT EXISTS matches (a_id BIGINT, b_id BIGINT, at TIMESTAMPTZ DEFAULT now(), PRIMARY KEY(a_id,b_id), CHECK(a_id<b_id));
`;

function verifyLaunchParams(rawQuery, secret) {
  if (!secret) return null;
  const params = new URLSearchParams(rawQuery);
  const sign = params.get('sign');
  if (!sign) return null;
  const ordered = new URLSearchParams();
  for (const [k, v] of params.entries()) if (k.startsWith('vk_')) ordered.append(k, v);
  ordered.sort();
  const hash = crypto.createHmac('sha256', secret).update(ordered.toString())
    .digest('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  if (hash !== sign) return null;
  const userId = Number(params.get('vk_user_id'));
  const ts = Number(params.get('vk_ts') || 0);
  if (!userId) return null;
  if (ts && Date.now() / 1000 - ts > 86400) return null;
  return { vkUserId: userId };
}

const sessions = new Map();
function issueToken(vkUserId) {
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { vkUserId, exp: Date.now() + 7 * 864e5 });
  return token;
}
function auth(req) {
  const t = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const s = sessions.get(t);
  return (!s || s.exp < Date.now()) ? null : s.vkUserId;
}

const send = (res, code, obj) => {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  });
  res.end(JSON.stringify(obj));
};

const readBody = req => new Promise((resolve, reject) => {
  let d = '';
  req.on('data', c => { d += c; if (d.length > 1e6) req.destroy(); });
  req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(e); } });
  req.on('error', reject);
});

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') return send(res, 204, {});
  try {
    if (url.pathname === '/' || url.pathname === '/health')
      return send(res, 200, { ok: true, service: 'lovedive-api' });

    if (url.pathname === '/api/auth' && req.method === 'POST') {
      const { launchParams } = await readBody(req);
      const v = verifyLaunchParams(launchParams || '', VK_APP_SECRET);
      if (!v) return send(res, 401, { error: 'bad_sign' });
      await pool.query(
        'INSERT INTO users(vk_id) VALUES($1) ON CONFLICT (vk_id) DO UPDATE SET last_active=now()',
        [v.vkUserId]);
      return send(res, 200, { token: issueToken(v.vkUserId), vkId: v.vkUserId });
    }

    const me = auth(req);
    if (!me) return send(res, 401, { error: 'unauthorized' });

    if (url.pathname === '/api/me') {
      const { rows } = await pool.query('SELECT profile FROM users WHERE vk_id=$1', [me]);
      return send(res, 200, { profile: rows[0]?.profile || null });
    }

    if (url.pathname === '/api/profile' && req.method === 'POST') {
      const p = await readBody(req);
      const age = parseInt(p.age, 10);
      if (!p.name || !age || age < 18 || age > 99 || !p.city)
        return send(res, 400, { error: 'validation' });
      const profile = {
        name: String(p.name).slice(0, 50), age, city: String(p.city).slice(0, 50),
        about: String(p.about || '').slice(0, 300),
        interests: String(p.interests || '').slice(0, 200),
        lookingFor: ['female','male','all'].includes(p.lookingFor) ? p.lookingFor : 'all',
        photo: p.photo || null, updatedAt: Date.now()
      };
      await pool.query('UPDATE users SET profile=$2, last_active=now() WHERE vk_id=$1', [me, profile]);
      return send(res, 200, { ok: true });
    }

    if (url.pathname === '/api/feed') {
      const { rows } = await pool.query(`
        SELECT u.vk_id, u.profile FROM users u
        WHERE u.vk_id <> $1 AND u.profile IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM seen s WHERE s.from_id=$1 AND s.to_id=u.vk_id)
        ORDER BY u.last_active DESC LIMIT 50`, [me]);
      return send(res, 200, { items: rows });
    }

    if (url.pathname === '/api/action' && req.method === 'POST') {
      const { toId, liked } = await readBody(req);
      const to = Number(toId);
      if (!to || to === me) return send(res, 400, { error: 'bad_target' });
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query('INSERT INTO seen(from_id,to_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [me, to]);
        let match = false;
        if (liked) {
          await c.query('INSERT INTO likes(from_id,to_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [me, to]);
          const back = await c.query('SELECT 1 FROM likes WHERE from_id=$1 AND to_id=$2', [to, me]);
          if (back.rowCount) {
            await c.query('INSERT INTO matches(a_id,b_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
                          [Math.min(me, to), Math.max(me, to)]);
            match = true;
          }
        }
        await c.query('COMMIT');
        return send(res, 200, { match });
      } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    }

    if (url.pathname === '/api/matches') {
      const { rows } = await pool.query(`
        SELECT u.vk_id, u.profile FROM matches m
        JOIN users u ON u.vk_id = CASE WHEN m.a_id=$1 THEN m.b_id ELSE m.a_id END
        WHERE m.a_id=$1 OR m.b_id=$1`, [me]);
      return send(res, 200, { items: rows });
    }

    send(res, 404, { error: 'not_found' });
  } catch (e) {
    console.error('REQ ERROR', e.message);
    send(res, 500, { error: 'server_error' });
  }
});

server.listen(PORT, '0.0.0.0', () => console.log('API listening on :' + PORT));

if (!process.env.DATABASE_URL) console.error('WARN: DATABASE_URL not set');
if (!VK_APP_SECRET) console.error('WARN: VK_APP_SECRET not set');

(async () => {
  for (let i = 1; i <= 5; i++) {
    try { await pool.query(SCHEMA); console.log('DB ready'); return; }
    catch (e) {
      console.error('DB attempt ' + i + ': ' + e.message);
      await new Promise(r => setTimeout(r, 3000 * i));
    }
  }
  console.error('DB unavailable');
})();

process.on('unhandledRejection', e => console.error('UNHANDLED', e));
