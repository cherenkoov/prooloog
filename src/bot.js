'use strict';
// The Telegram bot: opens the dashboard, signs people in, saves client replies for review, keeps backups.
const { AsyncLocalStorage } = require('node:async_hooks');
const cfg = require('./config');
const db = require('./db');
const auth = require('./auth');
const hub = require('./realtime');
const T = require('./telegram');
const clock = require('./clock');
const groups = require('./groups');
const journal = require('./journal');
const i18n = require('./i18n');
const asks = require('./session');
const companion = require('./companion');
const ai = require('./ai');
const mcp = require('./mcp');
const usage = require('./usage');
const remind = require('./remind');
const join = require('./join');
const google = require('./google');
const notes = require('./notes');
const calls = require('./calls');
const stt = require('./stt');
const digest = require('./digest');
const attend = require('./attend');
const offer = require('./offer');
const coins = require('./coins');
const pmap = require('./map');
const master = require('./master');
const trip = require('./trip');
const desk = require('./desk');
const ipath = require('./path');
const world = require('./world');
const kit = require('./kit');
const meet = require('./meetbot');
const artumi = require('./artumi');

let botName = '', botId = 0, botReadsAll = false;

const https = () => /^https:\/\//.test(cfg.baseUrl);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const now = () => Math.floor(Date.now() / 1000);
const day = (unix, tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz || cfg.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date((unix || now()) * 1000));
const appTz = clock.appTz;
const kb = (rows) => ({ inline_keyboard: rows });
const openBtn = (text, path) => (https() ? [{ text, web_app: { url: cfg.baseUrl + (path || '/') } }] : null);
const say = (chat, html, markup) => T.tg('sendMessage', { chat_id: chat, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: markup });
const UNSUPPORTED = 'Пока понимаю текст, пересланные сообщения, голосовые, аудио и файлы .txt.';

/* ---------- projects ---------- */
const pname = (p) => String((p && p.data && p.data.name) || 'Без названия');
// Who the bot is talking to in a private chat. The bot works for the whole team, not for the owner alone:
// the owner has every project, a coordinator or an editor has the projects of their access, and inside those
// the bot does for them what the dashboard lets them do. Set for the time one message or button is handled.
const actor = new AsyncLocalStorage();
const me = () => actor.getStore() || { id: '', role: 'owner', scope: null, name: '' };
const isLead = () => me().role === 'owner' || me().role === 'manager';
async function actorOf(from, role) {
  const m = role === 'owner' ? null : await db.getMember(String(from.id));
  return { id: String(from.id), role, scope: m && Array.isArray(m.projects) ? m.projects : null, name: role === 'owner' ? '' : auth.fullName(from) || (from.username ? '@' + from.username : 'участник') };
}
// the projects of the person the bot is talking to; outside a private chat, all of them
async function projects() {
  const rank = { active: 0, idea: 1, paused: 2, done: 3 };
  const r = (p) => (rank[p.data.status] === undefined ? 1 : rank[p.data.status]);
  const all = (await db.listDocs('projects')).sort((a, b) => r(a) - r(b) || (+a.data.order || 0) - (+b.data.order || 0)), a = actor.getStore();
  return a && a.scope ? all.filter((p) => a.scope.includes(p.id)) : all;
}
const mine = (pid) => { const a = me(); return !a.scope || a.scope.includes(pid); };
// what the bot says when somebody asks for more than their level gives: it names who can, not «only the owner»
const LEADS_ONLY = 'Это делают координаторы проекта. Тебе в боте доступны дэшборд, /login и сохранение сообщений клиентов в проект.';
const TRIP_HOW = 'Поездка с напоминаниями: пришли файл .json с подписью /trip. В файле проект ("project"), события дороги ("events": название, дата, время на месте, часовой пояс "zone", напоминания "rem" в минутах, заметка "note") и задачи ("tasks"). Я создам проект и буду напоминать о каждом участке с заметкой: бронь, место посадки, что взять. Новый файл с теми же ключами обновит записи.';
const WHOLE_ONLY = 'Эта команда относится ко всему дэшборду, а не к одному проекту (копии данных, подключения, сессии с Claude, доступ ко всем проектам), поэтому в боте она тебе не открыта. То, что касается твоих проектов, делается в дэшборде.';
const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/gi, ' ').trim();
const stem = (w) => w.slice(0, Math.max(4, w.length - 2));
function tokensOf(p) { return (norm(pname(p)) + ' ' + norm(p.id.replace(/^p-/, ''))).split(' ').filter(Boolean); }
const hit = (t, toks) => toks.some((w) => w === t || (t.length >= 3 && w.startsWith(stem(t))) || (w.length >= 4 && t.startsWith(stem(w))));
// Finds the project a few words point at: «индия» -> «Кастинги в Индии». strict: every word must fit.
function matchProject(query, list, strict) {
  const qn = norm(query);
  if (!qn) return { best: null, cands: [] };
  const qt = qn.split(' ').filter((t) => t.length >= 2);
  const scored = [];
  for (const p of list) {
    const toks = tokensOf(p), name = norm(pname(p));
    let s = 0;
    if (name === qn) s += 20;
    else if (name.includes(qn)) s += 8;
    const hits = qt.filter((t) => hit(t, toks)).length;
    s += hits * 2;
    if (strict && hits < qt.length && name !== qn) continue;
    if (s > 0) scored.push({ p, s });
  }
  scored.sort((a, b) => b.s - a.s);
  const best = scored.length && (scored.length === 1 || scored[0].s > scored[1].s) ? scored[0].p : null;
  return { best, cands: scored.map((x) => x.p) };
}
function projectKb(list, cands) {
  const seen = new Set(), order = [];
  for (const p of (cands || []).concat(list)) { if (!seen.has(p.id)) { seen.add(p.id); order.push(p); } }
  const rows = [];
  order.filter((p) => Buffer.byteLength('p:' + p.id) <= 64).slice(0, 12).forEach((p, i) => {
    const b = { text: pname(p).slice(0, 30), callback_data: 'p:' + p.id };
    if (i % 2) rows[rows.length - 1].push(b); else rows.push([b]);
  });
  rows.push([{ text: 'Отмена', callback_data: 'x' }]);
  return kb(rows);
}

/* ---------- reading a message ---------- */
// «от Ravi, индия: текст» or «Ravi, индия» on the first line. Without «от» the second part must be a project.
function parseHeader(text, list) {
  const t = String(text || '');
  const nl = t.indexOf('\n');
  const first = (nl < 0 ? t : t.slice(0, nl)).trim(), rest = nl < 0 ? '' : t.slice(nl + 1);
  let m = /^от\s+(.{1,60}?)\s*,\s*([^:]{2,60}?)\s*(?::\s*(.*))?$/i.exec(first);
  const explicit = !!m;
  if (!m && first.length <= 90) m = /^(@?[^\s,:][^,:]{0,40}?)\s*,\s*([^:]{2,60}?)\s*(?::\s*(.*))?$/.exec(first);
  if (!m) return null;
  const mp = matchProject(m[2], list, !explicit);
  if (!explicit && !mp.best) return null;
  return {
    from: m[1].trim().slice(0, 60), projectQuery: m[2].trim(), project: mp.best ? mp.best.id : '', cands: mp.cands,
    body: [(m[3] || '').trim(), rest.trim()].filter(Boolean).join('\n'),
  };
}
function draftFrom(m, tz) {
  const o = m.forward_origin;
  const d = { mid: m.message_id, date: day(o && o.date ? o.date : m.date, tz), text: String(m.text || m.caption || '').slice(0, 12000), from: '', fromUser: '', fwd: !!o };
  if (o) {
    if (o.type === 'user' && o.sender_user) { d.from = auth.fullName(o.sender_user); d.fromUser = o.sender_user.username || ''; }
    else if (o.type === 'hidden_user') d.from = String(o.sender_user_name || '').slice(0, 80);
    else if (o.type === 'chat' && o.sender_chat) d.from = String(o.sender_chat.title || '').slice(0, 80);
    else if (o.type === 'channel' && o.chat) d.from = String(o.chat.title || '').slice(0, 80);
  }
  if (m.voice) d.file = { kind: 'audio', tg: m.voice.file_id, name: 'Голосовое ' + d.date + '.ogg', dur: +m.voice.duration || 0 };
  else if (m.audio) d.file = { kind: 'audio', tg: m.audio.file_id, name: String(m.audio.file_name || m.audio.title || 'Аудио').slice(0, 80), dur: +m.audio.duration || 0 };
  return d;
}

/* ---------- saving ---------- */
// A client reply is stored at once and tied to a project. The project itself is never touched here:
// that happens in the dashboard, after the owner has reviewed the message.
async function saveMessage(draft, projectId) {
  const contacts = await db.listDocs('contacts');
  const uname = String(draft.fromUser || (/^@/.test(draft.from || '') ? draft.from.slice(1) : '')).toLowerCase();
  const nm = norm(draft.from);
  const c = contacts.find((x) => (uname && String(x.data.tg || '').replace(/^@/, '').toLowerCase() === uname) || (nm && norm(x.data.name) === nm));
  const id = 'gt' + draft.mid;
  const data = {
    project: projectId, contact: c ? c.id : '', from: draft.from || (uname ? '@' + uname : ''), text: draft.text || '', summary: '',
    date: draft.date, channel: 'tg', review: 'pending', proposal: null, applied: [], src: 'bot', u: new Date().toISOString(),
  };
  if (me().name) data.by = me().name;   // a team member brought it, not the owner
  if (draft.file) data.file = draft.file;
  const doc = await db.setDoc('messages', id, data);
  hub.publish('messages', id, doc.data, doc.version);
  journal.note('add', 'messages', id, doc.data, null, me().name || 'бот');
  return id;
}
async function finish(chat, uid, draft, projectId, reply) {
  const p = (await projects()).find((x) => x.id === projectId);
  await db.setState(uid, {});
  if (!p) return (reply || say)(chat, 'Этого проекта уже нет. Пришли сообщение ещё раз и выбери другой.');
  const id = await saveMessage(draft, projectId), a = me();
  if (draft.file && draft.file.kind === 'audio' && !draft.text) stt.later(id);
  const html = 'Сохранил в проект <b>' + esc(pname(p)) + '</b>' + (draft.from ? ' от <b>' + esc(draft.from) + '</b>' : '') + '.\n' +
    (draft.file && draft.file.kind === 'audio' && !draft.text ? (stt.enabled() ? 'Расшифровка голосового появится в сообщении в течение минуты.\n' : 'Это аудио без расшифровки: текст можно вписать в дэшборде.\n') : '') +
    (isLead() ? 'Сам проект не менялся: сообщение ждёт ревью' + (a.role === 'owner' ? '.' : ', подтвердить изменения можешь ты или другой координатор.') : 'Сам проект не менялся: сообщение ждёт ревью. Его подтверждают координаторы проекта, им я написал.');
  // the others who run the project hear that something waits for them
  if (a.role !== 'owner') await join.tell(projectId, a.id, '<b>' + esc(a.name) + '</b> сохранил(а) в проект <b>' + esc(pname(p)) + '</b> сообщение' + (draft.from ? ' от <b>' + esc(draft.from) + '</b>' : '') + '. Оно ждёт ревью в дэшборде.').catch(() => {});
  const b = isLead() ? openBtn('Открыть ревью', '/?open=msg-' + id) : null;
  return (reply || say)(chat, html, b ? kb([b]) : undefined);
}

