const { searchPromotions, cleanModelName, parsePrice, PLAN_GROUPS } = require('./search');

class BotEngine {
  constructor(chatId, onMessage, db) {
    this.chatId = chatId;
    this.onMessage = onMessage;
    this.db = db;
    this.promotions = [];
    this.awaitingSearch = false;
    this.currentQuery = '';
    this.currentResults = [];
    this._queue = Promise.resolve();
    this._pendingTimers = [];
  }

  setPromotions(data) {
    this.promotions = data;
  }

  _readChat() {
    const { queryOne } = require('../db');
    return queryOne(this.db, 'SELECT * FROM chats WHERE id = ?', [this.chatId]);
  }

  getState() {
    const chat = this._readChat();
    if (!chat) return { step: 1, name: '', email: '', clientType: '' };
    return {
      step: chat.current_step,
      name: chat.user_name || '',
      email: chat.user_email || '',
      clientType: chat.client_type || '',
    };
  }

  updateChat(col, val) {
    this.db.run(
      `UPDATE chats SET ${col} = ?, updated_at = datetime('now') WHERE id = ?`,
      [val, this.chatId]
    );
    require('../db').saveDb();
  }

  addBotMessage(text) {
    this.onMessage(this.chatId, 'bot', text);
  }

  addSystemMessage(text) {
    this.onMessage(this.chatId, 'system', text);
  }

  renderOptions(options) {
    this.addBotMessage(JSON.stringify({ type: 'options', options }));
  }

  requestTextInput(placeholder) {
    this.addBotMessage(JSON.stringify({ type: 'text_input', placeholder }));
  }

  // Serialize all bot actions in a chain so responses stay ordered
  _enqueue(fn) {
    this._queue = this._queue.then(() => fn()).catch(err => {
      console.error('BotEngine queue error:', err);
    });
  }

  _clearTimers() {
    this._pendingTimers.forEach(clearTimeout);
    this._pendingTimers = [];
  }

  _timer(ms) {
    return new Promise(resolve => {
      const id = setTimeout(resolve, ms);
      this._pendingTimers.push(id);
    });
  }

  async start() {
    this._enqueue(async () => {
      this.addBotMessage('¡Bienvenido/a!<br>Te escribe <b>CLAUDIO</b>, asistente de Efraín II Cárdenas Gracia.<br><a href=\'https://expertotelcel.com\' target=\'_blank\'>expertotelcel.com</a><br>Efraín tiene más de 16 años sirviendo a sus clientes en plan de renta mensual. ¡Gracias por tu contacto!');
      await this._timer(2500);
      this.addBotMessage('Tenme paciencia, tengo pocos días que me acaban de implementar y es normal que tenga errores, Efraín te dará la información correcta. Lo que si te confirmo es que todos los días me estoy reinventando y cada vez seré más experto en todo lo de Telcel.');
      await this._timer(2000);
      this.stepWelcome();
    });
  }

