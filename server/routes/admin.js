const { Router } = require('express');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
const { getDb, saveDb, queryAll, queryOne } = require('../db');
const { authMiddleware } = require('../middleware/auth');
const csvLoader = require('../chatbot/csv-loader');

const router = Router();

router.post('/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'Email and password required' });

  const db = await getDb();
  const agent = queryOne(db, 'SELECT * FROM agents WHERE email = ?', [email]);
  if (!agent) return res.status(401).json({ error: 'Invalid credentials' });

  const valid = await bcrypt.compare(password, agent.password_hash);
  if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

  const token = jwt.sign(
    { id: agent.id, name: agent.name, email: agent.email, is_admin: agent.is_admin },
    process.env.JWT_SECRET,
    { expiresIn: process.env.JWT_EXPIRES_IN || '24h' }
  );

  const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  db.run('INSERT INTO sessions (agent_id, token, expires_at) VALUES (?, ?, ?)', [agent.id, token, expiresAt]);
  saveDb();

  res.json({
    token,
    agent: { id: agent.id, name: agent.name, email: agent.email, is_admin: agent.is_admin }
  });
});

router.get('/chats', authMiddleware, async (req, res) => {
  const db = await getDb();
  const { status, page = 1, limit = 50 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(limit);

  let sql = `SELECT c.*, a.name as agent_name FROM chats c LEFT JOIN agents a ON c.agent_id = a.id`;
  const params = [];
  const conditions = [];

  if (status) {
    const statuses = status.split(',');
    conditions.push(`c.status IN (${statuses.map(() => '?').join(',')})`);
    params.push(...statuses);
  }

  // Filter out empty chats that have no user contact info and no user messages
  conditions.push(`(
    (c.user_name IS NOT NULL AND c.user_name != '') OR
    (c.user_email IS NOT NULL AND c.user_email != '') OR
    EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id AND m.role = 'user')
  )`);

  if (conditions.length > 0) {
    sql += ` WHERE ` + conditions.join(' AND ');
  }

  sql += ' ORDER BY c.updated_at DESC LIMIT ? OFFSET ?';
  params.push(parseInt(limit), offset);

  const chats = queryAll(db, sql, params);

  for (const chat of chats) {
    const last = queryOne(db, 'SELECT content, role FROM messages WHERE chat_id = ? ORDER BY created_at DESC LIMIT 1', [chat.id]);
    chat.lastMessage = last?.content || '';
    chat.lastRole = last?.role || '';
  }

  res.json({ chats, page: parseInt(page), limit: parseInt(limit) });
});

router.get('/chats/:id', authMiddleware, async (req, res) => {
  const db = await getDb();
  const chat = queryOne(db, `SELECT c.*, a.name as agent_name FROM chats c LEFT JOIN agents a ON c.agent_id = a.id WHERE c.id = ?`, [req.params.id]);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });

  const messages = queryAll(db, 'SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at ASC', [req.params.id]);
  res.json({ chat, messages });
});

router.post('/chats/:id/takeover', authMiddleware, async (req, res) => {
  const db = await getDb();
  const chat = queryOne(db, 'SELECT id FROM chats WHERE id = ?', [req.params.id]);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });

  db.run("UPDATE chats SET status = ?, agent_id = ?, updated_at = datetime('now') WHERE id = ?", ['agent_active', req.agent.id, req.params.id]);
  db.run('INSERT INTO messages (chat_id, role, content, metadata) VALUES (?, ?, ?, ?)',
    [req.params.id, 'system', `${req.agent.name} se ha conectado para atenderte.`, JSON.stringify({ agentId: req.agent.id })]);
  saveDb();
  res.json({ success: true, agentName: req.agent.name });
});

router.put('/chats/:id/take', authMiddleware, async (req, res) => {
  const db = await getDb();
  const chat = queryOne(db, 'SELECT id FROM chats WHERE id = ?', [req.params.id]);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });

  db.run("UPDATE chats SET status = ?, agent_id = ?, updated_at = datetime('now') WHERE id = ?", ['agent_active', req.agent.id, req.params.id]);
  db.run('INSERT INTO messages (chat_id, role, content, metadata) VALUES (?, ?, ?, ?)',
    [req.params.id, 'system', `${req.agent.name} ha tomado el control del chat.`, JSON.stringify({ agentId: req.agent.id })]);
  saveDb();
  res.json({ success: true, agentName: req.agent.name });
});

