'use strict';
// The desk of a project: one page for the people who run it, to work through everybody who filled in the
// project's team form and to keep the tasks of that work.
//
// - The people: every answer of the team forms of the project (collection `joins`), with buttons that open a chat
//   with the person (Telegram, WhatsApp, a call, e-mail) and copy any answer. Next to each person the team keeps a
//   stage of the work («Написали», «Созвон», …) and a note.
// - Voice notes about a person: recorded on the page, kept as audio, turned into text by the speech-to-text
//   service of src/stt.js (STT_API_KEY). The text can be wrong, so the audio stays to listen to.
// - Learning: a short walk through the page that opens by itself until it is done (or switched off, which asks
//   twice), and a set of first simple tasks a coordinator gives a newcomer in one go.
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
const stt = require('./stt');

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
  const body = isObj(req.body) && !Buffer.isBuffer(req.body) ? req.body : {};
  // a recording travels as the body itself: its initData comes in a header
  const u = auth.checkInitData(body.initData || String(req.headers['x-telegram-init-data'] || ''));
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
// Every form of the project's family: the forms that serve it (the team form and the card form) and the forms whose
// id starts the same way (ecochakra, ecochakra-club, ecochakra-invest…), which may serve another project of the same brand.
const familyOf = (f) => String(f.id).split('-')[0];
function formsOf(project) {
  const all = join.forms(), mine = all.filter((f) => join.serves(f, project)), fam = new Set(mine.map(familyOf));
  const list = all.filter((f) => join.serves(f, project) || fam.has(familyOf(f)));
  // the team form first, then the other forms of the project, then the rest of the family
  const rank = (f) => (!join.isCard(f) && join.serves(f, project) ? 0 : join.serves(f, project) ? 1 : 2);
  return list.sort((x, y) => rank(x) - rank(y));
}
// a short name of a form for the chips: its "short", else the part after «:» in its title, with its kicker when two forms share a title
function shortOf(f, list) {
  if (f.short) return String(f.short).slice(0, 40);
  const t = String(f.title || f.id), i = t.indexOf(':'), base = i >= 0 ? t.slice(i + 1).trim() : 'Основная анкета';
  const name = base.charAt(0).toUpperCase() + base.slice(1);
  if (list.filter((x) => x.title === f.title).length < 2 || !f.kicker) return name;
  return name + ' · ' + String(f.kicker).replace(/^Анкета\s+/i, '');
}
async function peopleOf(project) {
  const forms = formsOf(project);
  const out = [], used = [], opens = {};
  for (const d of await db.listDocs('joinopens')) opens[d.id] = d.data;
  for (const f of forms) {
    const own = join.serves(f, project);
    // a form of this project: its answers given for this project; a form of the family elsewhere: all its answers
    const list = (await join.entries(f)).filter((d) => (own ? d.data.project === project || !d.data.project : true) && isObj(d.data.answers) && Object.keys(d.data.answers).length);
    if (!list.length && used.length) continue;
    used.push({ id: f.id, title: f.title, short: shortOf(f, forms), card: join.isCard(f), steps: f.steps.map((s) => ({ title: s.title || '', part: s.part || '', qs: s.qs.map((q) => ({ id: q.id, label: q.label, t: q.t })) })) });
    for (const d of list) {
      const x = d.data, a = isObj(x.answers) ? x.answers : {};
      out.push({ id: d.id, form: f.id, tg: String(x.tg || ''), name: one(x.name || flat(a['1.1']) || (x.username ? '@' + x.username : 'Без имени'), 120), username: x.username || '',
        at: x.at || '', u: x.u || '', more: !!x.more, answers: a, contact: contactOf(f, a, x), path: pathOf(f, x, a, opens[d.id], list) });
    }
  }
  return { forms: used, people: out.sort((p, q) => String(q.at).localeCompare(String(p.at))) };
}

