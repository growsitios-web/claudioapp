# Plan: Backend CLAUDIO — Chatbot con Handoff a Humano

## Stack
- **Backend:** Node.js + Express + Socket.io
- **Base de datos:** SQLite (`better-sqlite3`)
- **Dashboard admin:** Página HTML separada (`/admin`)
- **Comunicación:** WebSockets en tiempo real
- **Auth:** JWT (email + contraseña)
- **Deploy:** Hostinger Node.js (fallback: Cloudflare Workers + D1)

---

## Estructura del proyecto

```
claudioapp/
├── server/
│   ├── index.js              # Express entry + static serving
│   ├── db.js                 # SQLite init + migrations
│   ├── socket.js             # Socket.io handlers
│   ├── middleware/
│   │   └── auth.js           # JWT auth middleware
│   ├── routes/
│   │   ├── chats.js          # /api/chats/*
│   │   ├── admin.js          # /api/admin/* (login, chats)
│   │   └── agents.js         # /api/admin/agents (CRUD)
│   └── chatbot/
│       ├── engine.js         # State machine (steps 1-10)
│       └── search.js         # CSV search + pricing
├── public/
│   ├── index.html            # Chat frontend (WebSocket)
│   ├── admin/
│   │   ├── login.html        # Admin login
│   │   └── dashboard.html    # Admin dashboard
│   ├── css/
│   │   ├── styles.css        # Chat styles (existing)
│   │   └── admin.css         # Admin styles
│   └── js/
│       ├── chat-client.js    # WebSocket client (users)
│       └── admin-client.js   # Admin panel logic
├── data/
│   └── (SQLite DB will be here)
├── Tabla_de_promociones.csv
├── package.json
├── .env
├── ecosystem.config.js       # PM2 for Hostinger
└── PLAN.md
```

---

## Database Schema (SQLite)

```sql
CREATE TABLE agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  is_admin INTEGER DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE chats (
  id TEXT PRIMARY KEY,
  user_name TEXT DEFAULT '',
  user_email TEXT DEFAULT '',
  client_type TEXT DEFAULT '',
  status TEXT DEFAULT 'active'
    CHECK(status IN ('active','awaiting_agent','agent_active','closed')),
  current_step INTEGER DEFAULT 1,
  agent_id INTEGER REFERENCES agents(id),
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id TEXT NOT NULL REFERENCES chats(id),
  role TEXT NOT NULL CHECK(role IN ('bot','user','agent','system')),
  content TEXT NOT NULL,
  metadata TEXT DEFAULT '{}',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL REFERENCES agents(id),
  token TEXT UNIQUE NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

---

## API Endpoints

### Públicos (sin auth)
| Método | Ruta | Descripción |
|--------|------|-------------|
| POST | `/api/chats` | Crear chat nuevo → `{ chatId }` |
| GET | `/api/chats/:id` | Obtener chat + historial de mensajes |
| GET | `/api/chats/:id/messages` | Polling de mensajes (fallback) |
| GET | `/api/ws-token` | Obtener token WebSocket para el chat |

### Admin (requiere JWT)
| Método | Ruta | Descripción |
|--------|------|-------------|
| POST | `/api/admin/login` | Login → `{ token, agent }` |
| GET | `/api/admin/chats` | Listar chats (query: status, page, limit) |
| GET | `/api/admin/chats/:id` | Chat detalle + mensajes |
| POST | `/api/admin/chats/:id/takeover` | Agente toma el chat |
| POST | `/api/admin/chats/:id/message` | Enviar mensaje como agente |
| POST | `/api/admin/chats/:id/close` | Cerrar chat |
| POST | `/api/admin/chats/:id/return` | Devolver control al bot |
| GET | `/api/admin/agents` | Listar agentes |
| POST | `/api/admin/agents` | Crear agente |
| PUT | `/api/admin/agents/:id` | Editar agente |
| DELETE | `/api/admin/agents/:id` | Desactivar agente |

---

## WebSocket Events (Socket.io)

### Usuario ↔ Servidor
| Evento | Dirección | Datos | Descripción |
|--------|-----------|-------|-------------|
| `join:chat` | → server | `{ chatId }` | Unirse a sala |
| `message:user` | → server | `{ content }` | Enviar mensaje |
| `typing:start` | → server | — | Usuario escribe |
| `typing:stop` | → server | — | Usuario dejó de escribir |
| `message:new` | → user | `{ id, role, content, createdAt }` | Nuevo mensaje |
| `agent:joined` | → user | `{ agentName }` | Agente tomó el chat |
| `agent:left` | → user | — | Agente devolvió control |
| `chat:closed` | → user | — | Chat cerrado |
| `history` | → user | `[messages]` | Historial al reconectar |

### Admin ↔ Servidor
| Evento | Dirección | Datos | Descripción |
|--------|-----------|-------|-------------|
| `admin:join` | → server | `{ token }` | Admin conecta |
| `admin:watch` | → server | `{ chatId }` | Admin abre chat |
| `admin:message` | → server | `{ chatId, content }` | Admin responde |
| `admin:takeover` | → server | `{ chatId }` | Admin toma control |
| `admin:close` | → server | `{ chatId }` | Admin cierra |
| `admin:return` | → server | `{ chatId }` | Devuelve al bot |
| `chat:new` | → admin | `{ id, userName, preview, createdAt }` | Nuevo chat |
| `chat:needs-attention` | → admin | `{ id, userName, preview }` | Bot no entendió |
| `chat:message` | → admin | `{ chatId, role, content, createdAt }` | Mensaje en vivo |
| `chat:status` | → admin | `{ chatId, status, agentId }` | Cambio de estado |
| `chat:typing` | → admin | `{ chatId }` | Usuario escribiendo |

---

## Flujo de Handoff

```
Usuario escribe mensaje
       │
       ▼
