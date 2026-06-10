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
        showToast('success', 'CSV recargado', `${data.rows} filas actualizadas`);
      } catch {
        showToast('error', 'Error al recargar', 'Revisa el archivo CSV y vuelve a intentar');
      }
      btn.classList.remove('fa-spin');
    };

    // Nav buttons for overlays
    document.getElementById('nav-stats-btn').onclick = () => { toggleOverlay('stats-panel'); loadStats(); };
    document.getElementById('nav-leads-btn').onclick = () => { toggleOverlay('leads-panel'); loadLeads(); };
    document.getElementById('nav-agents-btn').onclick = () => { toggleOverlay('agents-panel'); loadAgents(); };
    document.getElementById('nav-search-btn').onclick = () => toggleOverlay('search-panel');
    document.getElementById('nav-config-btn').onclick = () => openConfigModal();
    document.getElementById('nav-help-btn').onclick = () => {
      document.getElementById('help-modal').style.display = 'flex';
    };

    setupConfigModal();
    connectSocket();
    loadChats('awaiting_agent');
    setupTabs();
    setupSearch();
    setupActions();
    setupPromoSearch();
    setupTagModal();
    setupLeadsFilter();
  }
}

// ── Overlay / Modal helpers ──
function toggleOverlay(id) {
  const panel = document.getElementById(id);
  const isVisible = panel.style.display !== 'none';
  // Close all overlays
  document.querySelectorAll('.overlay-panel').forEach(p => p.style.display = 'none');
  if (!isVisible) panel.style.display = 'flex';
}
function closeOverlay(id) {
  document.getElementById(id).style.display = 'none';
}
function closeModal(id) {
  document.getElementById(id).style.display = 'none';
}

// ── Global UX: close modal on overlay click + Esc key ──
document.addEventListener('click', (e) => {
  if (e.target.classList && e.target.classList.contains('modal-overlay')) {
    e.target.style.display = 'none';
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    document.querySelectorAll('.modal-overlay').forEach(m => {
      if (m.style.display !== 'none') m.style.display = 'none';
    });
    document.querySelectorAll('.overlay-panel').forEach(p => {
      if (p.style.display !== 'none') p.style.display = 'none';
    });
  }
});

// ── Toast notifications ──
function ensureToastContainer() {
  let c = document.getElementById('toast-container');
  if (!c) {
    c = document.createElement('div');
    c.id = 'toast-container';
    c.className = 'toast-container';
    document.body.appendChild(c);
  }
  return c;
}
function showToast(type, title, message, duration = 4000) {
  const container = ensureToastContainer();
  const toast = document.createElement('div');
  toast.className = 'toast ' + (type || 'info');
  const icons = { success: 'check', error: 'xmark', warning: 'triangle-exclamation', info: 'circle-info' };
  toast.innerHTML = `
    <div class="toast-icon"><i class="fa-solid fa-${icons[type] || 'circle-info'}"></i></div>
    <div class="toast-content">
      <div class="toast-title">${title || ''}</div>
      ${message ? `<div class="toast-message">${message}</div>` : ''}
    </div>
    <button class="toast-close" aria-label="Cerrar"><i class="fa-solid fa-xmark"></i></button>
  `;
  const remove = () => {
    toast.classList.add('toast-leaving');
    setTimeout(() => toast.remove(), 200);
  };
  toast.querySelector('.toast-close').onclick = remove;
  container.appendChild(toast);
  if (duration > 0) setTimeout(remove, duration);
  return toast;
}

// ── Socket ──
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
    if (getActiveTab() === 'awaiting_agent') addChatToList(data);
    updateBadges();
  });

  socket.on('chat:needs-attention', (data) => {
    playNotification();
    if (getActiveTab() === 'awaiting_agent') addChatToList(data);
    updateBadges();
  });

  socket.on('chat:message', (data) => {
    if (data.chatId === currentChatId) appendMessage(data);
    updateChatPreview(data.chatId, data.content);
  });

  socket.on('chat:status', (data) => {
    if (data.chatId === currentChatId) updateActiveStatus(data);
    updateBadges();
    loadChats(getActiveTab());
  });

  socket.on('chat:typing', ({ chatId, isTyping }) => {
    if (chatId === currentChatId) {
      document.getElementById('user-typing').style.display = isTyping ? 'flex' : 'none';
    }
  });

  socket.on('chat:user_updated', ({ chatId, user_name, user_email }) => {
    // Update header title if this chat is currently open
    if (chatId === currentChatId && user_name) {
      const nameEl = document.getElementById('active-chat-name');
      if (nameEl) nameEl.textContent = user_name;
      const profileName = document.getElementById('profile-name');
      if (profileName) profileName.textContent = user_name;
      const profileEmail = document.getElementById('profile-email');
      if (profileEmail && user_email) profileEmail.textContent = user_email;
    }
    // Update the chat list entry without reloading
    const item = document.querySelector(`[data-chat-id="${chatId}"] .cli-name`);
    if (item && user_name) item.textContent = user_name;
  });
}