  handleAction(action) {
    this._clearTimers();
    this._enqueue(() => {
      const state = this.getState();
      switch (action) {
        case 'first_time': return this.stepFirstTimeMenu();
        case 'existing_chat': return this.stepExistingChat();
        case 'go_promotions': return this.stepPromotions();
        case 'wait_efrain': return this.stepWaitEfrain();
        case 'wait_only':
          this.addBotMessage('¡Perfecto! Efraín te atenderá pronto.');
          this.updateChat('status', 'awaiting_agent');
          return;
        case 'type_primera_vez':
        case 'type_renovacion':
        case 'type_adicional':
        case 'type_portabilidad': {
          const t = { type_primera_vez: 'primera_vez', type_renovacion: 'renovacion', type_adicional: 'adicional', type_portabilidad: 'portabilidad' };
          this.updateChat('client_type', t[action] || action);
          return this.stepCaptureLead();
        }
        case 'type_ayuda':
        case 'type_platicar':
          this.updateChat('client_type', action === 'type_ayuda' ? 'ayuda' : 'platicar');
          this.addBotMessage('¡Con gusto! Cuéntame, ¿en qué te puedo servir?');
          this.updateChat('current_step', 'informal');
          this.requestTextInput('Escribe tu mensaje...');
          return;
        case 'confirm_lead': return this.stepConfirmLead();
        case 'correct_lead': return this.stepCaptureLead();
        case 'search_apple': return this.doSearch('apple');
        case 'search_samsung': return this.doSearch('samsung');
        case 'search_motorola': return this.doSearch('motorola');
        case 'search_xiaomi': return this.doSearch('xiaomi');
        case 'search_honor': return this.doSearch('honor');
        case 'custom_search':
          this.awaitingSearch = true;
          this.requestTextInput('Escribe marca o modelo...');
          return;
        case 'budget_low':
        case 'budget_medium':
        case 'budget_high':
          return this.showPlansForBudget(action);
        case 'budget_again':
          this.renderOptions([
            { label: 'Menos de $500', action: 'budget_low' },
            { label: 'De $500 a $800', action: 'budget_medium' },
            { label: 'Más de $800 (Premium)', action: 'budget_high' },
          ]);
          return;
        case 'request_efrain':
          this.addBotMessage('¡Excelente! En cuanto Efraín esté disponible, revisará este chat y te enviará la cotización definitiva. ¡Gracias por contactarnos!');
          this.updateChat('status', 'awaiting_agent');
          return;
        default:
          this.handleUnknown();
      }
    });
  }

  stepWelcome() {
    this.updateChat('current_step', 2);
    this.addBotMessage('¿Es la primera vez que me contactas o ya tenemos un chat activo?');
    this.renderOptions([
      { label: 'Primera vez', action: 'first_time' },
      { label: 'Ya hay un chat activo', action: 'existing_chat' },
    ]);
  }

  stepExistingChat() {
    this.updateChat('current_step', 3);
    this.addBotMessage('¿Quieres que yo te siga atendiendo o prefieres que Efraín te atienda?');
    this.renderOptions([
      { label: 'Sígueme atendiendo', action: 'go_promotions' },
      { label: 'Espero a Efraín', action: 'wait_efrain' },
    ]);
  }

  stepWaitEfrain() {
    this.addBotMessage('Por el momento, si gustas, ¿te puedo ir platicando de promociones?');
    this.renderOptions([
      { label: 'Sí, platícame', action: 'go_promotions' },
      { label: 'No, esperaré', action: 'wait_only' },
    ]);
  }

  stepFirstTimeMenu() {
    this.updateChat('current_step', 4);
    this.addBotMessage('¿En qué te puedo ayudar hoy?');
    this.renderOptions([
      { label: 'Quiero un equipo con plan (Primera vez)', action: 'type_primera_vez' },
      { label: 'Actualizar mi plan (Renovación)', action: 'type_renovacion' },
      { label: 'Línea adicional', action: 'type_adicional' },
      { label: 'Portabilidad', action: 'type_portabilidad' },
      { label: 'Necesito tu ayuda', action: 'type_ayuda' },
      { label: 'Quiero platicar con alguien', action: 'type_platicar' },
    ]);
  }

  stepCaptureLead() {
    this.updateChat('current_step', 5);
    this.addBotMessage('¡Excelente! Con gusto te ayudo a encontrar el plan y equipo perfecto.<br>Para darte seguimiento personalizado, necesito tu nombre y correo electrónico.<br>*(No avanzo sin estos datos — son para que Efraín pueda darte atención completa)*');
    const s = this.getState();
    this.addBotMessage(JSON.stringify({ type: 'lead_form', name: s.name, email: s.email }));
  }

  handleLeadSubmit(name, email) {
    this._clearTimers();
    this._enqueue(() => {
      if (name.length < 2 || !email.match(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)) {
        this.addBotMessage(JSON.stringify({ type: 'lead_error', message: 'Por favor completa tu nombre y un correo válido.' }));
        return;
      }
      this.updateChat('user_name', name);
      this.updateChat('user_email', email);
      this.updateChat('current_step', 6);
      this.addBotMessage(`Perfecto, déjame confirmar.<br>Nombre: <b>${name}</b><br>Correo: <b>${email}</b><br>¿Son correctos tus datos?`);
      this.renderOptions([
        { label: 'Sí, son correctos', action: 'confirm_lead' },
        { label: 'No, corregir', action: 'correct_lead' },
      ]);
    });
  }

