'use strict';
// A trip as a project with reminders. The owner or a coordinator sends the bot a .json file with the caption «/trip»:
// the file names the project, the legs of the way as events and the things to do as tasks. The bot makes the
// project if there is none with that name, and keeps every event and task under an id made from the project and the
// key given in the file, so a new file with the same keys updates them instead of adding copies.
//
// An event of a trip is set in the zone of the place where it happens (`zone`, «Asia/Kolkata» for a bus in India).
// The server keeps its date and time by the app's clock, as every event, and remembers the zone, so the reminder
// says the time as it is on the spot. A note (`note`) goes to the owner under the reminder: the booking, the place
// of boarding, what to have at hand.
//
// {
//   "project": "Поездка домой",
//   "zone": "Asia/Kolkata",                 // the zone of events that name none
//   "why": "…", "link": "https://…",        // optional: the description of the project and a link to the guide
//   "rem": [180, 60],                       // optional: rules of events that name none (minutes before)
//   "events": [{ "key": "bus", "title": "…", "date": "2026-12-05", "time": "17:30", "zone": "…", "rem": [240, 60], "note": "…", "link": "…" }],
//   "tasks":  [{ "key": "ins", "title": "…", "due": "2026-12-07", "notes": "…", "done": false }]
// }
const crypto = require('crypto');
const db = require('./db');
const hub = require('./realtime');
const T = require('./telegram');
const clock = require('./clock');
const journal = require('./journal');
const remind = require('./remind');

let B = null; // what the bot lends: say, esc, projects, pname, me
const init = (ctx) => { B = ctx; };

const MAX_FILE = 100 * 1024, MAX_NOTE = 1500;
const KEY_RE = /^[a-z0-9][a-z0-9_.-]{0,31}$/i, DATE_RE = /^\d{4}-\d{2}-\d{2}$/, TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const one = (s, n) => String(s == null ? '' : s).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
// a note keeps its lines: the reminder shows it as written
const many = (s, n) => String(s == null ? '' : s).replace(/\u0000/g, '').replace(/\r/g, '').split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
const okLink = (s) => typeof s === 'string' && /^https?:\/\/\S+$/i.test(s);
const bad = (why) => Object.assign(new Error(why), { code: 'shape', why });

function shape(src) {
  if (!isObj(src)) throw bad('В файле должен быть объект JSON: { "project": …, "events": […] }');
  const t = { project: one(src.project, 80), why: one(src.why, 240), link: okLink(src.link) ? String(src.link).slice(0, 500) : '', zone: '', rem: remind.rules(src.rem), events: [], tasks: [] };
  if (!t.project) throw bad('Нет названия проекта: поле "project"');
  if (src.zone != null && src.zone !== '') { if (!clock.okZone(src.zone)) throw bad('Неизвестный часовой пояс "zone": ' + one(src.zone, 40)); t.zone = src.zone; }
  const seen = new Set(), key = (v, i, prefix, what) => {
    const k = v == null || v === '' ? prefix + (i + 1) : String(v);
    if (!KEY_RE.test(k)) throw bad(what + ': "key" из латинских букв, цифр, точки, дефиса или подчёркивания (до 32 знаков)');
    if (seen.has(prefix + k)) throw bad(what + ': "key" «' + k + '» повторяется');
    seen.add(prefix + k);
    return k;
  };
  for (const [i, e] of (Array.isArray(src.events) ? src.events : []).slice(0, 40).entries()) {
    const what = 'Событие №' + (i + 1);
    if (!isObj(e) || !one(e.title, 120)) throw bad(what + ': нужно поле "title"');
    if (!DATE_RE.test(String(e.date || ''))) throw bad(what + ' «' + one(e.title, 60) + '»: дата "date" в виде 2026-12-05');
    if (e.time != null && e.time !== '' && !TIME_RE.test(String(e.time))) throw bad(what + ' «' + one(e.title, 60) + '»: время "time" в виде 17:30');
    if (e.zone != null && e.zone !== '' && !clock.okZone(e.zone)) throw bad(what + ' «' + one(e.title, 60) + '»: неизвестный часовой пояс «' + one(e.zone, 40) + '»');
    t.events.push({ key: key(e.key, i, 'e', what), title: one(e.title, 120), date: e.date, time: e.time ? String(e.time) : '', zone: e.zone || t.zone,
      rem: e.rem == null ? t.rem : remind.rules(e.rem), note: many(e.note, MAX_NOTE), link: okLink(e.link) ? String(e.link).slice(0, 500) : '' });
  }
  for (const [i, x] of (Array.isArray(src.tasks) ? src.tasks : []).slice(0, 40).entries()) {
    const what = 'Задача №' + (i + 1);
    if (!isObj(x) || !one(x.title, 160)) throw bad(what + ': нужно поле "title"');
    if (x.due != null && x.due !== '' && !DATE_RE.test(String(x.due))) throw bad(what + ' «' + one(x.title, 60) + '»: срок "due" в виде 2026-12-05');
    t.tasks.push({ key: key(x.key, i, 't', what), title: one(x.title, 160), due: x.due || '', notes: many(x.notes, 2000), done: !!x.done });
  }
  if (!t.events.length && !t.tasks.length) throw bad('В файле нет ни событий "events", ни задач "tasks"');
  return t;
}
function parse(text) {
  let j;
  try { j = JSON.parse(String(text || '').replace(/^﻿/, '')); } catch (e) { throw bad('Файл не читается как JSON: ' + one(e.message, 120)); }
  return shape(j);
}

