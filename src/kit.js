'use strict';
// A kit: one page a team works from to put something out (an account to set up, posts to publish, a plan by dates).
// It lives in public/kit/<name>/: index.html is the page, kit.json lists the tasks of the plan, the other files are
// what people copy and download (pictures, video).
//
// What the team marks on the page — who does a task, whether it is done, the names of the team — is kept in the
// server's collection `kits`, one document per kit (id = the name of its folder). The link is the key: whoever has it
// can mark. The name of the one who marks comes from Telegram when the page is opened there, otherwise it is the
// name they typed on the page. The page of the dashboard never reads this collection; a backup carries it.
const fs = require('fs');
const path = require('path');
const express = require('express');
const db = require('./db');
const auth = require('./auth');

const ROOT = path.join(__dirname, '..', 'public', 'kit');
const NAME_RE = /^[a-z0-9-]{1,60}$/, FILE_RE = /^[A-Za-z0-9_.-]{1,80}\.(jpg|jpeg|png|webp|mp4|json|pdf)$/i, TASK_RE = /^[a-z0-9-]{1,40}$/;
const MAX_TEAM = 12, MAX_LOG = 60;
const one = (s, n) => String(s == null ? '' : s).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// the tasks of a kit as kit.json lists them; read again when the file changes
const plans = new Map();
function planOf(name) {
  const file = path.join(ROOT, name, 'kit.json');
  let st;
  try { st = fs.statSync(file); } catch (e) { return null; }
  const c = plans.get(name);
  if (c && c.mtime === st.mtimeMs) return c.plan;
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.error('[kit]', name, 'kit.json:', e.message); return null; }
  const plan = { title: one(j.title, 120), lead: one(j.lead, 400), button: one(j.button, 40), open: one(j.open, 200), project: one(j.project, 120), tasks: new Set((Array.isArray(j.tasks) ? j.tasks : []).map((t) => isObj(t) ? String(t.id) : '').filter((id) => TASK_RE.test(id))) };
  plans.set(name, { mtime: st.mtimeMs, plan });
  return plan;
}

// account: the Instagram account of the kit; accountEn: the second one, when the page also guides an English account
const view = (d) => ({ tasks: isObj(d.tasks) ? d.tasks : {}, team: Array.isArray(d.team) ? d.team : [], account: typeof d.account === 'string' ? d.account : '', accountEn: typeof d.accountEn === 'string' ? d.accountEn : '', log: Array.isArray(d.log) ? d.log.slice(-20) : [], at: d.at || '' });
async function stateOf(name) { const doc = await db.getDoc('kits', name); return view(doc ? doc.data : {}); }

// Who is marking: their Telegram name when the page runs inside Telegram, otherwise the name they gave.
function who(body) {
  const u = auth.checkInitData(body && body.initData);
  if (u) return { name: one(auth.fullName(u) || (u.username ? '@' + u.username : ''), 40) || 'Без имени', tg: true };
  return { name: one(body && body.by, 40) || 'Без имени', tg: false };
}

// The page can be read in English ({ lang: 'en' }): its errors then come in English too.
const EN = {
  'Такой задачи нет в плане': 'This task is not in the plan',
  'Сначала добавьте этого человека в команду': 'Add this person to the team first',
  'Такое имя уже есть': 'This name is already on the team',
  ['В команде уже ' + MAX_TEAM + ' человек']: 'The team already has ' + MAX_TEAM + ' people',
  'Такого имени нет': 'There is no such name',
  'Нужно имя': 'A name is needed',
  'Имя аккаунта: латинские буквы, цифры, точка и подчёркивание, до 30 знаков': 'Account name: Latin letters, digits, dot and underscore, up to 30 characters',
  'Непонятное действие': 'Unknown action',
};