/* ---------- the path of a person ---------- */
// Where a person came from and what happened since: the channel (see src/join.js), the bot opened by the form's link,
// the form, the word of the bot after it, the one question and the reply.
const chName = (id) => { const c = join.CHANNELS.find((x) => x[0] === id); return c ? c[1] : ''; };
function pathOf(f, x, a, open, list) {
  const host = x.by ? list.find((d) => d.data.tg === x.by) : null, ask = isObj(x.ask) ? x.ask : null;
  const ch = x.by ? 'ppl' : (open && open.src) || join.channelOf(f, a);
  return {
    ch, chName: chName(ch), by: host ? one(host.data.name || (host.data.username ? '@' + host.data.username : ''), 80) : '',
    opened: open ? open.at || '' : '', opens: open ? +open.n || 0 : 0,
    hi: x.hiAt || '', hiText: f.welcome && typeof f.welcome.text === 'string' ? one(f.welcome.text.split('\n')[0], 160) : '',
    ask: ask && ask.q ? { q: one(ask.q, 400), at: ask.at || '', a: many(ask.a || '', 2000), aAt: ask.aAt || '' } : null,
  };
}
// The whole way in for the project: those who opened the bot and stopped before the form, and the tagged links to post.
async function flowOf(project, forms, people) {
  const fam = new Set(forms.map((f) => f.id)), done = new Set(people.map((p) => p.id));
  const stuck = (await db.listDocs('joinopens')).filter((d) => fam.has(d.data.form) && !done.has(d.id) && (d.data.project === project || !join.serves(join.form(d.data.form), project)))
    .map((d) => ({ id: d.id, form: d.data.form, name: one(d.data.name || (d.data.username ? '@' + d.data.username : 'Без имени'), 120), username: d.data.username || '', at: d.data.at || '', u: d.data.u || '', n: +d.data.n || 0, ch: CH_OK.includes(d.data.src) ? d.data.src : '' }))
    .sort((p, q) => String(q.u).localeCompare(String(p.u)));
  const bot = botName(), links = [];
  if (bot) for (const l of (await db.listJoinLinks()).filter((x) => x.project === project && fam.has(x.form))) {
    links.push({ form: l.form, plain: 'https://t.me/' + bot + '?start=join_' + l.token,
      tagged: join.CHANNELS.filter((c) => c[0] !== 'ppl' && c[0] !== 'other').map((c) => ({ ch: c[0], name: c[1], url: 'https://t.me/' + bot + '?start=js_' + c[0] + '_' + l.token })) });
  }
  return { channels: join.CHANNELS.map((c) => ({ id: c[0], name: c[1] })), stuck, links };
}
const CH_OK = join.CHANNELS.map((c) => c[0]);
let botName = () => '';

/* ---------- what the team keeps ---------- */
const clean = (d) => ({
  people: isObj(d.people) ? d.people : {},
  tasks: Array.isArray(d.tasks) ? d.tasks.filter(isObj) : [],
  tpl: typeof d.tpl === 'string' ? d.tpl : '',
  learn: isObj(d.learn) ? d.learn : {},
  log: Array.isArray(d.log) ? d.log.slice(-MAX_LOG) : [],
});
async function keptOf(project) { const doc = await db.getDoc('desks', project); return clean(doc ? doc.data : {}); }