async function route(m, draft, headerText) {
  const chat = m.chat.id, uid = m.from.id, list = await projects(), st = await db.getState(uid);
  const hdr = headerText ? parseHeader(headerText, list) : null;
  if (hdr) {
    if (headerText === draft.text) draft.text = hdr.body;
    draft.from = hdr.from;
    if (!draft.text && !draft.file) {
      if (hdr.project) {
        await db.setState(uid, { hdr: { from: hdr.from, project: hdr.project, until: now() + 600 } });
        return say(chat, 'Жду сообщение или голосовое от <b>' + esc(hdr.from) + '</b> для проекта <b>' + esc(pname(list.find((p) => p.id === hdr.project))) + '</b>. Перешли его в ближайшие 10 минут.', kb([[{ text: 'Отмена', callback_data: 'x' }]]));
      }
      await db.setState(uid, { hdrPending: { from: hdr.from, until: now() + 600 }, want: 'project' });
      return say(chat, 'Не нашёл проект «' + esc(hdr.projectQuery) + '». Выбери проект, и я подожду сообщение от <b>' + esc(hdr.from) + '</b>:', projectKb(list, hdr.cands));
    }
    if (hdr.project) return finish(chat, uid, draft, hdr.project);
    await db.setState(uid, { draft, want: 'project' });
    return say(chat, 'Не нашёл проект «' + esc(hdr.projectQuery) + '». В какой сохранить?', projectKb(list, hdr.cands));
  }
  if (st.hdr && st.hdr.until > now()) {
    if (st.hdr.from) draft.from = st.hdr.from;
    return finish(chat, uid, draft, st.hdr.project);
  }
  if (draft.fwd || draft.file) {
    await db.setState(uid, { draft, want: 'project' });
    return say(chat, (draft.from ? 'От: <b>' + esc(draft.from) + '</b>\n' : '') + 'В какой проект сохранить?', projectKb(list, []));
  }
  await db.setState(uid, { draft, want: 'kind' });
  return say(chat, 'Что сделать с этим текстом?', kb([[{ text: 'Ответ клиента', callback_data: 'k:m' }].concat(!me().scope || me().scope.length === 1 ? [{ text: 'Во входящие', callback_data: 'k:i' }] : [])].concat(ai.enabled() && me().role === 'owner' ? [[{ text: 'Спросить Claude', callback_data: 'k:a' }]] : [], [[{ text: 'Отмена', callback_data: 'x' }]])));
}
async function intake(m) {
  // a session with Claude is open: the text goes there, a forwarded message goes with its author
  if (m.text && me().role === 'owner' && (await asks.active())) {
    const d = m.forward_origin ? draftFrom(m, await appTz()) : null;
    return askClaude(m.chat.id, m.from.id, d ? 'Пересланное сообщение' + (d.from ? ' от ' + d.from : '') + ':\n' + d.text : m.text);
  }
  const draft = draftFrom(m, await appTz());
  if (!draft.text && !draft.file) return say(m.chat.id, UNSUPPORTED);
  return route(m, draft, draft.fwd ? '' : draft.text);
}

/* ---------- files: text, backups ---------- */
async function onDocument(m, cmd) {
  const d = m.document, name = String(d.file_name || 'file'), chat = m.chat.id;
  if (/\.json$/i.test(name) && (cmd === 'restore' || /prooloog-backup/i.test(name))) return me().role === 'owner' ? askRestore(m) : say(chat, WHOLE_ONLY);
  // a document for the team to answer: «/offer проект» under a text file (src/offer.js)
  if (cmd === 'offer') return isLead() ? offer.fromFile(m) : say(chat, LEADS_ONLY);
  // an invoice for a client: «/invoice проект» under a text file, paid through «Я оплатил(а)» at its end
  if (cmd === 'invoice') return isLead() ? offer.fromFile(m, 'invoice') : say(chat, LEADS_ONLY);
  // the map of a project: «/map проект» under a .json file (src/map.js)
  if (cmd === 'map') return isLead() ? pmap.fromFile(m) : say(chat, LEADS_ONLY);
  // a trip: «/trip» under a .json file makes the project, the legs of the way with reminders and the tasks (src/trip.js)
  if (cmd === 'trip') return me().role === 'owner' ? trip.fromFile(m) : say(chat, WHOLE_ONLY);
  if (/^text\//.test(d.mime_type || '') || /\.(txt|md|log|csv)$/i.test(name)) {
    if ((+d.file_size || 0) > 512 * 1024) return say(chat, 'Файл больше 512 КБ. Пришли текст покороче или вставь его сообщением.');
    const text = (await T.readFile(d.file_id, 512 * 1024)).toString('utf8').replace(/\u0000/g, '').trim();
    if (!text) return say(chat, 'В файле нет текста.');
    const draft = draftFrom(Object.assign({}, m, { text: undefined, caption: undefined }), await appTz());
    draft.text = text.slice(-8000);
    draft.file = { kind: 'text', name: name.slice(0, 80) };
    return route(m, draft, String(m.caption || ''));
  }
  return say(chat, UNSUPPORTED);
}
function countDocs(docs) { return Object.keys(docs || {}).reduce((n, c) => n + (docs[c] && typeof docs[c] === 'object' ? Object.keys(docs[c]).length : 0), 0); }
async function readBackup(fileId) {
  let j;
  try { j = JSON.parse((await T.readFile(fileId, 20 * 1024 * 1024)).toString('utf8')); } catch (e) { return null; }
  if (!j || j.app !== 'prooloog' || !j.docs || typeof j.docs !== 'object' || Array.isArray(j.docs)) return null;
  return { docs: j.docs, n: countDocs(j.docs), at: String(j.exportedAt || '') };
}
async function askRestore(m) {
  const chat = m.chat.id, d = m.document;
  if ((+d.file_size || 0) > 20 * 1024 * 1024) return say(chat, 'Файл больше 20 МБ, такую копию я не приму.');
  const b = await readBackup(d.file_id);
  if (!b || !b.n) return say(chat, 'Это не похоже на копию данных ' + esc(cfg.appName) + '.');
  await db.setState(m.from.id, { restore: { file: d.file_id, until: now() + 600 } });
  return say(chat, 'Копия' + (/^\d{4}-\d{2}-\d{2}/.test(b.at) ? ' от ' + b.at.slice(0, 10) : '') + ': записей ' + b.n + '.\n<b>Все текущие данные дэшборда будут заменены этой копией.</b> Продолжить?',
    kb([[{ text: 'Да, заменить данные', callback_data: 'rs:y' }], [{ text: 'Отмена', callback_data: 'x' }]]));
}
async function sendBackup(chat, manual) {
  const docs = await db.exportAll();
  const body = Buffer.from(JSON.stringify({ app: 'prooloog', version: 1, exportedAt: new Date().toISOString(), docs }));
  await T.sendDocument(chat, 'prooloog-backup-' + day(0, await appTz()) + '.json', body,
    (manual ? 'Копия данных' : 'Плановая копия данных') + ': записей ' + countDocs(docs) + '. Чтобы восстановить, пришли этот файл мне с подписью /restore.');
  await db.kvSet('last_backup', { at: Date.now() });
}
let backupBusy = false;
// Called after activity: once in BACKUP_DAYS the owner gets a fresh copy in the chat.
async function maybeBackup() {
  if (!cfg.backupDays || backupBusy || !cfg.botToken) return;
  backupBusy = true;
  try {
    const owner = await auth.ownerId();
    if (!owner) return;
    const last = await db.kvGet('last_backup');
    if (!last) { await db.kvSet('last_backup', { at: Date.now() }); return; }
    if (Date.now() - (+last.at || 0) < cfg.backupDays * 864e5) return;
    if (!(await db.countDocs())) return;
    await sendBackup(owner, false);
  } catch (e) { console.error('[bot] backup failed:', e.message); } finally { backupBusy = false; }
}

/* ---------- a meeting participant: reminders by the event's link ---------- */
const GUEST_RULES = [5, 15, 60, 1440];
async function eventByShare(tok) {
  if (!/^[A-Za-z0-9_-]{12,48}$/.test(tok)) return null;
  return (await db.listDocs('events')).find((e) => e.data.share === tok) || null;
}
// A participant talks to the bot in their own language. Where it comes from, in this order:
// the language the organizer fixed in the link, the one this person chose before, a question with the likely one first.
const langOf = async (uid) => { const v = await db.kvGet('lang:' + uid); return i18n.ok(v) ? v : ''; };
// link: the call link of the meeting, when it has one: the participant can open it straight from the message
function guestKb(evId, rem, lang, link) {
  const L = i18n.of(lang);
  return kb((remind.okLink(link) ? [[{ text: L.join, url: link }]] : []).concat([GUEST_RULES.slice(0, 2), GUEST_RULES.slice(2)].map((row) => row.map((m) => ({ text: (rem.includes(m) ? '✓ ' : '') + L.rules[m], callback_data: 'er:' + evId + ':' + m }))))
    .concat([[{ text: L.langBtn, callback_data: 'el:' + evId + ':ask' }]]));
}
const langKb = (evId, code) => kb([i18n.offer(code).map((x) => ({ text: i18n.LANGS[x], callback_data: 'el:' + evId + ':' + x }))]);
async function guestText(e, rem, tz, lang) {
  const L = i18n.of(lang);
  const timed = /^\d{2}:\d{2}$/.test(e.data.time || '');
  let s = remind.starts(e.data, tz, Date.now()).filter((x) => x.ms > Date.now() - 600000)[0];
  // a meeting further than a month ahead still has its date
  if (!s && !e.data.repeat && /^\d{4}-\d{2}-\d{2}$/.test(e.data.date || '')) {
    const ms = clock.wallToMs(e.data.date, timed ? e.data.time : '09:00', tz);
    if (ms > Date.now() - 600000) s = { d: e.data.date, ms };
  }
  const w = s && timed ? clock.shown(e.data, s.ms, tz, lang) : null;
  return '<b>' + esc(e.data.title || L.meeting) + '</b>\n' + (s ? L.dayFull(w ? w.d : s.d, clock.parts(Date.now(), tz).d.slice(0, 4)) + (w ? ', ' + w.t + ' (' + w.label + ')' : '') : L.tbd) +
    (remind.okLink(e.data.link) ? '\n\n' + L.linkNow(esc(e.data.link)) : '') +
    '\n\n' + (rem.length ? L.will(rem.slice().sort((a, b) => a - b).map((m) => L.rules[m] || '').filter(Boolean).join(', ')) : L.off) + '\n' + L.choose;
}
// fixed: the language the organizer put into the link ('' when the participant is to choose)
async function guestJoin(m, tok, fixed) {
  const e = await eventByShare(tok), chat = m.chat.id, code = m.from.language_code, uid = m.from.id;
  const known = i18n.ok(fixed) ? fixed : await langOf(uid);
  if (!e) return say(chat, i18n.of(known || i18n.guess(code)).gone);
  const id = (e.id + '-' + uid).slice(0, 64), cur = await db.getDoc('evsubs', id);
  const rem = cur ? remind.rules(cur.data.rem) : [5];
  // until the person chooses, reminders go out in the likely language: nobody is left without them
  const lang = known || (cur && i18n.ok(cur.data.lang) ? cur.data.lang : i18n.guess(code));
  const settled = !!known || !!(cur && cur.data.asked);
  const d = await db.setDoc('evsubs', id, { event: e.id, tg: String(uid), name: auth.fullName(m.from), username: m.from.username || '', rem, lang, asked: settled, u: new Date().toISOString() });
  hub.publish('evsubs', d.id, d.data, d.version);
  if (!settled) return say(chat, '<b>' + esc(e.data.title || '') + '</b>\n' + i18n.PICK, langKb(e.id, code));
  return say(chat, await guestText(e, rem, await appTz(), lang), guestKb(e.id, rem, lang, e.data.link));
}
async function guestToggle(cq, evId, min) {
  const id = (evId + '-' + cq.from.id).slice(0, 64), cur = await db.getDoc('evsubs', id), e = await db.getDoc('events', evId);
  const ack = (t) => T.tg('answerCallbackQuery', { callback_query_id: cq.id, text: t }).catch(() => {});
  const lang = cur && i18n.ok(cur.data.lang) ? cur.data.lang : i18n.guess(cq.from.language_code), L = i18n.of(lang);
  if (!cur || !e || !GUEST_RULES.includes(min)) return ack(L.goneShort);
  const old = remind.rules(cur.data.rem), rem = old.includes(min) ? old.filter((x) => x !== min) : old.concat([min]);
  const d = await db.setDoc('evsubs', id, Object.assign({}, cur.data, { rem: remind.rules(rem), u: new Date().toISOString() }));
  hub.publish('evsubs', d.id, d.data, d.version);
  await ack(rem.includes(min) ? L.on(L.rules[min]) : L.removed);
  const msg = cq.message;
  if (msg && msg.chat) await T.tg('editMessageText', { chat_id: msg.chat.id, message_id: msg.message_id, text: await guestText(e, d.data.rem, await appTz(), lang), parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: guestKb(evId, d.data.rem, lang, e.data.link) }).catch(() => {});
}
// el:<event>:ask shows the languages again; el:<event>:<lang> sets one, for this meeting and for the next links
async function guestLang(cq, evId, want) {
  const id = (evId + '-' + cq.from.id).slice(0, 64), cur = await db.getDoc('evsubs', id), e = await db.getDoc('events', evId), msg = cq.message;
  const ack = (t) => T.tg('answerCallbackQuery', { callback_query_id: cq.id, text: t || undefined }).catch(() => {});
  const edit = (html, markup) => (msg && msg.chat ? T.tg('editMessageText', { chat_id: msg.chat.id, message_id: msg.message_id, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: markup }).catch(() => {}) : null);
  if (!cur || !e) return ack(i18n.of(cur && cur.data.lang ? cur.data.lang : i18n.guess(cq.from.language_code)).goneShort);
  if (want === 'ask') { await ack(); return edit('<b>' + esc(e.data.title || '') + '</b>\n' + i18n.PICK, langKb(evId, cur.data.lang || cq.from.language_code)); }
  if (!i18n.ok(want)) return ack();
  const d = await db.setDoc('evsubs', id, Object.assign({}, cur.data, { lang: want, asked: true, u: new Date().toISOString() }));
  hub.publish('evsubs', d.id, d.data, d.version);
  await db.kvSet('lang:' + cq.from.id, want);
  await ack(i18n.of(want).saved);
  return edit(await guestText(e, remind.rules(d.data.rem), await appTz(), want), guestKb(evId, remind.rules(d.data.rem), want, e.data.link));
}

