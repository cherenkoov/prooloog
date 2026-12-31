'use strict';
// The New Year games of the ARTUMI cafe (deploy/artumi/artumi-games.js), served from here so that the cafe needs
// no server of its own: its developer adds one button to the cafe's bot. Guests sign in with the signature Telegram
// gives them, through this bot or through the cafe's one. The state is one record in Postgres: a free Render
// instance has no disk that survives a restart.
const crypto = require('crypto');
const express = require('express');
const cfg = require('./config');
const db = require('./db');
const auth = require('./auth');
const T = require('./telegram');
const { createEngine, checkInitData, checkSignature, CONTENT, PAGE } = require('../deploy/artumi/artumi-games.js');

const PATH = '/ny2027', START = 'ny2027', MUSIC = 'music2027';
const STATE = 'artumi_state', SETUP = 'artumi_setup'; // SETUP: { bot: '123', hosts: ['1', '2'] }

let engine = null, setup = null;
let queue = Promise.resolve();
// One request at a time: a request reads the state, changes it and has it saved before the next one starts.
const inTurn = (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };

async function getSetup() {
  if (!setup) setup = Object.assign({ bot: '', hosts: [] }, await db.kvGet(SETUP));
  return setup;
}
async function whoIs(init) {
  const s = await getSetup();
  const u = checkInitData(init, cfg.botToken) || (s.bot && checkSignature(init, s.bot));
  if (!u || !/^\d{1,20}$/.test(String(u.id))) return null;
  const id = String(u.id);
  return { id, name: String(u.first_name || 'Гость').slice(0, 40), host: s.hosts.includes(id) || id === await auth.ownerId() };
}

async function play(req, res) {
  const b = req.body;
  if (!b || typeof b !== 'object' || typeof b.init !== 'string') return res.status(400).json({ ok: false, error: CONTENT.texts.error });
  const user = await whoIs(b.init);
  if (!user) return res.status(401).json({ ok: false, error: 'Открой игры кнопкой в боте.' });
  const out = await inTurn(async () => {
    // Read at the first request, not at the start: during a deploy the old instance still answers for a while.
    if (!engine) engine = createEngine(CONTENT, await db.kvGet(STATE));
    const r = engine.call(user, String(b.action), b.payload);
    // Not saved means not done: the next request reads the state from the database again.
    if (r.changed) { try { await db.kvSet(STATE, engine.dump()); } catch (e) { engine = null; throw e; } }
    return r.out;
  });
  if (out.report) await sendReport(user.id, out);
  if (out.push) await sendOrder(out);
  res.json(out);
}
// The results of the music vote go to the host who asked for them. A bot cannot write first: whoever has not
// started this one gets its name, and the text of the report stays on the page.
async function sendReport(to, out) {
  try {
    const lines = out.report.text.split('\n');
    for (let part = ''; lines.length;) {
      part += lines.shift() + '\n';
      if (!lines.length || part.length + lines[0].length > 3900) { await T.tg('sendMessage', { chat_id: to, text: part, link_preview_options: { is_disabled: true } }); part = ''; }
    }
    await T.sendDocument(to, 'artumi-soundtrack.csv', Buffer.from(out.report.csv), 'Голоса и песни таблицей', 'text/csv');
    await T.sendDocument(to, 'artumi-dj.csv', Buffer.from(out.report.songs), 'Песни для диджея: сверху те, что понравились гостям', 'text/csv');
    out.sent = true;
  } catch (e) {
    console.error('[artumi] report:', e.message);
    out.sent = false;
    out.bot = await T.tg('getMe').then((b) => b.username, () => '');
  }
}

// A message from Santa goes to the chats of the agents as well. Whoever came through the cafe's bot has not started this
// one and reads it in the games. The host's page waits a few seconds for the count, the rest is sent after the answer.
async function sendOrder(out) {
  const { to, text } = out.push, open = cfg.baseUrl && { inline_keyboard: [[{ text: 'Открыть личное дело', web_app: { url: cfg.baseUrl + PATH + '?go=agency' } }]] };
  delete out.push; // it holds the Telegram IDs of the guests
  out.asked = to.length;
  const all = (async () => {
    let sent = 0;
    for (let i = 0; i < to.length; i += 20) { // Telegram takes about 30 messages a second
      if (i) await new Promise((r) => setTimeout(r, 1000));
      await Promise.all(to.slice(i, i + 20).map((id) => T.tg('sendMessage', Object.assign({ chat_id: id, text: '🎅 Санта на связи\n\n' + text }, open ? { reply_markup: open } : {}))
        .then(() => { sent++; }, (e) => { if (e.status !== 403 && e.status !== 400) console.error('[artumi] santa:', e.message); })));
    }
    return sent;
  })();
  let timer;
  out.sent = await Promise.race([all, new Promise((r) => { timer = setTimeout(r, 5000, null); })]);
  clearTimeout(timer);
}