// ── Chat List ──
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
  list.innerHTML = chats.map(chat => {
    const extraTags = computeChatTags(chat);
    return `
    <div class="chat-list-item ${chat.id === currentChatId ? 'active' : ''}" data-chat-id="${chat.id}" onclick="selectChat('${chat.id}')">
      <div class="cli-name">${chat.user_name || 'Visitante'}</div>
      <div class="cli-preview">${chat.lastMessage || 'Sin mensajes'}</div>
      <div class="cli-meta">
        <span class="cli-status status-${chat.status}">${statusLabel(chat.status)}</span>
        ${extraTags}
        <span class="cli-time">${timeAgo(chat.updated_at)}</span>
      </div>
    </div>`;
  }).join('');
}

// Compute extra visual chips for the chat list (new, disconnected, etc.)
function computeChatTags(chat) {
  const tags = [];
  const now = Date.now();
  const created = chat.created_at ? new Date(chat.created_at + 'Z').getTime() : 0;
  const updated = chat.updated_at ? new Date(chat.updated_at + 'Z').getTime() : 0;
  const ageMs = now - created;
  const idleMs = now - updated;

  // "Nuevo" — created in the last 10 minutes and not yet picked up by an agent
  if (created && ageMs < 10 * 60 * 1000 && chat.status !== 'agent_active' && chat.status !== 'closed') {
    tags.push('<span class="cli-tag cli-tag-new">🟢 Nuevo</span>');
  }
  // "Desconectado" — no activity in the last 15 minutes and chat is not closed
  if (updated && idleMs > 15 * 60 * 1000 && chat.status !== 'closed') {
    tags.push('<span class="cli-tag cli-tag-disconnected">⚪ Desconectado</span>');
  }
  return tags.join('');
}

function addChatToList(chat) {
  const list = document.getElementById('chat-list');
  const existing = list.querySelector(`[data-chat-id="${chat.id}"]`);
  if (existing) return;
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

  // Close any overlays
  document.querySelectorAll('.overlay-panel').forEach(p => p.style.display = 'none');
  document.getElementById('chat-placeholder').style.display = 'none';
  document.getElementById('chat-active').style.display = 'flex';

  // Swap the header info: hide "no chat selected", show active chat info
  const noInfo = document.getElementById('no-chat-info');
  const globalInfo = document.getElementById('global-chat-info');
  if (noInfo) noInfo.style.display = 'none';
  if (globalInfo) globalInfo.style.display = 'flex';

  if (socket) socket.emit('admin:watch', { chatId });
  loadChatDetail(chatId);
  loadChatTags(chatId);
}

// Reset header info when nothing is selected (e.g. after closing/returning)
function clearSelectedChat() {
  currentChatId = null;
  const noInfo = document.getElementById('no-chat-info');
  const globalInfo = document.getElementById('global-chat-info');
  if (noInfo) noInfo.style.display = 'block';
  if (globalInfo) globalInfo.style.display = 'none';
  document.getElementById('chat-placeholder').style.display = 'flex';
  document.getElementById('chat-active').style.display = 'none';
  document.querySelectorAll('.chat-list-item').forEach(el => el.classList.remove('active'));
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
    
    // Load User Profile
    const profileRes = await fetch(`${API}/users/${chatId}/profile`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const profileData = await profileRes.json();
    
    document.getElementById('user-profile-panel').style.display = 'block';
    document.getElementById('profile-name').textContent = profileData.profile.name || '-';
    document.getElementById('profile-email').textContent = profileData.profile.email || '-';
    document.getElementById('profile-phone').textContent = profileData.profile.phone || '-';
    document.getElementById('profile-notes').textContent = profileData.profile.notes || '-';
    
    // Auto-update tags if it has lead data
    if (profileData.profile.email && !document.getElementById('chat-tags-inline').textContent.includes('Lead')) {
        addTag('Lead');
    }
  } catch (err) {
    console.error('Error loading chat:', err);
  }
}

// ── Messages ──
function formatBotMessage(content) {
  try {
    const parsed = JSON.parse(content);
    if (parsed.type === 'options') {
      const optText = parsed.options.map(o => `[${o.label}]`).join(' ');
      return `<i>Opciones enviadas:</i><br>${optText}`;
    }
    if (parsed.type === 'lead_form') return `<i>Formulario de contacto enviado</i>`;
    if (parsed.type === 'text_input') return `<i>Entrada de texto solicitada (${parsed.placeholder || ''})</i>`;
    if (parsed.type === 'lead_error') return `<span style="color:#fca5a5;"><i>Error: ${parsed.message}</i></span>`;
    return content;
  } catch {
    return content;
  }
}

