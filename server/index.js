require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const path = require('path');
const { getDb, saveDb, closeDb, queryOne } = require('./db');
const { setupSocket } = require('./socket');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
});

app.use(cors());
app.use(express.json());

// Serve static files
app.use(express.static(path.join(__dirname, '..', 'public')));

// API routes
const chatsRouter = require('./routes/chats');
const adminRouter = require('./routes/admin');
const agentsRouter = require('./routes/agents');

app.use('/api/chats', chatsRouter);
app.use('/api/admin', adminRouter);
app.use('/api/admin/agents', agentsRouter);

// WebSocket
setupSocket(io);

// Make io accessible from routes
app.set('io', io);

// Start
const PORT = process.env.PORT || 3000;

async function start() {
  await getDb();
  console.log('Database ready');

  // Auto-seed admin if no agents exist
  const db = await getDb();
  const result = queryOne(db, 'SELECT COUNT(*) as count FROM agents');
  const count = result?.count || 0;
  if (count === 0) {
    console.log('No agents found, running seed...');
    const seed = require('./seed');
    await seed();
  }

  server.listen(PORT, () => {
    console.log(`CLAUDIO server running on http://localhost:${PORT}`);
    console.log(`Chat: http://localhost:${PORT}`);
    console.log(`Admin: http://localhost:${PORT}/admin/login.html`);
  });
}

process.on('SIGINT', () => {
  console.log('Shutting down...');
  closeDb();
  process.exit(0);
});

process.on('SIGTERM', () => {
  closeDb();
  process.exit(0);
});

start().catch(err => {
  console.error('Failed to start:', err);
  process.exit(1);
});