// One change from the page. Returns the new state, or { error } in the words the page shows.
async function change(name, plan, body, by) {
  const r = await change1(name, plan, body, by);
  if (r.error && body && body.lang === 'en') r.error = EN[r.error] || r.error;
  return r;
}
async function change1(name, plan, body, by) {
  const at = new Date().toISOString();
  let err = null;
  const next = await db.mutateDoc('kits', name, (d) => {
    const s = view(d);
    s.log = Array.isArray(d.log) ? d.log : [];
    if (Array.isArray(d.guests)) s.guests = d.guests; // who came by the bot's link (below): never shown on the page
    const note = (text) => { s.log.push({ at, by: by.name, text: one(text, 200) }); s.log = s.log.slice(-MAX_LOG); };
    if (body.op === 'mark') {
      const id = String(body.task || '');
      if (!plan.tasks.has(id)) { err = 'Такой задачи нет в плане'; return d; }
      const t = isObj(s.tasks[id]) ? s.tasks[id] : {};
      if (typeof body.done === 'boolean' && body.done !== !!t.done) { t.done = body.done; note((body.done ? 'Сделано: ' : 'Снова в работе: ') + id); }
      if (typeof body.who === 'string') {
        const w = one(body.who, 40);
        if (w && !s.team.includes(w)) { err = 'Сначала добавьте этого человека в команду'; return d; }
        if (w !== (t.who || '')) { t.who = w; note((w ? 'Ответственный ' + w + ': ' : 'Без ответственного: ') + id); }
      }
      t.at = at; t.by = by.name;
      s.tasks[id] = t;
    } else if (body.op === 'team') {
      const add = one(body.add, 40), del = one(body.remove, 40);
      if (add) {
        if (s.team.includes(add)) { err = 'Такое имя уже есть'; return d; }
        if (s.team.length >= MAX_TEAM) { err = 'В команде уже ' + MAX_TEAM + ' человек'; return d; }
        s.team.push(add); note('В команду добавлен(а) ' + add);
      } else if (del) {
        if (!s.team.includes(del)) { err = 'Такого имени нет'; return d; }
        s.team = s.team.filter((x) => x !== del);
        Object.values(s.tasks).forEach((t) => { if (isObj(t) && t.who === del) t.who = ''; });
        note('Из команды убран(а) ' + del);
      } else { err = 'Нужно имя'; return d; }
    } else if (body.op === 'account') {
      // the account the team already has: its @name, written once so that everybody sees which one it is
      const u = String(body.username == null ? '' : body.username).trim().replace(/^@/, '').replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/\/.*$/, '');
      if (u && !/^[A-Za-z0-9._]{1,30}$/.test(u)) { err = 'Имя аккаунта: латинские буквы, цифры, точка и подчёркивание, до 30 знаков'; return d; }
      const key = body.lang === 'en' ? 'accountEn' : 'account', what = body.lang === 'en' ? 'Аккаунт на английском' : 'Аккаунт';
      if (u !== s[key]) { s[key] = u; note(u ? what + ': @' + u : what + ': имя убрано'); }
    } else { err = 'Непонятное действие'; return d; }
    s.at = at;
    return s;
  });
  return err ? { error: err } : view(next.data);
}

function routes(app, limiter) {
  const folder = (req, res, next) => {
    const name = String(req.params.name);
    if (!NAME_RE.test(name) || !fs.existsSync(path.join(ROOT, name, 'index.html'))) return next('route');
    req.kit = name;
    next();
  };
  app.get('/kit/:name', folder, (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.sendFile(path.join(ROOT, req.kit, 'index.html'));
  });
  app.get('/kit/:name/state', folder, async (req, res, next) => {
    try { res.setHeader('Cache-Control', 'no-store'); res.json(await stateOf(req.kit)); } catch (e) { next(e); }
  });
  app.post('/kit/:name/state', limiter(120, 60000), folder, express.json({ limit: '16kb' }), async (req, res, next) => {
    try {
      const plan = planOf(req.kit);
      if (!plan) return res.status(404).json({ error: 'Плана нет' });
      const body = isObj(req.body) ? req.body : {};
      const r = await change(req.kit, plan, body, who(body));
      if (r.error) return res.status(400).json(r);
      res.json(r);
    } catch (e) { next(e); }
  });
  // pictures and video of the kit; ?dl=1 asks the browser to save the file instead of showing it
  app.get('/kit/:name/:file', folder, (req, res, next) => {
    const file = String(req.params.file);
    if (!FILE_RE.test(file)) return next();
    if (req.query.dl) res.attachment(file);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.sendFile(path.join(ROOT, req.kit, file), (e) => { if (e && !res.headersSent) next(); });
  });
}

/* ---------- the bot's link: /start kit_<name> ---------- */
// A kit can be handed to somebody outside the team as a link to the bot: the bot opens the page inside Telegram and
// keeps the chat. When kit.json names a project ("project": its id or its name), whatever that person then writes to
// the bot lands in the project's messages for review, like any reply of a client, and those who run the project hear
// of it at once. Such a person gets no access to the dashboard.
const crypto = require('crypto');
const cfg = require('./config');
const T = require('./telegram');
const hub = require('./realtime');
const clock = require('./clock');
const journal = require('./journal');
const MAX_GUESTS = 50, MAX_TEXT = 3000;
const esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const say = (chat, html, markup) => T.tg('sendMessage', { chat_id: chat, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: markup });
const person = (u) => one(auth.fullName(u || {}) || (u && u.username ? '@' + u.username : ''), 60) || 'Без имени';
const exists = (name) => NAME_RE.test(name) && fs.existsSync(path.join(ROOT, name, 'index.html'));

