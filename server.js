// Добавьте эти роуты в server.js

server.use(express.json()); // Убедитесь, что express.json() подключен

// Инициализация пользователя
server.post('/api/init', async (req, res) => {
    const { vk_id } = req.body;
    if (!vk_id) return res.status(400).json({ error: 'No vk_id' });
    
    try {
        // Пытаемся найти пользователя
        const result = await pool.query('SELECT * FROM users WHERE vk_id = $1', [vk_id]);
        if (result.rows.length > 0) {
            res.json({ profile: result.rows[0].profile });
        } else {
            // Создаем нового, но без профиля
            await pool.query('INSERT INTO users (vk_id) VALUES ($1) ON CONFLICT DO NOTHING', [vk_id]);
            res.json({ profile: null });
        }
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'DB Error' });
    }
});

// Сохранение профиля
server.post('/api/save-profile', async (req, res) => {
    const { vk_id, profile } = req.body;
    try {
        await pool.query(
            'UPDATE users SET profile = $1, last_active = now() WHERE vk_id = $2',
            [profile, vk_id]
        );
        res.json({ success: true });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'DB Error' });
    }
});