router.post('/chats/:id/message', authMiddleware, async (req, res) => {
  const { content } = req.body;
  if (!content) return res.status(400).json({ error: 'Content required' });

  const db = await getDb();
  db.run('INSERT INTO messages (chat_id, role, content, metadata) VALUES (?, ?, ?, ?)',
    [req.params.id, 'agent', content, JSON.stringify({ agentId: req.agent.id, agentName: req.agent.name })]);
  db.run("UPDATE chats SET updated_at = datetime('now') WHERE id = ?", [req.params.id]);
  saveDb();
  res.json({ success: true });
});

router.post('/chats/:id/close', authMiddleware, async (req, res) => {
  const db = await getDb();
  db.run("UPDATE chats SET status = ?, updated_at = datetime('now') WHERE id = ?", ['closed', req.params.id]);
  db.run('INSERT INTO messages (chat_id, role, content) VALUES (?, ?, ?)', [req.params.id, 'system', 'Chat cerrado por el agente.']);
  saveDb();
  res.json({ success: true });
});

router.post('/chats/:id/return', authMiddleware, async (req, res) => {
  const db = await getDb();
  db.run("UPDATE chats SET status = ?, agent_id = NULL, updated_at = datetime('now') WHERE id = ?", ['active', req.params.id]);
  db.run('INSERT INTO messages (chat_id, role, content) VALUES (?, ?, ?)', [req.params.id, 'system', 'El agente ha devuelto el control al asistente.']);
  saveDb();
  res.json({ success: true });
});

router.post('/reload-promotions', authMiddleware, async (req, res) => {
  const data = csvLoader.reload();
  res.json({ success: true, rows: data.length });
});

router.get('/promotions-info', authMiddleware, async (req, res) => {
  res.json(csvLoader.getInfo());
});

