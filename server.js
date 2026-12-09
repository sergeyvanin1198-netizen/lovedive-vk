// УБЕРИТЕ блок чтения .env через fs.readFileSync — здесь переменные из интерфейса

// SSL для Railway Postgres
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false }
});

// порт берётся из окружения
const PORT = process.env.PORT || 8080;

// таблицы создаются сами при старте — SQL-редактор не нужен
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

// в самом конце файла, вместо простого server.listen:
await pool.query(SCHEMA);
server.listen(PORT, '0.0.0.0', () => console.log('API on :' + PORT));