Servidor → Bot engine procesa
       │
       ├── Bot entiende → responde normalmente
       │
       └── Bot NO entiende (o usuario pide ayuda "hablar con alguien")
            │
            ▼
            Bot: "No entendí bien. Te comunico con Efraín."
            chat.status = 'awaiting_agent'
            Server emite 'chat:needs-attention' a admin
            │
            ▼
            Admin ve alerta → abre chat → "Tomar conversación"
            │
            ▼
            chat.status = 'agent_active'
            chat.agent_id = admin.id
            Usuario ve: "🟢 Efraín se ha conectado, te atenderá."
            │
            ▼
            Admin escribe → mensajes llegan al usuario en vivo
            │
            ├── "Finalizar atención" → chat.status = 'closed'
            └── "Devolver al bot" → chat.status = 'active', bot retoma
```

---

## Implementación por Fases

### Fase 1 — Setup del proyecto
- `npm init`, instalar dependencias (`express`, `socket.io`, `better-sqlite3`, `jsonwebtoken`, `bcryptjs`, `cors`, `dotenv`, `uuid`, `papaparse`)
- Configurar `.env` (PORT, JWT_SECRET, ADMIN_EMAIL, ADMIN_PASSWORD)
- Crear `server/db.js` con inicialización de SQLite + migraciones automáticas
- Crear `server/index.js` con Express básico + Socket.io + static serving
- Verificar que el servidor arranque

### Fase 2 — Modelos y API
- Implementar rutas de chats (`/api/chats`)
- Implementar auth admin (`/api/admin/login`)
- Implementar rutas admin de gestión de chats (listar, takeover, message, close, return)
- Implementar CRUD de agentes
- Seed de agentes iniciales (Efraín, Juan)

### Fase 3 — WebSockets
- Configurar Socket.io con namespaces (usuario + admin)
- Manejar eventos de usuario (`join:chat`, `message:user`, typing)
- Manejar eventos de admin (`admin:join`, `admin:watch`, `admin:message`, takeover, etc.)
- Broadcast de mensajes en tiempo real

### Fase 4 — Bot Engine (server-side)
- Migrar la lógica de `app.js` a `server/chatbot/engine.js`
- Cargar CSV con PapaParse en el servidor
- State machine: steps 1-10, renderizado de opciones, validación de email
- Detectar "no entendí" → cambiar status a `awaiting_agent`

### Fase 5 — Frontend Chat (chat-client.js)
- Rewrite completo: thin client vía WebSocket
- Conectar, unirse a sala, enviar/recibir mensajes
- Renderizar mensajes (bot, user, agent, system)
- Indicador de typing
- Indicador visual cuando agente está presente
- Reconexión con localStorage
- Ya NO tiene state machine ni CSV loading

### Fase 6 — Admin Dashboard
- Login page (`public/admin/login.html`)
- Dashboard (`public/admin/dashboard.html`) con:
  - 3 columnas: Pendientes / Activos / Cerrados
  - Vista de conversación en tiempo real
  - Input para responder como agente
  - Botones: Tomar / Devolver / Cerrar
  - Badge de notificaciones
  - Indicador de typing del usuario
- Estilos responsivos

### Fase 7 — Polish y Deploy
- Sound notifications para admin
- Manejo de reconexión (ambos lados)
- PM2 config (`ecosystem.config.js`)
- Script de seed para crear agentes iniciales
- Documentación de deploy en Hostinger

---

## Dependencias npm

```json
{
  "express": "^4.18",
  "socket.io": "^4.7",
  "better-sqlite3": "^11",
  "jsonwebtoken": "^9",
  "bcryptjs": "^2.4",
  "cors": "^2.8",
  "dotenv": "^16",
  "uuid": "^9",
  "papaparse": "^5.4"
}
```

## Variables de entorno (.env)

```
PORT=3000
JWT_SECRET=claudio_secret_key
JWT_EXPIRES_IN=24h
ADMIN_EMAIL=efrain@expertotelcel.com
ADMIN_PASSWORD=changeme123
NODE_ENV=development
```

---

## Deploy en Hostinger

1. Subir archivos (excluyendo `node_modules/`, `.git/`)
2. En hPanel → Node.js → seleccionar versión 18+
3. Entry point: `server/index.js`
4. Variables de entorno desde hPanel
5. PM2 se encarga de mantener vivo el proceso
6. SQLite DB en `/data/` — persistente entre reinicios
7. Servir estáticos desde Express (`/public`)
