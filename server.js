require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const crypto = require('crypto');
const path = require('path');

const app = express();
app.use(express.json({ limit: '32kb' }));
app.use(express.urlencoded({ extended: false }));
app.use(express.static(path.join(__dirname, 'public')));

const PORT = Number(process.env.PORT || 3000);
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const ADMIN_CHAT_ID = process.env.TELEGRAM_ADMIN_CHAT_ID;
const DATABASE_URL = process.env.DATABASE_URL;
const PGSSL = String(process.env.PGSSL || 'true').toLowerCase() !== 'false';

if (!BOT_TOKEN || BOT_TOKEN.includes('PASTE_')) {
  console.error('Missing TELEGRAM_BOT_TOKEN. Add it as an environment variable.');
  process.exit(1);
}
if (!ADMIN_CHAT_ID || ADMIN_CHAT_ID.includes('PASTE_')) {
  console.error('Missing TELEGRAM_ADMIN_CHAT_ID. Add it as an environment variable.');
  process.exit(1);
}
if (!DATABASE_URL) {
  console.error('Missing DATABASE_URL. A PostgreSQL database is required to keep approval sessions available across restarts.');
  process.exit(1);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: PGSSL ? { rejectUnauthorized: false } : false,
  max: 5,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000
});

const telegramApi = `https://api.telegram.org/bot${BOT_TOKEN}`;
let pollingOffset = 0;
let pollingStarted = false;

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

