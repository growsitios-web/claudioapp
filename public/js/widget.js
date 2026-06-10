(function() {
  // ═══════════════════════════════════════════════════════════════════════
  // CLAUDIO Chat Widget — embeddable script
  // Drop-in: <script src="https://chat.expertotelcel.com/js/widget.js" defer></script>
  // ═══════════════════════════════════════════════════════════════════════

  // Avoid double-injection if the script is loaded twice
  if (window.__claudioWidgetInit) return;
  window.__claudioWidgetInit = true;

  // ── Determine host URL automatically (fallback to expertotelcel chat) ──
  const scriptSrc = document.currentScript
    ? document.currentScript.src
    : 'https://chat.expertotelcel.com/js/widget.js';
  const hostUrl = new URL(scriptSrc).origin;

  // ── Styles ──
  const styles = `
    #claudio-widget-container {
      position: fixed;
      bottom: 30px;
      right: 20px;
      z-index: 999999;
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    }

    /* ── Floating round button ── */
    #claudio-widget-button {
      width: 64px;
      height: 64px;
      border-radius: 50%;
      background: linear-gradient(135deg, #020024 0%, #090979 35%, #00d4ff 100%);
      box-shadow: 0 6px 24px rgba(0, 30, 80, 0.45);
      cursor: pointer;
      display: flex;
      justify-content: center;
      align-items: center;
      transition: transform 0.22s ease, box-shadow 0.22s ease;
      position: relative;
      overflow: hidden;
    }
    #claudio-widget-button:hover {
      transform: scale(1.06);
      box-shadow: 0 10px 32px rgba(0, 30, 80, 0.55);
    }
    #claudio-widget-button:active { transform: scale(0.98); }
    #claudio-widget-button img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      object-position: center 15%;
      border-radius: 50%;
    }
    /* Soft glow ring around the button when closed */
    #claudio-widget-button::after {
      content: '';
      position: absolute;
      inset: -6px;
      border-radius: 50%;
      background: radial-gradient(circle, rgba(0, 212, 255, 0.35) 0%, transparent 70%);
      z-index: -1;
      animation: claudioPulse 2.4s ease-in-out infinite;
      pointer-events: none;
    }
    @keyframes claudioPulse {
      0%, 100% { transform: scale(0.92); opacity: 0.5; }
      50%      { transform: scale(1.12); opacity: 0.85; }
    }

    /* Small green dot showing "online" */
    #claudio-online-dot {
      position: absolute;
      bottom: 4px;
      right: 4px;
      width: 14px;
      height: 14px;
      background: #22c55e;
      border: 2px solid #fff;
      border-radius: 50%;
      box-shadow: 0 2px 6px rgba(34, 197, 94, 0.6);
      z-index: 2;
    }

    /* ── Teaser bubble (left of the button) ── */
    #claudio-teaser {
      position: absolute;
      right: 78px;
      bottom: 10px;
      background: #fff;
      color: #1e293b;
      padding: 12px 16px;
      border-radius: 18px 18px 4px 18px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
      font-size: 14px;
      font-weight: 500;
      line-height: 1.4;
      width: 240px;
      cursor: pointer;
      opacity: 0;
      transform: translateX(8px) scale(0.94);
      pointer-events: none;
      transition: opacity 0.28s ease, transform 0.28s ease;
    }
    #claudio-teaser.visible {
      opacity: 1;
      transform: translateX(0) scale(1);
      pointer-events: auto;
    }
    #claudio-teaser:hover {
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22);
    }
    #claudio-teaser-text {
      white-space: normal;
      word-break: normal;
    }
    #claudio-teaser-text b { color: #020024; }
    #claudio-teaser-close {
      position: absolute;
      top: -8px;
      right: -8px;
      width: 22px;
      height: 22px;
      border-radius: 50%;
      background: #fff;
      color: #64748b;
      border: 1px solid #e2e8f0;
      font-size: 11px;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      transition: background 0.15s, color 0.15s;
      box-shadow: 0 2px 6px rgba(0,0,0,0.12);
    }
    #claudio-teaser-close:hover { background: #ef4444; color: #fff; }

    /* ── Chat iframe container ── */
    #claudio-widget-iframe-container {
      display: none;
      position: absolute;
      bottom: 80px;
      right: 0;
      width: 380px;
      height: 560px;
      max-height: calc(100vh - 140px); /* Evita que el chat se corte en pantallas pequeñas */
      max-width: calc(100vw - 40px);
      border-radius: 16px;
      box-shadow: 0 20px 60px rgba(0, 0, 0, 0.28);
      overflow: hidden;
      border: 1px solid rgba(0, 0, 0, 0.08);
      background: #fff;
      opacity: 0;
      transform: translateY(12px) scale(0.98);
      transition: opacity 0.25s ease, transform 0.25s ease;
    }
    #claudio-widget-iframe-container.open {
      display: block;
      opacity: 1;
      transform: translateY(0) scale(1);
    }
    #claudio-widget-iframe {
      width: 100%;
      height: 100%;
      border: none;
      display: block;
    }

    /* ── Close button on the iframe ── */
    #claudio-iframe-close {
      position: absolute;
      top: 14px;
      right: 14px;
      width: 32px;
      height: 32px;
      border-radius: 50%;
      background: rgba(2, 40, 85, 0.5); /* Mayor contraste en el fondo */
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      border: 1px solid rgba(255, 255, 255, 0.4);
      color: #fff;
      font-size: 16px;
      line-height: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      z-index: 999999; /* Renderizar encima del iframe */
      transition: background 0.15s ease, transform 0.15s ease;
      font-family: Arial, sans-serif;
      font-weight: 700;
    }
    #claudio-iframe-close:hover {
      background: rgba(226, 0, 26, 0.9); /* Rojo de Telcel al pasar el cursor */
      transform: scale(1.1);
    }
    #claudio-iframe-close:active { transform: scale(0.95); }

    /* ── Mobile: full screen + visible close ── */
    @media (max-width: 480px) {
      #claudio-widget-container {
        bottom: 90px;
        right: 16px;
      }
      #claudio-widget-iframe-container {
        position: fixed;
        top: 0;
        left: 0;
        right: 0;
        bottom: 0;
        width: 100vw;
        height: 100vh;
        max-width: 100vw;
        max-height: 100vh;
        border-radius: 0;
        border: none;
      }
      #claudio-iframe-close {
        top: 18px;
        right: 18px;
        width: 38px;
        height: 38px;
        font-size: 20px;
        background: rgba(2, 0, 36, 0.85);
        border-color: rgba(255, 255, 255, 0.35);
      }
      #claudio-teaser {
        right: 76px;
        font-size: 13px;
        max-width: 220px;
      }
      #claudio-widget-button { width: 60px; height: 60px; }
    }
  `;

  const styleEl = document.createElement('style');
  styleEl.innerHTML = styles;
  document.head.appendChild(styleEl);

  // ── DOM ──
  const container = document.createElement('div');
  container.id = 'claudio-widget-container';

  // Teaser bubble
  const teaser = document.createElement('div');
  teaser.id = 'claudio-teaser';
  teaser.innerHTML = `
    <div id="claudio-teaser-text">👋 ¡Hola! ¿Buscás un equipo o plan? <b>Te ayudo</b>.</div>
    <button id="claudio-teaser-close" type="button" aria-label="Cerrar">×</button>
  `;

  // Main button
  const button = document.createElement('div');
  button.id = 'claudio-widget-button';
  button.setAttribute('role', 'button');
  button.setAttribute('aria-label', 'Abrir chat con CLAUDIO');
  button.innerHTML = `
    <img src="https://expertotelcel.com/wp-content/uploads/experto-telcel-superman-1.jpg" alt="Chat">
    <span id="claudio-online-dot" aria-hidden="true"></span>
  `;

  // Iframe container
  const iframeContainer = document.createElement('div');
  iframeContainer.id = 'claudio-widget-iframe-container';

  const iframe = document.createElement('iframe');
  iframe.id = 'claudio-widget-iframe';
  // src is set dynamically on openChat() to prevent unnecessary background chat creation
  iframe.title = 'CLAUDIO chat';
  iframe.allow = 'clipboard-write';

  const closeBtn = document.createElement('button');
  closeBtn.id = 'claudio-iframe-close';
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Cerrar chat');
  closeBtn.textContent = '✕';

  // El botón de cerrar se agrega después del iframe en el DOM para que se renderice encima
  iframeContainer.appendChild(iframe);
  iframeContainer.appendChild(closeBtn);

  container.appendChild(iframeContainer);
  container.appendChild(teaser);
  container.appendChild(button);
  document.body.appendChild(container);

  // ── Behavior ──
  let isOpen = false;
  let teaserDismissed = sessionStorage.getItem('claudio_teaser_dismissed') === '1';

  function openChat() {
    if (isOpen) return;
    isOpen = true;
    hideTeaser(/* permanent */ false);
    if (!iframe.src) {
      iframe.src = hostUrl;
    }
    iframeContainer.style.display = 'block';
    requestAnimationFrame(() => iframeContainer.classList.add('open'));
  }

  function closeChat() {
    if (!isOpen) return;
    isOpen = false;
    iframeContainer.classList.remove('open');
    setTimeout(() => { if (!isOpen) iframeContainer.style.display = 'none'; }, 280);
  }

  function showTeaser() {
    if (isOpen || teaserDismissed) return;
    teaser.classList.add('visible');
  }
  function hideTeaser(permanent) {
    teaser.classList.remove('visible');
    if (permanent) {
      teaserDismissed = true;
      try { sessionStorage.setItem('claudio_teaser_dismissed', '1'); } catch (e) {}
    }
  }

  button.addEventListener('click', () => (isOpen ? closeChat() : openChat()));
  closeBtn.addEventListener('click', (e) => { e.stopPropagation(); closeChat(); });
  teaser.querySelector('#claudio-teaser-close').addEventListener('click', (e) => {
    e.stopPropagation();
    hideTeaser(true);
  });
  teaser.addEventListener('click', () => openChat());

  // Show teaser after a small delay so it doesn't feel intrusive
  setTimeout(showTeaser, 4500);
  // Show again every ~45s if dismissed (but only for current session if not permanently dismissed)
  // (Skipped on purpose — dismiss is permanent for the session)

  // Close on ESC (desktop convenience)
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen) closeChat();
  });
})();