async function stateOf(project, user) {
  const p = await db.getDoc('projects', project), team = await teamOf(project), k = await keptOf(project), { forms, people } = await peopleOf(project);
  const ids = new Set(people.map((x) => x.id));
  people.forEach((x) => { const s = isObj(k.people[x.id]) ? k.people[x.id] : {}; x.stage = STAGES.includes(s.stage) ? s.stage : 'new'; x.note = s.note || ''; x.noteBy = s.by || ''; x.noteAt = s.at || ''; x.voices = Array.isArray(s.voices) ? s.voices.map(voiceView) : []; });
  return {
    project: { id: project, name: String((p && p.data.name) || '') },
    me: { id: user.id, name: nameIn(team, user.id) || 'Вы', owner: user.role === 'owner' },
    team, forms, people, tpl: k.tpl, stt: stt.enabled(), flow: await flowOf(project, forms, people),
    learn: learnView(k.learn[user.id]), starters: STARTERS.map((x) => x.title),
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
  const tell = [], gone = [];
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
    } else if (op === 'voice-del') {
      const id = String(body.id || ''), cur = isObj(s.people[id]) ? s.people[id] : null;
      const v = cur && Array.isArray(cur.voices) ? cur.voices.find((x) => x && x.id === body.voice) : null;
      if (!v) { err = 'Заметка уже удалена'; return d; }
      cur.voices = cur.voices.filter((x) => x !== v);
      gone.push(v.file);
      note(personName(id) + ': удалена голосовая заметка');
    } else if (op === 'learn') {
      const st = String(body.step || ''), off = body.off;
      const me = isObj(s.learn[user.id]) ? s.learn[user.id] : { steps: {} };
      if (!isObj(me.steps)) me.steps = {};
      if (st) { if (!LEARN.includes(st)) { err = 'Непонятный шаг'; return d; } if (!me.steps[st]) me.steps[st] = at; }
      if (typeof off === 'boolean' && off !== !!me.off) { me.off = off; note(off ? 'Обучение больше не показывается само' : 'Обучение снова показывается'); }
      if (body.reset === true) { me.steps = {}; me.off = false; }
      s.learn[user.id] = me;
    } else if (op === 'starter') {
      const w = String(body.who || '');
      if (!team.some((x) => x.id === w)) { err = 'Этого человека нет среди координаторов проекта'; return d; }
      const have = new Set(s.tasks.filter((t) => t.who === w && t.starter).map((t) => t.starter)), made = [];
      STARTERS.forEach((x, i) => {
        if (have.has(x.key) || s.tasks.length >= MAX_TASKS) return;
        const t = { id: newId() + i, title: x.title, notes: x.notes, who: w, due: dayAhead(x.days), status: 'todo', person: '', starter: x.key, by: user.id, byName: myName, at, u: at };
        s.tasks.push(t); made.push(t);
      });
      if (!made.length) { err = 'Задачи на знакомство у этого человека уже есть'; return d; }
      note('Задачи на знакомство (' + made.length + ') → ' + nameIn(team, w));
      if (w !== user.id) tell.push({ to: w, kind: 'starter', tasks: made });
    } else if (op === 'tpl') {
      s.tpl = many(body.tpl, 1500);
      note('Шаблон первого сообщения');
    } else { err = 'Непонятное действие'; return d; }
    return s;
  });
  if (err) return { error: err };
  for (const f of gone) if (f) await db.deleteFile(f).catch((e) => console.error('[desk] voice file:', e.message));
  for (const m of tell) await notify(project, m, myName, team, personName).catch((e) => console.error('[desk] notify:', e.message));
  return { state: await stateOf(project, user) };
}

/* ---------- learning ---------- */
// the steps of the walk through the page; the page marks a step when the person really does it
const LEARN = ['card', 'filter', 'write', 'stage', 'note', 'copy', 'task', 'done'];
const learnView = (x) => ({ steps: isObj(x) && isObj(x.steps) ? x.steps : {}, off: !!(isObj(x) && x.off), all: LEARN });
// first simple tasks for a newcomer: each one makes them use one part of the page for real
const STARTERS = [
  { key: 'learn', days: 1, title: 'Пройди обучение на рабочем столе', notes: 'Оно открывается само. Если закрыл(а): вкладка «Как работать» → «Начать обучение».' },
  { key: 'card', days: 1, title: 'Открой карточку любого человека, скопируй всю анкету и пришли её мне в Telegram', notes: 'Кнопка «Скопировать всю анкету» внизу карточки.' },
  { key: 'filter', days: 1, title: 'Найди фильтром всех мастеров и пришли мне их таблицу', notes: '«Все ответы» → «Ремесленник / мастер», затем «Скопировать таблицу». Вставь в чат или в Google Таблицу.' },
  { key: 'write', days: 2, title: 'Напиши трём людям с этапом «Новый»', notes: 'Кнопка Telegram или WhatsApp в карточке. Проверь, что этап сам стал «Написали».' },
  { key: 'self', days: 2, title: 'Поставь себе задачу «Перезвонить» по одному человеку со сроком на завтра', notes: 'В карточке человека: «Задача по этому человеку».' },
  { key: 'voice', days: 3, title: 'После первого ответа запиши голосовую заметку с итогом разговора', notes: 'В карточке человека «Записать». Проверь расшифровку и добавь её в заметку кнопкой «В заметку». Поставь этап «Ответил(а)» или «Созвон».' },
  { key: 'close', days: 3, title: 'Отметь сделанными все задачи на знакомство', notes: 'Кружок слева от задачи. Мне будет приходить сообщение о каждой.' },
];
// a date n days from today in the time zone of the app (APP_TZ), as YYYY-MM-DD
function dayAhead(n) { return new Intl.DateTimeFormat('en-CA', { timeZone: cfg.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + n * 86400000)); }

