const { Router } = require('express');
const { v4: uuidv4 } = require('uuid');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const fs = require('fs');
const path = require('path');
const { getDb, saveDb, queryAll, queryOne } = require('../db');

const router = Router();

const createChatLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: { error: 'Demasiadas solicitudes. Por favor, intenta de nuevo más tarde.' },
});

// Verify that the request carries a valid chat JWT for THIS chat id.
// The token is minted by POST /api/chats and stored client-side; it can arrive
// as `?token=` or as an `Authorization: Bearer <token>` header. Without it the
// conversation is not readable just from a (guessable-by-leak) chat id.
function verifyChatAccess(req, chatId) {
  const headerToken = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const token = req.query.token || headerToken;
  if (!token) return false;
  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    return decoded.chatId === chatId;
  } catch (err) {
    return false;
  }
}

// ── Intro (greeting WITHOUT creating a chat) ──
// The client renders this to show CLAUDIO's welcome before any DB row exists,
// so visitors who open the chat and bounce never create an (empty/spam) chat.
// The real chat is only created on the first user interaction.
router.get('/intro', (req, res) => {
  try {
    const wfPath = path.join(__dirname, '..', 'workflows', 'default.json');
    const wf = JSON.parse(fs.readFileSync(wfPath, 'utf8'));
    const messages = [
      ...((wf.start && wf.start.messages) || []),
      ...((wf.welcome && wf.welcome.messages) || []),
    ];
    const options = (wf.welcome && wf.welcome.options) || [];
    res.json({ messages, options });
  } catch (err) {
    // Fallback so the widget still works if the workflow file can't be read.
    res.json({
      messages: [{ text: '¡Hola! Te escribe <b>CLAUDIO</b>, asistente del Experto Telcel. ¿En qué te puedo ayudar?' }],
      options: [
        { label: 'Primera vez', action: 'first_time' },
        { label: 'Ya hay un chat activo', action: 'existing_chat' },
      ],
    });
  }
});

router.post('/', createChatLimiter, async (req, res) => {
  const db = await getDb();
  const id = uuidv4();
  db.run('INSERT INTO chats (id, status, current_step) VALUES (?, ?, ?)', [id, 'active', 1]);
  saveDb();

  try {
    const io = req.app.get('io');
    if (io) {
      io.of('/admin').emit('chat:new', { id, userName: '', preview: 'Chat iniciado', createdAt: new Date().toISOString() });
    }
  } catch (e) { /* silent */ }

  const chatToken = jwt.sign({ chatId: id }, process.env.JWT_SECRET, { expiresIn: '24h' });
  res.json({ chatId: id, token: chatToken });
});

router.get('/:id', async (req, res) => {
  if (!verifyChatAccess(req, req.params.id)) {
    return res.status(401).json({ error: 'Token requerido para acceder a este chat' });
  }
  const db = await getDb();
  const chat = queryOne(db, 'SELECT * FROM chats WHERE id = ?', [req.params.id]);
  if (!chat) return res.status(404).json({ error: 'Chat not found' });

  const messages = queryAll(db, 'SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at ASC', [req.params.id]);
  res.json({ chat, messages });
});

router.get('/:id/messages', async (req, res) => {
  if (!verifyChatAccess(req, req.params.id)) {
    return res.status(401).json({ error: 'Token requerido para acceder a este chat' });
  }
  const db = await getDb();
  const { since } = req.query;
  let sql = 'SELECT * FROM messages WHERE chat_id = ?';
  const params = [req.params.id];
  if (since) { sql += ' AND id > ?'; params.push(parseInt(since)); }
  sql += ' ORDER BY created_at ASC';
  const messages = queryAll(db, sql, params);
  res.json({ messages });
});

module.exports = router;