// The date and time of an event by the app's clock, from the date and time on the spot.
function toApp(e, appTz) {
  if (!e.time || !e.zone || e.zone === appTz) return { date: e.date, time: e.time };
  const p = clock.parts(clock.wallToMs(e.date, e.time, e.zone), appTz);
  return { date: p.d, time: p.t };
}
const idOf = (prefix, project, key) => prefix + crypto.createHash('sha1').update(project + '|' + key).digest('hex').slice(0, 12);

async function put(coll, id, data, by) {
  const old = await db.getDoc(coll, id), d = await db.setDoc(coll, id, Object.assign({}, old && old.data, data, { u: new Date().toISOString() }));
  hub.publish(coll, d.id, d.data, d.version, '', old && old.data);
  journal.note(old ? 'upd' : 'add', coll, d.id, d.data, old && old.data, by);
  return { d, fresh: !old };
}
// Saves the trip. Returns the project and how many records were made and changed.
async function save(t, by) {
  const appTz = await clock.appTz(), all = await db.listDocs('projects');
  let p = all.find((x) => one(x.data.name, 80).toLowerCase() === t.project.toLowerCase()), made = false;
  const at = new Date().toISOString();
  if (!p) {
    const order = all.reduce((m, x) => Math.max(m, +x.data.order || 0), 0) + 1;
    p = await db.setDoc('projects', 'p' + crypto.randomBytes(5).toString('hex'), { name: t.project, area: '', status: 'active', color: 0, why: t.why, next: '', hours: 0, people: '',
      links: t.link ? [{ t: 'Путеводитель', u: t.link }] : [], notes: '', show: '', game: { on: false }, master: { on: false }, order, u: at });
    hub.publish('projects', p.id, p.data, p.version);
    journal.note('add', 'projects', p.id, p.data, null, by);
    made = true;
  } else if (t.link && !(Array.isArray(p.data.links) ? p.data.links : []).some((l) => l && l.u === t.link)) {
    const old = p.data;
    p = await db.updateDoc('projects', p.id, { links: (Array.isArray(old.links) ? old.links : []).concat([{ t: 'Путеводитель', u: t.link }]).slice(0, 12), u: at });
    hub.publish('projects', p.id, p.data, p.version, '', old);
  }
  const n = { added: 0, updated: 0 };
  for (const e of t.events) {
    const w = toApp(e, appTz);
    const r = await put('events', idOf('tr', p.id, e.key), { title: e.title, project: p.id, date: w.date, time: w.time, repeat: '', until: '', call: '', link: e.link, rem: e.rem, zone: e.time ? e.zone : '', note: e.note }, by);
    n[r.fresh ? 'added' : 'updated']++;
  }
  for (const x of t.tasks) {
    const id = idOf('tt', p.id, x.key), old = await db.getDoc('tasks', id);
    // a task ticked off in the dashboard stays done: the file does not undo the owner's work
    const status = old && old.data.status === 'done' ? 'done' : x.done ? 'done' : (old && old.data.status) || 'todo';
    const r = await put('tasks', id, { title: x.title, project: p.id, status, due: x.due, time: '', milestone: '', notes: x.notes }, by);
    n[r.fresh ? 'added' : 'updated']++;
  }
  return { project: p, made, n, appTz };
}

function summary(t, r) {
  const esc = B.esc, lines = t.events.slice().sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time)).map((e) =>
    '• ' + remind.dayLabel(e.date) + (e.time ? ', ' + e.time : '') + ' — ' + esc(e.title) + (e.rem.length ? ' <i>(' + e.rem.map(short).join(', ') + ')</i>' : ' <i>(без напоминаний)</i>'));
  return (r.made ? 'Создал проект' : 'Обновил проект') + ' <b>' + esc(B.pname(r.project)) + '</b>: записей новых ' + r.n.added + ', обновлено ' + r.n.updated + '.\n\n' +
    (lines.length ? '<b>Напоминания</b> (время на месте):\n' + lines.join('\n') + '\n\n' : '') +
    (t.tasks.length ? 'Задач в проекте: ' + t.tasks.length + '.\n' : '') +
    'Новый файл с теми же ключами обновит эти записи, копий не будет.';
}
function short(m) { return m % 1440 === 0 ? 'за ' + m / 1440 + ' дн' : m % 60 === 0 ? 'за ' + m / 60 + ' ч' : 'за ' + m + ' мин'; }

async function fromFile(m) {
  const chat = m.chat.id, d = m.document;
  if (!/\.json$/i.test(String(d.file_name || '')) && !/json/.test(d.mime_type || '')) return B.say(chat, 'Поездку принимаю файлом .json с подписью /trip.');
  if ((+d.file_size || 0) > MAX_FILE) return B.say(chat, 'Файл больше 100 КБ.');
  let t;
  try { t = parse((await T.readFile(d.file_id, MAX_FILE)).toString('utf8')); }
  catch (e) { if (e.code !== 'shape') throw e; return B.say(chat, 'Поездку не сохранил. ' + B.esc(e.why) + '.'); }
  const r = await save(t, B.me().name || 'бот');
  journal.event('bulk', 'Поездка «' + t.project + '»: событий ' + t.events.length + ', задач ' + t.tasks.length, B.me().name || 'бот');
  return B.say(chat, summary(t, r));
}
module.exports = { init, fromFile, shape, parse, save, toApp, idOf };