/* ---------- voice notes ---------- */
const MAX_AUDIO = '12mb', MAX_VOICES = 40, VOICE_RE = /^v[a-z0-9]{4,24}$/;
const AUDIO = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'mp4', 'audio/x-m4a': 'm4a', 'audio/m4a': 'm4a', 'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav', 'audio/flac': 'flac', 'video/webm': 'webm', 'video/mp4': 'mp4' };
// the name the speech-to-text service gets: it knows a file by its extension
const audioName = (mime) => 'audio.' + (AUDIO[String(mime || '').split(';')[0].trim().toLowerCase()] || 'webm');
const voiceView = (v) => ({ id: v.id, file: v.file, at: v.at || '', by: v.by || '', sec: +v.sec || 0, text: v.text || '', error: v.error || '' });
const STT_WORDS = { not_declared: 'Расшифровка не подключена на сервере', not_granted: 'Сервис расшифровки не принял ключ', rate_limited: 'Сервис расшифровки занят, попробуйте позже', too_large: 'Запись слишком длинная для расшифровки', empty: 'В записи не слышно слов', upstream: 'Сервис расшифровки не ответил' };

async function addVoice(project, user, personId, type, buf, sec) {
  const mime = String(type || '').split(';')[0].trim().toLowerCase();
  if (!Buffer.isBuffer(buf) || buf.length < 600) return { error: 'Запись пустая' };
  if (!AUDIO[mime]) return { error: 'Это не аудио' };
  const { people } = await peopleOf(project), who = people.find((x) => x.id === personId);
  if (!who) return { error: 'Такого человека нет в анкетах проекта' };
  const team = await teamOf(project), myName = nameIn(team, user.id) || 'Координатор';
  const file = await db.putFile(mime, buf, user.id);
  const r = await stt.transcribe(buf, audioName(mime));
  const at = new Date().toISOString(), v = { id: 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), file, at, by: myName, sec: Math.max(0, Math.min(3600, Math.round(sec) || 0)) };
  if (r.text) v.text = r.text.slice(0, 6000); else v.error = r.error || 'upstream';
  let full = false;
  await db.mutateDoc('desks', project, (d) => {
    const s = clean(d);
    s.log = Array.isArray(d.log) ? d.log : [];
    const cur = isObj(s.people[personId]) ? s.people[personId] : {};
    const list = Array.isArray(cur.voices) ? cur.voices : [];
    if (list.length >= MAX_VOICES) { full = true; return d; }
    cur.voices = list.concat([v]);
    s.people[personId] = cur;
    s.log.push({ at, by: myName, text: one(who.name + ': голосовая заметка', 240) }); s.log = s.log.slice(-MAX_LOG);
    return s;
  });
  if (full) { await db.deleteFile(file).catch(() => {}); return { error: 'У человека уже ' + MAX_VOICES + ' голосовых заметок: удалите старые' }; }
  return { state: await stateOf(project, user) };
}

// a recording the service did not hear the first time (no key yet, the service was busy): try again
async function voiceAgain(project, user, personId, voiceId) {
  if (!VOICE_RE.test(voiceId)) return { error: 'Заметка уже удалена' };
  const k = await keptOf(project), cur = isObj(k.people[personId]) ? k.people[personId] : {};
  const v = Array.isArray(cur.voices) ? cur.voices.find((x) => x && x.id === voiceId) : null;
  if (!v) return { error: 'Заметка уже удалена' };
  const f = await db.getFile(v.file);
  if (!f) return { error: 'Запись не нашлась' };
  const r = await stt.transcribe(f.bytes, audioName(f.mime));
  if (!r.text) return { error: STT_WORDS[r.error] || STT_WORDS.upstream };
  await db.mutateDoc('desks', project, (d) => {
    const s = clean(d), c = isObj(s.people[personId]) ? s.people[personId] : {};
    (Array.isArray(c.voices) ? c.voices : []).forEach((x) => { if (x && x.id === voiceId) { x.text = r.text.slice(0, 6000); delete x.error; } });
    return Object.assign({}, d, s);
  });
  return { state: await stateOf(project, user) };
}