// Render bubble content — detect [img]<dataUrl> and render as image bubble
function adminBubbleContent(text) {
  if (typeof text === 'string' && text.startsWith('[img]')) {
    const dataUrl = text.slice(5);
    return `<a class="msg-img-link" href="javascript:void(0)" onclick="adminOpenLightbox(this.dataset.src)" data-src="${dataUrl}"><img src="${dataUrl}" alt="imagen" loading="lazy"></a>`;
  }
  return text;
}

function adminOpenLightbox(src) {
  const box = document.createElement('div');
  box.className = 'img-lightbox';
  box.innerHTML = `<img src="${src}" alt="imagen ampliada">`;
  box.onclick = () => box.remove();
  document.body.appendChild(box);
}
window.adminOpenLightbox = adminOpenLightbox;

function renderMessages(messages) {
  const container = document.getElementById('active-chat-messages');
  container.innerHTML = messages.map(msg => {
    if (msg.role === 'system') return `<div class="msg-system">${msg.content}</div>`;
    if (msg.role === 'user') {
      if (msg.content.startsWith('/')) return '';
      return `<div class="msg-user"><div class="msg-bubble user">${adminBubbleContent(msg.content)}</div></div>`;
    }
    if (msg.role === 'agent') {
      const meta = msg.metadata ? JSON.parse(msg.metadata) : {};
      return `<div class="msg-agent"><div class="msg-agent-name">${meta.agentName || 'Agente'}</div><div class="msg-bubble agent">${adminBubbleContent(msg.content)}</div></div>`;
    }
    if (msg.role === 'bot') return `<div class="msg-bot"><div class="msg-bubble bot">${formatBotMessage(msg.content)}</div></div>`;
    return '';
  }).join('');
  container.scrollTop = container.scrollHeight;
}

function appendMessage(data) {
  const container = document.getElementById('active-chat-messages');
  let html = '';
  if (data.role === 'user') {
    if (data.content.startsWith('/')) return;
    html = `<div class="msg-user"><div class="msg-bubble user">${adminBubbleContent(data.content)}</div></div>`;
  } else if (data.role === 'agent') {
    html = `<div class="msg-agent"><div class="msg-agent-name">${data.agentName || 'Agente'}</div><div class="msg-bubble agent">${adminBubbleContent(data.content)}</div></div>`;
  } else if (data.role === 'bot') {
    html = `<div class="msg-bot"><div class="msg-bubble bot">${formatBotMessage(data.content)}</div></div>`;
  } else {
    html = `<div class="msg-system">${data.content}</div>`;
  }
  container.insertAdjacentHTML('beforeend', html);
  container.scrollTop = container.scrollHeight;
}

// ── Image upload from agent side ──
function adminCompressImage(file, maxSide, quality) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxSide || height > maxSide) {
          if (width > height) { height = Math.round(height * maxSide / width); width = maxSide; }
          else { width = Math.round(width * maxSide / height); height = maxSide; }
        }
        const c = document.createElement('canvas');
        c.width = width; c.height = height;
        c.getContext('2d').drawImage(img, 0, 0, width, height);
        resolve(c.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

document.addEventListener('DOMContentLoaded', () => {
  const imgInput = document.getElementById('agent-image-input');
  if (!imgInput) return;
  imgInput.addEventListener('change', async () => {
    const file = imgInput.files && imgInput.files[0];
    imgInput.value = '';
    if (!file || !currentChatId) return;
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) {
      showToast('error', 'Formato no soportado', 'Solo JPG, PNG o WebP');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      showToast('error', 'Imagen muy grande', 'Máx 8 MB');
      return;
    }
    try {
      const dataUrl = await adminCompressImage(file, 900, 0.72);
      const payload = '[img]' + dataUrl;
      socket.emit('admin:message', { chatId: currentChatId, content: payload });
      showToast('success', 'Imagen enviada', '');
    } catch (e) {
      showToast('error', 'No se pudo enviar', e.message);
    }
  });
});

// ── Status & Actions ──
function updateActiveStatus(chat) {
  const el = document.getElementById('active-chat-status');
  el.textContent = statusLabel(chat.status);
  el.className = `chat-active-status status-${chat.status}`;
}

