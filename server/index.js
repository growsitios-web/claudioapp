require('dotenv').config();

if (!process.env.JWT_SECRET) {
  console.error('FATAL: falta la variable de entorno JWT_SECRET. Configúrala en el archivo .env antes de iniciar.');
  process.exit(1);
}

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const path = require('path');
const { getDb, saveDb, closeDb, queryOne } = require('./db');
const { setupSocket } = require('./socket');

const app = express();
app.set('trust proxy', 1); // Trust first proxy (Hostinger)
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
  },
  // Allow image payloads (base64) up to ~8 MB; default is 1 MB
  maxHttpBufferSize: 8e6,
});

app.use(cors());
app.use(express.json());

// Serve static files
app.use(express.static(path.join(__dirname, '..', 'public')));
// Serve CSV/assets folder
app.use('/assets', express.static(path.join(__dirname, '..', 'assets')));
app.use(express.static(path.join(__dirname, '..', 'public')));

// API routes
const chatsRouter = require('./routes/chats');
const adminRouter = require('./routes/admin');


app.use('/api/chats', chatsRouter);
app.use('/api/admin', adminRouter);
// app.use('/api/admin/agents', agentsRouter); // removed unused agentsRouter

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
