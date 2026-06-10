const { Router } = require('express');
const bcrypt = require('bcryptjs');
const { getDb, saveDb, queryAll, queryOne } = require('../db');
const { authMiddleware } = require('../middleware/auth');

const router = Router();

router.get('/', authMiddleware, async (req, res) => {
  const db = await getDb();
  const agents = queryAll(db, 'SELECT id, name, email, is_admin, created_at FROM agents ORDER BY name ASC');
  res.json({ agents });
});

router.post('/', authMiddleware, async (req, res) => {
  if (!req.agent.is_admin) return res.status(403).json({ error: 'Only admins can create agents' });
  const { name, email, password, is_admin } = req.body;
  if (!name || !email || !password) return res.status(400).json({ error: 'Name, email and password required' });

  const db = await getDb();
  const existing = queryOne(db, 'SELECT id FROM agents WHERE email = ?', [email]);
  if (existing) return res.status(409).json({ error: 'Email already in use' });

  const hash = await bcrypt.hash(password, 10);
  db.run('INSERT INTO agents (name, email, password_hash, is_admin) VALUES (?, ?, ?, ?)', [name, email, hash, is_admin ? 1 : 0]);
  saveDb();
  res.status(201).json({ success: true });
});

router.put('/:id', authMiddleware, async (req, res) => {
  if (!req.agent.is_admin) return res.status(403).json({ error: 'Only admins can edit agents' });
  const { name, email, password, is_admin } = req.body;
  const db = await getDb();

  if (password) {
    const hash = await bcrypt.hash(password, 10);
    db.run('UPDATE agents SET name = ?, email = ?, password_hash = ?, is_admin = ? WHERE id = ?', [name, email, hash, is_admin ? 1 : 0, req.params.id]);
  } else {
    db.run('UPDATE agents SET name = ?, email = ?, is_admin = ? WHERE id = ?', [name, email, is_admin ? 1 : 0, req.params.id]);
  }
  saveDb();
  res.json({ success: true });
});

router.delete('/:id', authMiddleware, async (req, res) => {
  if (!req.agent.is_admin) return res.status(403).json({ error: 'Only admins can delete agents' });
  const db = await getDb();
  db.run('DELETE FROM agents WHERE id = ?', [req.params.id]);
  saveDb();
  res.json({ success: true });
});

module.exports = router;