function updateActionButtons(chat) {
  const isClosed = chat.status === 'closed';
  const isAgentActive = chat.status === 'agent_active';
  const canTake = chat.status === 'awaiting_agent' || chat.status === 'active';

  const takeover = document.getElementById('action-takeover');
  const ret = document.getElementById('action-return');
  const close = document.getElementById('action-close');
  const tag = document.getElementById('action-tag');
  const wa = document.getElementById('action-whatsapp');

  // Show/hide based on state
  takeover.style.display = canTake ? 'inline-flex' : 'none';
  ret.style.display = isAgentActive ? 'inline-flex' : 'none';
  close.style.display = !isClosed ? 'inline-flex' : 'none';

  // Always remove disabled when a chat is selected (we use display to control visibility)
  takeover.disabled = !canTake;
  ret.disabled = !isAgentActive;
  close.disabled = isClosed;
  if (tag) tag.disabled = isClosed;
  if (wa) wa.disabled = isClosed;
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
  document.getElementById('action-takeover').onclick = async () => {
    if (!socket || !currentChatId) return;
    try {
      await fetch(`${API}/chats/${currentChatId}/take`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}` },
      });
      // The socket event 'chat:status' will update the UI globally
    } catch (e) {
      socket.emit('admin:takeover', { chatId: currentChatId });
    }
  };
  document.getElementById('action-close').onclick = () => {
    if (!socket || !currentChatId) return;
    if (confirm('¿Cerrar este chat?')) socket.emit('admin:close', { chatId: currentChatId });
  };
  document.getElementById('action-return').onclick = () => {
    if (!socket || !currentChatId) return;
    socket.emit('admin:return', { chatId: currentChatId });
  };
  document.getElementById('action-tag').onclick = () => {
    if (!currentChatId) return;
    document.getElementById('tag-modal').style.display = 'flex';
    loadChatTags(currentChatId);
  };
  document.getElementById('action-whatsapp').onclick = () => {
    if (!currentChatId || !socket) return;
    const waMsg = `📱 <b>Hablá directo con Efraín por WhatsApp:</b><br><br><a href="https://wa.me/5214436860710" target="_blank" style="display:inline-block;background:#25D366;color:#fff;padding:10px 18px;border-radius:24px;font-weight:600;text-decoration:none;">Abrir WhatsApp con Efraín</a>`;
    socket.emit('admin:message', { chatId: currentChatId, content: waMsg });
    showToast('success', 'WhatsApp enviado', 'El cliente recibió el link directo de Efraín');
  };
  document.getElementById('agent-send').onclick = sendAgentMessage;
  document.getElementById('agent-input').onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAgentMessage(); }
  };
}

function sendAgentMessage() {
  const input = document.getElementById('agent-input');
  const content = input.value.trim();
  if (!content || !socket || !currentChatId) return;
  input.value = '';
  socket.emit('admin:message', { chatId: currentChatId, content });
}

// ── Tabs & Search ──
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

// ── Statistics ──
async function loadStats() {
  try {
    const res = await fetch(`${API}/stats`, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    document.getElementById('stat-total-chats').textContent = data.totalChats;
    document.getElementById('stat-today-chats').textContent = data.todayChats;
    document.getElementById('stat-pending-chats').textContent = data.pendingChats;
    document.getElementById('stat-closed-chats').textContent = data.closedChats;
    document.getElementById('stat-total-leads').textContent = data.totalLeads;
    document.getElementById('stat-new-leads').textContent = data.newLeads;
    renderDailyChart(data.dailyChats || []);
  } catch (err) { console.error('Stats error:', err); }
}

function renderDailyChart(days) {
  const container = document.getElementById('daily-chart');
  if (!days.length) {
    container.innerHTML = '<p style="color:#64748b;font-size:13px;">No hay datos aún</p>';
    return;
  }
  const maxCount = Math.max(...days.map(d => d.count), 1);
  container.innerHTML = days.map(d => {
    const height = Math.max((d.count / maxCount) * 100, 4);
    const label = d.day ? d.day.slice(5) : '';
    return `
      <div class="chart-bar-col">
        <span class="chart-bar-value">${d.count}</span>
        <div class="chart-bar" style="height:${height}px;"></div>
        <span class="chart-bar-label">${label}</span>
      </div>
    `;
  }).join('');
}

// ── Leads ──
async function loadLeads(status) {
  try {
    const url = status ? `${API}/leads?status=${status}` : `${API}/leads`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    renderLeadsTable(data.leads || []);
  } catch (err) { console.error('Leads error:', err); }
}

function renderLeadsTable(leads) {
  const tbody = document.getElementById('leads-tbody');
  if (!leads.length) {
    tbody.innerHTML = '<tr><td colspan="6" style="text-align:center;color:#64748b;padding:40px;">No hay leads aún</td></tr>';
    return;
  }
  tbody.innerHTML = leads.map(lead => `
    <tr>
      <td>${lead.name || '-'}</td>
      <td>${lead.email || '-'}</td>
      <td><span class="lead-status-badge lead-status-${lead.status}">${leadStatusLabel(lead.status)}</span></td>
      <td>${lead.notes || '-'}</td>
      <td>${lead.created_at ? lead.created_at.slice(0, 10) : '-'}</td>
      <td>
        <select class="lead-action-btn" onchange="updateLeadStatus(${lead.id}, this.value)">
          <option value="">Cambiar...</option>
          <option value="new">Nuevo</option>
          <option value="contacted">Contactado</option>
          <option value="qualified">Calificado</option>
          <option value="converted">Convertido</option>
          <option value="lost">Perdido</option>
        </select>
      </td>
    </tr>
  `).join('');
}

async function updateLeadStatus(leadId, newStatus) {
  if (!newStatus) return;
  try {
    await fetch(`${API}/leads/${leadId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status: newStatus }),
    });
    loadLeads(document.getElementById('lead-status-filter').value);
  } catch (err) { console.error('Lead update error:', err); }
}

