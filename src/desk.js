'use strict';
// The desk of a project: one page for the people who run it, to work through everybody who filled in the
// project's team form and to keep the tasks of that work.
//
// - The people: every answer of the team forms of the project (collection `joins`), with buttons that open a chat
//   with the person (Telegram, WhatsApp, a call, e-mail) and copy any answer. Next to each person the team keeps a
//   stage of the work («Написали», «Созвон», …) and a note.
// - The tasks: who does what and by when, about one of those people or not. Whoever a task is given to hears it
//   from the bot; whoever gave it hears when it is done.
//
// Only the owner and the coordinators of the project open the desk: the answers hold phones and e-mails, and
// everybody who fills in a team form becomes an editor of the project. What the team writes here is kept in the
// server's collection `desks`, one document per project (id = the project's id); a backup carries it.
const path = require('path');
const express = require('express');
const cfg = require('./config');
const db = require('./db');
const auth = require('./auth');
const join = require('./join');
const T = require('./telegram');
const journal = require('./journal');

const PAGE = path.join(__dirname, '..', 'public', 'desk.html');
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/, TASK_RE = /^d[a-z0-9]{4,24}$/, DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const STAGES = ['new', 'wrote', 'replied', 'call', 'deal', 'no'];
const STATUS = ['todo', 'doing', 'done'];
const MAX_TASKS = 500, MAX_LOG = 80;
const one = (s, n) => String(s == null ? '' : s).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const many = (s, n) => String(s == null ? '' : s).replace(/\u0000/g, '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const https = () => /^https:\/\//.test(cfg.baseUrl);
const pageUrl = (project, tab) => cfg.baseUrl + '/desk/' + encodeURIComponent(project) + (tab ? '#' + tab : '');

/* ---------- who is asking ---------- */
// The page inside Telegram sends initData; in a browser it sends the session of the dashboard (Bearer).
async function userOf(req) {
  const body = isObj(req.body) ? req.body : {};
  const u = auth.checkInitData(body.initData);
  let id = u ? String(u.id) : '', role = null;
  if (u) role = await auth.roleOf(u);
  else {
    const h = String(req.headers.authorization || '');
    id = h.startsWith('Bearer ') ? auth.verifySession(h.slice(7).trim()) || '' : '';
    if (id) role = await auth.roleOf({ id });
  }
  if (!id || !role) return null;
  return { id: String(id), role, projects: role === 'owner' ? null : await auth.scopeOf(id) };
}

// The people who run the project: the owner and its coordinators. Tasks are given to them.
async function teamOf(project) {
  const out = [], owner = await auth.ownerId();
  if (owner) {
    const p = await db.kvGet('owner_profile');
    out.push({ id: String(owner), name: one((p && p.name) || (p && p.username ? '@' + p.username : '') || 'Координатор', 60), username: (p && p.username) || '' });
  }
  for (const m of await db.listMembers()) {
    if (auth.memberRole(m.role, m.projects) !== 'manager' || !m.projects.includes(project) || String(m.id) === String(owner)) continue;
    out.push({ id: String(m.id), name: one(m.name || (m.username ? '@' + m.username : 'Координатор'), 60), username: m.username || '' });
  }
  return out;
}
const nameIn = (team, id) => { const t = team.find((x) => x.id === String(id)); return t ? t.name : ''; };

/* ---------- the people of the team forms ---------- */
const flat = (v) => (Array.isArray(v) ? v.join('; ') : String(v == null ? '' : v));
// a phone number as wa.me and tel: take it: digits with a leading + kept for tel:
function phoneOf(v) {
  const s = flat(v).trim();
  let d = s.replace(/[^\d]/g, '');
  if (d.length < 7 || d.length > 15) return null;
  // a Russian or Kazakh number written as 8 999 …: WhatsApp and Telegram want it as 7 999 …
  if (!s.startsWith('+') && d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  return { text: s, digits: d, tel: '+' + d };
}
function linkOf(v) {
  const s = flat(v).trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s.slice(0, 400);
  if (/^@?[A-Za-z0-9_]{5,32}$/.test(s)) return '';
  return /^[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(s) ? 'https://' + s.slice(0, 400) : '';
}
// the contact questions of a form are found by their kind, so that any team form works, not only EcoChakra's
function contactOf(f, a, x) {
  const qs = f.steps.reduce((acc, s) => acc.concat(s.qs), []);
  const pick = (t) => qs.filter((q) => q.t === t).map((q) => a[q.id]).find((v) => flat(v).trim());
  const prefer = qs.find((q) => q.t === 'many' && Array.isArray(q.opts) && q.opts.includes('Telegram') && q.opts.includes('WhatsApp'));
  return {
    tg: x.username ? String(x.username) : '', tgId: String(x.tg || ''),
    phone: phoneOf(pick('tel')), email: one(pick('email'), 120), link: linkOf(pick('url')), linkText: one(pick('url'), 200),
    prefer: prefer && Array.isArray(a[prefer.id]) ? a[prefer.id].map((v) => one(v, 40)) : [],
  };
}
async function peopleOf(project) {
  const forms = join.forms().filter((f) => !join.isCard(f) && join.serves(f, project));
  const out = [], used = [];
  for (const f of forms) {
    const list = (await join.entries(f)).filter((d) => d.data.project === project);
    if (!list.length && used.length) continue;
    used.push({ id: f.id, title: f.title, steps: f.steps.map((s) => ({ title: s.title || '', part: s.part || '', qs: s.qs.map((q) => ({ id: q.id, label: q.label, t: q.t })) })) });
    for (const d of list) {
      const x = d.data, a = isObj(x.answers) ? x.answers : {};
      out.push({ id: d.id, form: f.id, tg: String(x.tg || ''), name: one(x.name || flat(a['1.1']) || (x.username ? '@' + x.username : 'Без имени'), 120), username: x.username || '',
        at: x.at || '', u: x.u || '', more: !!x.more, answers: a, contact: contactOf(f, a, x) });
    }
  }
  return { forms: used, people: out.sort((p, q) => String(q.at).localeCompare(String(p.at))) };
}

/* ---------- what the team keeps ---------- */
const clean = (d) => ({
  people: isObj(d.people) ? d.people : {},
  tasks: Array.isArray(d.tasks) ? d.tasks.filter(isObj) : [],
  tpl: typeof d.tpl === 'string' ? d.tpl : '',
  log: Array.isArray(d.log) ? d.log.slice(-MAX_LOG) : [],
});
async function keptOf(project) { const doc = await db.getDoc('desks', project); return clean(doc ? doc.data : {}); }

async function stateOf(project, user) {
  const p = await db.getDoc('projects', project), team = await teamOf(project), k = await keptOf(project), { forms, people } = await peopleOf(project);
  const ids = new Set(people.map((x) => x.id));
  people.forEach((x) => { const s = isObj(k.people[x.id]) ? k.people[x.id] : {}; x.stage = STAGES.includes(s.stage) ? s.stage : 'new'; x.note = s.note || ''; x.noteBy = s.by || ''; x.noteAt = s.at || ''; });
  return {
    project: { id: project, name: String((p && p.data.name) || '') },
    me: { id: user.id, name: nameIn(team, user.id) || 'Вы', owner: user.role === 'owner' },
    team, forms, people, tpl: k.tpl,
    tasks: k.tasks.map((t) => Object.assign({}, t, { person: ids.has(t.person) ? t.person : '' })),
    log: k.log.slice(-30).reverse(),
  };
}

/* ---------- changes ---------- */
const newId = () => 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
function taskFrom(body, team, cur) {
  const t = Object.assign({}, cur || {});
  if (body.title !== undefined) t.title = one(body.title, 200);
  if (body.notes !== undefined) t.notes = many(body.notes, 2000);
  if (body.who !== undefined) { const w = String(body.who || ''); if (w && !team.some((x) => x.id === w)) return { error: 'Этого человека нет среди координаторов проекта' }; t.who = w; }
  if (body.due !== undefined) { const d = String(body.due || ''); if (d && !DATE_RE.test(d)) return { error: 'Срок: дата в виде ГГГГ-ММ-ДД' }; t.due = d; }
  if (body.status !== undefined) { if (!STATUS.includes(body.status)) return { error: 'Непонятный статус' }; t.status = body.status; }
  if (body.person !== undefined) { const pr = String(body.person || ''); if (pr && !ID_RE.test(pr)) return { error: 'Непонятный человек' }; t.person = pr; }
  if (!t.title) return { error: 'Напишите, что нужно сделать' };
  return { task: t };
}

// One change from the page. Returns { state } or { error } in the words the page shows, and what the bot must say.
async function change(project, user, body) {
  const team = await teamOf(project), myName = nameIn(team, user.id) || 'Координатор', at = new Date().toISOString();
  const { people } = await peopleOf(project), personName = (id) => { const x = people.find((p) => p.id === id); return x ? x.name : ''; };
  let err = null;
  const tell = [];
  await db.mutateDoc('desks', project, (d) => {
    const s = clean(d);
    s.log = Array.isArray(d.log) ? d.log : [];
    const note = (text) => { s.log.push({ at, by: myName, text: one(text, 240) }); s.log = s.log.slice(-MAX_LOG); };
    const op = String(body.op || '');
    if (op === 'person') {
      const id = String(body.id || '');
      if (!people.some((x) => x.id === id)) { err = 'Такого человека нет в анкетах проекта'; return d; }
      const cur = isObj(s.people[id]) ? s.people[id] : {}, next = Object.assign({}, cur);
      if (body.stage !== undefined) { if (!STAGES.includes(body.stage)) { err = 'Непонятный этап'; return d; } next.stage = body.stage; }
      if (body.note !== undefined) next.note = many(body.note, 2000);
      next.at = at; next.by = myName;
      if (next.stage !== cur.stage) note(personName(id) + ': этап «' + stageWord(next.stage) + '»');
      else if (next.note !== cur.note) note(personName(id) + ': заметка');
      s.people[id] = next;
    } else if (op === 'task-add') {
      if (s.tasks.length >= MAX_TASKS) { err = 'Задач уже ' + MAX_TASKS + ': удалите сделанные'; return d; }
      const r = taskFrom(Object.assign({ status: 'todo', who: user.id }, body), team, null);
      if (r.error) { err = r.error; return d; }
      const t = Object.assign(r.task, { id: newId(), by: user.id, byName: myName, at, u: at });
      s.tasks.push(t);
      note('Задача: ' + t.title + (t.who ? ' → ' + nameIn(team, t.who) : ''));
      if (t.who && t.who !== user.id) tell.push({ to: t.who, kind: 'new', task: t });
    } else if (op === 'task-set') {
      const i = s.tasks.findIndex((t) => t.id === body.id);
      if (i < 0) { err = 'Задача уже удалена'; return d; }
      const cur = s.tasks[i], r = taskFrom(body, team, cur);
      if (r.error) { err = r.error; return d; }
      const t = Object.assign(r.task, { u: at });
      if (t.status === 'done' && cur.status !== 'done') { t.doneAt = at; t.doneBy = myName; note('Сделано: ' + t.title); if (t.by && t.by !== user.id) tell.push({ to: t.by, kind: 'done', task: t }); }
      else if (t.status !== cur.status) note((t.status === 'doing' ? 'В работе: ' : 'Снова к выполнению: ') + t.title);
      if (t.who !== cur.who) { note('Ответственный ' + (nameIn(team, t.who) || 'не назначен') + ': ' + t.title); if (t.who && t.who !== user.id) tell.push({ to: t.who, kind: 'new', task: t }); }
      s.tasks[i] = t;
    } else if (op === 'task-del') {
      const t = s.tasks.find((x) => x.id === body.id);
      if (!t) { err = 'Задача уже удалена'; return d; }
      s.tasks = s.tasks.filter((x) => x.id !== body.id);
      note('Удалена задача: ' + t.title);
    } else if (op === 'tpl') {
      s.tpl = many(body.tpl, 1500);
      note('Шаблон первого сообщения');
    } else { err = 'Непонятное действие'; return d; }
    return s;
  });
  if (err) return { error: err };
  for (const m of tell) await notify(project, m, myName, team, personName).catch((e) => console.error('[desk] notify:', e.message));
  return { state: await stateOf(project, user) };
}

const WORDS = { new: 'Новый', wrote: 'Написали', replied: 'Ответил(а)', call: 'Созвон', deal: 'В деле', no: 'Не подходит' };
const stageWord = (s) => WORDS[s] || WORDS.new;

// The bot tells the person a task is theirs, or tells whoever gave it that it is done.
async function notify(project, m, by, team, personName) {
  if (!cfg.botToken) return;
  const p = await db.getDoc('projects', project), pn = String((p && p.data.name) || ''), t = m.task;
  const about = t.person && personName(t.person) ? '\nПо человеку: ' + esc(personName(t.person)) : '';
  const due = t.due ? '\nСрок: ' + esc(t.due.split('-').reverse().join('.')) : '';
  const text = m.kind === 'done'
    ? '✅ <b>' + esc(by) + '</b> отметил(а) задачу сделанной: «' + esc(t.title) + '» (' + esc(pn) + ').'
    : '📌 Новая задача от <b>' + esc(by) + '</b> в проекте «' + esc(pn) + '»:\n<b>' + esc(t.title) + '</b>' + due + about + (t.notes ? '\n\n' + esc(t.notes.slice(0, 600)) : '');
  const markup = https() ? { inline_keyboard: [[{ text: 'Открыть задачи', web_app: { url: pageUrl(project, 'tasks') } }]] } : undefined;
  await T.tg('sendMessage', { chat_id: m.to, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: markup });
}

/* ---------- routes ---------- */
function routes(app, limiter) {
  app.get('/desk/:project', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.sendFile(PAGE);
  });
  const gate = async (req, res) => {
    const id = String(req.params.project || '');
    if (!ID_RE.test(id)) { res.status(404).json({ error: 'no_project' }); return null; }
    const user = await userOf(req);
    if (!user) { res.status(401).json({ error: 'unauthorized' }); return null; }
    const p = await db.getDoc('projects', id);
    if (!p) { res.status(404).json({ error: 'no_project' }); return null; }
    if (!auth.manages(user, id)) { res.status(403).json({ error: 'forbidden' }); return null; }
    return { id, user };
  };
  const json = express.json({ limit: '32kb' });
  // POST, so that the initData of Telegram travels in the body and never in an address
  app.post('/api/desk/:project/state', limiter(120, 60000), json, async (req, res, next) => {
    try {
      const g = await gate(req, res); if (!g) return;
      res.setHeader('Cache-Control', 'no-store');
      res.json(await stateOf(g.id, g.user));
    } catch (e) { next(e); }
  });
  app.post('/api/desk/:project/change', limiter(120, 60000), json, async (req, res, next) => {
    try {
      const g = await gate(req, res); if (!g) return;
      const r = await change(g.id, g.user, isObj(req.body) ? req.body : {});
      if (r.error) return res.status(400).json({ error: r.error });
      res.json(r.state);
    } catch (e) { next(e); }
  });
  // a copy of the answers: written down in the journal, like the files of the onboarding
  app.post('/api/desk/:project/copied', limiter(60, 60000), json, async (req, res, next) => {
    try {
      const g = await gate(req, res); if (!g) return;
      const n = Math.max(0, Math.min(10000, +(req.body && req.body.n) || 0));
      const team = await teamOf(g.id);
      journal.event('acc', 'Рабочий стол анкет: скопирована таблица (' + n + ' чел.)', g.user.role === 'owner' ? '' : nameIn(team, g.user.id));
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
}

module.exports = { routes, stateOf, change, peopleOf, teamOf, contactOf, phoneOf, pageUrl, STAGES };
