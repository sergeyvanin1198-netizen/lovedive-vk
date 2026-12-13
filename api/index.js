app.get('/api/stats', auth, ah(async (req, res) => {
  await ensureDB();
  const a = await pool.query("SELECT count()::int AS n FROM tg_swipes WHERE from_tg_id=$1 AND type='like'", [req.tg_id]);
  const b = await pool.query("SELECT count()::int AS n FROM tg_swipes WHERE to_tg_id=$1 AND type='like'", [req.tg_id]);