function setupLeadsFilter() {
  const filter = document.getElementById('lead-status-filter');
  if (filter) filter.onchange = () => loadLeads(filter.value);
}

function leadStatusLabel(s) {
  const labels = { new: 'Nuevo', contacted: 'Contactado', qualified: 'Calificado', converted: 'Convertido', lost: 'Perdido' };
  return labels[s] || s;
}

// ── Promotions Search ──
function setupPromoSearch() {
  const input = document.getElementById('promo-search-input');
  const btn = document.getElementById('promo-search-btn');
  if (!input || !btn) return;

  btn.onclick = () => searchPromos(input.value);
  input.onkeydown = (e) => { if (e.key === 'Enter') searchPromos(input.value); };

  document.querySelectorAll('.brand-tag').forEach(tag => {
    tag.onclick = () => searchPromos('', tag.dataset.brand);
  });
}

// Cache the latest search results so the "send" button can look them up by index
// instead of inlining a serialized JSON in the onclick attribute (which breaks on quotes).
let _lastPromoResults = [];

async function searchPromos(q, brand) {
  const results = document.getElementById('promo-results');
  results.innerHTML = '<p style="color:#64748b;">Buscando...</p>';
  try {
    const params = brand ? `brand=${encodeURIComponent(brand)}` : `q=${encodeURIComponent(q)}`;
    const res = await fetch(`${API}/search-promotions?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    if (!data.results || !data.results.length) {
      _lastPromoResults = [];
      results.innerHTML = '<p style="color:#64748b;">No se encontraron resultados</p>';
      return;
    }
    _lastPromoResults = data.results;
    results.innerHTML = data.results.map((item, idx) => `
      <div class="promo-card">
        <div class="promo-card-header">
          <span class="promo-card-title">${item.modelo}</span>
          <span class="promo-card-date">${item.lanzamiento || ''}</span>
        </div>
        <div class="promo-card-plans">
          ${Object.entries(item.plans).map(([name, p]) => `
            <div class="promo-plan-item">
              <div class="promo-plan-name">${name}</div>
              <div class="promo-plan-price">$${p.pagoInicial.toLocaleString()}</div>
              <div class="promo-plan-finance">$${p.financiamiento.toLocaleString()}/mes x 24</div>
            </div>
          `).join('')}
        </div>
        <button class="promo-send-btn" data-promo-idx="${idx}">
          <i class="fa-solid fa-paper-plane"></i> Enviar al chat
        </button>
      </div>
    `).join('');

    // Wire up send buttons using data attributes (avoids onclick JSON serialization bugs)
    results.querySelectorAll('.promo-send-btn').forEach(btn => {
      btn.onclick = () => {
        const idx = parseInt(btn.dataset.promoIdx, 10);
        const item = _lastPromoResults[idx];
        if (item) sendPromoToChat(item.modelo, item.plans);
      };
    });
  } catch (err) {
    results.innerHTML = '<p style="color:#fca5a5;">Error al buscar</p>';
  }
}

function sendPromoToChat(modelo, plans) {
  if (!socket) {
    showToast('error', 'Sin conexión', 'Esperá un instante y volvé a intentar');
    return;
  }
  if (!currentChatId) {
    showToast('warning', 'Selecciona un chat primero', 'Abrí un chat de la lista y volvé a tocar Enviar');
    return;
  }
  // Build a nicely formatted HTML message (renders well in both client and admin views)
  let html = `📱 <b>${modelo}</b><br>`;
  for (const [name, p] of Object.entries(plans)) {
    html += `• <b>${name}:</b> Pago inicial $${p.pagoInicial.toLocaleString()} · Financiamiento $${p.financiamiento.toLocaleString()}/mes x 24<br>`;
  }
  socket.emit('admin:message', { chatId: currentChatId, content: html });
  showToast('success', 'Promoción enviada', `${modelo} → cliente`);
  // Keep the search panel open so the agent can send more promos easily.
}

// ── Tags ──
function setupTagModal() {
  document.querySelectorAll('.tag-preset').forEach(btn => {
    btn.onclick = () => addTag(btn.dataset.tag);
  });
  document.getElementById('add-custom-tag').onclick = () => {
    const input = document.getElementById('custom-tag-input');
    if (input.value.trim()) { addTag(input.value.trim()); input.value = ''; }
  };
  document.getElementById('custom-tag-input').onkeydown = (e) => {
    if (e.key === 'Enter') { document.getElementById('add-custom-tag').click(); }
  };
}

async function addTag(tag) {
  if (!currentChatId) return;
  try {
    const res = await fetch(`${API}/chats/${currentChatId}/tags`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ tag }),
    });
    const data = await res.json();
    renderTagChips(data.tags);
  } catch (err) { console.error('Tag add error:', err); }
}

async function removeTag(tag) {
  if (!currentChatId) return;
  try {
    const res = await fetch(`${API}/chats/${currentChatId}/tags/${encodeURIComponent(tag)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    renderTagChips(data.tags);
  } catch (err) { console.error('Tag remove error:', err); }
}

async function loadChatTags(chatId) {
  try {
    const res = await fetch(`${API}/chats/${chatId}/tags`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    renderTagChips(data.tags || []);
  } catch (err) { /* silent */ }
}

function renderTagChips(tags) {
  const inline = document.getElementById('chat-tags-inline');
  const modal = document.getElementById('current-tags');
  const html = tags.map(t =>
    `<span class="tag-chip">${t} <span class="tag-remove" onclick="removeTag('${t}')">&times;</span></span>`
  ).join('');
  if (inline) inline.innerHTML = html;
  if (modal) modal.innerHTML = html;
}

// ── Badges ──
async function updateBadges() {
  try {
    const [pendingRes, activeRes] = await Promise.all([
      fetch(`${API}/chats?status=awaiting_agent&limit=100`, { headers: { Authorization: `Bearer ${token}` } }),
      fetch(`${API}/chats?status=active,agent_active&limit=100`, { headers: { Authorization: `Bearer ${token}` } }),
    ]);
    const pending = await pendingRes.json();
    const active = await activeRes.json();
    const pc = pending.chats.length;
    const ac = active.chats.length;
    document.getElementById('pending-badge').textContent = pc || '';
    document.getElementById('tab-pending-count').textContent = pc;
    document.getElementById('tab-active-count').textContent = ac;
  } catch (err) { /* silent */ }
}

function playNotification() {
  const audio = document.getElementById('notification-sound');
  if (audio) audio.play().catch(() => {});
}

// ── Utilities ──
function statusLabel(status) {
  const labels = { active: 'Activo', awaiting_agent: 'Pendiente', agent_active: 'En atención', closed: 'Cerrado' };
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

// ── Agents Management ──
async function loadAgents() {
  try {
    const res = await fetch(`${API}/agents`, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    renderAgentsTable(data.agents || []);
  } catch (err) { console.error('Agents error:', err); }
}

function renderAgentsTable(agents) {
  const tbody = document.getElementById('agents-tbody');
  if (!agents.length) {
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:#64748b;padding:40px;">No hay agentes</td></tr>';
    return;
  }
  tbody.innerHTML = agents.map(a => `
    <tr>
      <td>${a.name}</td>
      <td>${a.email}</td>
      <td>${a.role === 'admin' || a.is_admin ? 'Admin' : 'Agente'}</td>
      <td><span class="lead-status-badge ${a.active ? 'lead-status-converted' : 'lead-status-lost'}">${a.active ? 'Activo' : 'Inactivo'}</span></td>
      <td>
        <button class="action-btn secondary" onclick='editAgent(${JSON.stringify(a)})'><i class="fa-solid fa-pen"></i></button>
        <button class="action-btn danger" onclick="deleteAgent(${a.id})"><i class="fa-solid fa-trash"></i></button>
      </td>
    </tr>
  `).join('');
}

document.getElementById('btn-new-agent').onclick = () => {
  document.getElementById('agent-form-container').style.display = 'block';
  document.getElementById('agent-form-title').textContent = 'Crear Agente';
  document.getElementById('agent-form').reset();
  document.getElementById('agent-id').value = '';
};

document.getElementById('agent-form').onsubmit = async (e) => {
  e.preventDefault();
  const id = document.getElementById('agent-id').value;
  const name = document.getElementById('agent-name').value;
  const email = document.getElementById('agent-email').value;
  const password = document.getElementById('agent-password').value;
  const role = document.getElementById('agent-role').value;
  const active = document.getElementById('agent-active').checked ? 1 : 0;
  const is_admin = role === 'admin' ? 1 : 0;

  const payload = { name, email, role, is_admin, active };
  if (password) payload.password = password;

  try {
    const url = id ? `${API}/agents/${id}` : `${API}/agents`;
    const method = id ? 'PUT' : 'POST';
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload)
    });
    
    if (!res.ok) {
        const d = await res.json();
        showToast('error', 'Error', d.error || 'No se pudo guardar el agente');
        return;
    }

    document.getElementById('agent-form-container').style.display = 'none';
    showToast('success', 'Agente guardado', '');
    loadAgents();
  } catch (err) {
    showToast('error', 'Error de conexión', 'Verifica tu internet');
  }
};

window.editAgent = function(a) {
  document.getElementById('agent-form-container').style.display = 'block';
  document.getElementById('agent-form-title').textContent = 'Editar Agente';
  document.getElementById('agent-id').value = a.id;
  document.getElementById('agent-name').value = a.name;
  document.getElementById('agent-email').value = a.email;
  document.getElementById('agent-password').value = '';
  document.getElementById('agent-role').value = (a.is_admin || a.role === 'admin') ? 'admin' : 'agent';
  document.getElementById('agent-active').checked = a.active === 1;
};

window.deleteAgent = async function(id) {
  if (!confirm('¿Seguro que deseas eliminar a este agente?')) return;
  try {
    await fetch(`${API}/agents/${id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` }
    });
    showToast('success', 'Agente eliminado', '');
    loadAgents();
  } catch (e) {
    showToast('error', 'Error', 'No se pudo eliminar el agente');
  }
};