/* ---------- an invite link: access to chosen projects ---------- */
async function inviteJoin(m, tok) {
  const chat = m.chat.id, id = String(m.from.id);
  if (!/^[A-Za-z0-9_-]{12,40}$/.test(tok)) return say(chat, 'Эта ссылка-приглашение не действует.');
  if ((await auth.roleOf(m.from)) === 'owner') return say(chat, 'Это твоя собственная ссылка-приглашение. Отправь её тому, кому хочешь открыть доступ.');
  const cur = await db.getMember(id);
  // a coordinator's level covers all of their projects, so a link must not add a project to it: the owner does that
  if (cur && auth.memberRole(cur.role, cur.projects) === 'manager') return say(chat, 'Ты координатор, и ссылка-приглашение твой доступ не меняет: новый проект координатору добавляют в окне «Доступ», сам он этого сделать не может.');
  const inv = await db.useInviteLink(tok, id);
  if (!inv) return say(chat, 'Эта ссылка-приглашение уже использована или устарела. Попроси новую у того, кто её прислал.');
  if (inv.role === 'master') return masterJoin(m, cur);
  const role = inv.role === 'editor' ? 'editor' : 'viewer';
  let list = Array.isArray(inv.projects) ? inv.projects : null;
  // someone who already has access keeps it: the project lists add up
  if (cur) list = list === null || !Array.isArray(cur.projects) ? null : [...new Set(cur.projects.concat(list))];
  await db.upsertMember(id, m.from.username || '', auth.fullName(m.from), cur && cur.role === 'editor' ? 'editor' : role);
  await db.setMemberAccess(id, cur && cur.role === 'editor' ? 'editor' : role, list);
  hub.setAccess(id, cur && cur.role === 'editor' ? 'editor' : role, list);
  const all = await projects(), names = list === null ? 'все проекты' : all.filter((p) => list.includes(p.id)).map(pname).join(', ') || 'выбранные проекты';
  const what = role === 'editor' ? 'можно смотреть и менять' : 'можно смотреть';
  await setMenu(chat);
  const b = openBtn('Открыть ' + cfg.appName);
  await say(chat, 'Тебе открыт доступ в ' + esc(cfg.appName) + ': <b>' + esc(names) + '</b>, ' + what + '.', b ? kb([b]) : undefined);
  journal.event('acc', 'Вход по приглашению: ' + (auth.fullName(m.from) || 'без имени') + (m.from.username ? ' (@' + m.from.username + ')' : '') + ' — ' + names + ', ' + (role === 'editor' ? 'редактор' : 'зритель'));
  const owner = await auth.ownerId();
  if (owner) await say(owner, esc(auth.fullName(m.from) || 'Кто-то') + (m.from.username ? ' (@' + esc(m.from.username) + ')' : '') + ': вход по приглашению. ' + esc(names) + ', ' + (role === 'editor' ? 'редактор' : 'зритель') + '.').catch(() => {});
}

// «Ссылка для мастера»: a project of the person's own, a master's one, which they coordinate. They name it in the app.
async function masterJoin(m, cur) {
  const chat = m.chat.id, id = String(m.from.id);
  const p = await master.makeProject(m.from);
  hub.publish('projects', p.id, p.data, p.version);
  const mine = cur && cur.role === 'manager' && Array.isArray(cur.projects) ? cur.projects : [];
  const list = [...new Set(mine.concat([p.id]))];
  if (!cur) await db.upsertMember(id, m.from.username || '', auth.fullName(m.from), 'manager');
  await db.setMemberAccess(id, 'manager', list);
  hub.setAccess(id, 'manager', list);
  await setMenu(chat);
  const b = openBtn('Открыть ' + cfg.appName);
  await say(chat, 'Добро пожаловать в ' + esc(cfg.appName) + '! Для тебя создан профиль мастера: запись клиентов, сессии, анкета и настройки.\n\nОткрой приложение и придумай название своему проекту, затем подключи календарь и созвон в «Настройках».', b ? kb([b]) : undefined);
  journal.event('acc', 'Мастер по приглашению: ' + (auth.fullName(m.from) || 'без имени') + (m.from.username ? ' (@' + m.from.username + ')' : '') + ' — свой проект');
  const owner = await auth.ownerId();
  if (owner) await say(owner, esc(auth.fullName(m.from) || 'Кто-то') + (m.from.username ? ' (@' + esc(m.from.username) + ')' : '') + ': вход по ссылке для мастера. Создан его проект мастера.').catch(() => {});
}

/* ---------- a question to Claude, with the dashboard in view ---------- */
async function briefing() {
  const docs = await db.exportAll(), tz = await appTz(), now = clock.parts(Date.now(), tz), L = [];
  const P = docs.projects || {}, name = (id) => (P[id] && P[id].name) || 'без проекта';
  const ST = { active: 'в работе', idea: 'идея', paused: 'на паузе', done: 'завершён' };
  L.push('Сегодня ' + now.d + ', ' + now.t + ' (' + tz + ').');
  L.push('Часов в неделю на проекты: ' + ((docs.settings && docs.settings.main && docs.settings.main.capacity) || 40) + '.');
  L.push('\nПРОЕКТЫ');
  Object.keys(P).sort((a, b) => (+P[a].order || 0) - (+P[b].order || 0)).forEach((id) => {
    const p = P[id];
    L.push('- ' + p.name + ' [' + (ST[p.status] || p.status || '') + (p.area ? ', ' + p.area : '') + (+p.hours ? ', ' + p.hours + ' ч/нед' : '') + ']' + (p.next ? ' дальше: ' + p.next : ''));
  });
  const tasks = Object.values(docs.tasks || {}).filter((t) => t.status !== 'done').sort((a, b) => String(a.due || '9999').localeCompare(String(b.due || '9999'))).slice(0, 60);
  if (tasks.length) { L.push('\nОТКРЫТЫЕ ЗАДАЧИ'); tasks.forEach((t) => L.push('- ' + t.title + ' (' + name(t.project) + (t.due ? ', срок ' + t.due + (t.time ? ' ' + t.time : '') : '') + (t.status === 'doing' ? ', в работе' : '') + ')')); }
  const ms = Object.values(docs.milestones || {}).filter((m) => !m.done).sort((a, b) => String(a.date || '9999').localeCompare(String(b.date || '9999'))).slice(0, 30);
  if (ms.length) { L.push('\nМАЙЛСТОУНЫ'); ms.forEach((m) => L.push('- ' + m.title + ' (' + name(m.project) + (m.date ? ', ' + m.date : ', без даты') + ')')); }
  const ev = Object.values(docs.events || {}).filter((e) => e.repeat || String(e.date || '') >= now.d).sort((a, b) => String(a.date || '').localeCompare(String(b.date || ''))).slice(0, 30);
  if (ev.length) { L.push('\nСОБЫТИЯ'); ev.forEach((e) => L.push('- ' + e.title + ' (' + (e.date || '') + (e.time ? ' ' + e.time : '') + (e.repeat === 'daily' ? ', каждый день' : e.repeat === 'weekly' ? ', каждую неделю' : '') + ', ' + name(e.project) + ')')); }
  const inbox = Object.values(docs.inbox || {}).slice(0, 20);
  if (inbox.length) { L.push('\nВХОДЯЩИЕ'); inbox.forEach((x) => L.push('- ' + String(x.text || '').slice(0, 200))); }
  const wait = Object.values(docs.messages || {}).filter((m) => m.review === 'pending').slice(0, 15);
  if (wait.length) { L.push('\nСООБЩЕНИЯ, ЖДУТ РЕВЬЮ'); wait.forEach((m) => L.push('- от ' + (m.from || 'кого-то') + ' (' + name(m.project) + ', ' + (m.date || '') + '): ' + String(m.summary || m.text || '').slice(0, 240))); }
  return L.join('\n').slice(0, 24000);
}
// «Спросить Claude» opens a session: see session.js. The first message may come with it.
const askClaude = (chat, uid, question) => asks.say(chat, uid, question);
async function memoryText() {
  const list = await asks.notes(8), all = (await db.listDocs('memory')).length;
  if (!all) return 'В памяти Claude пока пусто. Она пополняется, когда завершается сессия («Спросить Claude»), и когда ты просишь что-то запомнить.';
  return '<b>Память Claude</b>: записей ' + all + '. Последние:\n\n' + list.map((m) => '• <b>' + esc(m.data.date || '') + '</b> ' + esc(m.data.title || '') + (m.data.text && m.data.text !== m.data.title ? '\n' + esc(String(m.data.text).slice(0, 500)) : '')).join('\n\n') +
    '\n\nСтереть всю память: /forget';
}
async function forget(chat, arg) {
  const docs = await db.listDocs('memory');
  if (!docs.length) return say(chat, 'В памяти Claude и так пусто.');
  if (!/^(да|yes)$/i.test(arg)) return say(chat, 'В памяти Claude записей: ' + docs.length + '. Стереть всё? Тогда напиши: /forget да');
  for (const d of docs) { await db.deleteDoc('memory', d.id); hub.publish('memory', d.id, null, 0); }
  journal.event('bulk', 'Память Claude стёрта: записей ' + docs.length);
  return say(chat, 'Стёр память Claude: записей ' + docs.length + '.');
}