// A page inside Telegram cannot save a file by itself: Telegram downloads it by a link. The guest's page draws the
// certificate, the picture stays in memory for a few minutes under an address nobody can guess.
const certs = new Map(); // guest → { token, png, at }
const CERT_LIFE = 10 * 60000, CERT_MAX = 60, PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const sweep = () => { for (const [k, c] of certs) if (Date.now() - c.at > CERT_LIFE) certs.delete(k); };
async function saveCert(req, res) {
  const user = await whoIs(req.get('X-Init') || '');
  if (!user) return res.status(401).json({ ok: false, error: 'Открой игры кнопкой в боте.' });
  if (!Buffer.isBuffer(req.body) || !req.body.subarray(0, 8).equals(PNG)) return res.status(400).json({ ok: false, error: CONTENT.texts.error });
  sweep();
  certs.delete(user.id);
  if (certs.size >= CERT_MAX) certs.delete(certs.keys().next().value);
  const token = crypto.randomBytes(18).toString('hex');
  certs.set(user.id, { token, png: req.body, at: Date.now() });
  res.json({ ok: true, path: PATH + '/cert/' + token + '.png' });
}
function sendCert(req, res) {
  sweep();
  const c = [...certs.values()].find((x) => x.token + '.png' === req.params.file);
  if (!c) return res.status(404).type('text').send('Ссылка устарела. Нажми «Скачать сертификат» ещё раз.');
  res.setHeader('Content-Disposition', 'attachment; filename="artumi-santa-agency-2027.png"');
  res.setHeader('Access-Control-Allow-Origin', 'https://web.telegram.org');
  res.type('png').send(c.png);
}

function routes(app, limiter) {
  app.get(PATH, (req, res) => { res.setHeader('Cache-Control', 'no-store'); res.type('html').send(PAGE); });
  app.post(PATH + '/cert', limiter(200, 60000), express.raw({ type: 'image/png', limit: '900kb' }), (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); saveCert(req, res).catch(next); });
  app.get(PATH + '/cert/:file', (req, res) => { res.setHeader('Cache-Control', 'no-store'); sendCert(req, res); });
  // All guests sit behind one address, the cafe's Wi-Fi, and every open page asks for news every 3 seconds.
  app.post(PATH, limiter(3000, 60000), express.json({ limit: '60kb' }), (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    play(req, res).catch(next);
  });
}

// /artumi, for the owner: who runs the evening and which bot the guests come from.
async function command(arg, botName) {
  const s = await getSetup();
  const m = /^(host|unhost|bot)\s+(\d{1,20})$/i.exec(arg);
  if (arg && !m) return 'Не понял. ID состоит только из цифр: <code>/artumi host 123456</code> или <code>/artumi bot 123456</code>.';
  if (m) {
    const id = m[2], what = m[1].toLowerCase(), next = { bot: s.bot, hosts: s.hosts.filter((x) => x !== id) };
    if (what === 'host') next.hosts.push(id);
    if (what === 'bot') { next.bot = id; next.hosts = s.hosts; }
    await db.kvSet(SETUP, next);
    setup = next;
  }
  return '<b>Игры ARTUMI</b>' + (m ? ': сохранено' : '') + '\n\n' +
    '• Открыть через этого бота: ' + (botName ? 'https://t.me/' + botName + '?start=' + START : '/start ' + START) + '\n' +
    '• Сразу к голосованию за музыку: ' + (botName ? 'https://t.me/' + botName + '?start=' + MUSIC : '/start ' + MUSIC) + '\n' +
    '• Адрес для кнопки в боте кафе: ' + cfg.baseUrl + PATH + '\n' +
    '• Бот кафе: ' + (setup.bot ? '<code>' + setup.bot + '</code>' : 'не задан, гости оттуда войти не смогут') + '\n' +
    '• Ведущие: ты' + setup.hosts.map((x) => ', <code>' + x + '</code>').join('') + '\n\n' +
    '<code>/artumi host ID</code> — добавить ведущего (ID виден на экране ожидания в играх), <code>/artumi unhost ID</code> — убрать.\n' +
    '<code>/artumi bot ID</code> — бот кафе: число до двоеточия в его токене. Сам токен не нужен.';
}

module.exports = { routes, command, PATH, START, MUSIC };