// Refresh periodically
setInterval(() => {
  if (!currentChatId) loadChats(getActiveTab());
  updateBadges();
}, 15000);

// ── Profile inline edit ──
function editProfile() {
  const phone = document.getElementById('profile-phone');
  const notes = document.getElementById('profile-notes');
  const phoneInput = document.getElementById('profile-phone-input');
  const notesInput = document.getElementById('profile-notes-input');

  phoneInput.value = phone.textContent === '—' ? '' : phone.textContent;
  notesInput.value = notes.textContent === '—' ? '' : notes.textContent;

  phone.style.display = 'none';
  notes.style.display = 'none';
  phoneInput.style.display = 'block';
  notesInput.style.display = 'block';
  document.getElementById('profile-actions').style.display = 'flex';
  document.getElementById('profile-edit-btn').style.display = 'none';
}

function cancelEditProfile() {
  document.getElementById('profile-phone-input').style.display = 'none';
  document.getElementById('profile-notes-input').style.display = 'none';
  document.getElementById('profile-phone').style.display = 'block';
  document.getElementById('profile-notes').style.display = 'block';
  document.getElementById('profile-actions').style.display = 'none';
  document.getElementById('profile-edit-btn').style.display = '';
}

async function saveProfile() {
  if (!currentChatId) return;
  const phone = document.getElementById('profile-phone-input').value.trim();
  const notes = document.getElementById('profile-notes-input').value.trim();

  try {
    const res = await fetch(`/api/admin/users/${currentChatId}/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ phone, notes })
    });
    if (!res.ok) throw new Error('Error al guardar');

    document.getElementById('profile-phone').textContent = phone || '—';
    document.getElementById('profile-notes').textContent = notes || '—';
    cancelEditProfile();
    showToast('success', 'Perfil actualizado', '');
  } catch (e) {
    showToast('error', 'No se pudo guardar', 'Intenta de nuevo');
  }
}

// ── Configuración ──
function setupConfigModal() {
  const fileInput = document.getElementById('csv-file');
  const fileLabel = document.getElementById('csv-file-label');
  const uploadBtn = document.getElementById('upload-csv-btn');
  const resultDiv = document.getElementById('csv-upload-result');

  let selectedFile = null;

  fileInput.addEventListener('change', () => {
    selectedFile = fileInput.files[0] || null;
    if (selectedFile) {
      fileLabel.textContent = selectedFile.name + ' (' + (selectedFile.size / 1024).toFixed(1) + ' KB)';
      uploadBtn.disabled = false;
      resultDiv.className = 'config-result';
      resultDiv.textContent = '';
    } else {
      fileLabel.textContent = 'Elegir archivo CSV…';
      uploadBtn.disabled = true;
    }
  });

  uploadBtn.addEventListener('click', async () => {
    if (!selectedFile) return;
    uploadBtn.disabled = true;
    uploadBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Subiendo…';
    try {
      const content = await selectedFile.text();
      const res = await fetch(`${API}/upload-csv`, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/csv',
          Authorization: `Bearer ${token}`,
        },
        body: content,
      });
      const data = await res.json();
      if (!res.ok) {
        resultDiv.className = 'config-result error';
        resultDiv.textContent = data.error || 'Error subiendo el CSV';
      } else {
        resultDiv.className = 'config-result success';
        resultDiv.textContent = `✓ CSV actualizado: ${data.rows} filas (${(data.bytes/1024).toFixed(1)} KB)`;
        await loadCsvInfo();
        fileInput.value = '';
        selectedFile = null;
        fileLabel.textContent = 'Elegir archivo CSV…';
      }
    } catch (e) {
      resultDiv.className = 'config-result error';
      resultDiv.textContent = 'Error: ' + e.message;
    } finally {
      uploadBtn.innerHTML = '<i class="fa-solid fa-cloud-arrow-up"></i> Subir y recargar CSV';
      uploadBtn.disabled = !selectedFile;
    }
  });
}

async function loadCsvInfo() {
  const infoDiv = document.getElementById('csv-info');
  try {
    const res = await fetch(`${API}/promotions-info`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const info = await res.json();
    const when = info.lastLoaded
      ? new Date(info.lastLoaded).toLocaleString('es-MX')
      : 'sin cargar';
    infoDiv.textContent = `Actual: ${info.rows} filas — Última carga: ${when}`;
  } catch {
    infoDiv.textContent = 'No se pudo obtener información del CSV actual.';
  }
}

function openConfigModal() {
  document.getElementById('config-modal').style.display = 'flex';
  loadCsvInfo();
  setupWorkflowUpload();
  setupCsvDownload();
}

let _csvDownloadWired = false;
function setupCsvDownload() {
  if (_csvDownloadWired) return;
  _csvDownloadWired = true;
  const btn = document.getElementById('download-csv-btn');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    const orig = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Descargando…';
    try {
      const res = await fetch(`${API}/download-csv`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `tabla_de_promociones_${new Date().toISOString().slice(0,10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('success', 'CSV descargado', 'Revisa tu carpeta de Descargas');
    } catch (e) {
      showToast('error', 'No se pudo descargar', e.message);
    } finally {
      btn.disabled = false;
      btn.innerHTML = orig;
    }
  });
}

let _wfUploadWired = false;
function setupWorkflowUpload() {
  if (_wfUploadWired) return;
  _wfUploadWired = true;
  const fileInput = document.getElementById('wf-file');
  const fileLabel = document.getElementById('wf-file-label');
  const uploadBtn = document.getElementById('upload-wf-btn');
  const resultDiv = document.getElementById('wf-upload-result');
  const downloadBtn = document.getElementById('download-wf-btn');
  if (downloadBtn) {
    downloadBtn.addEventListener('click', async () => {
      const orig = downloadBtn.innerHTML;
      downloadBtn.disabled = true;
      downloadBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Descargando…';
      try {
        const res = await fetch(`${API}/workflow`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const json = await res.text();
        const blob = new Blob([json], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `claudio_flow_${new Date().toISOString().slice(0,10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        showToast('success', 'Plantilla descargada', 'Editala y volvela a subir');
      } catch (e) {
        showToast('error', 'No se pudo descargar', e.message);
      } finally {
        downloadBtn.disabled = false;
        downloadBtn.innerHTML = orig;
      }
    });
  }
  if (!fileInput || !uploadBtn) return;

  let selectedFile = null;

  fileInput.addEventListener('change', () => {
    selectedFile = fileInput.files[0] || null;
    if (selectedFile) {
      fileLabel.textContent = selectedFile.name + ' (' + (selectedFile.size / 1024).toFixed(1) + ' KB)';
      uploadBtn.disabled = false;
      resultDiv.className = 'config-result';
      resultDiv.textContent = '';
    } else {
      fileLabel.textContent = 'Elegir nuevo JSON de flujo…';
      uploadBtn.disabled = true;
    }
  });

  uploadBtn.addEventListener('click', async () => {
    if (!selectedFile) return;
    uploadBtn.disabled = true;
    uploadBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Subiendo…';
    try {
      const text = await selectedFile.text();
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (e) {
        resultDiv.className = 'config-result error';
        resultDiv.textContent = 'JSON inválido: ' + e.message;
        return;
      }
      const res = await fetch(`${API}/workflow`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(parsed),
      });
      const data = await res.json();
      if (!res.ok) {
        resultDiv.className = 'config-result error';
        resultDiv.textContent = data.error || 'Error guardando el flujo';
      } else {
        resultDiv.className = 'config-result success';
        resultDiv.textContent = `✓ Flujo guardado: ${data.nodes} nodos. ${data.note || ''}`;
        fileInput.value = '';
        selectedFile = null;
        fileLabel.textContent = 'Elegir nuevo JSON de flujo…';
      }
    } catch (e) {
      resultDiv.className = 'config-result error';
      resultDiv.textContent = 'Error: ' + e.message;
    } finally {
      uploadBtn.innerHTML = '<i class="fa-solid fa-cloud-arrow-up"></i> Subir y guardar flujo';
      uploadBtn.disabled = !selectedFile;
    }
  });
}