  async stepConfirmLead() {
    this.updateChat('current_step', 7);
    const s = this.getState();
    this.addBotMessage(`¡Listo! Te acabo de enviar un correo a ${s.email}<br>Por favor contesta ese correo para continuar — es rápido y muy importante.<br><br>¿Por qué? Así puedo:<br>- Avisarte cuando Efraín esté disponible.<br>- Enviarte promociones.<br>- Retomar la conversación.<br>*(¡Revisa tu spam por si acaso!)*`);

    await this._timer(3000);
    if (s.clientType === 'primera_vez') {
      this.addBotMessage('Al ser la primera vez que contratas un plan Telcel, es normal que al principio autorice poco crédito, con el tiempo y pagos puntuales te dará más financiamiento.');
    }
    await this._timer(1500);
    this.addBotMessage('Por el momento, si gustas te puedo cotizar promociones, teniendo en cuenta que solo es información no confirmada. Efraín te confirma números exactos accediendo al sistema.');
    await this._timer(2000);
    this.stepPromotions();
  }

  async stepPromotions() {
    this.updateChat('current_step', 8);
    this.addBotMessage('Te invito a mis canales:<br>- <a href=\'https://chat.whatsapp.com/FQltBoPducG3aMLyadGU3g\' target=\'_blank\'>Grupo de WhatsApp (766+ miembros)</a><br>- <a href=\'https://whatsapp.com/channel/0029VaGm9Y14dTnGvkjVLl2a\' target=\'_blank\'>Canal WhatsApp</a><br>- <a href=\'https://t.me/expertotelcelfans\' target=\'_blank\'>Grupo Telegram</a>');

    await this._timer(3000);
    this.addBotMessage('Te comparto 2 opciones para ver TODAS las promociones:<br>1. <b>WEB:</b> <a href=\'https://expertotelcel.com/tabladepromociones/\' target=\'_blank\'>expertotelcel.com</a><br>2. <b>HTML:</b> <a href=\'https://claudio.efrain-e3e.workers.dev/promatablas\' target=\'_blank\'>Versión HTML</a>');
    await this._timer(2500);
    this.addBotMessage('¿Te interesa un modelo en especial, marca o presupuesto? Selecciona una de estas opciones o escribe lo que buscas:');
    this.renderOptions([
      { label: 'Apple / iPhone', action: 'search_apple' },
      { label: 'Samsung', action: 'search_samsung' },
      { label: 'Motorola', action: 'search_motorola' },
      { label: 'Xiaomi', action: 'search_xiaomi' },
      { label: 'Honor', action: 'search_honor' },
      { label: 'Escribir otro...', action: 'custom_search' },
    ]);
  }

  async doSearch(query) {
    this.currentQuery = query;
    const results = searchPromotions(this.promotions, query);

    if (!results.length) {
      this.addBotMessage(`No encontré "${query}" en la tabla actual. Intenta con otra marca (ej. OPPO, XIAOMI).`);
      this.awaitingSearch = true;
      this.requestTextInput('Buscar otro...');
      return;
    }

    this.currentResults = results;
    let html = `Encontré estos modelos para "<b>${query}</b>" (ordenados por novedad):<br><br>`;
    results.forEach(item => {
      const prepago = parsePrice(item.PREPAGO);
      const t = prepago === 0 ? 'Promoción Especial' : `$${prepago.toLocaleString('es-MX')}`;
      html += `• <b>${cleanModelName(item.MODELO)}</b><br><span style="font-size:0.85rem;color:#555;">Precio en Telcel prepago: ${t}</span><br><br>`;
    });
    html += '¿Te gustaría ver el financiamiento en planes (principales planes Libre y Ultra)? Para calcularte cómo quedaría, <b>¿aproximadamente de cuánto es tu presupuesto al mes?</b>';
    this.addBotMessage(html);
    await this._timer(1500);
    this.renderOptions([
      { label: 'Menos de $500', action: 'budget_low' },
      { label: 'De $500 a $800', action: 'budget_medium' },
      { label: 'Más de $800 (Premium)', action: 'budget_high' },
    ]);
  }

