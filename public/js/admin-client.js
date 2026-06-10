const API = '/api/admin';
const WS_ADMIN = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/admin`;

let token = sessionStorage.getItem('claudio_admin_token');
let agent = null;
let socket = null;
let currentChatId = null;
let chatList = [];

// ── Login Page ──
const loginForm = document.getElementById('login-form');
if (loginForm) {
  if (token) window.location.href = '/admin/dashboard.html';

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('email').value;
    const password = document.getElementById('password').value;
    const btn = document.getElementById('login-btn');
    const spinner = document.getElementById('login-spinner');
    const error = document.getElementById('login-error');

    btn.disabled = true;
    spinner.style.display = 'inline';
    error.style.display = 'none';

    try {
      const res = await fetch(`${API}/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      if (!res.ok) throw new Error('Invalid credentials');

      const data = await res.json();
      sessionStorage.setItem('claudio_admin_token', data.token);
      sessionStorage.setItem('claudio_admin_agent', JSON.stringify(data.agent));
      window.location.href = '/admin/dashboard.html';
    } catch (err) {
      error.textContent = 'Credenciales inválidas. Verifica tu email y contraseña.';
      error.style.display = 'block';
      btn.disabled = false;
      spinner.style.display = 'none';
    }
  });
}

// ── Dashboard ──
const dashboard = document.getElementById('chat-list');
if (dashboard) {
  token = sessionStorage.getItem('claudio_admin_token');
  const agentData = sessionStorage.getItem('claudio_admin_agent');
  if (!token || !agentData) {
    window.location.href = '/admin/login.html';
  } else {
    agent = JSON.parse(agentData);

    document.getElementById('nav-agent-name').textContent = agent.name;
    document.getElementById('logout-btn').onclick = () => {
      sessionStorage.clear();
      window.location.href = '/admin/login.html';
    };
    document.getElementById('reload-promo-btn').onclick = async () => {
      const btn = document.getElementById('reload-promo-btn');
      btn.classList.add('fa-spin');
      try {
        const res = await fetch(`${API}/reload-promotions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
        });
        const data = await res.json();
        alert(`Promociones recargadas: ${data.rows} filas`);
      } catch {
        alert('Error al recargar promociones');
      }
      btn.classList.remove('fa-spin');
    };

    connectSocket();
    loadChats('awaiting_agent');
    setupTabs();
    setupSearch();
    setupActions();
  }
}

function connectSocket() {
  socket = io(WS_ADMIN);

  socket.on('connect', () => {
    socket.emit('admin:login', { token });
  });

  socket.on('admin:authenticated', ({ agent: a }) => {
    agent = a;
  });

  socket.on('admin:error', ({ message }) => {
    if (message === 'Invalid token') {
      sessionStorage.clear();
      window.location.href = '/admin/login.html';
    }
  });

  socket.on('chat:new', (data) => {
    playNotification();
    if (getActiveTab() === 'awaiting_agent') {
      addChatToList(data);
    }
    updateBadges();
  });

  socket.on('chat:needs-attention', (data) => {
    playNotification();
    if (getActiveTab() === 'awaiting_agent') {
      addChatToList(data);
    }
    updateBadges();
  });

  socket.on('chat:message', (data) => {
    if (data.chatId === currentChatId) {
      appendMessage(data);
    }
    updateChatPreview(data.chatId, data.content);
  });

  socket.on('chat:status', (data) => {
    if (data.chatId === currentChatId) {
      updateActiveStatus(data);
    }
    updateBadges();
    loadChats(getActiveTab());
  });

  socket.on('chat:typing', ({ chatId, isTyping }) => {
    if (chatId === currentChatId) {
      document.getElementById('user-typing').style.display = isTyping ? 'flex' : 'none';
    }
  });
}

async function loadChats(status) {
  try {
    const res = await fetch(`${API}/chats?status=${status}&limit=100`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error('Unauthorized');

    const data = await res.json();
    chatList = data.chats;
    renderChatList(chatList);
    updateBadges();
  } catch (err) {
    if (err.message === 'Unauthorized') {
      sessionStorage.clear();
      window.location.href = '/admin/login.html';
    }
  }
}

function renderChatList(chats) {
  const list = document.getElementById('chat-list');
  if (!chats.length) {
    list.innerHTML = '<div class="chat-list-empty">No hay chats</div>';
    return;
  }
  list.innerHTML = chats.map(chat => `
    <div class="chat-list-item ${chat.id === currentChatId ? 'active' : ''}" data-chat-id="${chat.id}" onclick="selectChat('${chat.id}')">
      <div class="cli-name">${chat.user_name || 'Visitante'}</div>
      <div class="cli-preview">${chat.lastMessage || 'Sin mensajes'}</div>
      <div class="cli-meta">
        <span class="cli-status status-${chat.status}">${statusLabel(chat.status)}</span>
        <span class="cli-time">${timeAgo(chat.updated_at)}</span>
      </div>
    </div>
  `).join('');
}

function addChatToList(chat) {
  const list = document.getElementById('chat-list');
  const existing = list.querySelector(`[data-chat-id="${chat.id}"]`);
  if (existing) {
    existing.outerHTML = `
      <div class="chat-list-item ${chat.id === currentChatId ? 'active' : ''}" data-chat-id="${chat.id}" onclick="selectChat('${chat.id}')">
        <div class="cli-name">${chat.userName || 'Visitante'}</div>
        <div class="cli-preview">${chat.preview || ''}</div>
        <div class="cli-meta">
          <span class="cli-status status-awaiting_agent">Pendiente</span>
          <span class="cli-time">Ahora</span>
        </div>
      </div>
    `;
    return;
  }

  const div = document.createElement('div');
  div.className = 'chat-list-item';
  div.dataset.chatId = chat.id;
  div.onclick = () => selectChat(chat.id);
  div.innerHTML = `
    <div class="cli-name">${chat.userName || 'Visitante'}</div>
    <div class="cli-preview">${chat.preview || ''}</div>
    <div class="cli-meta">
      <span class="cli-status status-awaiting_agent">Pendiente</span>
      <span class="cli-time">Ahora</span>
    </div>
  `;
  list.prepend(div);
}

function updateChatPreview(chatId, content) {
  const item = document.querySelector(`[data-chat-id="${chatId}"]`);
  if (item) {
    const preview = item.querySelector('.cli-preview');
    if (preview) preview.textContent = content.substring(0, 60);
  }
}

function selectChat(chatId) {
  currentChatId = chatId;
  document.querySelectorAll('.chat-list-item').forEach(el => el.classList.remove('active'));
  const item = document.querySelector(`[data-chat-id="${chatId}"]`);
  if (item) item.classList.add('active');

  document.getElementById('chat-placeholder').style.display = 'none';
  document.getElementById('chat-active').style.display = 'flex';

  if (socket) {
    socket.emit('admin:watch', { chatId });
  }

  loadChatDetail(chatId);
}

async function loadChatDetail(chatId) {
  try {
    const res = await fetch(`${API}/chats/${chatId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();

    document.getElementById('active-chat-name').textContent = data.chat.user_name || 'Visitante';
    updateActiveStatus(data.chat);
    renderMessages(data.messages);
    updateActionButtons(data.chat);
    enableAgentInput(data.chat);
  } catch (err) {
    console.error('Error loading chat:', err);
  }
}

function formatBotMessage(content) {
  try {
    const parsed = JSON.parse(content);
    if (parsed.type === 'options') {
      const optText = parsed.options.map(o => `[${o.label}]`).join(' ');
      return `<i>Opciones enviadas:</i><br>${optText}`;
    }
    if (parsed.type === 'lead_form') {
      return `<i>Formulario de contacto enviado</i>`;
    }
    if (parsed.type === 'text_input') {
      return `<i>Entrada de texto solicitada (${parsed.placeholder || ''})</i>`;
    }
    if (parsed.type === 'lead_error') {
      return `<span style="color:red;"><i>Error: ${parsed.message}</i></span>`;
    }
    return content;
  } catch {
    return content;
  }
}

function renderMessages(messages) {
  const container = document.getElementById('active-chat-messages');
  container.innerHTML = messages.map(msg => {
    if (msg.role === 'system') {
      return `<div class="msg-system">${msg.content}</div>`;
    }
    if (msg.role === 'user') {
      if (msg.content.startsWith('/')) return '';
      return `<div class="msg-user"><div class="msg-bubble user">${msg.content}</div></div>`;
    }
    if (msg.role === 'agent') {
      const meta = msg.metadata ? JSON.parse(msg.metadata) : {};
      return `<div class="msg-agent"><div class="msg-agent-name">${meta.agentName || 'Agente'}</div><div class="msg-bubble agent">${msg.content}</div></div>`;
    }
    if (msg.role === 'bot') {
      return `<div class="msg-bot"><div class="msg-bubble bot">${formatBotMessage(msg.content)}</div></div>`;
    }
    return '';
  }).join('');
  container.scrollTop = container.scrollHeight;
}

function appendMessage(data) {
  const container = document.getElementById('active-chat-messages');
  let html = '';
  if (data.role === 'user') {
    if (data.content.startsWith('/')) return;
    html = `<div class="msg-user"><div class="msg-bubble user">${data.content}</div></div>`;
  } else if (data.role === 'agent') {
    html = `<div class="msg-agent"><div class="msg-agent-name">${data.agentName || 'Agente'}</div><div class="msg-bubble agent">${data.content}</div></div>`;
  } else if (data.role === 'bot') {
    html = `<div class="msg-bot"><div class="msg-bubble bot">${formatBotMessage(data.content)}</div></div>`;
  } else {
    html = `<div class="msg-system">${data.content}</div>`;
  }
  container.insertAdjacentHTML('beforeend', html);
  container.scrollTop = container.scrollHeight;
}

function updateActiveStatus(chat) {
  const el = document.getElementById('active-chat-status');
  el.textContent = statusLabel(chat.status);
  el.className = `chat-active-status status-${chat.status}`;
}

function updateActionButtons(chat) {
  const takeover = document.getElementById('action-takeover');
  const ret = document.getElementById('action-return');
  const close = document.getElementById('action-close');

  takeover.style.display = chat.status === 'awaiting_agent' ? 'inline-flex' : 'none';
  ret.style.display = chat.status === 'agent_active' ? 'inline-flex' : 'none';
  close.style.display = chat.status !== 'closed' ? 'inline-flex' : 'none';
}

function enableAgentInput(chat) {
  const input = document.getElementById('agent-input');
  const send = document.getElementById('agent-send');
  const enabled = chat.status === 'agent_active';
  input.disabled = !enabled;
  send.disabled = !enabled;
  if (enabled) input.focus();
}

function setupActions() {
  document.getElementById('action-takeover').onclick = () => {
    if (!socket || !currentChatId) return;
    socket.emit('admin:takeover', { chatId: currentChatId });
  };

  document.getElementById('action-close').onclick = () => {
    if (!socket || !currentChatId) return;
    if (confirm('¿Cerrar este chat?')) {
      socket.emit('admin:close', { chatId: currentChatId });
    }
  };

  document.getElementById('action-return').onclick = () => {
    if (!socket || !currentChatId) return;
    socket.emit('admin:return', { chatId: currentChatId });
  };

  document.getElementById('agent-send').onclick = sendAgentMessage;
  document.getElementById('agent-input').onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendAgentMessage();
    }
  };
}

function sendAgentMessage() {
  const input = document.getElementById('agent-input');
  const content = input.value.trim();
  if (!content || !socket || !currentChatId) return;

  input.value = '';
  socket.emit('admin:message', { chatId: currentChatId, content });
}

function getActiveTab() {
  const active = document.querySelector('.tab-btn.active');
  return active ? active.dataset.status : 'awaiting_agent';
}

function setupTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      loadChats(btn.dataset.status);
    };
  });
}

