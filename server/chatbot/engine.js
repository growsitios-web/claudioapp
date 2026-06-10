const { searchPromotions, cleanModelName, parsePrice, PLAN_GROUPS } = require('./search');
const { notifyNewLead } = require('../services/webhooks');
const fs = require('fs');
const path = require('path');

const WORKFLOW_PATH = path.join(__dirname, '..', 'workflows', 'default.json');
let workflow = {};
function loadWorkflow() {
  try {
    workflow = JSON.parse(fs.readFileSync(WORKFLOW_PATH, 'utf8'));
  } catch (err) {
    console.error('Error loading workflow:', err.message);
    workflow = {};
  }
}
loadWorkflow();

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

  async playNode(nodeName, params = {}) {
    const node = workflow[nodeName];
    if (!node) return;
    
    if (node.step) this.updateChat('current_step', node.step);

    let messages = node.messages || [];
    if (params.clientType === 'primera_vez' && node.messages_primera_vez) {
      messages = messages.concat(node.messages_primera_vez);
    }
    if (node.messages_after) {
      messages = messages.concat(node.messages_after);
    }

    for (const msg of messages) {
      if (msg.delay) await this._timer(msg.delay);
      let text = msg.text;
      for (const [k, v] of Object.entries(params)) {
        text = text.replace(`{${k}}`, v);
      }
      this.addBotMessage(text);
    }
    
    if (node.options) {
      this.renderOptions(node.options);
    }
  }

  async start() {
    this._enqueue(async () => {
      await this.playNode('start');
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
          this.addBotMessage('¡Perfecto! El Experto te atenderá pronto.');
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
        case 'request_efrain':
          this.addBotMessage('¡Excelente! En cuanto el Experto esté disponible, revisará este chat y te enviará la cotización definitiva. ¡Gracias por contactarnos!');
          this.updateChat('status', 'awaiting_agent');
          return;
        case 'whatsapp_efrain':
          return this.playNode('whatsapp_efrain');
        default:
          // Handle pick_model_N actions (where N is the index in currentResults)
          if (typeof action === 'string' && action.startsWith('pick_model_')) {
            const idx = parseInt(action.slice('pick_model_'.length), 10);
            if (!isNaN(idx)) return this.showModelDetail(idx);
          }
          this.handleUnknown();
      }
    });
  }

  stepWelcome() {
    this.playNode('welcome');
  }

  stepExistingChat() {
    this.playNode('existing_chat');
  }

  stepWaitEfrain() {
    this.playNode('wait_efrain');
  }

  stepFirstTimeMenu() {
    this.playNode('first_time');
  }

  stepCaptureLead() {
    this.playNode('capture_lead');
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
      this.db.run('INSERT INTO leads (chat_id, name, email, source) VALUES (?, ?, ?, ?)', [this.chatId, name, email, 'chat']);
      require('../db').saveDb();
      notifyNewLead({ name, email, chatId: this.chatId, source: 'chat' });
      // Broadcast updated user info to all open admin dashboards so the header refreshes live
      if (this.adminNsp) {
        try { this.adminNsp.emit('chat:user_updated', { chatId: this.chatId, user_name: name, user_email: email }); } catch (e) {}
      }
      this.updateChat('current_step', 6);
      this.addBotMessage(`Perfecto, déjame confirmar.<br>Nombre: <b>${name}</b><br>Correo: <b>${email}</b><br>¿Son correctos tus datos?`);
      this.renderOptions([
        { label: 'Sí, son correctos', action: 'confirm_lead' },
        { label: 'No, corregir', action: 'correct_lead' },
      ]);
    });
  }

  async stepConfirmLead() {
    const s = this.getState();
    await this.playNode('confirm_lead', { email: s.email, clientType: s.clientType });
    this.stepPromotions();
  }

  async stepPromotions() {
    this.playNode('promotions');
  }

  async doSearch(query) {
    this.currentQuery = query;
    const results = searchPromotions(this.promotions, query, 5);

    if (!results.length) {
      this.addBotMessage(`No encontré "${query}" en la tabla actual. Intenta con otra marca o modelo (ej. iPhone 15, Xiaomi Redmi).`);
      this.awaitingSearch = true;
      this.requestTextInput('Buscar otro...');
      return;
    }

    this.currentResults = results;
    let html = `Te muestro <b>${results.length}</b> opciones para "<b>${query}</b>" (ordenadas por novedad).<br>Toca el equipo que te interese para ver el financiamiento en planes Telcel Libre:`;
    this.addBotMessage(html);

    await this._timer(800);

    // Render up to 5 model options + "escribir otro"
    const options = results.map((item, idx) => {
      const modelo = cleanModelName(item.MODELO);
      const prepago = parsePrice(item.PREPAGO);
      const priceTxt = prepago === 0 ? 'Especial' : `$${prepago.toLocaleString('es-MX')}`;
      return { label: `${modelo} — ${priceTxt}`, action: `pick_model_${idx}` };
    });
    options.push({ label: 'Escribir otro modelo', action: 'custom_search' });
    this.renderOptions(options);
  }

  async showModelDetail(idx) {
    const item = this.currentResults[idx];
    if (!item) {
      this.addBotMessage('No pude encontrar ese equipo. Intentá buscar otro.');
      return this.stepPromotions();
    }

    this.currentModel = item;
    const modelo = cleanModelName(item.MODELO);
    const prepago = parsePrice(item.PREPAGO);

    // Show all plan groups (LIBRE 2-12, ILIMITADO, VIP) for this model
    const allPlans = [
      ...PLAN_GROUPS.low,
      ...PLAN_GROUPS.medium,
      ...PLAN_GROUPS.high,
    ];

    let html = `<div style="border:1px solid #1e3a5f;border-radius:10px;padding:14px;margin-bottom:8px;background:#0a192f;">`;
    html += `<h3 style="margin:0 0 10px 0;color:#3b82f6;">${modelo}</h3>`;
    if (prepago > 0) {
      html += `<p style="margin:0 0 12px 0;font-size:0.85rem;color:#94a3b8;">Precio Telcel prepago: <b>$${prepago.toLocaleString('es-MX')}</b></p>`;
    }
    html += `<p style="margin:0 0 8px 0;font-size:0.85rem;font-weight:600;color:#e2e8f0;">Financiamiento en plan Telcel Libre:</p>`;

    let count = 0;
    allPlans.forEach(plan => {
      const val = item[plan.col];
      if (val && String(val).trim() !== '') {
        count++;
        const pv = String(val).trim().toUpperCase();
        const pp = parsePrice(val);
        let label = '';
        if (pp === 0 || pv === 'INCLUIDO' || pv === '0' || pv === '$0') {
          label = `<b>${plan.nombre}:</b> Equipo <span style="color:#22c55e;font-weight:bold;">INCLUIDO</span> (sin costo inicial).`;
        } else {
          const m = pp / 24;
          label = `<b>${plan.nombre}:</b><br>Pago inicial: $${pp.toLocaleString('es-MX')} &nbsp;·&nbsp; Financiamiento: $${m.toLocaleString('es-MX', { maximumFractionDigits: 2 })} x 24 meses.`;
        }
        html += `<p style="font-size:0.8rem;margin:6px 0;padding:6px 0;border-bottom:1px solid #1e3a5f;color:#cbd5e1;">${label}</p>`;
      }
    });
    if (!count) html += '<p style="font-size:0.8rem;color:#888;">Sin información de planes para este modelo.</p>';
    html += `</div>`;
    html += `<p style="font-size:0.78rem;color:#94a3b8;margin-top:4px;"><i>Cotización tentativa. El Experto confirma accediendo al sistema.</i></p>`;
    this.addBotMessage(html);

    await this._timer(1500);
    this.addBotMessage('¿Querés que el Experto te haga la cotización final con todos los detalles?');
    this.renderOptions([
      { label: '💼 Cotizar con el Experto', action: 'request_efrain' },
      { label: 'Ver otro equipo', action: 'go_promotions' },
      { label: '📱 Hablar por WhatsApp con el Experto', action: 'whatsapp_efrain' },
    ]);
  }

  handleUnknown() {
    this.playNode('unknown');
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
module.exports.reloadWorkflow = loadWorkflow;