const WORDS = { new: 'Новый', wrote: 'Написали', replied: 'Ответил(а)', call: 'Созвон', deal: 'В деле', no: 'Не подходит' };
const stageWord = (s) => WORDS[s] || WORDS.new;

// The bot tells the person a task is theirs, or tells whoever gave it that it is done.
async function notify(project, m, by, team, personName) {
  if (!cfg.botToken) return;
  const p = await db.getDoc('projects', project), pn = String((p && p.data.name) || ''), t = m.task || {};
  if (m.kind === 'starter') {
    const text = '👋 <b>' + esc(by) + '</b> дал(а) тебе задачи на знакомство с рабочим столом проекта «' + esc(pn) + '»:\n\n' +
      m.tasks.map((x, i) => (i + 1) + '. ' + esc(x.title)).join('\n') + '\n\nНачни с обучения: оно откроется само, когда ты зайдёшь на рабочий стол.';
    const markup = https() ? { inline_keyboard: [[{ text: 'Открыть рабочий стол', web_app: { url: pageUrl(project, 'tasks') } }]] } : undefined;
    return T.tg('sendMessage', { chat_id: m.to, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: markup });
  }
  const about = t.person && personName(t.person) ? '\nПо человеку: ' + esc(personName(t.person)) : '';
  const due = t.due ? '\nСрок: ' + esc(t.due.split('-').reverse().join('.')) : '';
  const text = m.kind === 'done'
    ? '✅ <b>' + esc(by) + '</b> отметил(а) задачу сделанной: «' + esc(t.title) + '» (' + esc(pn) + ').'
    : '📌 Новая задача от <b>' + esc(by) + '</b> в проекте «' + esc(pn) + '»:\n<b>' + esc(t.title) + '</b>' + due + about + (t.notes ? '\n\n' + esc(t.notes.slice(0, 600)) : '');
  const markup = https() ? { inline_keyboard: [[{ text: 'Открыть задачи', web_app: { url: pageUrl(project, 'tasks') } }]] } : undefined;
  await T.tg('sendMessage', { chat_id: m.to, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: markup });
}

/* ---------- routes ---------- */
function routes(app, limiter, nameOfBot) {
  if (nameOfBot) botName = nameOfBot;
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
  // a voice note about a person: the recording is the body (audio/*), the person is in the address
  app.post('/api/desk/:project/voice/:person', limiter(30, 60000), express.raw({ type: () => true, limit: MAX_AUDIO }), async (req, res, next) => {
    try {
      const g = await gate(req, res); if (!g) return;
      const r = await addVoice(g.id, g.user, String(req.params.person || ''), String(req.headers['content-type'] || ''), req.body, +req.headers['x-duration'] || 0);
      if (r.error) return res.status(r.status || 400).json({ error: r.error });
      res.json(r.state);
    } catch (e) { next(e); }
  });
  // the recording to listen to: only for those who open the desk, and only a recording of this desk
  app.post('/api/desk/:project/voice-file', limiter(120, 60000), json, async (req, res, next) => {
    try {
      const g = await gate(req, res); if (!g) return;
      const file = String((req.body && req.body.file) || ''), k = await keptOf(g.id);
      const ours = Object.values(k.people).some((x) => isObj(x) && Array.isArray(x.voices) && x.voices.some((v) => v && v.file === file));
      const f = ours ? await db.getFile(file) : null;
      if (!f) return res.status(404).json({ error: 'no_file' });
      res.setHeader('Content-Type', f.mime);
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(f.bytes);
    } catch (e) { next(e); }
  });
  app.post('/api/desk/:project/voice-again', limiter(30, 60000), json, async (req, res, next) => {
    try {
      const g = await gate(req, res); if (!g) return;
      const r = await voiceAgain(g.id, g.user, String((req.body && req.body.person) || ''), String((req.body && req.body.voice) || ''));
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

module.exports = { routes, stateOf, change, peopleOf, teamOf, contactOf, phoneOf, pageUrl, addVoice, audioName, STAGES, LEARN, STARTERS };
