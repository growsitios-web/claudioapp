let socket = null;
let chatId = localStorage.getItem('claudio_chatId');
let chatToken = localStorage.getItem('claudio_chatToken');
// The first user interaction (option click / message) is queued here until the
// chat is created and joined, then sent. This is what makes chat creation lazy.
let pendingFirst = null;

// ── Reset chat on a "new session" (heuristics) ──
// If the saved chatId is stale (>2h old) or the previous session was marked as
// closed, drop it so the bot starts fresh on the next visit.
(function maybeResetSession() {
  try {
    const lastTouch = parseInt(localStorage.getItem('claudio_chatLastTouch') || '0', 10);
    const closed = localStorage.getItem('claudio_chatClosed') === '1';
    const stale = lastTouch && (Date.now() - lastTouch > 2 * 60 * 60 * 1000); // 2 hours
    if (closed || stale) {
      localStorage.removeItem('claudio_chatId');
      localStorage.removeItem('claudio_chatToken');
      localStorage.removeItem('claudio_chatClosed');
      chatId = null;
      chatToken = null;
    }
  } catch (e) {}
  // Stamp this visit
  try { localStorage.setItem('claudio_chatLastTouch', String(Date.now())); } catch (e) {}
})();

const chatMessages = document.getElementById('chat-messages');
const chatOptions = document.getElementById('chat-options');
const chatForm = document.getElementById('chat-form');
const chatInput = document.getElementById('chat-input');
const chatSubmit = document.getElementById('chat-submit');
const typingIndicator = document.getElementById('typing-indicator');

const WS_URL = `${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/chat`;

function connect() {
  socket = io(WS_URL);

  socket.on('connect', () => {
    if (chatId) {
      // skipGreeting: the welcome is rendered client-side, never re-greet here.
      socket.emit('join:chat', { chatId, token: chatToken, skipGreeting: true });
    }
  });

  socket.on('error', ({ message }) => {
    // Server rejected the join (token expired/invalid or chat not found) — start a new chat
    localStorage.removeItem('claudio_chatId');
    localStorage.removeItem('claudio_chatToken');
    chatId = null;
    chatToken = null;
    initChat();
  });

  socket.on('history', (messages) => {
    // Only re-render when there's real history (returning session). For a
    // brand-new chat the history is empty, and wiping here would erase the
    // client-rendered greeting and the option/message the user just picked.
    if (messages && messages.length) {
      chatMessages.innerHTML = '';
      if (typingIndicator) chatMessages.appendChild(typingIndicator);
      messages.forEach(msg => {
        if (msg.role === 'system') return;
        if (msg.role === 'bot') {
          try {
            const parsed = JSON.parse(msg.content);
            if (parsed.type === 'options') renderOptionButtons(parsed.options);
            else if (parsed.type === 'lead_form') renderLeadForm(parsed);
            else if (parsed.type === 'text_input') requestTextInput(parsed.placeholder);
            else if (parsed.type === 'lead_error') showLeadError(parsed.message);
            else addBotMessage(msg.content);
          } catch {
            addBotMessage(msg.content);
          }
        } else if (msg.role === 'agent') {
          const meta = msg.metadata ? JSON.parse(msg.metadata) : {};
          addAgentMessage(msg.content, meta.agentName);
        } else if (msg.role === 'user') {
          if (!msg.content.startsWith('/')) {
            addUserMessage(msg.content);
          }
        }
      });
      scrollToBottom();
    }

    // We've now joined the room (the server emits history at the end of join),
    // so it's safe to send the queued first interaction without racing the join.
    if (pendingFirst) {
      const pf = pendingFirst;
      pendingFirst = null;
      showTyping();
      socket.emit('message:user', { content: pf.content, action: pf.action || undefined });
    }
  });

  socket.on('message:new', (msg) => {
    if (msg.role === 'system') return;
    // User messages are already rendered locally when the user sends them,
    // so we ignore the server echo to avoid duplicates.
    if (msg.role === 'user') return;
    if (msg.role === 'bot') {
      try {
        const parsed = JSON.parse(msg.content);
        if (parsed.type === 'options') renderOptionButtons(parsed.options);
        else if (parsed.type === 'lead_form') renderLeadForm(parsed);
        else if (parsed.type === 'text_input') requestTextInput(parsed.placeholder);
        else if (parsed.type === 'lead_error') showLeadError(parsed.message);
        else addBotMessage(msg.content);
      } catch {
        addBotMessage(msg.content);
      }
    } else if (msg.role === 'agent') {
      const meta = msg.metadata || {};
      addAgentMessage(msg.content, meta.agentName || 'Agente');
    }
    hideTyping();
    scrollToBottom();
  });

  socket.on('agent:joined', ({ agentName }) => {
    addSystemMessage(`🟢 ${agentName} se ha conectado para atenderte.`);
    // Enable the input so the client can chat with the agent
    chatOptions.innerHTML = '';
    chatInput.disabled = false;
    chatSubmit.disabled = false;
    chatInput.placeholder = `Escribe tu mensaje a ${agentName}...`;
    chatInput.focus();
  });

  socket.on('agent:left', () => {
    addSystemMessage('🔵 El agente ha devuelto el control al asistente.');
    chatInput.placeholder = 'Escribe un mensaje...';
  });

  socket.on('chat:closed', () => {
    addSystemMessage('🔴 Este chat ha sido cerrado.');
    chatInput.disabled = true;
    chatSubmit.disabled = true;
    try { localStorage.setItem('claudio_chatClosed', '1'); } catch (e) {}
  });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function initChat() {
  if (chatId) {
    // Returning session: reconnect and replay history (no chat is created).
    connect();
  } else {
    // Fresh visitor: show the greeting WITHOUT creating a chat. The DB row is
    // only created on the first real interaction (see startChat).
    renderIntro();
  }
}

// Render CLAUDIO's welcome from the server's intro endpoint. No chat is created.
async function renderIntro() {
  let data;
  try {
    const res = await fetch('/api/chats/intro');
    data = await res.json();
  } catch (e) {
    data = {
      messages: [{ text: '¡Hola! Te escribe <b>CLAUDIO</b>, asistente del Experto Telcel.' }],
      options: [
        { label: 'Primera vez', action: 'first_time' },
        { label: 'Ya hay un chat activo', action: 'existing_chat' },
      ],
    };
  }
  for (const m of (data.messages || [])) {
    showTyping();
    await sleep(Math.min(m.delay || 500, 2200));
    hideTyping();
    addBotMessage(m.text);
  }
  renderOptionButtons(data.options || []);
}

// Create the chat (lazily) and join, then the queued first interaction is sent
// once we've joined (see the 'history' handler).
async function startChat(content, action) {
  pendingFirst = { content, action };
  if (!chatId) {
    const res = await fetch('/api/chats', { method: 'POST' });
    const data = await res.json();
    chatId = data.chatId;
    chatToken = data.token;
    localStorage.setItem('claudio_chatId', chatId);
    localStorage.setItem('claudio_chatToken', chatToken);
  }
  if (!socket) {
    connect(); // the 'connect' handler joins (chatId is set now)
  } else if (socket.connected) {
    socket.emit('join:chat', { chatId, token: chatToken, skipGreeting: true });
  }
}

// Single entry point for sending an option/message: starts the chat lazily on
// the first interaction, otherwise sends normally over the live socket.
function sendInteraction(content, action) {
  if (!chatId) {
    startChat(content, action);
  } else if (socket) {
    socket.emit('message:user', { content, action: action || undefined });
  }
}

chatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (!text) return;

  addUserMessage(text);
  chatInput.value = '';
  hideOptions();
  showTyping();

  // Typing a message also creates the chat lazily if it doesn't exist yet.
  sendInteraction(text, null);
});