async function telegram(method, payload) {
  const response = await fetch(`${telegramApi}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok || !result.ok) {
    throw new Error(result.description || `Telegram API ${method} failed`);
  }
  return result.result;
}

async function initialiseDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS church_award_verifications (
      id TEXT PRIMARY KEY,
      stage INTEGER NOT NULL CHECK (stage IN (1, 2, 3)),
      status TEXT NOT NULL DEFAULT 'pending',
      details JSONB NOT NULL,
      telegram_chat_id TEXT,
      telegram_message_id BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS church_award_verifications_created_idx ON church_award_verifications (created_at DESC)');
}

function stageLabel(stage) {
  return ({
    1: 'FIRST VERIFICATION – PAGE 6',
    2: 'SECOND VERIFICATION – PAGE 7',
    3: 'THIRD VERIFICATION – PAGE 8'
  })[stage];
}

function buildTelegramMessage(record, statusLine = '⏳ STATUS: WAITING FOR ADMIN APPROVAL') {
  const d = record.details;
  const responseLabel = record.stage === 1 ? 'Message given during the meeting' :
    record.stage === 2 ? 'Meeting notes (Page 7)' : 'Day 2 meeting notes (Page 8)';
  return [
    `<b>CBY CHURCH – ${stageLabel(record.stage)}</b>`,
    '<b>2026 CHURCH AWARD</b>',
    '',
    `<b>Full Name:</b> ${escapeHtml(d.fullName)}`,
    `<b>Email:</b> ${escapeHtml(d.email)}`,
    `<b>Phone Number:</b> ${escapeHtml(d.phone)}`,
    d.gift ? `<b>Selected Gift:</b> ${escapeHtml(d.gift)}` : null,
    d.fare ? `<b>Listed Return Travel Fare:</b> ${escapeHtml(d.fare)}` : null,
    '',
    `<b>${responseLabel}:</b>`,
    escapeHtml(d.responseText),
    '',
    `<b>${statusLine}</b>`,
    '',
    '<i>Issued by CBY Church 2026 Church Award registration system.</i>'
  ].filter(line => line !== null).join('\n');
}

function keyboardFor(id) {
  return {
    inline_keyboard: [[
      { text: '✅ APPROVE', callback_data: `v:${id}:approve` },
      { text: '❌ REJECT', callback_data: `v:${id}:reject` }
    ], [
      { text: '⚠️ INVALID MESSAGE', callback_data: `v:${id}:invalid` }
    ]]
  };
}

app.get('/api/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ ok: true, service: 'CBY Church Award', database: 'connected', telegramConfigured: true });
  } catch (error) {
    res.status(503).json({ ok: false, error: 'Database unavailable' });
  }
});

app.post('/api/verify', async (req, res) => {
  try {
    const stage = Number(req.body.stage);
    const { fullName, email, phone, responseText, gift, fare } = req.body;
    if (![1, 2, 3].includes(stage)) return res.status(400).json({ error: 'Invalid verification stage.' });
    if (![fullName, email, phone, responseText].every(v => typeof v === 'string' && v.trim())) {
      return res.status(400).json({ error: 'Please complete all required verification fields.' });
    }
    if (fullName.trim().length > 160 || email.trim().length > 254 || phone.trim().length > 50 || responseText.trim().length > 5000) {
      return res.status(400).json({ error: 'One or more fields are too long.' });
    }
    const id = crypto.randomUUID();
    const details = {
      fullName: fullName.trim(), email: email.trim(), phone: phone.trim(),
      responseText: responseText.trim(), gift: typeof gift === 'string' ? gift.slice(0, 160) : '',
      fare: typeof fare === 'string' ? fare.slice(0, 80) : ''
    };
    const record = { id, stage, details };
    await pool.query(
      `INSERT INTO church_award_verifications (id, stage, status, details) VALUES ($1, $2, 'pending', $3::jsonb)`,
      [id, stage, JSON.stringify(details)]
    );
    try {
      const message = await telegram('sendMessage', {
        chat_id: ADMIN_CHAT_ID,
        text: buildTelegramMessage(record),
        parse_mode: 'HTML',
        reply_markup: keyboardFor(id),
        disable_web_page_preview: true
      });
      await pool.query(
        `UPDATE church_award_verifications SET telegram_chat_id=$2, telegram_message_id=$3, updated_at=NOW() WHERE id=$1`,
        [id, String(message.chat.id), message.message_id]
      );
    } catch (telegramError) {
      await pool.query(`UPDATE church_award_verifications SET status='delivery_error', updated_at=NOW() WHERE id=$1`, [id]);
      console.error('Telegram delivery error:', telegramError.message);
      return res.status(502).json({ error: 'Could not send the verification to the administrator. Please try again later.' });
    }
    res.status(201).json({ verificationId: id, status: 'pending' });
  } catch (error) {
    console.error('Verification submission error:', error);
    res.status(500).json({ error: 'Unable to submit verification. Please try again.' });
  }
});

app.get('/api/verify/:id', async (req, res) => {
  if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(400).json({ error: 'Invalid verification reference.' });
  try {
    const result = await pool.query('SELECT status, stage FROM church_award_verifications WHERE id=$1', [req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Verification not found.' });
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Status lookup error:', error);
    res.status(500).json({ error: 'Could not check approval status.' });
  }
});

async function handleCallback(query) {
  const data = String(query.data || '');
  const match = data.match(/^v:([0-9a-f-]{36}):(approve|reject|invalid)$/i);
  if (!match) {
    await telegram('answerCallbackQuery', { callback_query_id: query.id, text: 'Unknown action.' });
    return;
  }
  const [, id, action] = match;
  const message = query.message;
  if (!message || String(message.chat.id) !== String(ADMIN_CHAT_ID)) {
    await telegram('answerCallbackQuery', { callback_query_id: query.id, text: 'Not authorised.' , show_alert: true });
    return;
  }
  const result = await pool.query('SELECT id, stage, status, details, telegram_chat_id, telegram_message_id FROM church_award_verifications WHERE id=$1', [id]);
  if (!result.rowCount) {
    await telegram('answerCallbackQuery', { callback_query_id: query.id, text: 'Verification no longer exists.', show_alert: true });
    return;
  }
  const record = result.rows[0];
  if (record.status !== 'pending') {
    await telegram('answerCallbackQuery', { callback_query_id: query.id, text: `Already ${record.status}.`, show_alert: true });
    return;
  }
  const status = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'invalid';
  const statusLine = action === 'approve' ? '✅ STATUS: APPROVED' :
    action === 'reject' ? '❌ STATUS: REJECTED' : '⚠️ STATUS: INVALID MESSAGE – PARTICIPANT RETURNED TO CORRECTION PAGE';
  await pool.query('UPDATE church_award_verifications SET status=$2, updated_at=NOW() WHERE id=$1', [id, status]);
  try {
    await telegram('editMessageText', {
      chat_id: message.chat.id,
      message_id: message.message_id,
      text: buildTelegramMessage(record, statusLine),
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [] },
      disable_web_page_preview: true
    });
  } catch (error) {
    // Status is still saved in PostgreSQL; Telegram may reject an unchanged edit.
    console.error('Could not edit Telegram verification message:', error.message);
  }
  await telegram('answerCallbackQuery', {
    callback_query_id: query.id,
    text: action === 'approve' ? 'Participant approved.' : action === 'reject' ? 'Participant rejected.' : 'Participant asked to correct the message.'
  });
}

async function pollTelegram() {
  if (pollingStarted) return;
  pollingStarted = true;
  while (true) {
    try {
      const updates = await telegram('getUpdates', {
        offset: pollingOffset,
        timeout: 25,
        allowed_updates: ['callback_query']
      });
      for (const update of updates) {
        pollingOffset = update.update_id + 1;
        if (update.callback_query) {
          try { await handleCallback(update.callback_query); }
          catch (error) {
            console.error('Telegram callback error:', error.message);
            try { await telegram('answerCallbackQuery', { callback_query_id: update.callback_query.id, text: 'Action failed. Please try again.', show_alert: true }); } catch (_) {}
          }
        }
      }
    } catch (error) {
      console.error('Telegram polling error:', error.message);
      await new Promise(resolve => setTimeout(resolve, 4000));
    }
  }
}

app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

initialiseDatabase().then(() => {
  app.listen(PORT, () => {
    console.log(`CBY Church Award server listening on port ${PORT}`);
    pollTelegram();
  });
}).catch(error => {
  console.error('Startup failed:', error);
  process.exit(1);
});