function setupSearch() {
  const search = document.getElementById('chat-search');
  if (!search) return;
  search.oninput = () => {
    const q = search.value.toLowerCase();
    const filtered = chatList.filter(c =>
      (c.user_name || '').toLowerCase().includes(q) ||
      (c.lastMessage || '').toLowerCase().includes(q)
    );
    renderChatList(filtered);
  };
}

async function updateBadges() {
  try {
    const [pendingRes, activeRes] = await Promise.all([
      fetch(`${API}/chats?status=awaiting_agent&limit=1`, { headers: { Authorization: `Bearer ${token}` } }),
      fetch(`${API}/chats?status=active,agent_active&limit=1`, { headers: { Authorization: `Bearer ${token}` } }),
    ]);
    const pending = await pendingRes.json();
    const active = await activeRes.json();

    const pendingCount = pending.chats.length === 100 ? '99+' : pending.chats.length;
    const activeCount = active.chats.length === 100 ? '99+' : active.chats.length;

    document.getElementById('pending-badge').textContent = pendingCount === 0 ? '' : pendingCount;
    document.getElementById('tab-pending-count').textContent = pendingCount;
    document.getElementById('tab-active-count').textContent = activeCount;
  } catch (err) {
    // silent
  }
}

function playNotification() {
  const audio = document.getElementById('notification-sound');
  if (audio) audio.play().catch(() => {});
}

// ── Utilities ──
function statusLabel(status) {
  const labels = {
    active: 'Activo',
    awaiting_agent: 'Pendiente',
    agent_active: 'En atención',
    closed: 'Cerrado',
  };
  return labels[status] || status;
}

function timeAgo(dateStr) {
  if (!dateStr) return '';
  const now = new Date();
  const date = new Date(dateStr + 'Z');
  const diff = Math.floor((now - date) / 1000);
  if (diff < 60) return 'ahora';
  if (diff < 3600) return `${Math.floor(diff / 60)}m`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
  return `${Math.floor(diff / 86400)}d`;
}

// Refresh chats periodically
setInterval(() => {
  if (!currentChatId) {
    loadChats(getActiveTab());
  }
  updateBadges();
}, 15000);