// the project a kit belongs to: kit.json names it by id or by its name
async function projectOf(plan) {
  if (!plan || !plan.project) return null;
  const byId = await db.getDoc('projects', plan.project).catch(() => null);
  if (byId) return byId;
  const want = plan.project.toLowerCase();
  return (await db.listDocs('projects')).find((p) => String((p.data && p.data.name) || '').trim().toLowerCase() === want) || null;
}

async function start(m, name) {
  const plan = exists(name) ? planOf(name) : null;
  if (!plan) return say(m.chat.id, 'Эта страница больше не доступна. Попросите у организатора новую ссылку.');
  const u = m.from, tg = String(u.id), at = new Date().toISOString();
  let first = false;
  await db.mutateDoc('kits', name, (d) => {
    const list = Array.isArray(d.guests) ? d.guests : [];
    const g = list.find((x) => x.tg === tg);
    if (g) { g.at = at; g.name = person(u); } else { first = true; list.push({ tg, name: person(u), username: one(u.username, 40), at }); }
    d.guests = list.slice(-MAX_GUESTS);
    return d;
  });
  const p = await projectOf(plan);
  const open = /^https:\/\//.test(cfg.baseUrl) ? { inline_keyboard: [[{ text: plan.button || 'Открыть инструкцию', web_app: { url: cfg.baseUrl + '/kit/' + name } }]] } : undefined;
  await say(m.chat.id, '<b>' + esc(plan.title) + '</b>' + (plan.lead ? '\n\n' + esc(plan.lead) : '') +
    (open ? '\n\n' + esc(plan.open || 'Откройте её кнопкой ниже, она откроется прямо здесь, в Telegram.') : '\n\nУ сервера пока нет публичного адреса, страницу открыть нельзя.') +
    (p ? '\n\nВопросы и ссылки пишите сюда, в этот чат: я передам их команде проекта.' : ''), open);
  if (p && first && cfg.botToken) {
    const nm = '<b>' + esc(person(u)) + '</b>' + (u.username ? ' (@' + esc(u.username) + ')' : '');
    await require('./join').tell(p.id, tg, nm + ' открыл(а) «' + esc(plan.title) + '». Всё, что человек напишет боту, придёт сюда и в сообщения проекта.').catch((e) => console.error('[kit] not told:', e.message));
  }
}

// The kit the person came by last, with a project to send their words to; null when there is none.
async function guestOf(tgId) {
  const tg = String(tgId);
  let best = null;
  for (const d of await db.listDocs('kits')) {
    const g = Array.isArray(d.data && d.data.guests) ? d.data.guests.find((x) => x.tg === tg) : null;
    if (g && (!best || String(g.at) > String(best.g.at))) best = { name: d.id, g };
  }
  if (!best || !exists(best.name)) return null;
  const plan = planOf(best.name), p = await projectOf(plan);
  return p ? { name: best.name, plan, project: p } : null;
}

// A message from somebody who came by a kit's link: kept in the project's messages for review, the team told.
// Returns false when the person came by no such link, so that the bot answers as it does to strangers.
async function onGuestText(m) {
  const text = String(m.text || m.caption || '').trim();
  if (!text || /^\//.test(text)) return false;
  const g = await guestOf(m.from.id);
  if (!g) return false;
  const u = m.from, tg = String(u.id), at = new Date().toISOString(), name = person(u), body = text.slice(0, MAX_TEXT);
  const tz = await clock.appTz(), id = 'kt' + crypto.randomBytes(6).toString('hex');
  const msg = await db.setDoc('messages', id, {
    project: g.project.id, contact: '', from: name + (u.username ? ' (@' + one(u.username, 40) + ')' : ''), text: 'По инструкции «' + g.plan.title + '»: ' + body, summary: '',
    date: clock.parts(Date.now(), tz).d, channel: 'tg', review: 'pending', proposal: null, applied: [], src: 'kit', u: at,
  });
  hub.publish('messages', id, msg.data, msg.version);
  journal.note('add', 'messages', id, msg.data, null, 'бот');
  const link = u.username ? '@' + esc(u.username) : '<a href="tg://user?id=' + tg + '">' + esc(name) + '</a>';
  if (cfg.botToken) await require('./join').tell(g.project.id, tg, '<b>' + esc(name) + '</b> пишет по инструкции «' + esc(g.plan.title) + '»:\n<blockquote>' + esc(body) + '</blockquote>\nОтветить: ' + link).catch((e) => console.error('[kit] not told:', e.message));
  await say(m.chat.id, 'Передал команде проекта. Ответ придёт в Telegram.');
  return true;
}

module.exports = { routes, planOf, change, stateOf, start, onGuestText, NAME_RE };