// Download the current CSV file
router.get('/download-csv', authMiddleware, async (req, res) => {
  try {
    const csvPath = path.join(__dirname, '..', '..', 'assets', 'tabla_de_promociones.csv');
    if (!fs.existsSync(csvPath)) {
      return res.status(404).json({ error: 'CSV no encontrado en el servidor.' });
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="tabla_de_promociones_${new Date().toISOString().slice(0,10)}.csv"`);
    fs.createReadStream(csvPath).pipe(res);
  } catch (err) {
    res.status(500).json({ error: 'Error descargando el CSV: ' + err.message });
  }
});

// Read the current chatbot workflow JSON (server/workflows/default.json)
router.get('/workflow', authMiddleware, async (req, res) => {
  try {
    const wfPath = path.join(__dirname, '..', 'workflows', 'default.json');
    const content = fs.readFileSync(wfPath, 'utf-8');
    res.type('application/json').send(content);
  } catch (err) {
    res.status(500).json({ error: 'No se pudo leer el flujo: ' + err.message });
  }
});

// Replace the chatbot workflow JSON. Body = JSON object (the workflow itself).
router.post(
  '/workflow',
  authMiddleware,
  express.json({ limit: '1mb' }),
  async (req, res) => {
    try {
      if (!req.agent.is_admin) {
        return res.status(403).json({ error: 'Requires admin privileges' });
      }
      const wf = req.body;
      if (!wf || typeof wf !== 'object' || !wf.start || !wf.welcome) {
        return res.status(400).json({
          error: 'JSON inválido: debe contener al menos los nodos "start" y "welcome".',
        });
      }
      const wfDir = path.join(__dirname, '..', 'workflows');
      if (!fs.existsSync(wfDir)) fs.mkdirSync(wfDir, { recursive: true });
      const target = path.join(wfDir, 'default.json');
      // Backup
      if (fs.existsSync(target)) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        fs.copyFileSync(target, path.join(wfDir, `default.backup-${stamp}.json`));
      }
      fs.writeFileSync(target, JSON.stringify(wf, null, 2), 'utf-8');
      // Hot reload the workflow in the engine so changes apply immediately to new actions
      try {
        const BotEngine = require('../chatbot/engine');
        if (BotEngine.reloadWorkflow) BotEngine.reloadWorkflow();
      } catch (e) { console.warn('Could not hot-reload workflow:', e.message); }
      res.json({ success: true, nodes: Object.keys(wf).length, note: 'El flujo se aplicará a las próximas acciones del bot.' });
    } catch (err) {
      console.error('save workflow error:', err);
      res.status(500).json({ error: 'Error guardando el flujo: ' + err.message });
    }
  }
);

// Upload a new CSV that replaces the current one. Body is the raw CSV text.
// Content-Type: text/csv (or text/plain). Max 5MB.
router.post(
  '/upload-csv',
  authMiddleware,
  express.text({ type: ['text/csv', 'text/plain', 'application/csv'], limit: '5mb' }),
  async (req, res) => {
    try {
      if (!req.agent.is_admin) {
        return res.status(403).json({ error: 'Requires admin privileges' });
      }
      const content = req.body;
      if (!content || typeof content !== 'string' || content.length < 20) {
        return res.status(400).json({ error: 'Empty or invalid CSV content' });
      }
      // Minimal sanity check: must have at least one comma in the first line and a MODELO column header
      const firstLine = content.split('\n')[0] || '';
      if (!firstLine.includes(',') || !/MODELO/i.test(firstLine)) {
        return res.status(400).json({
          error: 'CSV inválido: la primera fila debe ser el header con la columna MODELO.',
        });
      }
      const assetsDir = path.join(__dirname, '..', '..', 'assets');
      if (!fs.existsSync(assetsDir)) fs.mkdirSync(assetsDir, { recursive: true });
      const target = path.join(assetsDir, 'tabla_de_promociones.csv');
      // Backup current file if it exists
      if (fs.existsSync(target)) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        fs.copyFileSync(target, path.join(assetsDir, `tabla_de_promociones.backup-${stamp}.csv`));
      }
      fs.writeFileSync(target, content, 'utf-8');
      const data = csvLoader.reload();
      res.json({ success: true, rows: data.length, bytes: Buffer.byteLength(content, 'utf-8') });
    } catch (err) {
      console.error('upload-csv error:', err);
      res.status(500).json({ error: 'Error guardando el CSV: ' + err.message });
    }
  }
);

// Search promotions for agent use
router.get('/search-promotions', authMiddleware, async (req, res) => {
  const { q, brand } = req.query;
  if (!q && !brand) return res.status(400).json({ error: 'Query or brand required' });
  
  const promotions = csvLoader.getPromotions();
  const { searchPromotions, cleanModelName, parsePrice, PLAN_GROUPS } = require('../chatbot/search');
  
  // Match MODELO and Marca so brand searches (apple, samsung, …) work even
  // though the model strings don't contain the brand name (e.g. "IPHONE 15").
  const matches = (row, term) => {
    const t = term.toLowerCase();
    return (row.MODELO || '').toLowerCase().includes(t) ||
           (row.Marca || '').toLowerCase().includes(t);
  };

  let results;
  if (q) {
    // Search by free text, return up to 10 results
    results = promotions.filter(row => matches(row, q)).slice(0, 10);
  } else {
    // Search by brand
    results = promotions.filter(row => matches(row, brand)).slice(0, 10);
  }
  
  // Format results with clean names and all plan prices
  const formatted = results.map(row => {
    const plans = {};
    for (const [group, planList] of Object.entries(PLAN_GROUPS)) {
      for (const plan of planList) {
        const price = parsePrice(row[plan.col]);
        if (price > 0) {
          plans[plan.nombre] = { pagoInicial: price, financiamiento: Math.round(price / 24 * 100) / 100 };
        }
      }
    }
    return {
      modelo: cleanModelName(row.MODELO),
      modeloOriginal: row.MODELO,
      lanzamiento: row.Lanzamiento || '',
      plans
    };
  });
  
  res.json({ results: formatted, total: formatted.length });
});

// ── Tags ──
router.post('/chats/:id/tags', authMiddleware, async (req, res) => {
  const { tag } = req.body;
  if (!tag) return res.status(400).json({ error: 'Tag required' });
  const db = await getDb();
  try {
    db.run('INSERT OR IGNORE INTO chat_tags (chat_id, tag) VALUES (?, ?)', [req.params.id, tag.trim()]);
    saveDb();
  } catch(e) { /* ignore duplicate */ }
  const tags = queryAll(db, 'SELECT tag FROM chat_tags WHERE chat_id = ?', [req.params.id]);
  res.json({ tags: tags.map(t => t.tag) });
});

router.delete('/chats/:id/tags/:tag', authMiddleware, async (req, res) => {
  const db = await getDb();
  db.run('DELETE FROM chat_tags WHERE chat_id = ? AND tag = ?', [req.params.id, req.params.tag]);
  saveDb();
  const tags = queryAll(db, 'SELECT tag FROM chat_tags WHERE chat_id = ?', [req.params.id]);
  res.json({ tags: tags.map(t => t.tag) });
});

router.get('/chats/:id/tags', authMiddleware, async (req, res) => {
  const db = await getDb();
  const tags = queryAll(db, 'SELECT tag FROM chat_tags WHERE chat_id = ?', [req.params.id]);
  res.json({ tags: tags.map(t => t.tag) });
});

// ── Leads ──
router.get('/leads', authMiddleware, async (req, res) => {
  const db = await getDb();
  const { status, page = 1, limit = 50 } = req.query;
  const offset = (parseInt(page) - 1) * parseInt(limit);
  let sql = 'SELECT * FROM leads';
  const params = [];
  if (status) { sql += ' WHERE status = ?'; params.push(status); }
  sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
  params.push(parseInt(limit), offset);
  const leads = queryAll(db, sql, params);
  const countResult = queryOne(db, 'SELECT COUNT(*) as total FROM leads');
  res.json({ leads, total: countResult?.total || 0, page: parseInt(page) });
});

router.put('/leads/:id', authMiddleware, async (req, res) => {
  const { status, notes, phone } = req.body;
  const db = await getDb();
  const updates = [];
  const params = [];
  if (status) { updates.push('status = ?'); params.push(status); }
  if (notes !== undefined) { updates.push('notes = ?'); params.push(notes); }
  if (phone !== undefined) { updates.push('phone = ?'); params.push(phone); }
  if (updates.length === 0) return res.status(400).json({ error: 'Nothing to update' });
  updates.push("updated_at = datetime('now')");
  params.push(req.params.id);
  db.run(`UPDATE leads SET ${updates.join(', ')} WHERE id = ?`, params);
  saveDb();
  const lead = queryOne(db, 'SELECT * FROM leads WHERE id = ?', [req.params.id]);
  res.json({ lead });
});

// ── Statistics ──
router.get('/stats', authMiddleware, async (req, res) => {
  const db = await getDb();
  const totalChats = queryOne(db, 'SELECT COUNT(*) as count FROM chats');
  const todayChats = queryOne(db, "SELECT COUNT(*) as count FROM chats WHERE date(created_at) = date('now')");
  const pendingChats = queryOne(db, "SELECT COUNT(*) as count FROM chats WHERE status = 'awaiting_agent'");
  const activeChats = queryOne(db, "SELECT COUNT(*) as count FROM chats WHERE status IN ('active', 'agent_active')");
  const closedChats = queryOne(db, "SELECT COUNT(*) as count FROM chats WHERE status = 'closed'");
  const totalLeads = queryOne(db, 'SELECT COUNT(*) as count FROM leads');
  const newLeads = queryOne(db, "SELECT COUNT(*) as count FROM leads WHERE status = 'new'");
  const totalMessages = queryOne(db, 'SELECT COUNT(*) as count FROM messages');
  
  // Chats per day (last 7 days)
  const dailyChats = queryAll(db, "SELECT date(created_at) as day, COUNT(*) as count FROM chats WHERE created_at >= datetime('now', '-7 days') GROUP BY date(created_at) ORDER BY day ASC");
  
  res.json({
    totalChats: totalChats?.count || 0,
    todayChats: todayChats?.count || 0,
    pendingChats: pendingChats?.count || 0,
    activeChats: activeChats?.count || 0,
    closedChats: closedChats?.count || 0,
    totalLeads: totalLeads?.count || 0,
    newLeads: newLeads?.count || 0,
    totalMessages: totalMessages?.count || 0,
    dailyChats
  });
});

// ── User Profile ──
router.get('/users/:chatId/profile', authMiddleware, async (req, res) => {
  const db = await getDb();
  let profile = queryOne(db, 'SELECT * FROM user_profiles WHERE chat_id = ?', [req.params.chatId]);
  if (!profile) {
    // Fallback to leads if user_profile doesn't exist yet
    const lead = queryOne(db, 'SELECT name, email, phone, notes FROM leads WHERE chat_id = ?', [req.params.chatId]);
    if (lead) {
      profile = { ...lead, chat_id: req.params.chatId };
    } else {
      profile = { chat_id: req.params.chatId, name: '', email: '', phone: '', notes: '' };
    }
  }
  res.json({ profile });
});

// ── Update User Profile (phone / notes) ──
router.put('/users/:chatId/profile', authMiddleware, async (req, res) => {
  const { phone = '', notes = '' } = req.body;
  const db = await getDb();
  db.run(`
    INSERT INTO user_profiles (chat_id, phone, notes, updated_at)
    VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(chat_id) DO UPDATE SET
      phone = excluded.phone,
      notes = excluded.notes,
      updated_at = datetime('now')
  `, [req.params.chatId, phone.trim(), notes.trim()]);
  saveDb();
  res.json({ ok: true });
});

// ── Agents Management ──
router.get('/agents', authMiddleware, async (req, res) => {
  const db = await getDb();
  const agents = queryAll(db, 'SELECT id, name, email, role, active, is_admin, created_at FROM agents ORDER BY name ASC');
  res.json({ agents });
});

router.post('/agents', authMiddleware, async (req, res) => {
  if (!req.agent.is_admin) return res.status(403).json({ error: 'Requires admin privileges' });
  const { name, email, password, role = 'agent', is_admin = 0 } = req.body;
  if (!name || !email || !password) return res.status(400).json({ error: 'Missing fields' });

  const db = await getDb();
  const existing = queryOne(db, 'SELECT id FROM agents WHERE email = ?', [email]);
  if (existing) return res.status(400).json({ error: 'Email already in use' });

  const hash = await bcrypt.hash(password, 10);
  db.run('INSERT INTO agents (name, email, password_hash, role, is_admin, active) VALUES (?, ?, ?, ?, ?, 1)',
    [name, email, hash, role, is_admin]);
  saveDb();
  res.json({ success: true });
});

router.put('/agents/:id', authMiddleware, async (req, res) => {
  if (!req.agent.is_admin) return res.status(403).json({ error: 'Requires admin privileges' });
  const { name, email, role, is_admin, active, password } = req.body;
  const db = await getDb();
  
  const updates = [];
  const params = [];
  if (name) { updates.push('name = ?'); params.push(name); }
  if (email) { updates.push('email = ?'); params.push(email); }
  if (role) { updates.push('role = ?'); params.push(role); }
  if (is_admin !== undefined) { updates.push('is_admin = ?'); params.push(is_admin); }
  if (active !== undefined) { updates.push('active = ?'); params.push(active); }
  if (password) {
    const hash = await bcrypt.hash(password, 10);
    updates.push('password_hash = ?');
    params.push(hash);
  }
  
  if (updates.length > 0) {
    params.push(req.params.id);
    db.run(`UPDATE agents SET ${updates.join(', ')} WHERE id = ?`, params);
    saveDb();
  }
  res.json({ success: true });
});

router.delete('/agents/:id', authMiddleware, async (req, res) => {
  if (!req.agent.is_admin) return res.status(403).json({ error: 'Requires admin privileges' });
  const db = await getDb();
  db.run('DELETE FROM agents WHERE id = ?', [req.params.id]);
  saveDb();
  res.json({ success: true });
});

// ── Webhooks Configuration ──
router.post('/webhooks', authMiddleware, async (req, res) => {
  if (!req.agent.is_admin) return res.status(403).json({ error: 'Requires admin privileges' });
  const { type, url } = req.body;
  if (!type || !url) return res.status(400).json({ error: 'Type and URL required' });
  
  const { registerWebhook } = require('../services/webhooks');
  registerWebhook(type, url);
  res.json({ success: true });
});

module.exports = router;