/* ---------- Google Meet: the owner's sign-in ---------- */
// /notes: where a notetaker sends the transcripts of calls, and how to set it up
async function notesCmd(chat) {
  const url = notes.hookUrl();
  if (!url) return say(chat, 'Разборы созвонов принимает сервер с публичным адресом https (APP_URL). Сейчас его нет.');
  return say(chat, '<b>Разбор созвонов</b>\nСборщик записывает созвон и присылает расшифровку на этот адрес. Я нахожу встречу, делаю разбор, сохраняю его в самой встрече и пишу в чат проекта.\n\n' +
    'Адрес (никому не показывай, по нему можно прислать текст в твои встречи):\n<code>' + esc(url) + '</code>\n\n' +
    '<b>Fathom</b> (бесплатный план подходит):\n1. fathom.ai → войти тем же Google, с которого идут созвоны.\n2. Settings → API Access → Add Webhook.\n3. Destination URL: адрес выше. Включить Transcript и Summary.\n4. На созвоне Fathom должен записывать: его бота нужно впустить в комнату.\n\n' +
    '<b>Любой другой сборщик</b> (через Zapier, Make, n8n или свой код): POST на тот же адрес, JSON с полями <code>transcript</code> (текст или список реплик), по желанию <code>link</code> (ссылка созвона), <code>title</code>, <code>start</code> (время начала), <code>event</code> (id встречи).\n\n' +
    'Встреча находится по ссылке созвона или по времени: запись должна начаться в окне от 30 минут до начала до 4 часов после. Расшифровку можно и вставить руками: в самой встрече, блок «Разбор созвона».' +
    (ai.enabled() ? '' : '\n\nСейчас на сервере нет ключа Claude (ANTHROPIC_API_KEY): без него сохраняется только резюме самого сборщика.'));
}
async function googleCmd(chat, arg) {
  const st = await google.status();
  if (!st.configured) {
    return say(chat, 'Чтобы комнаты Google Meet создавались сами, серверу нужны ключи Google. Один раз, минут на десять:\n\n' +
      '1. console.cloud.google.com → создать проект.\n' +
      '2. «APIs & Services» → «Library» → включить <b>Google Meet REST API</b>.\n' +
      '3. «OAuth consent screen»: тип External, добавить разрешение <code>' + google.SCOPE + '</code>, затем «Publish app» (в режиме Testing вход слетает каждые 7 дней).\n' +
      '4. «Credentials» → «Create credentials» → «OAuth client ID», тип Web application, в «Authorized redirect URIs» вставить:\n<code>' + esc(st.redirect) + '</code>\n' +
      '5. Client ID и Client secret записать в Render: сервис → Environment → <code>GOOGLE_CLIENT_ID</code> и <code>GOOGLE_CLIENT_SECRET</code>.\n\n' +
      'Когда сервер перезапустится, напиши /google ещё раз: пришлю кнопку входа.');
  }
  if (/^(off|выкл|стоп)$/i.test(arg)) {
    await google.disconnect();
    return say(chat, 'Google отключён: ключ входа с сервера удалён. Уже созданные ссылки Meet продолжают работать. Доступ приложения целиком отзывается на myaccount.google.com/permissions.');
  }
  if (st.connected) return say(chat, 'Google подключён' + (st.at ? ' ' + esc(st.at.slice(0, 10)) : '') + ': у встречи с созвоном Google Meet без ссылки комната создаётся сама.\nОтключить: /google off');
  if (!/^https:\/\//.test(cfg.baseUrl)) return say(chat, 'У сервера нет публичного адреса https, Google на него не вернётся.');
  return say(chat, (st.broken ? 'Google перестал принимать прежний вход. ' : '') + 'Войди в Google тем аккаунтом, от имени которого будут создаваться встречи. Сервер получит одно разрешение: создавать встречи Meet и видеть те, что создал сам. Ссылка действует 15 минут.',
    { inline_keyboard: [[{ text: 'Войти в Google', url: await google.startUrl() }]] });
}
// Called when Google has sent the owner back with the access: fills in the links that were waiting.
async function googleConnected() {
  const owner = await auth.ownerId();
  if (!owner) return;
  const got = await calls.fill(), list = await join.announceable(), rows = [];
  got.forEach((d) => { const a = list.find((x) => x.id === d.id); if (a && Buffer.byteLength('an:' + d.id) <= 64) rows.push([{ text: 'Разослать команде: ' + String(d.data.title || 'Встреча').slice(0, 30) + ' (' + a.n + ')', callback_data: 'an:' + d.id }]); });
  await say(owner, 'Google подключён: комнаты Meet теперь создаются сами.' + (got.length ? '\n\nСсылки получили встречи:\n' + got.map((d) => '• ' + esc(d.data.title || 'Встреча') + ': ' + esc(d.data.link)).join('\n') : '\n\nВстреч Google Meet без ссылки сейчас нет.'),
    rows.length ? { inline_keyboard: rows } : undefined);
}

/* ---------- onboarding: one link for a whole chat ---------- */
// «/onboard проект» gives the link, «/onboard off проект» switches it off, «/onboard» lists the live ones.
async function onboard(chat, arg) {
  const list = await projects();
  if (!botName) return say(chat, 'Бот ещё не подключён, ссылку выдать не могу.');
  const off = /^(off|выкл|стоп)\s+/i.test(arg), query = arg.replace(/^(off|выкл|стоп)\s+/i, '').trim();
  if (!query) {
    const links = await db.listJoinLinks(), lines = [];
    for (const l of links) {
      const p = list.find((x) => x.id === l.project), f = join.form(l.form);
      if (p && f && !join.isCard(f)) lines.push('• <b>' + esc(pname(p)) + '</b>, анкета «' + esc(f.title) + '», заполнили: ' + (await join.entries(f)).filter((d) => d.data.core && d.data.project === l.project).length + '\n' + join.url(botName, l.token));
    }
    return say(chat, (lines.length ? 'Ссылки онбординга:\n' + lines.join('\n') + '\n\n' : '') + 'Выключить ссылку: /onboard off название проекта\nОтветы таблицей: /answers, голоса: /votes\n\nДля какого проекта создать ссылку?', onboardKb(list, []));
  }
  const mp = matchProject(query, list, false);
  if (!mp.best) return say(chat, 'Не нашёл проект «' + esc(query) + '». ' + (off ? 'Напиши название точнее.' : 'Выбери его из списка:'), off ? undefined : onboardKb(list, mp.cands));
  if (off) {
    const n = await db.revokeJoinLinks(mp.best.id, join.forms().filter((f) => !join.isCard(f)).map((f) => f.id));
    return say(chat, n ? 'Ссылка онбординга в <b>' + esc(pname(mp.best)) + '</b> выключена. Те, кто уже вошёл, остаются в проекте: убрать можно в окне «Доступ».' : 'У проекта <b>' + esc(pname(mp.best)) + '</b> нет активной ссылки онбординга.');
  }
  return onboardLink(chat, mp.best);
}
function onboardKb(list, cands) {
  const k = projectKb(list, cands);
  k.inline_keyboard.forEach((row) => row.forEach((b) => { if (b.callback_data.startsWith('p:')) b.callback_data = 'ob:' + b.callback_data.slice(2); }));
  k.inline_keyboard = k.inline_keyboard.map((row) => row.filter((b) => Buffer.byteLength(b.callback_data) <= 64)).filter((row) => row.length);
  return k;
}
async function onboardLink(chat, p) {
  const f = join.teamFormOf(p.id);
  if (!f) return say(chat, 'У проекта <b>' + esc(pname(p)) + '</b> ещё нет анкеты. Она создаётся в дэшборде: страница проекта → «Онбординг» → «Создать анкету».');
  const link = join.url(botName, await join.linkFor(p.id, f.id));
  await say(chat, 'Ссылка онбординга в <b>' + esc(pname(p)) + '</b>, анкета «' + esc(f.title) + '». Работает для любого числа людей, пока её не выключить.\n\n' +
    'Каждый, кто заполнит основную часть, сразу получает доступ только к этому проекту с правом вести задачи и попадает в его контакты. Тебе придёт сообщение о каждом.\n\nТекст для чата ниже, его можно переслать как есть.');
  return say(chat, 'Коллеги, анкету «' + esc(f.title) + '» можно заполнить в Telegram: ' + esc(f.coreTime || 'пара минут') + ', вопросы с вариантами ответа.' +
    ((f.polls || []).length ? ' После анкеты можно ' + esc(f.pollsNote || 'проголосовать') + ': видно, кто за что проголосовал.' : '') + '\n\n' + link);
}

/* ---------- the desk: the people of a team form and the tasks of that work ---------- */
// «/desk» or «/desk проект» gives a button that opens the page inside Telegram, for those who run the project.
async function deskCmd(chat, arg) {
  if (!https()) return say(chat, 'У сервера нет публичного адреса https, страницу открыть не получится.');
  const list = (await projects()).filter((p) => join.teamFormOf(p.id)), q = String(arg || '').trim();
  const pick = q ? matchProject(q, list, false).best : list.length === 1 ? list[0] : null;
  if (q && !pick) return say(chat, 'Не нашёл проект «' + esc(q) + '» с командной анкетой. Напиши название точнее.');
  const rows = (pick ? [pick] : list).slice(0, 12).map((p) => [{ text: pname(p), web_app: { url: desk.pageUrl(p.id) } }]);
  if (!rows.length) return say(chat, 'Ни у одного твоего проекта пока нет командной анкеты.');
  return say(chat, '<b>Рабочий стол анкет</b>: все, кто заполнил командную анкету проекта, кнопки «Написать» в Telegram и WhatsApp, копирование ответов и задачи команды.' + (pick ? '' : '\n\nВыбери проект:'), kb(rows));
}

/* ---------- the path of an intern ---------- */
// «/path» gives a button to every path the person opens: the intern hers; the mentor one for each of their projects,
// begun or not, so that the page of a path is one tap away before it starts. «/path проект» gives that one.
async function pathCmd(chat, uid, role, arg) {
  if (!https()) return say(chat, 'У сервера нет публичного адреса https, страницу открыть не получится.');
  const lead = role === 'owner' || role === 'manager';
  const paths = await ipath.pathsOf({ id: String(uid), role, projects: me().scope });
  const all = await db.listDocs('projects'), nameOf = (id) => pname(all.find((p) => p.id === id));
  const rows = paths.filter((x) => x.intern).map((x) => [{ text: 'Мой путь · ' + nameOf(x.id), web_app: { url: ipath.pageUrl(x.id) } }]);
  let note = '';
  if (lead) {
    const list = await projects(), q = String(arg || '').trim(), on = new Set(paths.filter((x) => x.on).map((x) => x.id));
    const pick = q ? matchProject(q, list, false).best : null;
    if (q && !pick) return say(chat, 'Не нашёл проект «' + esc(q) + '». Напиши название точнее.');
    // the paths that run first, then the projects where one can begin
    const mine = (pick ? [pick] : list.slice().sort((x, y) => +on.has(y.id) - +on.has(x.id))).slice(0, 12);
    mine.forEach((p) => rows.push([{ text: (on.has(p.id) ? 'Путь стажёра · ' : 'Начать путь · ') + pname(p), web_app: { url: ipath.pageUrl(p.id) } }]));
    if (!pick && list.length > 12) note = '\n\nПоказаны 12 проектов. Другой: /path название';
    if (!pick && !on.size) note = '\n\nНа странице проекта будет ссылка на анкету стажёра: отправь её стажёру. После анкеты она станет участником проекта, и путь начнётся сам.' + note;
  }
  if (!rows.length) return say(chat, 'Для тебя пока нет пути стажёра. Наставник откроет его, и я пришлю сообщение.');
  return say(chat, '<b>Путь стажёра</b>: шаги, карточки с оплатой, календарь и деньги.' + (lead && rows.length > 1 ? '\n\nВыбери проект:' : '') + note, kb(rows));
}

/* ---------- the invitation: a standing link and a QR code for meeting people in person ---------- */
// «/club проект» gives the link, the QR code and two ready texts (for a guest and for a master);
// «/club off проект» switches the link off. Whoever fills in the form becomes a contact of the project
// and sees its showcase: no access to the project itself.
async function club(chat, arg) {
  const list = await projects();
  if (!botName) return say(chat, 'Бот ещё не подключён, ссылку выдать не могу.');
  const off = /^(off|выкл|стоп)\s+/i.test(arg), query = arg.replace(/^(off|выкл|стоп)\s+/i, '').trim();
  const kb = (cands) => { const k = onboardKb(list, cands || []); k.inline_keyboard.forEach((row) => row.forEach((x) => { if (x.callback_data.startsWith('ob:')) x.callback_data = 'cl:' + x.callback_data.slice(3); })); return k; };
  if (!query) {
    const live = (await db.listJoinLinks()).filter((l) => join.isCard(join.form(l.form)) && list.some((x) => x.id === l.project));
    if (live.length === 1) return clubLink(chat, list.find((x) => x.id === live[0].project));
    return say(chat, 'Для какого проекта приглашение?', kb());
  }
  const mp = matchProject(query, list, false);
  if (!mp.best) return say(chat, 'Не нашёл проект «' + esc(query) + '». ' + (off ? 'Напиши название точнее.' : 'Выбери его из списка:'), off ? undefined : kb(mp.cands));
  if (off) {
    const n = await db.revokeJoinLinks(mp.best.id, join.forms().filter((x) => join.isCard(x)).map((x) => x.id));
    return say(chat, n ? 'Приглашение в <b>' + esc(pname(mp.best)) + '</b> выключено: ссылка и QR-код больше не работают. Карточки тех, кто уже заполнил анкету, остаются.' : 'У проекта <b>' + esc(pname(mp.best)) + '</b> нет активного приглашения.');
  }
  return clubLink(chat, mp.best);
}
async function clubLink(chat, p) {
  const f = join.cardFormOf(p.id);
  if (!f) return say(chat, 'У проекта <b>' + esc(pname(p)) + '</b> ещё нет анкеты-приглашения. Она создаётся в дэшборде: страница проекта → «Приглашение» → «Создать анкету».');
  const link = join.url(botName, await join.linkFor(p.id, f.id)), t = join.inviteTexts(f, link);
  await say(chat, 'Приглашение в <b>' + esc(pname(p)) + '</b>, анкета «' + esc(f.title) + '». Ссылка постоянная, для любого числа людей:\n' + esc(link) + '\n\n' +
    'Кто заполнит анкету, попадает в контакты проекта (мастера с пометкой «Мастер») и видит витрину проекта; задач и внутренних записей не видит. Тебе придёт сообщение о каждом.\n\nНиже QR-код и два текста: участнику и мастеру. Их можно переслать как есть. Выключить: /club off ' + esc(pname(p)));
  try { await T.sendPhoto(chat, 'invite-' + p.id + '.png', await join.qrPng(link), 'QR-код приглашения «' + pname(p) + '»: камера телефона открывает бота.'); } catch (e) { console.error('[club] qr failed:', e.message); }
  await say(chat, esc(t.guest));
  return say(chat, esc(t.master));
}

/* ---------- commands ---------- */
/* ---------- the project's news feed ---------- */
// «/digest проект»: what is new in the project's correspondence, as a short feed. «/digest all проект»: all of it again.
async function feed(chat, arg) {
  const all = /^(all|все|всё)(\s+|$)/i.test(arg), q = arg.replace(/^(all|все|всё)(\s+|$)/i, '').trim();
  const list = await projects();
  let p = q ? matchProject(q, list, false).best : null;
  if (!p && !q) {
    // no name: the only project that has a work chat
    const tied = [...new Set((await db.listDocs('chats')).filter((c) => c.data.on !== false && c.data.project).map((c) => c.data.project))];
    if (tied.length === 1) p = list.find((x) => x.id === tied[0]) || null;
  }
  if (!p) return say(chat, q ? 'Не нашёл проект «' + esc(q) + '». Напиши название точнее.' : 'Для какого проекта собрать ленту? Напиши так: /digest название проекта');
  if (!ai.enabled()) return say(chat, 'Ленту пишет Claude, а на сервере нет ключа ANTHROPIC_API_KEY.');
  await say(chat, 'Собираю ленту проекта <b>' + esc(pname(p)) + '</b>' + (all ? ' по всей переписке' : '') + '. Это занимает до пары минут.');
  let r;
  try { r = await digest.build(p.id, { all }); } catch (e) {
    console.error('[digest]', e.code || e.message);
    return say(chat, e.code === 'busy' ? 'Лента этого проекта уже собирается, подожди минуту.' : e.code === 'not_granted' ? 'Claude API не принял ключ. Проверь ANTHROPIC_API_KEY на сервере.'
      : e.code === 'rate_limited' ? 'Claude API сейчас ограничивает запросы. Попробуй через минуту.' : e.code === 'prompt_too_large' ? 'Переписка слишком большая для одной ленты. Напиши мне, разобью по дням.' : 'Не получилось собрать ленту. Попробуй ещё раз чуть позже.');
  }
  if (r.empty) return say(chat, 'С прошлой ленты в переписке проекта <b>' + esc(pname(p)) + '</b> ничего нового.\nВся переписка заново: /digest all ' + esc(pname(p)));
  // Telegram takes 4096 characters in one message: the feed goes in parts, cut at line ends
  const parts = [];
  let rest = r.feed;
  while (rest.length > 3500) { let i = rest.lastIndexOf('\n', 3500); if (i < 1500) i = 3500; parts.push(rest.slice(0, i)); rest = rest.slice(i).replace(/^\n+/, ''); }
  if (rest.trim()) parts.push(rest);
  for (let i = 0; i < parts.length; i++) await say(chat, (i ? '' : '<b>Лента: ' + esc(pname(p)) + '</b>\n\n') + esc(parts[i]));
  const notes = ['Прочитано записей: ' + r.n + '.'];
  if (r.heard) notes.push('Голосовых расшифровано: ' + r.heard + '. Расшифровка машинная, в именах и названиях возможны ошибки.');
  if (r.mute) notes.push('Голосовых без расшифровки: ' + r.mute + (r.sttOn ? '.' : '. Чтобы я их расшифровывал, на сервере нужен ключ STT_API_KEY.'));
  if (r.cut) notes.push('Переписка длинная: в ленту вошла только её последняя часть.');
  notes.push('Лента сохранена в сообщениях проекта и ждёт ревью' + (r.items ? ': предложений ' + r.items + '.' : '.') + ' Сам проект не менялся.');
  const b = openBtn('Открыть ревью', '/?open=msg-' + r.id);
  return say(chat, notes.join('\n'), b ? kb([b]) : undefined);
}

function closedText(from) {
  return 'Это закрытый дэшборд ' + esc(cfg.appName) + '. Доступ к проекту дают его координаторы.' +
    (from.username ? ' Попроси у них ссылку-приглашение или анкету проекта. Ещё тебя могут пригласить командой: /invite @' + esc(from.username) : ' Чтобы тебя можно было пригласить, задай имя пользователя в настройках Telegram.');
}
async function setMenu(chat) {
  if (!https()) return;
  try { await T.tg('setChatMenuButton', { chat_id: chat, menu_button: { type: 'web_app', text: cfg.appName, web_app: { url: cfg.baseUrl + '/' } } }); } catch (e) { console.error('[bot] menu button:', e.message); }
}
function helpText(role) {
  const n = esc(cfg.appName);
  if (role === 'viewer') return '<b>' + n + '</b>\n\nДэшборд открывается кнопкой ниже или кнопкой «' + n + '» рядом с полем ввода.\n/login — ссылка для входа в обычном браузере.';
  if (role === 'editor') return '<b>' + n + '</b> на связи.\n\n' +
    '• Дэшборд: кнопка ниже или кнопка «' + n + '» рядом с полем ввода.\n' +
    '• Ответ клиента или партнёра: перешли мне его сообщение или голосовое и выбери проект. Можно сразу написать «от имя, проект: текст». Я сохраню его в проект и напишу тем, кто проект ведёт.\n' +
    '• /login — ссылка для входа в обычном браузере.\n' +
    '• /path — твой путь стажёра, если он есть: шаги, карточки с оплатой, календарь.\n\n' +
    'Сообщение я только сохраняю. Сам проект меняется после ревью: его подтверждают координаторы проекта.';
  if (role === 'manager') return '<b>' + n + '</b> на связи. Ты координатор: свои проекты ведёшь и в боте.\n\n' +
    '• Дэшборд: кнопка ниже или кнопка «' + n + '» рядом с полем ввода.\n' +
    '• Ответ клиента: перешли мне его сообщение или голосовое и выбери проект. Можно сразу написать «от имя, проект: текст».\n' +
    '• /onboard проект — ссылка-анкета для командного чата. /club проект — приглашение для личных встреч с QR-кодом.\n' +
    '• /answers проект и /answers json проект — ответы анкет файлом, /votes — итоги голосований.\n' +
    '• /desk — рабочий стол анкет: все, кто заполнил анкету, кнопки «Написать», этапы работы с каждым и задачи команды.\n' +
    '• /announce — разослать встречу команде проекта: у каждого своя кнопка входа, по ней видно, кто пришёл. /members — у кого есть доступ к твоим проектам.\n' +
    '• /digest проект — лента проекта из переписки рабочего чата, с предложениями на ревью.\n' +
    '• /offer — документ на согласование: пришли файл .md или .txt с подписью «/offer проект», я отправлю его в чат команды сразу или в назначенное время («Отправить позже»). В конце документа кнопки «Согласен с условиями» и «Хочу уточнить»; ответы приходят сюда.\n' +
    '• /invoice — счёт клиенту: файл .md или .txt с подписью «/invoice проект». Я дам ссылку для клиента; в конце счёта кнопки «Я оплатил(а)» с номером перевода и «Есть вопрос». Строка «Оплата звёздами: 900» в файле добавляет оплату звёздами Telegram, раздел «## После оплаты» я отправляю оплатившему звёздами.\n' +
    '• /map — карта проекта для команды: обзор (что сейчас есть), опрос и обучение на одной странице. Пришли файл .json с подписью «/map проект», я отправлю ссылку в чат команды; новый файл обновляет карту, ссылка остаётся.\n' +
    '• /login — ссылка для входа в обычном браузере.\n' +
    '• /path — путь стажёра: кнопка на каждый проект; там ссылка на анкету стажёра, шаги, приёмка карточек, выплаты.\n\n' +
    'Ответ клиента я только сохраняю. Сам проект меняется после ревью в дэшборде: подтвердить можешь ты или другой координатор.';
  return '<b>' + n + '</b> на связи.\n\n' +
    '• Дэшборд: кнопка ниже или кнопка «' + n + '» рядом с полем ввода.\n' +
    '• Ответ клиента: перешли мне его сообщение или голосовое и выбери проект. Можно сразу написать «от имя, проект: текст».\n' +
    '• Заметка: любой текст можно отправить во входящие.\n' +
    '• Рабочий чат: добавь меня в группу и выбери проект. Буду сохранять переписку на ревью, отвечать участникам по кнопкам и принимать от них задачи.\n' +
    '• /login — ссылка для входа в обычном браузере.\n' +
    '• /path — путь стажёра: кнопка на каждый проект; там ссылка на анкету стажёра, шаги, приёмка карточек, выплаты.\n' +
    '• /ask — сессия с Claude: пишешь как в обычном чате, он видит проекты, назначает встречи, ставит и закрывает задачи. Завершается кнопкой под ответом, командой /end или после 30 минут тишины; главное сохраняется в память (/memory).\n' +
    '• /backup — копия всех данных файлом.\n' +
    '• /connect — адрес коннектора для Claude, /usage — расход API за месяц.\n' +
    '• /notes — разбор созвонов: куда сборщик присылает расшифровку и как его настроить.\n' +
    '• /google — подключить Google, чтобы комнаты Meet создавались сами. /announce — разослать встречу команде проекта: у каждого своя кнопка входа, по ней видно, кто пришёл.\n' +
    '• /onboard проект — ссылка-анкета для командного чата: человек заполняет её и сразу попадает в проект. /answers — ответы таблицей (все анкеты), /answers проект и /answers json проект — выгрузка одного проекта в CSV или JSON, /votes — голоса.\n' +
    '• /digest проект — лента проекта: что нового в переписке рабочего чата и в голосовых, сжато и по дням, с предложениями на ревью. /digest all проект — по всей переписке. В рабочем чате мне нужны права администратора: /admin в чате повторяет просьбу о них.\n' +
    '• /club проект — приглашение для личных встреч: постоянная ссылка, QR-код и тексты для участника и мастера. Человек заполняет анкету и попадает в контакты проекта.\n' +
    '• /desk — рабочий стол анкет: все, кто заполнил командную анкету, кнопки «Написать», этапы и задачи, которые ты даёшь координаторам.\n' +
    '• /offer — документ на согласование: пришли файл .md или .txt с подписью «/offer проект», я отправлю его в чат команды сразу или в назначенное время («Отправить позже»). В конце документа кнопки «Согласен с условиями» и «Хочу уточнить»; ответы приходят сюда.\n' +
    '• /invoice — счёт клиенту: файл .md или .txt с подписью «/invoice проект». Я дам ссылку для клиента; в конце счёта кнопки «Я оплатил(а)» с номером перевода и «Есть вопрос». Строка «Оплата звёздами: 900» в файле добавляет оплату звёздами Telegram, раздел «## После оплаты» я отправляю оплатившему звёздами.\n' +
    '• /map — карта проекта для команды: обзор (что сейчас есть), опрос и обучение на одной странице. Пришли файл .json с подписью «/map проект», я отправлю ссылку в чат команды; новый файл обновляет карту, ссылка остаётся.\n' +
    '• /trip — поездка с напоминаниями: файл .json с подписью /trip, участки дороги приходят напоминаниями с бронью и местом посадки.\n' +
    '• /invite @имя editor или viewer — дать доступ ко всем проектам, /members — кто в команде. Доступ к выбранным проектам: значок «поделиться» рядом с «Данные» в дэшборде.\n\n' +
    'Ответ клиента я только сохраняю и привязываю к проекту. Сам проект меняется после ревью в дэшборде: подтвердить можешь ты или координатор проекта.';
}
async function onCommand(m, role, cmd, arg) {
  const chat = m.chat.id, uid = m.from.id;
  if (!role) return say(chat, closedText(m.from));
  const owner = role === 'owner';
  if (cmd === 'start' || cmd === 'help') {
    if (cmd === 'start') await setMenu(chat);
    const b = openBtn('Открыть ' + cfg.appName);
    return say(chat, helpText(role), b ? kb([b]) : undefined);
  }
  if (cmd === 'login') {
    if (!https()) return say(chat, 'У сервера пока нет публичного адреса, ссылку выдать не могу.');
    const code = await db.createLoginCode(uid, 10);
    return say(chat, 'Ссылка для входа в браузере. Она срабатывает один раз и действует 10 минут. Никому её не пересылай.', kb([[{ text: 'Войти в браузере', url: cfg.baseUrl + '/?k=' + code }]]));
  }
  if (cmd === 'cancel') { await db.setState(uid, {}); return say(chat, 'Отменил.'); }
  // the intern is an editor at most: the path is hers, whatever her role
  if (cmd === 'path') return pathCmd(chat, uid, role, arg);
  if (cmd === 'artumi' && owner) return say(chat, await artumi.command(arg, botName));
  // what belongs to a project is for everybody who runs it; what belongs to the whole dashboard is the owner's
  const LEAD = ['digest', 'onboard', 'club', 'announce', 'votes', 'answers', 'members', 'offer', 'map', 'invoice', 'desk'];
  const WHOLE = ['ask', 'end', 'memory', 'forget', 'connect', 'usage', 'google', 'notes', 'backup', 'restore', 'invite', 'remove', 'admin', 'trip'];
  if (!owner && WHOLE.includes(cmd)) return say(chat, WHOLE_ONLY);
  if (!owner && LEAD.includes(cmd) && role !== 'manager') return say(chat, LEADS_ONLY);
  if (!owner && !LEAD.includes(cmd)) return say(chat, 'Не знаю такую команду. Список: /help');
  if (cmd === 'digest') return feed(chat, arg);
  if (cmd === 'offer' || cmd === 'invoice') return offer.list(chat);
  if (cmd === 'map') return pmap.list(chat);
  if (cmd === 'trip') return say(chat, TRIP_HOW);
  if (cmd === 'ask') return askClaude(chat, uid, arg);
  if (cmd === 'end') {
    const r = await asks.end('command');
    return say(chat, r.none ? 'Сессии с Claude сейчас нет. Начать: /ask' : asks.closedText(r.memory, false));
  }
  if (cmd === 'memory') return say(chat, await memoryText());
  if (cmd === 'forget') return forget(chat, arg);
  if (cmd === 'connect') {
    if (!https()) return say(chat, 'У сервера пока нет публичного адреса, коннектор выдать не могу.');
    const t = await mcp.token(/^(new|новый)$/i.test(arg));
    return say(chat, '<b>Коннектор для Claude</b>\n\nАдрес, никому его не пересылай: по нему открываются все данные дэшборда.\n<code>' + esc(cfg.baseUrl + '/mcp/' + t) + '</code>\n\n' +
      'В Claude: Customize → Connectors → Add custom connector. Название: <b>Prooloog</b>, адрес: строка выше, вход: No sign-in.\n\nЗаменить адрес и отключить старый: /connect new');
  }
  if (cmd === 'usage') {
    const tz = await appTz(), m = clock.parts(Date.now(), tz).d.slice(0, 7), u = await usage.month(m);
    return say(chat, !ai.enabled() ? 'Claude на сервере не подключён: в настройках сервера нет ключа ANTHROPIC_API_KEY.'
      : u.n ? 'Claude API за ' + m + ': запросов ' + u.n + ', токенов на вход ' + u.in + ', на выход ' + u.out + ', примерно ' + u.cost.toFixed(2) + ' $.\nЭто оценка по прайсу, точная сумма в консоли Anthropic.'
        : 'В этом месяце запросов к Claude с сервера ещё не было.');
  }
  if (cmd === 'onboard') return onboard(chat, arg);
  if (cmd === 'desk') return deskCmd(chat, arg);
  if (cmd === 'club') return club(chat, arg);
  if (cmd === 'google') return googleCmd(chat, arg);
  if (cmd === 'notes') return notesCmd(chat);
  if (cmd === 'announce') {
    const list = (await join.announceable()).filter((x) => mine(x.project));
    if (!list.length) return say(chat, 'Рассылать пока нечего: нужна предстоящая встреча со ссылкой на созвон в проекте, где есть команда.');
    return say(chat, 'Какую встречу разослать команде?', { inline_keyboard: list.slice(0, 8).map((x) => [{ text: (x.title + ' · ' + x.when).slice(0, 60), callback_data: 'an:' + x.id }]).filter((r) => Buffer.byteLength(r[0].callback_data) <= 64) });
  }
  if (cmd === 'votes') return say(chat, await join.votesText(me().scope));
  if (cmd === 'answers') {
    // «/answers проект» or «/answers json проект»: everything the onboarding of one project gathered, as one file
    const fmt = /^json(\s+|$)/i.test(arg) ? 'json' : 'csv', q = arg.replace(/^(json|csv)(\s+|$)/i, '').trim();
    if (q || fmt === 'json') {
      const list = await projects(), mp = q ? matchProject(q, list, false) : { best: null };
      if (!mp.best) return say(chat, q ? 'Не нашёл проект «' + esc(q) + '». Напиши название точнее.' : 'Для какого проекта? Напиши так: /answers json название проекта');
      const x = await join.exportProject(mp.best.id, fmt);
      if (!x.n) return say(chat, 'В проекте <b>' + esc(pname(mp.best)) + '</b> анкету пока никто не заполнил.');
      return T.sendDocument(chat, x.filename, x.body, 'Онбординг проекта «' + pname(mp.best) + '»: ответов ' + x.n + (fmt === 'csv' ? '. Открывается в Excel и Google Таблицах.' : ', формат JSON.'));
    }
    // every form in one go carries every project: a coordinator names the project
    if (!owner) return say(chat, 'Для какого проекта? Напиши так: /answers название проекта');
    let sent = 0;
    for (const f of join.forms()) {
      const t = await join.csv(f);
      if (!t.n) continue;
      await T.sendDocument(chat, 'answers-' + f.id + '-' + day(0, await appTz()) + '.csv', t.body, 'Анкета «' + f.title + '»: ответов ' + t.n + '. Открывается в Excel и Google Таблицах.');
      sent++;
    }
    return sent ? undefined : say(chat, 'Анкету пока никто не заполнил.');
  }
  if (cmd === 'backup') return sendBackup(chat, true);
  if (cmd === 'restore') return say(chat, 'Пришли файл копии (prooloog-backup-….json) с подписью /restore.');
  if (cmd === 'invite') {
    const mm = /^@?([A-Za-z][A-Za-z0-9_]{3,31})(?:\s+(editor|viewer|редактор|зритель))?$/i.exec(arg);
    if (!mm) return say(chat, 'Напиши так: /invite @имя editor или /invite @имя viewer.\neditor может менять данные, viewer только смотрит. Деньги, контакты и переписку проекта видят те, кто его ведёт: ты и координаторы.');
    const role2 = /^(editor|редактор)$/i.test(mm[2] || '') ? 'editor' : 'viewer';
    await db.setInvite(mm[1].toLowerCase(), role2);
    journal.event('acc', 'Приглашён @' + mm[1] + ': ' + (role2 === 'editor' ? 'редактор' : 'зритель') + ', все проекты');
    return say(chat, 'Пригласил @' + esc(mm[1]) + ' как ' + (role2 === 'editor' ? 'редактора' : 'зрителя') + '. Пусть откроет ' + (botName ? '@' + esc(botName) : 'бота') + ' и нажмёт /start.');
  }
  if (cmd === 'members') {
    const sc = me().scope, all = await projects();
    const ms = (await db.listMembers()).filter((x) => !sc || (String(x.id) !== me().id && Array.isArray(x.projects) && x.projects.some((p) => sc.includes(p)))), inv = sc ? [] : await db.listInvites();
    const scope = (x) => !Array.isArray(x.projects) ? 'все проекты' : all.filter((p) => x.projects.includes(p.id)).map(pname).join(', ') || 'проекты удалены';
    const lines = ms.map((x) => '• ' + esc(x.name || 'без имени') + (x.username ? ' @' + esc(x.username) : '') + ': ' + (auth.memberRole(x.role, x.projects) === 'manager' ? 'координатор' : x.role === 'editor' ? 'редактор' : 'зритель') + ', ' + esc(scope(x)))
      .concat(inv.map((x) => '• @' + esc(x.username) + ': приглашён, ещё не зашёл'));
    if (!owner) return say(chat, lines.length ? 'К твоим проектам доступ есть у координаторов и ещё:\n' + lines.join('\n') + '\n\nИзменить или закрыть доступ: окно «Доступ» в дэшборде.' : 'К твоим проектам доступ пока есть только у координаторов. Пригласить: «Поделиться» в проекте.');
    return say(chat, lines.length ? 'Доступ есть у тебя и ещё:\n' + lines.join('\n') + '\n\nУбрать: /remove @имя' : 'Пока в команде никого, кроме тебя. Пригласить: /invite @имя editor или «Поделиться» в проекте.');
  }
  if (cmd === 'remove') {
    const mm = /^@?([A-Za-z][A-Za-z0-9_]{3,31})$/.exec(arg);
    if (!mm) return say(chat, 'Напиши так: /remove @имя');
    const gone = await db.removeMemberByUsername(mm[1].toLowerCase());
    gone.forEach((x) => hub.dropUser(x));
    const n = gone.length + (await db.removeInvite(mm[1].toLowerCase()));
    if (n) journal.event('acc', 'Доступ закрыт: @' + mm[1]);
    return say(chat, n ? 'Убрал доступ у @' + esc(mm[1]) + '.' : 'Не нашёл @' + esc(mm[1]) + ' среди участников.');
  }
  return say(chat, 'Не знаю такую команду. Список: /help');
}

/* ---------- updates ---------- */
groups.init({ say, kb, esc, projects, pname, me: () => ({ id: botId, name: botName, readsAll: botReadsAll }) });
asks.init({ say, kb, esc, briefing, botName: () => botName });
companion.init({ say, kb, esc, botName: () => botName });
offer.init({ say, kb, esc, projects, pname, mine, matchProject, me, botName: () => botName });
meet.use({ bot: () => botName });
pmap.init({ say, kb, esc, projects, pname, mine, matchProject, me, botName: () => botName });
trip.init({ say, esc, projects, pname, me });
async function onMessage(m) {
  if (groups.isGroup(m.chat)) return groups.onMessage(m);
  if (!m.chat || m.chat.type !== 'private' || !m.from || m.from.is_bot) return;
  // Telegram Stars paid for an invoice (src/offer.js); /paysupport is the question about such a payment
  if (m.successful_payment) return offer.paidStars(m);
  if (/^\/paysupport(?:@\w+)?\s*$/i.test(String(m.text || '').trim())) return say(m.chat.id, 'Вопросы по оплате звёздами решает организатор, от которого вы получили ссылку на счёт. Напишите ему дату и сумму платежа.');
  // the coins of anybody who has paid an invoice: the balance, the code of one's own, the last moves (src/coins.js)
  // A member of a club (a form with "club", src/join.js) sees the club's coins first; the coins of invoices follow
  // only when the person has any, so that the two kinds are not mixed up.
  if (/^\/coins(?:@\w+)?\s*$/i.test(String(m.text || '').trim())) {
    const club = await join.clubText(m.from, botName).catch((e) => { console.error('[club] coins:', e.message); return ''; });
    const paid = club && ((await coins.moves(m.from.id)).length || (await db.listDocs('refs')).some((d) => d.data.tg === String(m.from.id)));
    return say(m.chat.id, !club ? await coins.text(m.from) : paid ? club + '\n\n' + await coins.text(m.from) : club);
  }
  const role = await auth.roleOf(m.from);
  const cmd = /^\/([a-z_]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(String(m.text || '').trim());
  // /profile and w_<project>: the game profile of a participant, open to people outside the dashboard (src/world.js)
  const wd = cmd && cmd[1].toLowerCase() === 'start' ? /^w_([A-Za-z0-9_-]{1,60})$/.exec((cmd[2] || '').trim()) : null;
  if (wd || (cmd && cmd[1].toLowerCase() === 'profile')) {
    const v = https() ? await world.hello(m.from, wd ? wd[1] : '') : null;
    return say(m.chat.id, v ? v.text : 'Профиля пока нет: страница для этого проекта ещё не открыта.', v ? v.kb : undefined);
  }
  // ev_<token>: the participant chooses the language; evru_<token>, even_<token>: the organizer has fixed it
  const ev = cmd && cmd[1].toLowerCase() === 'start' ? /^ev([a-z]{2})?_([A-Za-z0-9_-]+)$/.exec((cmd[2] || '').trim()) : null;
  if (ev) return guestJoin(m, ev[2], ev[1] || '');
  const inv = cmd && cmd[1].toLowerCase() === 'start' ? /^inv_([A-Za-z0-9_-]+)$/.exec((cmd[2] || '').trim()) : null;
  if (inv) return inviteJoin(m, inv[1]);
  const jn = cmd && cmd[1].toLowerCase() === 'start' ? /^join_([A-Za-z0-9_-]+)$/.exec((cmd[2] || '').trim()) : null;
  if (jn) return join.start(m, jn[1]);
  // js_<channel>_<token>: the same form's link tagged with where it was posted (Instagram, a channel, a chat), for the desk's path
  const js = cmd && cmd[1].toLowerCase() === 'start' ? /^js_([a-z]{2,6})_([A-Za-z0-9_-]{12,40})$/.exec((cmd[2] || '').trim()) : null;
  if (js) return join.start(m, js[2], '', js[1]);
  // jr_<code>: the personal link of a club member; whoever fills in the form by it is counted to them (src/join.js)
  const jr = cmd && cmd[1].toLowerCase() === 'start' ? /^jr_([0-9a-f]{8})$/.exec((cmd[2] || '').trim()) : null;
  if (jr) return join.startRef(m, jr[1]);
  // «Открыть документ» under a message in a work chat: a document the team answers (src/offer.js)
  const of = cmd && cmd[1].toLowerCase() === 'start' ? /^of_([A-Za-z0-9_-]{16})$/.exec((cmd[2] || '').trim()) : null;
  // the host's link of an invoice: the page of one paid call for whoever runs it (src/offer.js)
  const oh = cmd && cmd[1].toLowerCase() === 'start' ? /^oh_([A-Za-z0-9_-]{16})$/.exec((cmd[2] || '').trim()) : null;
  if (oh) return offer.hostStart(m, oh[1]);
  if (of) return offer.start(m, of[1]);
  // «Открыть карту проекта» under a message in a work chat (src/map.js)
  const mp = cmd && cmd[1].toLowerCase() === 'start' ? /^mp_([A-Za-z0-9_-]{16})$/.exec((cmd[2] || '').trim()) : null;
  if (mp) return pmap.start(m, mp[1]);
  // the guests of the ARTUMI cafe on New Year's Eve: the games open for anybody who has the link (src/artumi.js)
  if (cmd && cmd[1].toLowerCase() === 'start' && (cmd[2] || '').trim() === artumi.START) {
    const b = openBtn('Новогодняя ночь', artumi.PATH);
    return say(m.chat.id, b ? 'Добро пожаловать в ARTUMI! Игры открываются кнопкой ниже.' : 'У сервера пока нет публичного адреса, игры открыть не могу.', b ? kb([b]) : undefined);
  }
  if (cmd && cmd[1].toLowerCase() === 'start' && (cmd[2] || '').trim() === artumi.MUSIC) {
    const b = openBtn('Выбрать музыку', artumi.PATH + '?go=track');
    return say(m.chat.id, b ? 'Саундтрек нашей ночи: выбери, под что будем танцевать в ARTUMI.' : 'У сервера пока нет публичного адреса, голосование открыть не могу.', b ? kb([b]) : undefined);
  }
  // a kit handed to somebody outside the team: the page opens here, and what they write next goes to its project (src/kit.js)
  const kt = cmd && cmd[1].toLowerCase() === 'start' ? /^kit_([a-z0-9-]{1,60})$/.exec((cmd[2] || '').trim()) : null;
  if (kt) return kit.start(m, kt[1]);
  // The AI companion of a game: a player's own talk, whatever their level in the dashboard (src/companion.js).
  const gm = cmd && cmd[1].toLowerCase() === 'start' ? /^gm_([A-Za-z0-9_-]{1,60})$/.exec((cmd[2] || '').trim()) : null;
  if (gm) return companion.start(m, gm[1]);
  // «Открыть разбор» under a message about a call in a work chat
  const nt = cmd && cmd[1].toLowerCase() === 'start' ? /^nt_([A-Za-z0-9_-]{1,50})_(\d{8})$/.exec((cmd[2] || '').trim()) : null;
  if (nt) return notes.open(m.from, m.chat.id, nt[1], nt[2]);
  // the reply to the one question the bot asked after the form (src/join.js, "welcome" of a form)
  if (!cmd && (await join.onReply(m).catch((e) => { console.error('[join] reply failed:', e.message); return false; }))) return;
  if (cmd && /^(companion|hero)$/i.test(cmd[1])) return companion.start(m, '');
  if ((await companion.active(m.from.id)) && !(role === 'owner' && (await asks.active()))) {
    if (cmd && cmd[1].toLowerCase() === 'end') { await companion.end(String(m.from.id)); return say(m.chat.id, 'Разговор с компаньоном завершён, я помню его до следующего раза. Вернуться: /companion.'); }
    if (!cmd && m.text && !m.forward_origin) return companion.say(m);
  }
  if (!role && !cmd && (await kit.onGuestText(m).catch((e) => { console.error('[kit] guest text:', e.message); return false; }))) return;
  // a participant who writes to the bot or presses «Start» again is led to their profile, not told that this is a closed dashboard
  if (!role && https()) { const v = await world.hello(m.from, '', cmd ? 'filled' : 'text'); if (v) return say(m.chat.id, v.text, v.kb); }
  if (!role) return cmd ? onCommand(m, role, cmd[1].toLowerCase(), (cmd[2] || '').trim()) : say(m.chat.id, closedText(m.from));
  // from here on the bot knows who it works for: their level and their projects
  return actor.run(await actorOf(m.from, role), () => {
    if (cmd) return onCommand(m, role, cmd[1].toLowerCase(), (cmd[2] || '').trim());
    if (role === 'viewer') return say(m.chat.id, 'Сообщения клиентов и заметки я принимаю от тех, кто работает в проекте: координаторов и редакторов. У тебя доступ «смотреть»: дэшборд открывается командой /start.');
    if (m.document) {
      const cap = /^\/([a-z_]+)/i.exec(String(m.caption || '').trim());
      return onDocument(m, cap ? cap[1].toLowerCase() : '');
    }
    // the hour for «Отправить позже» of a document (src/offer.js)
    if (isLead() && m.text && !m.forward_origin) return offer.onText(m).then((took) => (took ? undefined : intake(m)));
    return intake(m);
  });
}
async function onCallback(cq) {
  const uid = cq.from.id, msg = cq.message, chat = msg && msg.chat && msg.chat.id, data = String(cq.data || '');
  const ack = (text) => T.tg('answerCallbackQuery', { callback_query_id: cq.id, text: text || undefined }).catch(() => {});
  if (/^g[lpqz]:/.test(data)) return groups.onCallback(cq);
  if (/^cm:/.test(data)) return companion.onCallback(cq, ack);
  const edit = (c, html, markup) => (msg && msg.message_id
    ? T.tg('editMessageText', { chat_id: c, message_id: msg.message_id, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: markup }).catch(() => say(c, html, markup))
    : say(c, html, markup));
  if (!chat) return ack();
  const er = /^er:([A-Za-z0-9_-]{1,40}):(\d{1,5})$/.exec(data);
  if (er) return guestToggle(cq, er[1], +er[2]);
  const el = /^el:([A-Za-z0-9_-]{1,40}):([a-z]{2,3})$/.exec(data);
  if (el) return guestLang(cq, el[1], el[2]);
  // «🌐 English» / «🌐 Русский» under the word before the form of a club, and under the one that opens a profile
  const pl = /^(jl|wl):([a-z]{2}):([A-Za-z0-9_-]{0,60})$/.exec(data);
  if (pl) {
    const v = await (pl[1] === 'jl' ? join : world).onLang(cq.from, pl[2], pl[3]);
    await ack(v ? i18n.of(pl[2]).saved : undefined);
    return v ? edit(chat, v.text, v.kb) : undefined;
  }
  // a transcript that fitted no meeting: the one who runs things names the meeting
  const nt = /^nt:([A-Za-z0-9_-]{6,12}):([A-Za-z0-9_-]{1,40}):(\d{8})$/.exec(data);
  if (nt) {
    if (String(uid) !== String(await auth.ownerId())) return ack('Это решают те, кто ведёт дэшборд');
    await ack('Делаю разбор, это займёт около минуты');
    const text = await notes.attach(nt[1], nt[2], nt[3]);
    return edit(chat, esc(text) + '.');
  }
  // «Буду» / «Не смогу» under a message about a meeting of the team
  const at = /^at:([A-Za-z0-9_-]{1,64}):(\d{8}):([yn])$/.exec(data);
  if (at) {
    const had = !!(msg.reply_markup && (msg.reply_markup.inline_keyboard || []).some((row) => row.some((b) => b.url)));
    const r = await attend.rsvp(cq.from, at[1], at[2], at[3], had);
    await ack(r.text);
    if (r.kb && msg.message_id) await T.tg('editMessageReplyMarkup', { chat_id: chat, message_id: msg.message_id, reply_markup: r.kb }).catch(() => {});
    return;
  }
  const role = await auth.roleOf(cq.from);
  if (!role) return ack('У тебя нет доступа к дэшборду');
  return actor.run(await actorOf(cq.from, role), () => teamCallback(cq, role, data, chat, ack, edit));
}
// a button in a private chat with somebody of the team
async function teamCallback(cq, role, data, chat, ack, edit) {
  const uid = cq.from.id, msg = cq.message;
  if (data === 'as:end' || data === 'k:a' || data === 'rs:y') { if (role !== 'owner') return ack('Это относится ко всему дэшборду и тебе не открыто'); }
  else if (/^(an|ob|cl|of|mp):/.test(data)) { if (!isLead()) return ack('Это делают координаторы проекта'); }
  else if (data !== 'x' && role === 'viewer') return ack('У тебя доступ «смотреть»');
  const st = await db.getState(uid);
  const stale = async () => { await ack('Уже обработано'); return edit(chat, 'Здесь уже нечего сохранять. Пришли сообщение ещё раз.'); };

  if (data === 'x') { await db.setState(uid, {}); await ack('Отменил'); return edit(chat, 'Отменил. Ничего не сохранено.'); }
  if (data === 'as:end') {
    const r = await asks.end('button');
    await ack(r.none ? 'Сессии уже нет' : 'Завершил');
    if (msg && msg.message_id) await T.tg('editMessageReplyMarkup', { chat_id: chat, message_id: msg.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
    return say(chat, r.none ? 'Сессия с Claude уже завершена. Начать новую: /ask' : asks.closedText(r.memory, false));
  }
  if (data === 'k:i') {
    if (!st.draft || !st.draft.text) return stale();
    const id = 'it' + st.draft.mid;
    // a team member's note lands in their project: the inbox without a project is the owner's
    const sc = me().scope, note = { text: st.draft.text.slice(0, 300), u: new Date().toISOString() };
    if (sc) { if (sc.length !== 1) return stale(); note.project = sc[0]; }
    const doc = await db.setDoc('inbox', id, note);
    hub.publish('inbox', id, doc.data, doc.version);
    journal.note('add', 'inbox', id, doc.data, null, me().name || 'бот');
    await db.setState(uid, {});
    await ack('Добавил');
    return edit(chat, 'Добавил во входящие.');
  }
  if (data === 'k:a') {
    if (!st.draft || !st.draft.text) return stale();
    await db.setState(uid, {});
    await ack('Спрашиваю');
    await edit(chat, 'Спрашиваю Claude…');
    return askClaude(chat, uid, st.draft.text);
  }
  if (data === 'k:m') {
    if (!st.draft) return stale();
    await db.setState(uid, { draft: st.draft, want: 'project' });
    await ack();
    return edit(chat, 'В какой проект сохранить?', projectKb(await projects(), []));
  }
  if (data.startsWith('of:')) return offer.onCallback(cq, data, chat, ack, edit);
  if (data.startsWith('mp:')) return pmap.onCallback(cq, data, chat, ack, edit);
  if (data.startsWith('an:')) {
    const evd = await db.getDoc('events', data.slice(3));
    if (evd && !mine(evd.data.project)) return ack('Эта встреча не из твоих проектов');
    await ack();
    const r = await join.announce(data.slice(3));
    if (r.error) return say(chat, esc(r.error));
    return say(chat, 'Разослал «' + esc(r.title) + '»: получили ' + r.sent + ' из ' + r.total + '.' + (r.sent < r.total ? ' Остальные не открывали бота или остановили его.' : '') +
      (r.tracked ? '\nУ каждого своя кнопка входа в созвон: кто по ней вошёл, отмечается во встрече, а через 15 минут после начала я пришлю, кто пришёл.' : ''));
  }
  if (data.startsWith('ob:')) {
    const p = (await projects()).find((x) => x.id === data.slice(3));
    await ack();
    if (!p || !botName) return edit(chat, 'Этого проекта уже нет.');
    await edit(chat, 'Проект: <b>' + esc(pname(p)) + '</b>');
    return onboardLink(chat, p);
  }
  if (data.startsWith('cl:')) {
    const p = (await projects()).find((x) => x.id === data.slice(3));
    await ack();
    if (!p || !botName) return edit(chat, 'Этого проекта уже нет.');
    await edit(chat, 'Проект: <b>' + esc(pname(p)) + '</b>');
    return clubLink(chat, p);
  }
  if (data.startsWith('p:')) {
    const pid = data.slice(2);
    if (!mine(pid)) return stale();
    if (st.draft && st.want === 'project') { await ack('Сохраняю'); return finish(chat, uid, st.draft, pid, edit); }
    if (st.hdrPending && st.hdrPending.until > now()) {
      const p = (await projects()).find((x) => x.id === pid);
      if (!p) return stale();
      await db.setState(uid, { hdr: { from: st.hdrPending.from, project: pid, until: now() + 600 } });
      await ack();
      return edit(chat, 'Жду сообщение или голосовое от <b>' + esc(st.hdrPending.from) + '</b> для проекта <b>' + esc(pname(p)) + '</b>. Перешли его в ближайшие 10 минут.');
    }
    return stale();
  }
  if (data === 'rs:y') {
    if (!st.restore || st.restore.until < now()) return stale();
    await ack('Восстанавливаю');
    const b = await readBackup(st.restore.file);
    await db.setState(uid, {});
    if (!b || !b.n) return edit(chat, 'Не получилось прочитать копию. Данные не менялись.');
    const n = await db.importAll(b.docs, cfg.allCollections, true);
    await join.loadEdits();
    journal.event('bulk', 'Данные заменены копией из файла: записей ' + n, 'бот');
    hub.reloadAll();
    return edit(chat, 'Готово: данные заменены копией, записей ' + n + '.');
  }
  return ack();
}
async function handleUpdate(u) {
  try {
    // the club meetup (src/meetbot.js) answers its own commands and the guests in the middle of its form
    if (u && u.message && await meet.claims(u.message)) await meet.handleMessage(u.message);
    else if (u && u.callback_query && /^m:/.test(String(u.callback_query.data || ''))) await meet.onTap(u.callback_query);
    else if (u && u.message) await onMessage(u.message);
    else if (u && u.edited_message) { if (groups.isGroup(u.edited_message.chat)) await groups.onEdited(u.edited_message); }
    else if (u && u.callback_query) await onCallback(u.callback_query);
    else if (u && u.pre_checkout_query) await offer.preCheckout(u.pre_checkout_query);
    else if (u && u.my_chat_member) await groups.onMember(u.my_chat_member);
  } catch (e) {
    console.error('[bot] update failed:', e.message);
    // a work chat is not the place for the bot's troubles: only a private chat hears about them
    const inGroup = (u.message && groups.isGroup(u.message.chat)) || (u.callback_query && u.callback_query.message && groups.isGroup(u.callback_query.message.chat)) || !!u.my_chat_member;
    const chat = inGroup ? 0 : (u.message && u.message.chat && u.message.chat.id) || (u.callback_query && u.callback_query.from && u.callback_query.from.id);
    if (chat) { try { await say(chat, 'Не получилось обработать сообщение. Попробуй ещё раз чуть позже.'); } catch (_) { /* nothing more to do */ } }
  }
  maybeBackup();
}

/* ---------- start ---------- */
async function setup() {
  if (!cfg.botToken) { console.warn('[bot] BOT_TOKEN is not set: the bot and Telegram sign-in are off'); return false; }
  try {
    const me = await T.tg('getMe');
    botName = me.username || ''; botId = +me.id || 0; botReadsAll = !!me.can_read_all_group_messages;
    if (!https()) { console.warn('[bot] no public https address: the webhook is not set'); return false; }
    await T.tg('setWebhook', { url: cfg.baseUrl + '/tg/' + cfg.webhookPath, secret_token: cfg.webhookSecret, allowed_updates: ['message', 'edited_message', 'callback_query', 'my_chat_member', 'pre_checkout_query'] });
    // the menu everybody sees holds what everybody can do; the owner's chat gets the owner's commands on top
    const base = [{ command: 'start', description: 'Открыть ' + cfg.appName }, { command: 'login', description: 'Ссылка для входа в браузере' }, { command: 'help', description: 'Что умеет бот' }];
    await T.tg('setMyCommands', { commands: base });
    const boss = await auth.ownerId();
    if (boss) await T.tg('setMyCommands', { scope: { type: 'chat', chat_id: boss }, commands: base.slice(0, 2).concat([
      { command: 'ask', description: 'Сессия с Claude' },
      { command: 'digest', description: 'Лента проекта из переписки' },
      { command: 'desk', description: 'Рабочий стол анкет и задачи' },
      { command: 'path', description: 'Путь стажёра: шаги, карточки, календарь' },
      { command: 'backup', description: 'Копия данных файлом' },
    ], base.slice(2)) }).catch((e) => console.warn('[bot] the owner\'s commands are not set:', e.message));
    await T.tg('setMyCommands', { scope: { type: 'all_group_chats' }, commands: [
      { command: 'project', description: 'Что сейчас по проекту' },
      { command: 'task', description: 'Предложить задачу' },
      { command: 'note', description: 'Оставить заметку' },
    ] }).catch((e) => console.warn('[bot] group commands are not set:', e.message));
    const owner = await auth.ownerId();
    if (owner) await setMenu(owner);
    console.log('[bot] @' + botName + ' is listening');
    // chats the bot should collect from, where it has no administrator's rights yet, hear the request once
    groups.sweep().catch((e) => console.error('[bot] chats not checked:', e.message));
    return true;
  } catch (e) { console.error('[bot] setup failed:', e.message); return false; }
}

module.exports = { googleConnected, setup, handleUpdate, maybeBackup, sendBackup, parseHeader, matchProject, name: () => botName, readsAll: () => botReadsAll, forgetTz: clock.forget };