  async showPlansForBudget(budget) {
    const key = budget === 'budget_low' ? 'low' : budget === 'budget_medium' ? 'medium' : 'high';
    const planes = PLAN_GROUPS[key];

    let html = `Mostrando planes para <b>${this.currentQuery}</b> en el rango seleccionado:<br><br>`;
    this.currentResults.forEach(item => {
      const modelo = cleanModelName(item.MODELO);
      const prepago = parsePrice(item.PREPAGO);
      html += `<div style="border:1px solid #ddd;border-radius:8px;padding:10px;margin-bottom:10px;"><h3 style="margin:0 0 8px 0;">${modelo}</h3>`;
      let count = 0;
      planes.forEach(plan => {
        if (item[plan.col] && String(item[plan.col]).trim() !== '') {
          count++;
          const pv = String(item[plan.col]).trim().toUpperCase();
          const pp = parsePrice(item[plan.col]);
          let label = '';
          if (pp === 0 || pv === 'INCLUIDO' || pv === '0' || pv === '$0') {
            label = `<b>${plan.nombre}:</b> Equipo <span style="color:green;font-weight:bold;">INCLUIDO</span> (Sin costo inicial).`;
          } else {
            const m = pp / 24;
            const d = prepago > 0 ? prepago - pp : 0;
            const tag = prepago > 0 ? (d >= 0 ? `<span style="color:green">A favor: $${d.toLocaleString('es-MX')}</span>` : `<span style="color:red">Sobreprecio: $${Math.abs(d).toLocaleString('es-MX')}</span>`) : `<span style="color:#00a4e4">Combo</span>`;
            label = `<b>${plan.nombre}:</b><br>Pago Inicial: $${pp.toLocaleString('es-MX')} (${tag})<br>Financiamiento: $${m.toLocaleString('es-MX', { maximumFractionDigits: 2 })} x 24 meses.`;
          }
          html += `<p style="font-size:0.8rem;margin-top:8px;border-bottom:1px solid #eee;padding-bottom:5px;">${label}</p>`;
        }
      });
      if (!count) html += '<p style="font-size:0.8rem;color:#888;">No hay promociones en este rango.</p>';
      html += '</div>';
    });
    html += '<br><p><i>Cotización tentativa. Efraín confirma accediendo al sistema.</i></p>';
    this.addBotMessage(html);

    await this._timer(4000);
    this.addBotMessage('Con la asesoría de Efraín, él te confirmará la cotización final y te dirá qué plan conviene más. ¡Pide tu asesoría!');
    this.renderOptions([
      { label: 'Pedir cotización final con Efraín', action: 'request_efrain' },
      { label: 'Ver otros planes para este equipo', action: 'budget_again' },
      { label: 'Buscar otro equipo', action: 'custom_search' },
    ]);
  }

  handleUnknown() {
    this.addBotMessage('No entendí bien. Te comunico con Efraín para que te atienda personalmente.');
    this.updateChat('status', 'awaiting_agent');
    this.addSystemMessage('Chat marcado para atención del agente.');
  }

  handleFreeText(text) {
    this._clearTimers();
    this._enqueue(() => {
      if (this.awaitingSearch) {
        this.awaitingSearch = false;
        return this.doSearch(text);
      }

      const s = this.getState();
      if (s.step === 'informal') {
        this.addBotMessage('Entiendo. Si deseas ver promociones de equipos, solo dímelo.');
        this.renderOptions([{ label: 'Ver promociones', action: 'go_promotions' }]);
        return;
      }

      const lower = text.toLowerCase();
      const brands = ['apple', 'iphone', 'samsung', 'motorola', 'xiaomi', 'honor', 'oppo'];
      const matched = brands.find(k => lower.includes(k));
      if (matched) return this.doSearch(matched);

      this.handleUnknown();
    });
  }

}

module.exports = BotEngine;
