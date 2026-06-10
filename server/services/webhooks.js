/**
 * Webhook service for CLAUDIO
 * Sends notifications to external services when events occur.
 * Supports: Zoho CRM, Slack, Discord, generic webhooks.
 */

const fs = require('fs');
const path = require('path');

const CONFIG_PATH = path.join(__dirname, '..', 'webhooks-config.json');

function loadConfig() {
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    } catch (e) {
      console.error('[Webhook] Error reading config', e);
    }
  }
  return { zoho: [], slack: [], discord: [], generic: [] };
}

function saveConfig(config) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
}

function registerWebhook(type, url) {
  const config = loadConfig();
  if (!config[type]) config[type] = [];
  if (!config[type].includes(url)) {
    config[type].push(url);
    saveConfig(config);
  }
}

async function sendWebhook(url, payload) {
  if (!url) return;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    console.error('[Webhook] Error sending to', url, err.message);
  }
}

async function notifyNewLead({ name, email, chatId, source }) {
  const config = loadConfig();

  // Zoho CRM webhook
  const zohoUrls = [...config.zoho];
  if (process.env.ZOHO_WEBHOOK_URL && !zohoUrls.includes(process.env.ZOHO_WEBHOOK_URL)) zohoUrls.push(process.env.ZOHO_WEBHOOK_URL);

  for (const url of zohoUrls) {
    await sendWebhook(url, {
      First_Name: name.split(' ')[0] || name,
      Last_Name: name.split(' ').slice(1).join(' ') || '-',
      Email: email,
      Lead_Source: source || 'Chat CLAUDIO',
      Description: `Lead capturado desde CLAUDIO. Chat ID: ${chatId}`,
    });
  }

  // Slack webhook
  const slackUrls = [...config.slack];
  if (process.env.SLACK_WEBHOOK_URL && !slackUrls.includes(process.env.SLACK_WEBHOOK_URL)) slackUrls.push(process.env.SLACK_WEBHOOK_URL);

  for (const url of slackUrls) {
    await sendWebhook(url, {
      text: `🆕 Nuevo lead desde CLAUDIO\n*Nombre:* ${name}\n*Email:* ${email}\n*Chat:* ${chatId}`,
    });
  }

  // Discord webhook
  const discordUrls = [...config.discord];
  if (process.env.DISCORD_WEBHOOK_URL && !discordUrls.includes(process.env.DISCORD_WEBHOOK_URL)) discordUrls.push(process.env.DISCORD_WEBHOOK_URL);

  for (const url of discordUrls) {
    await sendWebhook(url, {
      content: `🆕 **Nuevo lead desde CLAUDIO**\nNombre: ${name}\nEmail: ${email}\nChat: ${chatId}`,
    });
  }

  // Intercom — create or update contact (lead)
  await notifyIntercom({ name, email, chatId, source });
}

/**
 * Sync the lead to Intercom as a "lead" contact.
 * Requires INTERCOM_ACCESS_TOKEN env var. Optional: INTERCOM_API_VERSION (default 2.11).
 * Strategy: search by email first; update if found, otherwise create.
 */
async function notifyIntercom({ name, email, chatId, source }) {
  const token = process.env.INTERCOM_ACCESS_TOKEN;
  if (!token) return; // Silent skip if not configured

  const version = process.env.INTERCOM_API_VERSION || '2.11';
  const baseHeaders = {
    'Authorization': `Bearer ${token}`,
    'Content-Type': 'application/json',
    'Accept': 'application/json',
    'Intercom-Version': version,
  };

  const customAttrs = {
    chat_id: chatId,
    last_source: source || 'Chat CLAUDIO',
    last_seen_at: new Date().toISOString(),
  };

  try {
    // 1) Search existing contact by email
    const searchRes = await fetch('https://api.intercom.io/contacts/search', {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({
        query: {
          field: 'email',
          operator: '=',
          value: email,
        },
      }),
    });

    if (!searchRes.ok) {
      console.error('[Intercom] search failed', searchRes.status, await searchRes.text());
      return;
    }
    const searchData = await searchRes.json();
    const existing = (searchData.data && searchData.data[0]) || null;

    if (existing) {
      // 2a) Update existing contact
      await fetch(`https://api.intercom.io/contacts/${existing.id}`, {
        method: 'PUT',
        headers: baseHeaders,
        body: JSON.stringify({
          name: name || existing.name,
          custom_attributes: customAttrs,
        }),
      });
      console.log(`[Intercom] Updated contact ${existing.id} for ${email}`);
    } else {
      // 2b) Create new lead
      await fetch('https://api.intercom.io/contacts', {
        method: 'POST',
        headers: baseHeaders,
        body: JSON.stringify({
          role: 'lead',
          email: email,
          name: name,
          external_id: `claudio_${chatId}`,
          custom_attributes: customAttrs,
        }),
      });
      console.log(`[Intercom] Created new lead for ${email}`);
    }
  } catch (err) {
    console.error('[Intercom] Sync error:', err.message);
  }
}

async function notifyHandoff({ chatId, userName, userEmail }) {
  const config = loadConfig();
  
  const slackUrls = [...config.slack];
  if (process.env.SLACK_WEBHOOK_URL && !slackUrls.includes(process.env.SLACK_WEBHOOK_URL)) slackUrls.push(process.env.SLACK_WEBHOOK_URL);
  
  for (const url of slackUrls) {
    await sendWebhook(url, {
      text: `⚠️ Handoff solicitado\n*Cliente:* ${userName} (${userEmail})\n*Chat:* ${chatId}`,
    });
  }
  
  const discordUrls = [...config.discord];
  if (process.env.DISCORD_WEBHOOK_URL && !discordUrls.includes(process.env.DISCORD_WEBHOOK_URL)) discordUrls.push(process.env.DISCORD_WEBHOOK_URL);
  
  for (const url of discordUrls) {
    await sendWebhook(url, {
      content: `⚠️ **Handoff solicitado**\nCliente: ${userName} (${userEmail})\nChat: ${chatId}`,
    });
  }
}

module.exports = { sendWebhook, notifyNewLead, notifyHandoff, notifyIntercom, registerWebhook };