// ── Image upload (client side) ──
const imageInput = document.getElementById('chat-image-input');
if (imageInput) {
  imageInput.addEventListener('change', async () => {
    const file = imageInput.files && imageInput.files[0];
    imageInput.value = '';
    if (!file || !socket) return;
    if (!/^image\/(png|jpe?g|webp)$/i.test(file.type)) {
      addSystemMessage('Solo se permiten imágenes JPG, PNG o WebP.');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      addSystemMessage('La imagen es muy grande (máx 8 MB).');
      return;
    }
    try {
      const dataUrl = await compressImage(file, 900, 0.72);
      const payload = '[img]' + dataUrl;
      addUserImage(dataUrl);
      hideOptions();
      socket.emit('message:user', { content: payload });
    } catch (err) {
      addSystemMessage('No se pudo procesar la imagen.');
    }
  });
}

function compressImage(file, maxSide, quality) {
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
        const canvas = document.createElement('canvas');
        canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

chatInput.addEventListener('input', () => {
  if (socket) {
    if (chatInput.value.length > 0) {
      socket.emit('typing:start');
    } else {
      socket.emit('typing:stop');
    }
  }
});

// Convert raw content into HTML — detect [img]<dataUrl> markers and render
// them as zoomable image bubbles.
function renderBubbleContent(text) {
  if (typeof text === 'string' && text.startsWith('[img]')) {
    const dataUrl = text.slice(5);
    return `<a class="msg-img-wrap" href="javascript:void(0)" onclick="openImageLightbox('${dataUrl.replace(/'/g, "\\'")}')"><img src="${dataUrl}" alt="imagen" loading="lazy"></a>`;
  }
  return text;
}

function addBotMessage(text) {
  const div = document.createElement('div');
  div.className = 'message bot';
  div.innerHTML = `<div class="message-bubble">${renderBubbleContent(text)}</div>`;
  chatMessages.insertBefore(div, typingIndicator);
  scrollToBottom();
}

function addUserMessage(text) {
  const div = document.createElement('div');
  div.className = 'message user';
  div.innerHTML = `<div class="message-bubble">${renderBubbleContent(text)}</div>`;
  chatMessages.insertBefore(div, typingIndicator);
  scrollToBottom();
}

function addUserImage(dataUrl) {
  addUserMessage('[img]' + dataUrl);
}

function addAgentMessage(text, agentName) {
  const div = document.createElement('div');
  div.className = 'message agent';
  div.innerHTML = `<div class="message-agent-name">${agentName}</div><div class="message-bubble agent">${renderBubbleContent(text)}</div>`;
  chatMessages.insertBefore(div, typingIndicator);
  scrollToBottom();
}

// Image lightbox (click image to zoom)
function openImageLightbox(src) {
  const box = document.createElement('div');
  box.className = 'img-lightbox';
  box.innerHTML = `<img src="${src}" alt="imagen ampliada">`;
  box.onclick = () => box.remove();
  document.body.appendChild(box);
  document.addEventListener('keydown', function esc(e) {
    if (e.key === 'Escape') { box.remove(); document.removeEventListener('keydown', esc); }
  });
}
window.openImageLightbox = openImageLightbox;

function addSystemMessage(text) {
  const div = document.createElement('div');
  div.className = 'message system';
  div.textContent = text;
  chatMessages.insertBefore(div, typingIndicator);
  scrollToBottom();
}

function showTyping() {
  typingIndicator.style.display = 'flex';
  scrollToBottom();
}

function hideTyping() {
  typingIndicator.style.display = 'none';
}

function scrollToBottom() {
  chatMessages.scrollTop = chatMessages.scrollHeight;
}

function hideOptions() {
  chatOptions.innerHTML = '';
  chatInput.disabled = true;
  chatSubmit.disabled = true;
}

function renderOptionButtons(options) {
  chatOptions.innerHTML = '';
  let clicked = false;
  options.forEach(opt => {
    const btn = document.createElement('button');
    btn.className = 'option-btn';
    btn.textContent = opt.label;
    btn.onclick = () => {
      if (clicked) return;
      clicked = true;
      hideOptions();
      addUserMessage(opt.label);
      showTyping();
      sendInteraction(opt.label, opt.action);
    };
    chatOptions.appendChild(btn);
  });
  chatInput.disabled = true;
  chatSubmit.disabled = true;
}

function requestTextInput(placeholder) {
  chatOptions.innerHTML = '';
  chatInput.disabled = false;
  chatSubmit.disabled = false;
  chatInput.placeholder = placeholder || 'Escribe un mensaje...';
  chatInput.focus();
}

function renderLeadForm(data) {
  const formHtml = `
    <div class="rich-card form-card" id="lead-capture-form">
      <input type="text" id="lead-name" placeholder="Tu Nombre completo" value="${data.name || ''}" autocomplete="name">
      <input type="email" id="lead-email" placeholder="tu@correo.com" value="${data.email || ''}" autocomplete="email">
      <button id="lead-submit" class="card-btn">Continuar</button>
      <p id="lead-error" style="color:red; font-size:0.8rem; display:none; margin-top:5px;">Por favor completa tu nombre y un correo válido.</p>
    </div>
  `;
  const div = document.createElement('div');
  div.className = 'message bot';
  div.innerHTML = `<div class="message-bubble">${formHtml}</div>`;
  chatMessages.insertBefore(div, typingIndicator);
  scrollToBottom();

  setTimeout(() => {
    const btn = document.getElementById('lead-submit');
    if (btn) {
      btn.onclick = () => {
        const name = document.getElementById('lead-name').value.trim();
        const email = document.getElementById('lead-email').value.trim();
        if (name.length < 2 || !email.match(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)) {
          document.getElementById('lead-error').style.display = 'block';
          return;
        }
        document.getElementById('lead-name').disabled = true;
        document.getElementById('lead-email').disabled = true;
        btn.style.display = 'none';
        addUserMessage(`Soy ${name}, mi correo es ${email}`);
        showTyping();
        socket.emit('message:user', { content: `Soy ${name}, mi correo es ${email}`, lead: { name, email } });
      };
    }
  }, 100);
}

function showLeadError(msg) {
  const errorP = document.getElementById('lead-error');
  if (errorP) errorP.style.display = 'block';
}

// Start
document.addEventListener('DOMContentLoaded', initChat);
