const jwt = require('jsonwebtoken');
const { getDb, saveDb, queryAll, queryOne } = require('./db');
const BotEngine = require('./chatbot/engine');
const csvLoader = require('./chatbot/csv-loader');

const activeEngines = new Map();
const adminSockets = new Set();

function setupSocket(io) {
  const userNsp = io.of('/chat');
  const adminNsp = io.of('/admin');

  function broadcastMessage(chatId, role, content, meta) {
    const msg = { role, content, createdAt: new Date().toISOString(), ...(meta || {}) };
    userNsp.to(`chat:${chatId}`).emit('message:new', msg);
    adminNsp.emit('chat:message', { chatId, ...msg });
  }

  // ── User namespace ──
  userNsp.on('connection', (socket) => {
    let currentChatId = null;

    socket.on('join:chat', async ({ chatId, token, skipGreeting }) => {
      const db = await getDb();
      const chat = queryOne(db, 'SELECT * FROM chats WHERE id = ?', [chatId]);
      if (!chat) {
        socket.emit('error', { message: 'Chat not found' });
        return;
      }

      // Validate access: valid JWT token OR chat created < 5 min ago
      if (token) {
        try {
          const decoded = jwt.verify(token, process.env.JWT_SECRET);
          if (decoded.chatId !== chatId) {
            socket.emit('error', { message: 'Token inválido para este chat' });
            return;
          }
        } catch (err) {
          socket.emit('error', { message: 'Token inválido o expirado' });
          return;
        }
      } else {
        // No token: allow only if chat was created less than 5 minutes ago
        const createdAt = new Date(chat.created_at + 'Z').getTime();
        const fiveMinutes = 5 * 60 * 1000;
        if (Date.now() - createdAt > fiveMinutes) {
          socket.emit('error', { message: 'Se requiere un token para unirse a este chat' });
          return;
        }
      }

      currentChatId = chatId;
      socket.join(`chat:${chatId}`);

      const messages = queryAll(db, 'SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at ASC', [chatId]);
      socket.emit('history', messages);

      if (!activeEngines.has(chatId)) {
        const engine = new BotEngine(chatId, async (cid, role, content) => {
          const d = await getDb();
          d.run('INSERT INTO messages (chat_id, role, content) VALUES (?, ?, ?)', [cid, role, content]);
          saveDb();
          broadcastMessage(cid, role, content);
        }, db);

        // Inject admin namespace so the engine can push live chat metadata updates (name, email, etc.)
        engine.adminNsp = adminNsp;

        engine.setPromotions(csvLoader.getPromotions());

        // The greeting is normally rendered client-side (so opening the chat and
        // bouncing never persists a row). When skipGreeting is set, the client
        // already showed the welcome and drives the flow via its first action,
        // so we skip the server-side auto-greet to avoid a duplicate greeting.
        if (!skipGreeting && chat.current_step === 1 && !chat.user_name) {
          setTimeout(() => engine.start(), 500);
        }
        activeEngines.set(chatId, engine);
      }
    });

    socket.on('message:user', async (data) => {
      if (!currentChatId) return;
      const db = await getDb();
      const content = data.content || '';

      db.run('INSERT INTO messages (chat_id, role, content) VALUES (?, ?, ?)', [currentChatId, 'user', content]);
      db.run("UPDATE chats SET updated_at = datetime('now') WHERE id = ?", [currentChatId]);
      saveDb();
      broadcastMessage(currentChatId, 'user', content);

      const chat = queryOne(db, 'SELECT * FROM chats WHERE id = ?', [currentChatId]);

      if (chat.status === 'agent_active' || chat.status === 'awaiting_agent') return;

      // Images sent by the client are not passed to the bot — they go straight to the agent dashboard
      if (typeof content === 'string' && content.startsWith('[img]')) return;

      // Handle structured actions from new client
      if (data.action) {
        const engine = activeEngines.get(currentChatId);
        if (engine) engine.handleAction(data.action);
        return;
      }

      if (data.lead) {
        const engine = activeEngines.get(currentChatId);
        if (engine) engine.handleLeadSubmit(data.lead.name, data.lead.email);
        return;
      }

      // Backward compatibility for old slash commands
      if (content.startsWith('/action ')) {
        const action = content.replace('/action ', '');
        const engine = activeEngines.get(currentChatId);
        if (engine) engine.handleAction(action);
        return;
      }

      if (content.startsWith('/lead_submit ')) {
        const payload = content.replace('/lead_submit ', '');
        const parts = payload.split('||');
        const engine = activeEngines.get(currentChatId);
        if (engine) engine.handleLeadSubmit(parts[0], parts[1]);
        return;
      }

      if (chat.current_step === 5 && !chat.user_name) {
        const parts = content.split(',').map(s => s.trim());
        let engine = activeEngines.get(currentChatId);
        if (!engine) {
          engine = new BotEngine(currentChatId, (cid, role, content) => {
            getDb().then(d => { d.run('INSERT INTO messages (chat_id, role, content) VALUES (?, ?, ?)', [cid, role, content]); saveDb(); broadcastMessage(cid, role, content); });
          }, db);
          engine.adminNsp = adminNsp;
          engine.setPromotions(csvLoader.getPromotions());
          activeEngines.set(currentChatId, engine);
        }
        engine.handleLeadSubmit(parts.length >= 2 ? parts[0] : content, parts.length >= 2 ? parts[1] : '');
        return;
      }

      let engine = activeEngines.get(currentChatId);
      if (!engine) {
        engine = new BotEngine(currentChatId, (cid, role, content) => {
          getDb().then(d => { d.run('INSERT INTO messages (chat_id, role, content) VALUES (?, ?, ?)', [cid, role, content]); saveDb(); broadcastMessage(cid, role, content); });
        }, db);
        engine.adminNsp = adminNsp;
        engine.setPromotions(csvLoader.getPromotions());
        activeEngines.set(currentChatId, engine);
      }

      // Let the engine own brand/free-text routing. (It maps "iphone", "apple",
      // etc. to a real search via doSearch — the old `search_${brand}` shortcut
      // here pointed at engine actions that don't exist, e.g. search_iphone,
      // which fell through to handleUnknown() and wrongly escalated to a human.)
      engine.handleFreeText(content);
    });

    socket.on('typing:start', () => {
      if (currentChatId) adminNsp.emit('chat:typing', { chatId: currentChatId, isTyping: true });
    });

    socket.on('typing:stop', () => {
      if (currentChatId) adminNsp.emit('chat:typing', { chatId: currentChatId, isTyping: false });
    });
  });

  // ── Admin namespace ──
  adminNsp.on('connection', (socket) => {
    let authenticated = false;
    let agentData = null;

    socket.on('admin:login', async ({ token }) => {
      try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        authenticated = true;
        agentData = decoded;
        adminSockets.add(socket);
        socket.emit('admin:authenticated', { agent: decoded });
      } catch (err) {
        socket.emit('admin:error', { message: 'Invalid token' });
      }
    });

    socket.on('admin:watch', ({ chatId }) => {
      if (!authenticated) return;
      socket.join(`admin:chat:${chatId}`);
    });

    socket.on('admin:message', async ({ chatId, content }) => {
      if (!authenticated) return;
      const db = await getDb();
      db.run('INSERT INTO messages (chat_id, role, content, metadata) VALUES (?, ?, ?, ?)',
        [chatId, 'agent', content, JSON.stringify({ agentId: agentData.id, agentName: agentData.name })]);
      db.run("UPDATE chats SET updated_at = datetime('now') WHERE id = ?", [chatId]);
      saveDb();

      broadcastMessage(chatId, 'agent', content, { metadata: { agentName: agentData.name } });
    });

    socket.on('admin:takeover', async ({ chatId }) => {
      if (!authenticated) return;
      const db = await getDb();
      db.run("UPDATE chats SET status = ?, agent_id = ?, updated_at = datetime('now') WHERE id = ?", ['agent_active', agentData.id, chatId]);
      db.run('INSERT INTO messages (chat_id, role, content, metadata) VALUES (?, ?, ?, ?)',
        [chatId, 'system', `${agentData.name} se ha conectado para atenderte.`, JSON.stringify({ agentId: agentData.id })]);
      saveDb();

      userNsp.to(`chat:${chatId}`).emit('agent:joined', { agentName: agentData.name });
      adminNsp.emit('chat:status', { chatId, status: 'agent_active', agentId: agentData.id, agentName: agentData.name });
    });

    socket.on('admin:close', async ({ chatId }) => {
      if (!authenticated) return;
      const db = await getDb();
      db.run("UPDATE chats SET status = ?, updated_at = datetime('now') WHERE id = ?", ['closed', chatId]);
      db.run('INSERT INTO messages (chat_id, role, content) VALUES (?, ?, ?)', [chatId, 'system', 'Chat cerrado por el agente.']);
      saveDb();

      userNsp.to(`chat:${chatId}`).emit('chat:closed');
      adminNsp.emit('chat:status', { chatId, status: 'closed' });
    });

    socket.on('admin:return', async ({ chatId }) => {
      if (!authenticated) return;
      const db = await getDb();
      db.run("UPDATE chats SET status = ?, agent_id = NULL, updated_at = datetime('now') WHERE id = ?", ['active', chatId]);
      db.run('INSERT INTO messages (chat_id, role, content) VALUES (?, ?, ?)', [chatId, 'system', 'El agente ha devuelto el control al asistente.']);
      saveDb();

      userNsp.to(`chat:${chatId}`).emit('agent:left');
      adminNsp.emit('chat:status', { chatId, status: 'active' });
    });

    socket.on('disconnect', () => {
      adminSockets.delete(socket);
    });
  });

  // ── Task 3: Periodic timeout for awaiting_agent chats ──
  setInterval(async () => {
    try {
      const db = await getDb();
      const staleChats = queryAll(db, "SELECT * FROM chats WHERE status = 'awaiting_agent'");
      const fiveMinutes = 5 * 60 * 1000;
      const now = Date.now();

      for (const chat of staleChats) {
        const updatedAt = new Date(chat.updated_at + 'Z').getTime();
        if (now - updatedAt > fiveMinutes) {
          const timeoutMsg = 'Nuestro equipo está atendiendo a otros clientes en este momento. Te contactaremos por correo/WhatsApp a la brevedad. ¡Gracias por tu paciencia!';

          db.run('INSERT INTO messages (chat_id, role, content) VALUES (?, ?, ?)', [chat.id, 'bot', timeoutMsg]);
          db.run("UPDATE chats SET status = 'active', updated_at = datetime('now') WHERE id = ?", [chat.id]);
          saveDb();

          broadcastMessage(chat.id, 'bot', timeoutMsg);
          adminNsp.emit('chat:status', { chatId: chat.id, status: 'active' });
        }
      }
    } catch (err) {
      console.error('[timeout-check] Error checking stale awaiting_agent chats:', err);
    }
  }, 60 * 1000);

  return { userNsp, adminNsp };
}

module.exports = { setupSocket };
