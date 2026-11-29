'use strict';
// A document a team answers: an offer, terms, a plan. Somebody who runs a project sends the bot a text file with
// the caption «/offer проект»; the bot keeps it, shows how it looks and sends it to the project's work chat when
// told to. The page ends with two buttons: «Согласен с условиями» and «Хочу уточнить» (with a field for the
// question). Every answer is kept on the document, lands in the project's messages for review like any reply
// of a client, and those who run the project hear about it at once.
//
// The text lives in the server's own collection `offers` (id of<10 hex>): the page of the dashboard never reads
// it, a backup carries it. A document opens by its token and only inside Telegram, so every answer has a name.
//
// An invoice is the same document with `kind: 'invoice'` (caption «/invoice проект»): a client gets it as a link,
// and the page ends with «Я оплатил(а)» (with a field for the number of the transfer) and «Есть вопрос».
//
// An invoice can also be paid in Telegram Stars. The line «Оплата звёздами: 900» in its text adds the button
// «Оплатить звёздами» to the page: the bot draws up a Stars invoice, Telegram takes the payment, and the bot writes
// to whoever paid at once. The section «## После оплаты» of the text is never shown on the page: it is what the
// bot sends after a payment in Stars (the link to the call, say).
//
// An invoice can have hosts: the people who run what it sells (a paid call, say). Those who run the project take
// the host's link from the invoice («Страница ведущего») and may tie the invoice to a meeting of the project.
// Whoever opens the link is bound to this invoice alone: the page shows when the meeting is, the link to the
// call, who has paid and how many they are; the bot tells the host of every new payment and reminds of the meeting.
const crypto = require('crypto');
const express = require('express');
const cfg = require('./config');
const db = require('./db');
const auth = require('./auth');
const hub = require('./realtime');
const T = require('./telegram');
const clock = require('./clock');
const remind = require('./remind');
const journal = require('./journal');
const join = require('./join');

let B = null; // what the bot lends: say, kb, esc, projects, pname, mine, matchProject, botName
const init = (ctx) => { B = ctx; };

const MAX_MD = 100 * 1024, MAX_ASK = 2000, MAX_PAID = 300, MAX_ANSWERS = 400;
const TOKEN_RE = /^[A-Za-z0-9_-]{16}$/, ID_RE = /^of[0-9a-f]{10}$/;
const https = () => /^https:\/\//.test(cfg.baseUrl);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const one = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const plain = (s) => String(s || '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`([^`]+)`/g, '$1');
const isInv = (o) => !!o && o.kind === 'invoice';
// what differs between a document to agree with and an invoice to pay
const W = (o) => (isInv(o)
  ? { what: 'счёт', open: 'Открыть счёт', end: 'В конце две кнопки: «Я оплатил(а)» с полем для номера перевода и «Есть вопрос».' }
  : { what: 'документ', open: 'Открыть документ', end: 'В конце две кнопки: «Согласен с условиями» и «Хочу уточнить».' });
const person = (u) => auth.fullName(u || {}) || (u && u.username ? '@' + u.username : 'Без имени');

/* ---------- the text ---------- */
// The title is the first heading; without one, the first line. The lead is the first paragraph under it.
function outline(md, fallback) {
  const lines = String(md || '').split('\n').map((l) => l.trim());
  let title = '', lead = '', at = -1;
  for (let i = 0; i < lines.length; i++) { const h = /^#{1,3}\s+(.+)$/.exec(lines[i]); if (h) { title = h[1]; at = i; break; } }
  if (!title) { at = lines.findIndex((l) => l); title = at >= 0 ? lines[at] : ''; }
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l) { if (lead) break; continue; }
    if (/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|\||>|```)/.test(l)) { if (lead) break; continue; }
    lead += (lead ? ' ' : '') + l;
  }
  return { title: one(plain(title), 120) || one(fallback, 120) || 'Документ', lead: one(plain(lead), 400) };
}
const url = (o) => 'https://t.me/' + B.botName() + '?start=of_' + o.token;
// what the work chat hears: the words of the one who sends it, or the title with the first paragraph
function chatText(o) {
  const body = o.note ? esc(o.note) : '<b>' + esc(o.title) + '</b>' + (o.lead ? '\n\n' + esc(o.lead) : '');
  return body + '\n\nОткройте ' + W(o).what + ' кнопкой ниже. ' + W(o).end;
}

/* ---------- storage ---------- */
const all = async () => (await db.listDocs('offers')).filter((d) => d.data && d.data.token);
const byToken = async (token) => (TOKEN_RE.test(String(token || '')) ? (await all()).find((d) => d.data.token === token) || null : null);
async function create(project, md, extra) {
  const text = String(md || '').replace(/\u0000/g, '').replace(/\r\n?/g, '\n').trim();
  if (!text) throw Object.assign(new Error('empty'), { code: 'empty' });
  if (Buffer.byteLength(text) > MAX_MD) throw Object.assign(new Error('too large'), { code: 'too_large' });
  const o = outline(text, extra && extra.name);
  const id = 'of' + crypto.randomBytes(5).toString('hex');
  return db.setDoc('offers', id, {
    project, title: o.title, lead: o.lead, md: text, note: one(extra && extra.note, 1200), token: crypto.randomBytes(12).toString('base64url'),
    at: new Date().toISOString(), by: one(extra && extra.by, 80), sent: [], answers: [],
    ...(extra && extra.kind === 'invoice' ? { kind: 'invoice' } : {}),
  });
}
// An invoice puts the money it waits for into the project's budget as planned income: the sum and the currency are
// read from the line «К оплате: 100 USD». The owner marks it as received in the dashboard once the money is there.
const SIGNS = { '$': 'USD', '€': 'EUR', '₾': 'GEL', '₽': 'RUB', '₹': 'INR', '₺': 'TRY' };
function due(md) {
  const m = /к\s+оплате[^0-9\n]{0,12}([0-9][0-9  .,]*)\s*(USD|EUR|GEL|RUB|INR|TRY|[$€₾₽₹₺])/i.exec(plain(md));
  if (!m) return null;
  const amount = +m[1].replace(/[  ]/g, '').replace(/,(\d{1,2})$/, '.$1').replace(/,/g, '');
  return amount > 0 ? { amount, cur: SIGNS[m[2]] || m[2].toUpperCase() } : null;
}
// «Оплата звёздами: 900»: the price of the invoice in Telegram Stars; 0 when the invoice takes no Stars
function stars(md) {
  const m = /оплата\s+зв[её]здами[^0-9\n]{0,12}([0-9][0-9 \u00a0]*)/i.exec(plain(md));
  const n = m ? +m[1].replace(/[ \u00a0]/g, '') : 0;
  return Number.isInteger(n) && n >= 1 && n <= 100000 ? n : 0;
}
// «## После оплаты» and everything under it, up to the next heading: kept off the page, sent after a payment in Stars
const AFTER_RE = /(^|\n)#{1,3}[ \t]+после[ \t]+оплаты[ \t]*(?:\n([\s\S]*?))?(?=\n#{1,3}[ \t]|$)/i;
const after = (md) => { const m = AFTER_RE.exec(String(md || '')); return m ? String(m[2] || '').trim().slice(0, 3000) : ''; };
// «## Распределение бюджета»: how the money of the invoice is shared («- Ведущий: 30%»). Like «После оплаты» it is
// kept off the page of the one who pays; the hosts see it on their page, next to the sum collected.
const SPLIT_RE = /(^|\n)#{1,3}[ \t]+(?:распределение(?:[ \t]+бюджета)?|бюджет)[ \t]*(?:\n([\s\S]*?))?(?=\n#{1,3}[ \t]|$)/i;
function split(md) {
  const m = SPLIT_RE.exec(String(md || '')), out = [];
  for (const l of (m ? String(m[2] || '') : '').split('\n')) {
    const x = /^[ \t]*[-*+][ \t]+(.*?)[ \t]*[:—–-][ \t]*(\d{1,3}(?:[.,]\d{1,2})?)[ \t]*%[ \t]*$/.exec(l);
    const pct = x ? +x[2].replace(',', '.') : 0;
    if (x && pct > 0 && pct <= 100 && out.length < 12) out.push({ label: one(plain(x[1]), 80), pct });
  }
  return out;
}
const shown = (md) => String(md || '').replace(AFTER_RE, '$1').replace(SPLIT_RE, '$1').trim();
// An invoice with several ways to pay opens as a few short screens instead of one long page: what it is for, the
// choice of a way, then that way alone with a «Скопировать» button at every value. The ways are the list under
// the heading «Как оплатить»: a top-level item is a way («- **Россия**»), the items indented under it are its
// rows («  - Карта: `2200 …`»; what stands in backticks is what the button copies). The lines of the section
// above the list are shown over the choice, the lines below it under every way paid by a transfer.
const PAY_RE = /^#{1,3}[ \t]+(?:как[ \t]+оплатить|способы[ \t]+оплаты)[ \t]*$/i;
function flow(md) {
  const L = shown(md).split('\n'), at = L.findIndex((l) => PAY_RE.test(l.trim()));
  if (at < 0) return null;
  let end = L.findIndex((l, i) => i > at && /^#{1,3}[ \t]+\S/.test(l.trim()));
  if (end < 0) end = L.length;
  const methods = [], lead = [], note = [], price = stars(md);
  let cur = null;
  for (const raw of L.slice(at + 1, end)) {
    const top = /^[-*+][ \t]+(.+)$/.exec(raw), row = /^[ \t]{2,}[-*+][ \t]+(.+)$/.exec(raw);
    if (top) {
      // «**Россия:** остальное» keeps the rest as the first row
      const b = /^\*\*(.+?)\*\*[ \t]*:?[ \t]*(.*)$/.exec(top[1].trim()), label = one((b ? b[1] : top[1]).replace(/:\s*$/, ''), 60);
      cur = { label, rows: [] };
      if (b && b[2]) cur.rows.push({ name: '', text: one(b[2], 400) });
      if (/зв[её]зд|stars/i.test(label)) cur.kind = 'stars';
      methods.push(cur);
    } else if (row && cur) {
      const t = row[1].trim(), c = /^([^:`*\[\]]{1,40}):[ \t]+(.+)$/.exec(t);
      cur.rows.push(c ? { name: one(c[1], 40), text: one(c[2], 400) } : { name: '', text: one(t, 400) });
    } else if (raw.trim() && !/оплата\s+зв[её]здами/i.test(raw)) (methods.length ? note : lead).push(raw.trim());
    else if (!raw.trim()) (methods.length ? note : lead).push('');
  }
  // Stars are a way of their own when the invoice takes them, and no way at all when it does not
  const list = methods.filter((m) => m.kind !== 'stars' || price).slice(0, 12);
  if (price && !list.some((m) => m.kind === 'stars')) list.push({ label: 'Звёзды Telegram', kind: 'stars', rows: [] });
  if (list.length < 2) return null;
  const text = (a) => a.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return { about: text(L.slice(0, at).concat([''], L.slice(end))), lead: text(lead), methods: list, note: text(note) };
}
// a message of the bot has no Markdown: a link keeps its address
const flat = (s) => String(s || '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1: $2').replace(/`([^`]+)`/g, '$1');
const PAYLOAD_RE = /^of:(of[0-9a-f]{10}):(\d+)$/;
async function planIncome(doc) {
  const o = doc.data, sum = due(o.md);
  if (!sum) return null;
  const id = 'b' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'), at = new Date().toISOString();
  const rec = await db.setDoc('money', id, {
    kind: 'in', amount: sum.amount, cur: sum.cur, date: clock.parts(Date.now(), await clock.appTz()).d, project: o.project,
    cat: 'Счёт', title: 'Счёт «' + o.title + '»', plan: true, invoice: doc.id, u: at,
  });
  hub.publish('money', id, rec.data, rec.version);
  journal.note('add', 'money', id, rec.data, null, 'бот');
  await db.mutateDoc('offers', doc.id, (cur) => { if (cur.token) cur.money = id; return cur; });
  return sum;
}
// deleting an invoice takes back its planned income; money already marked as received stays
async function dropIncome(o) {
  const rec = o.money && await db.getDoc('money', o.money);
  if (!rec || !rec.data.plan) return;
  await db.deleteDoc('money', rec.id);
  hub.publish('money', rec.id, null, 0, null, rec.data);
  journal.note('del', 'money', rec.id, null, rec.data, 'бот');
  // as every deletion: a mark, so a later merge of copies does not bring the record back
  const at = new Date().toISOString(), g = await db.setDoc('gone', ('money-' + rec.id).slice(0, 64), { c: 'money', i: rec.id, at, u: at });
  hub.publish('gone', g.id, g.data, g.version);
}
const fmt = (s) => String(s.amount).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ' + s.cur;

// the last word of everybody: who agreed, who paid (with what number), who asked what
function tally(o) {
  const yes = new Map(), asks = [], paid = [];
  for (const a of Array.isArray(o.answers) ? o.answers : []) {
    if (a.kind === 'yes') yes.set(a.tg, a); else if (a.kind === 'paid') paid.push(a); else if (a.kind === 'ask') asks.push(a);
  }
  return { yes: [...yes.values()], paid, asks };
}
const who = (a) => esc(a.name || 'Без имени') + (a.username ? ' (@' + esc(a.username) + ')' : '');
function answersText(o) {
  const t = tally(o), lines = [];
  if (isInv(o)) lines.push(t.paid.length ? '<b>Отметки об оплате (' + t.paid.length + '):</b>\n' + t.paid.map((a) => '• ' + who(a) + ': ' + esc(one(a.text, 300))).join('\n') : 'Оплату пока никто не отметил.');
  else lines.push(t.yes.length ? '<b>Согласны (' + t.yes.length + '):</b>\n' + t.yes.map((a) => '• ' + who(a)).join('\n') : 'Согласных пока нет.');
  if (t.asks.length) lines.push('<b>Вопросы (' + t.asks.length + '):</b>\n' + t.asks.slice(-12).map((a) => '• ' + who(a) + ': ' + esc(one(a.text, 500))).join('\n'));
  return lines.join('\n\n');
}

/* ---------- the bot: those who run the project ---------- */
const chatsOf = async (project) => (await db.listDocs('chats')).filter((d) => d.data.project === project && d.data.on !== false && d.data.tg);
async function card(chat, doc) {
  const o = doc.data, p = await db.getDoc('projects', o.project), chats = await chatsOf(o.project), rows = [];
  if (https()) rows.push([{ text: W(o).open, web_app: { url: cfg.baseUrl + '/o/' + o.token } }]);
  chats.slice(0, 6).forEach((c) => rows.push([{ text: ('Отправить в чат «' + one(c.data.title, 30) + '»').slice(0, 60), callback_data: 'of:s:' + doc.id + ':' + c.id }]));
  if (isInv(o)) rows.push([{ text: 'Страница ведущего', callback_data: 'of:h:' + doc.id }]);
  rows.push([{ text: 'Ответы', callback_data: 'of:a:' + doc.id }, { text: isInv(o) ? 'Удалить счёт' : 'Удалить документ', callback_data: 'of:d:' + doc.id }]);
  // an invoice goes to a client as a link; a work chat is the second way
  if (isInv(o)) {
    return B.say(chat, 'Счёт <b>«' + esc(o.title) + '»</b> сохранён в проекте <b>' + esc(p ? B.pname(p) : '') + '</b>.\n\n' +
      'Перешли клиенту эту ссылку, она откроет счёт у меня в Telegram:\n' + esc(url(o)) + '\n\n' +
      'В конце счёта две кнопки: «Я оплатил(а)» с полем для номера перевода и «Есть вопрос». Каждую отметку я пришлю сюда и сохраню в переписке проекта.' +
      (flow(o.md) ? '\n\nСпособов оплаты в счёте: ' + flow(o.md).methods.length + '. Счёт откроется короткими экранами: описание, выбор способа, затем реквизиты одного способа с кнопками «Скопировать».' : '') +
      (split(o.md).length ? '\n\nРаспределение бюджета: ' + split(o.md).map((x) => esc(x.label) + ' ' + x.pct + '%').join(', ') + '. Его и сумму сбора видят ведущие на своей странице; тому, кто платит, раздел не показывается.' +
        (Math.abs(split(o.md).reduce((a, x) => a + x.pct, 0) - 100) > 0.01 ? ' Доли в сумме дают ' + split(o.md).reduce((a, x) => a + x.pct, 0) + '%, а не 100%: проверь файл.' : '') : '') +
      (stars(o.md) ? '\n\nОплата звёздами включена: ' + stars(o.md) + ' ⭐. ' + (after(o.md) ? 'После такой оплаты я сам отправлю человеку раздел «После оплаты» из счёта; на странице счёта этого раздела нет.' : 'Раздела «После оплаты» в счёте нет: после оплаты звёздами я только поблагодарю человека, остальное нужно написать самому.')
        : '\n\nЧтобы счёт можно было оплатить звёздами Telegram, добавь в файл строку «Оплата звёздами: 900», а то, что прислать после оплаты, — в раздел «## После оплаты».') +
      (chats.length ? '\n\nМожно отправить и в рабочий чат, сообщение будет таким:\n<blockquote>' + chatText(o) + '</blockquote>' : ''), B.kb(rows));
  }
  return B.say(chat, 'Документ <b>«' + esc(o.title) + '»</b> сохранён в проекте <b>' + esc(p ? B.pname(p) : '') + '</b>.\n\n' +
    'В конце страницы две кнопки: «Согласен с условиями» и «Хочу уточнить» с полем для вопроса. Каждый ответ я пришлю координаторам проекта и сохраню в его переписке.\n\n' +
    (chats.length ? 'Сообщение для чата будет таким:' : 'У проекта нет рабочего чата со мной. Добавь меня в чат команды (страница проекта → «Рабочие чаты») или перешли людям эту ссылку сам:\n' + esc(url(o)) + '\n\nСообщение для чата было бы таким:') +
    '\n<blockquote>' + chatText(o) + '</blockquote>', B.kb(rows));
}
// A text file with the caption «/offer проект»; the lines of the caption after the first one are the words for the chat.
// «/invoice проект» does the same for an invoice.
async function fromFile(m, kind) {
  const chat = m.chat.id, d = m.document, cap = String(m.caption || '').trim(), inv = kind === 'invoice', cmd = inv ? '/invoice' : '/offer';
  const head = /^\/(?:offer|invoice)(?:@\w+)?[ \t]*([^\n]*)(?:\n([\s\S]*))?$/i.exec(cap) || [], query = (head[1] || '').trim(), note = (head[2] || '').trim();
  if (!/^text\//.test(d.mime_type || '') && !/\.(md|txt|markdown)$/i.test(String(d.file_name || ''))) return B.say(chat, (inv ? 'Счёт' : 'Документ') + ' принимаю текстовым файлом: .md или .txt.');
  if ((+d.file_size || 0) > MAX_MD) return B.say(chat, 'Файл больше 100 КБ. Сократи документ или раздели его на два.');
  const list = await B.projects(), mp = query ? B.matchProject(query, list, false) : { best: list.length === 1 ? list[0] : null };
  if (!mp.best) return B.say(chat, query ? 'Не нашёл проект «' + esc(query) + '». Пришли файл ещё раз с подписью: ' + cmd + ' название проекта' : 'К какому проекту относится ' + (inv ? 'счёт' : 'документ') + '? Пришли файл ещё раз с подписью: ' + cmd + ' название проекта');
  const text = (await T.readFile(d.file_id, MAX_MD)).toString('utf8');
  let doc;
  try { doc = await create(mp.best.id, text, { name: String(d.file_name || '').replace(/\.[a-z]+$/i, ''), note, by: B.me().name, kind: inv ? 'invoice' : '' }); }
  catch (e) { return B.say(chat, e.code === 'empty' ? 'В файле нет текста.' : 'Файл больше 100 КБ. Сократи документ или раздели его на два.'); }
  journal.event('bulk', (inv ? 'Счёт «' : 'Документ на согласование «') + doc.data.title + '»: проект «' + B.pname(mp.best) + '»', B.me().name || 'бот');
  if (inv) {
    const sum = await planIncome(doc);
    doc = await db.getDoc('offers', doc.id);
    await card(chat, doc);
    return B.say(chat, sum ? 'В бюджет проекта добавил плановый доход: <b>' + esc(fmt(sum)) + '</b>. Когда деньги придут, сними в записи галочку «Это план».'
      : 'Сумму в счёте не нашёл, в бюджет ничего не записал. Чтобы записалось само, в счёте нужна строка вида «К оплате: 100 USD».');
  }
  return card(chat, doc);
}
// «/offer» without a file: the documents of my projects and how to add one
async function list(chat) {
  const mine = (await all()).filter((d) => B.mine(d.data.project)).sort((a, b) => String(b.data.at).localeCompare(String(a.data.at)));
  const how = 'Чтобы отправить команде документ на согласование, пришли мне файл .md или .txt с подписью:\n<code>/offer название проекта</code>\nСо второй строки подписи можно написать свой текст сообщения для чата.\n\nСчёт клиенту — так же, с подписью <code>/invoice название проекта</code>.';
  if (!mine.length) return B.say(chat, 'Документов и счетов пока нет.\n\n' + how);
  const ps = await B.projects(), rows = mine.slice(0, 8).map((d) => [{ text: one(d.data.title, 44), callback_data: 'of:c:' + d.id }]);
  const lines = mine.slice(0, 8).map((d) => {
    const t = tally(d.data), p = ps.find((x) => x.id === d.data.project);
    return '• ' + (isInv(d.data) ? 'Счёт ' : '') + '<b>' + esc(d.data.title) + '</b>' + (p ? ', ' + esc(B.pname(p)) : '') + ': ' +
      (isInv(d.data) ? (t.paid.length ? 'оплата отмечена' : 'не оплачен') : 'согласны ' + t.yes.length) + ', вопросов ' + t.asks.length;
  });
  return B.say(chat, 'Документы на согласование:\n' + lines.join('\n') + '\n\nНажми на документ, чтобы открыть его, отправить в чат или посмотреть ответы.\n\n' + how, B.kb(rows));
}
// of:c:<id> the card, of:s:<id>:<chat> send to a work chat, of:a:<id> the answers, of:d:<id> / of:D:<id> delete
async function onCallback(cq, data, chat, ack, edit) {
  const hm = /^of:([heE]):(of[0-9a-f]{10})(?::([A-Za-z0-9_-]{1,40}))?$/.exec(data);
  if (hm) return hostCallback(hm, chat, ack);
  const m = /^of:([csadD]):(of[0-9a-f]{10})(?::(g\d{1,20}))?$/.exec(data);
  if (!m) return ack();
  const doc = await db.getDoc('offers', m[2]);
  if (!doc || !B.mine(doc.data.project)) { await ack('Этого документа уже нет'); return undefined; }
  const o = doc.data;
  if (m[1] === 'c') { await ack(); return card(chat, doc); }
  if (m[1] === 'a') { await ack(); return B.say(chat, '<b>«' + esc(o.title) + '»</b>\n\n' + answersText(o)); }
  if (m[1] === 'd') { await ack(); return B.say(chat, (isInv(o) ? 'Удалить счёт «' : 'Удалить документ «') + esc(o.title) + '» вместе с ответами? Ссылка на него перестанет открываться.' + (isInv(o) ? ' Плановый доход по счёту уйдёт из бюджета.' : ''), B.kb([[{ text: 'Да, удалить', callback_data: 'of:D:' + doc.id }], [{ text: 'Отмена', callback_data: 'x' }]])); }
  if (m[1] === 'D') {
    await db.deleteDoc('offers', doc.id);
    if (isInv(o)) await dropIncome(o);
    journal.event('bulk', (isInv(o) ? 'Счёт «' : 'Документ на согласование «') + o.title + '» удалён', B.me().name || 'бот');
    await ack('Удалил');
    return edit(chat, (isInv(o) ? 'Счёт «' : 'Документ «') + esc(o.title) + '» удалён. Сообщения в переписке проекта остались.');
  }
  // send: the work chat of this very project, the bot still in it
  const ch = m[3] ? (await chatsOf(o.project)).find((c) => c.id === m[3]) : null;
  if (!ch) return ack('Этот чат больше не привязан к проекту');
  if (!B.botName()) return ack('Бот ещё не готов, попробуй через минуту');
  try {
    await T.tg('sendMessage', { chat_id: ch.data.tg, text: chatText(o), parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: [[{ text: W(o).open, url: url(o) }]] } });
  } catch (e) {
    await ack('Не отправилось');
    return B.say(chat, 'Не получилось написать в чат «' + esc(ch.data.title || '') + '»: ' + esc(e.message) + '. Проверь, что я всё ещё в этом чате и могу там писать.');
  }
  const kept = await db.mutateDoc('offers', doc.id, (cur) => { if (cur.token) cur.sent = (Array.isArray(cur.sent) ? cur.sent : []).concat([{ chat: ch.id, at: new Date().toISOString(), by: B.me().name || '' }]).slice(-20); return cur; });
  if (!kept.data.token) await db.deleteDoc('offers', doc.id); // deleted while the message was on its way
  journal.event('bulk', 'Документ «' + o.title + '» отправлен в чат «' + one(ch.data.title, 50) + '»', B.me().name || 'бот');
  await ack('Отправил');
  return B.say(chat, 'Отправил «' + esc(o.title) + '» в чат «' + esc(ch.data.title || '') + '». Ответы буду присылать сюда; все сразу: /offer.');
}

/* ---------- the bot: anybody with the link ---------- */
// «/start of_<token>»: the button under the message in the work chat leads here
async function start(m, token) {
  const doc = await byToken(token);
  if (!doc) return B.say(m.chat.id, 'Этот документ больше не доступен. Попросите у организатора новую ссылку.');
  const inv = isInv(doc.data);
  return B.say(m.chat.id, '<b>' + esc(doc.data.title) + '</b>' + (doc.data.lead ? '\n\n' + esc(doc.data.lead) : '') +
    (!https() ? '\n\nУ сервера пока нет публичного адреса, ' + W(doc.data).what + ' открыть нельзя.'
      : inv ? '\n\nСчёт открывается прямо здесь, в Telegram. После оплаты отметьте её в конце счёта и укажите номер перевода.' + (stars(doc.data.md) ? ' Оплатить можно и звёздами Telegram: кнопка в конце счёта.' : '')
        : '\n\nДокумент открывается прямо здесь, в Telegram. В конце можно согласиться с условиями или задать вопрос.'),
  https() ? { inline_keyboard: [[{ text: W(doc.data).open, web_app: { url: cfg.baseUrl + '/o/' + doc.data.token } }]] } : undefined);
}

/* ---------- the page ---------- */
function stateFor(doc, user, p) {
  const o = doc.data, tg = String(user.id), mine = (Array.isArray(o.answers) ? o.answers : []).filter((a) => a.tg === tg);
  const yes = mine.filter((a) => a.kind === 'yes').pop();
  const st = {
    title: o.title, md: shown(o.md), project: p ? String(p.data.name || '') : '', app: cfg.appName, by: o.by || '', at: o.at,
    user: { name: person(user) },
    mine: { yes: yes ? yes.at : '', asks: mine.filter((a) => a.kind === 'ask').map((a) => ({ text: a.text, at: a.at })) },
  };
  if (isInv(o)) {
    st.kind = 'invoice'; st.mine.paid = mine.filter((a) => a.kind === 'paid').map((a) => ({ text: a.text, at: a.at, ...(a.stars ? { stars: a.stars } : {}) }));
    if (stars(o.md) && cfg.botToken) st.stars = stars(o.md);
    const f = flow(o.md);
    if (f) { if (!st.stars) f.methods = f.methods.filter((m) => m.kind !== 'stars'); if (f.methods.length >= 2) st.flow = f; }
  }
  return st;
}
async function answer(doc, user, kind, text, extra) {
  const tg = String(user.id), at = new Date().toISOString(), o = doc.data;
  const entry = { tg, name: person(user), username: String(user.username || '').slice(0, 40), kind, at };
  if (kind === 'ask' || kind === 'paid') entry.text = text;
  if (kind === 'paid' && extra && extra.stars) entry.stars = extra.stars;
  let added = false;
  const next = await db.mutateDoc('offers', doc.id, (cur) => {
    if (!cur.token) return cur; // deleted meanwhile
    const list = Array.isArray(cur.answers) ? cur.answers : [];
    // «согласен» is said once; the same question (or payment) twice in a row is a double tap
    const last = list.filter((a) => a.tg === tg).pop();
    if (kind === 'yes' ? list.some((a) => a.tg === tg && a.kind === 'yes') : !!last && last.kind === kind && last.text === text) return cur;
    cur.answers = list.concat([entry]).slice(-MAX_ANSWERS);
    added = true;
    return cur;
  });
  if (!next.data.token) { await db.deleteDoc('offers', doc.id); return null; }
  if (!added) return next;
  // the reply of a person is kept in the project's messages and waits for review, as every reply does
  const tz = await clock.appTz(), id = 'of' + crypto.randomBytes(6).toString('hex');
  const body = kind === 'yes' ? 'Согласен с условиями документа «' + o.title + '».'
    : kind === 'paid' ? 'Оплатил(а) счёт «' + o.title + '»: ' + text
      : 'Вопрос по ' + (isInv(o) ? 'счёту' : 'документу') + ' «' + o.title + '»: ' + text;
  const msg = await db.setDoc('messages', id, {
    project: o.project, contact: '', from: entry.name + (entry.username ? ' (@' + entry.username + ')' : ''), text: body, summary: '',
    date: clock.parts(Date.now(), tz).d, channel: 'tg', review: 'pending', proposal: null, applied: [], src: 'offer', u: at,
  });
  hub.publish('messages', id, msg.data, msg.version);
  journal.note('add', 'messages', id, msg.data, null, 'бот');
  const link = entry.username ? '@' + esc(entry.username) : '<a href="tg://user?id=' + tg + '">' + esc(entry.name) + '</a>';
  const nm = '<b>' + esc(entry.name) + '</b>' + (entry.username ? ' (@' + esc(entry.username) + ')' : '');
  const news = kind === 'yes' ? nm + ': согласен с условиями документа «' + esc(o.title) + '».'
    : kind === 'paid' && extra && extra.stars ? nm + ' оплатил(а) счёт «' + esc(o.title) + '» звёздами Telegram: ' + extra.stars + ' ⭐. ' +
      (extra.sent ? 'Раздел «После оплаты» из счёта я уже отправил.' : 'В счёте нет раздела «После оплаты»: что делать дальше, человеку нужно написать самому.') + ' Написать: ' + link
    : kind === 'paid' ? nm + ' отметил(а) оплату счёта «' + esc(o.title) + '»:\n<blockquote>' + esc(text) + '</blockquote>\nПроверь поступление. Написать: ' + link
      : nm + ' хочет уточнить по ' + (isInv(o) ? 'счёту' : 'документу') + ' «' + esc(o.title) + '»:\n<blockquote>' + esc(text) + '</blockquote>\nОтветить: ' + link;
  if (cfg.botToken) await join.tell(o.project, tg, news).catch((e) => console.error('[offer] not told:', e.message));
  // the hosts of the invoice hear of a payment too: the name and the count, never what was written about the transfer
  if (kind === 'paid' && cfg.botToken && hostsOf(next.data).length) {
    const list = payers(next.data), mine = list.find((x) => x.at === at), first = !!mine;
    if (first) for (const h of hostsOf(next.data)) {
      if (h.tg === tg) continue;
      await B.say(h.tg, 'Новый участник эфира «' + esc(o.title) + '»: ' + nm + (mine.way ? ', ' + esc(mine.way) : '') + (mine.sure ? '' : ' — оплата отмечена, поступление проверяет организатор') + '.\nВсего участников: ' + list.length + '.',
        https() && next.data.host ? { inline_keyboard: [[{ text: 'Открыть страницу эфира', web_app: { url: cfg.baseUrl + '/oh/' + next.data.host } }]] } : undefined).catch((e) => console.error('[offer] the host is not told:', e.message));
    }
  }
  return next;
}
/* ---------- the hosts of what an invoice sells ---------- */
const hostUrl = (o) => 'https://t.me/' + B.botName() + '?start=oh_' + o.host;
const byHost = async (token) => (TOKEN_RE.test(String(token || '')) ? (await all()).find((d) => d.data.host === token && isInv(d.data)) || null : null);
const hostsOf = (o) => (Array.isArray(o.hosts) ? o.hosts : []);
// the meeting an invoice is tied to: the moment it starts and how to tell people when it is
async function meeting(o) {
  const e = o.event ? await db.getDoc('events', o.event) : null;
  if (!e || !e.data.date) return null;
  const tz = await clock.appTz(), ms = clock.wallToMs(e.data.date, e.data.time || '00:00', tz);
  if (!isFinite(ms)) return null;
  const w = clock.shown(e.data, ms, tz, 'ru');
  return { id: e.id, title: String(e.data.title || ''), ms, timed: !!e.data.time, d: w.d, t: e.data.time ? w.t : '', label: w.label, link: remind.okLink(e.data.link) ? e.data.link : '' };
}
const DAY = (d) => { const x = new Date(d + 'T00:00:00Z'); return x.getUTCDate() + ' ' + ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'][x.getUTCMonth()]; };
const whenText = (mt) => (mt ? DAY(mt.d) + (mt.t ? ', ' + mt.t + ' (' + mt.label + ')' : '') : 'дата ещё не назначена');
// who has paid, without what they wrote about the transfer: the name, the way and the time
function payers(o) {
  const f = flow(o.md), labels = f ? f.methods.map((m) => m.label) : [], seen = new Set(), out = [];
  for (const a of (Array.isArray(o.answers) ? o.answers : []).filter((x) => x.kind === 'paid')) {
    if (seen.has(a.tg)) continue; // a person is counted once, by the first payment
    seen.add(a.tg);
    const way = a.stars ? 'Звёзды Telegram' : labels.find((l) => String(a.text || '').startsWith(l + ': ')) || '';
    out.push({ name: a.name || 'Без имени', username: a.username || '', way, sure: !!a.stars, at: a.at });
  }
  return out;
}
// reminders of the meeting for a host: a day and an hour before, by the same rules as for a participant
async function remindHost(evId, h) {
  const id = (evId + '-' + h.tg).slice(0, 64), cur = await db.getDoc('evsubs', id);
  if (cur) return;
  const d = await db.setDoc('evsubs', id, { event: evId, tg: String(h.tg), name: h.name || '', username: h.username || '', rem: [1440, 60], lang: 'ru', asked: true, u: new Date().toISOString() });
  hub.publish('evsubs', d.id, d.data, d.version);
}
// Whoever comes by the host's link becomes a host of this invoice, once. Those who run the project only look.
async function bindHost(doc, user) {
  const tg = String(user.id), o = doc.data;
  if (hostsOf(o).some((h) => h.tg === tg)) return { doc, added: false, lead: false };
  const owner = await auth.ownerId();
  if (String(owner || '') === tg || (await auth.managersOf(o.project)).includes(tg)) return { doc, added: false, lead: true };
  const h = { tg, name: person(user), username: String(user.username || '').slice(0, 40), at: new Date().toISOString() };
  let added = false;
  const next = await db.mutateDoc('offers', doc.id, (cur) => {
    if (!cur.token) return cur;
    const list = Array.isArray(cur.hosts) ? cur.hosts : [];
    if (list.some((x) => x.tg === tg) || list.length >= 20) return cur;
    cur.hosts = list.concat([h]); added = true;
    return cur;
  });
  if (!next.data.token) { await db.deleteDoc('offers', doc.id); return null; }
  if (added) {
    if (next.data.event) await remindHost(next.data.event, h).catch((e) => console.error('[offer] no reminders for the host:', e.message));
    const nm = '<b>' + esc(h.name) + '</b>' + (h.username ? ' (@' + esc(h.username) + ')' : '');
    if (cfg.botToken) await join.tell(o.project, tg, nm + ' открыл(а) страницу ведущего по счёту «' + esc(o.title) + '»: видит дату, ссылку на созвон и список оплативших, получает сообщения о новых оплатах.').catch((e) => console.error('[offer] not told:', e.message));
  }
  return { doc: next, added, lead: false };
}
// «/start oh_<token>»: the host's link
async function hostStart(m, token) {
  const found = await byHost(token);
  const b = found ? await bindHost(found, m.from) : null;
  if (!b) return B.say(m.chat.id, 'Эта ссылка ведущего больше не действует. Попросите у организатора новую.');
  const o = b.doc.data, mt = await meeting(o), n = payers(o).length;
  return B.say(m.chat.id, '<b>' + esc(o.title) + '</b>\n\nКогда: ' + esc(whenText(mt)) + '.\nОплатили: ' + n + '.\n\n' +
    (b.lead ? 'Так страницу видит ведущий. Вы ведёте проект, поэтому в список ведущих я вас не добавил.'
      : 'Вы ведущий этого эфира. О каждой новой оплате я напишу сюда' + (mt ? ', а об эфире напомню за день и за час.' : '.')) +
    (https() ? '' : '\n\nУ сервера пока нет публичного адреса, страницу открыть нельзя.'),
  https() ? { inline_keyboard: [[{ text: 'Открыть страницу эфира', web_app: { url: cfg.baseUrl + '/oh/' + o.host } }]] } : undefined);
}
// those who run the project: the host's link of an invoice and the meeting it is tied to
async function hostCallback(hm, chat, ack) {
  let doc = await db.getDoc('offers', hm[2]);
  if (!doc || !B.mine(doc.data.project) || !isInv(doc.data)) { await ack('Этого счёта уже нет'); return undefined; }
  if (!B.botName()) return ack('Бот ещё не готов, попробуй через минуту');
  if (hm[1] === 'E') {
    const ev = hm[3] && hm[3] !== '-' ? await db.getDoc('events', hm[3]) : null;
    if (hm[3] !== '-' && (!ev || ev.data.project !== doc.data.project)) return ack('Этой встречи уже нет');
    doc = await db.mutateDoc('offers', doc.id, (cur) => { if (cur.token) { if (ev) cur.event = ev.id; else delete cur.event; } return cur; });
    if (ev) for (const h of hostsOf(doc.data)) await remindHost(ev.id, h).catch(() => {});
    await ack(ev ? 'Привязал' : 'Отвязал');
  } else if (hm[1] === 'e') {
    await ack();
    const tz = await clock.appTz(), today = clock.parts(Date.now(), tz).d;
    const evs = (await db.listDocs('events')).filter((e) => e.data.project === doc.data.project && e.data.date && (e.data.date >= today || e.data.repeat) && Buffer.byteLength('of:E:' + doc.id + ':' + e.id) <= 64)
      .sort((a, b) => String(a.data.date).localeCompare(String(b.data.date))).slice(0, 8);
    if (!evs.length) return B.say(chat, 'У проекта нет будущих встреч. Добавь встречу в календаре проекта и нажми «Привязать встречу» ещё раз.');
    return B.say(chat, 'К какой встрече относится счёт «' + esc(doc.data.title) + '»? Её дату и ссылку на созвон увидит ведущий.',
      B.kb(evs.map((e) => [{ text: (DAY(e.data.date) + (e.data.time ? ' ' + e.data.time : '') + ' · ' + one(e.data.title, 36)).slice(0, 60), callback_data: 'of:E:' + doc.id + ':' + e.id }]).concat(doc.data.event ? [[{ text: 'Без встречи', callback_data: 'of:E:' + doc.id + ':-' }]] : [])));
  } else {
    await ack();
    if (!doc.data.host) doc = await db.mutateDoc('offers', doc.id, (cur) => { if (cur.token && !cur.host) cur.host = crypto.randomBytes(12).toString('base64url'); return cur; });
  }
  const o = doc.data;
  if (!o.token) return undefined;
  if (!o.host) return B.say(chat, 'Встреча привязана. Ссылку для ведущего даёт кнопка «Страница ведущего» у счёта.', B.kb([[{ text: 'Страница ведущего', callback_data: 'of:h:' + doc.id }]]));
  const mt = await meeting(o), hs = hostsOf(o);
  return B.say(chat, 'Страница ведущего по счёту <b>«' + esc(o.title) + '»</b>.\n\nПерешли ведущему эту ссылку:\n' + esc(hostUrl(o)) + '\n\n' +
    'Кто откроет её, станет ведущим только этого счёта: увидит дату, ссылку на созвон, кто оплатил, сколько участников собралось, сумму сбора и распределение бюджета, и будет получать от меня сообщение о каждой новой оплате. Реквизиты и то, что люди пишут о переводе, ведущий не видит.\n\n' +
    'Встреча: ' + (mt ? esc(whenText(mt)) + (mt.link ? '' : ' — ссылки на созвон у встречи пока нет') + '. Ведущим я напомню о ней за день и за час.' : 'не привязана, поэтому даты на странице нет и напоминаний не будет.') + '\n' +
    'Ведущие: ' + (hs.length ? hs.map((h) => esc(h.name) + (h.username ? ' (@' + esc(h.username) + ')' : '')).join(', ') : 'пока никто не открыл ссылку') + '.',
  B.kb([[{ text: mt ? 'Другая встреча' : 'Привязать встречу', callback_data: 'of:e:' + doc.id }]].concat(https() ? [[{ text: 'Открыть страницу ведущего', web_app: { url: cfg.baseUrl + '/oh/' + o.host } }]] : [])));
}
// the page of a host: this invoice alone
function hostRouter() {
  const r = express.Router();
  r.get('/:token', async (req, res) => {
    const doc = await byHost(req.params.token);
    if (!doc) return res.status(404).json({ error: 'link_closed' });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ title: doc.data.title, app: cfg.appName, bot: B.botName(), start: 'oh_' + doc.data.host });
  });
  r.post('/:token/me', async (req, res) => {
    const found = await byHost(req.params.token), p = found && await db.getDoc('projects', found.data.project);
    if (!found || !p) return res.status(404).json({ error: 'link_closed' });
    const user = auth.checkInitData(req.body && req.body.initData);
    if (!user) return res.status(401).json({ error: 'unauthorized' });
    const b = await bindHost(found, user);
    if (!b) return res.status(404).json({ error: 'link_closed' });
    const o = b.doc.data, mt = await meeting(o), list = payers(o), price = due(o.md);
    // the sum is the price of the invoice times the people who paid; the shares are counted from it
    const total = price ? Math.round(price.amount * list.length * 100) / 100 : 0;
    const shares = split(o.md).map((x) => ({ label: x.label, pct: x.pct, amount: price ? Math.round(total * x.pct) / 100 : 0 }));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ title: o.title, project: String(p.data.name || ''), app: cfg.appName, user: { name: person(user) }, lead: b.lead, due: price, stars: stars(o.md) || 0, sum: price ? { amount: total, cur: price.cur } : null, split: shares,
      when: mt ? { ms: mt.ms, timed: mt.timed, d: mt.d, t: mt.t, label: mt.label, title: mt.title } : null, link: mt ? mt.link : '',
      count: list.length, sure: list.filter((x) => x.sure).length, people: list.slice(-300).reverse() });
  });
  return r;
}

/* ---------- Telegram Stars ---------- */
// Telegram asks before it takes the Stars: the invoice must still be there, with the same price, for the same person
async function preCheckout(q) {
  const m = PAYLOAD_RE.exec(String(q.invoice_payload || '')), doc = m ? await db.getDoc('offers', m[1]) : null, o = doc && doc.data;
  const ok = !!o && !!o.token && isInv(o) && q.currency === 'XTR' && stars(o.md) === +q.total_amount && String((q.from && q.from.id) || '') === m[2];
  return T.tg('answerPreCheckoutQuery', ok ? { pre_checkout_query_id: q.id, ok: true }
    : { pre_checkout_query_id: q.id, ok: false, error_message: 'Этот счёт изменился или больше не доступен. Откройте его заново.' });
}
// The Stars have arrived: the payment is kept on the invoice like any «Я оплатил(а)», those who run the project
// hear about it, and the person gets the section «После оплаты». An invoice that is gone gives the Stars back.
async function paidStars(m) {
  const sp = m.successful_payment || {}, hit = PAYLOAD_RE.exec(String(sp.invoice_payload || ''));
  if (!hit || sp.currency !== 'XTR') return;
  const chat = m.chat.id, n = +sp.total_amount || 0, charge = one(sp.telegram_payment_charge_id, 120);
  const doc = await db.getDoc('offers', hit[1]);
  const kept = doc && doc.data.token && isInv(doc.data) ? await answer(doc, m.from, 'paid', 'Звёздами Telegram: ' + n + ' ⭐, платёж ' + charge, { stars: n, sent: !!after(doc.data.md) }) : null;
  if (!kept) {
    const back = await T.tg('refundStarPayment', { user_id: m.from.id, telegram_payment_charge_id: sp.telegram_payment_charge_id }).then(() => true, (e) => { console.error('[offer] Stars not refunded:', e.message); return false; });
    return B.say(chat, back ? 'Этот счёт больше не доступен, поэтому звёзды я вернул: ' + n + ' ⭐.'
      : 'Этот счёт больше не доступен, а вернуть звёзды сам я не смог. Напишите организатору, от которого получили ссылку, и назовите номер платежа: <code>' + esc(charge) + '</code>');
  }
  const note = after(doc.data.md);
  return B.say(chat, 'Оплата получена: ' + n + ' ⭐. Спасибо!\n\n<b>' + esc(doc.data.title) + '</b>\n\n' + (note ? esc(flat(note)) : 'Всё, что нужно дальше, вам напишут сюда, в Telegram.'));
}

function router(botName) {
  const r = express.Router();
  const ctx = async (req, res) => {
    const doc = await byToken(req.params.token), p = doc && await db.getDoc('projects', doc.data.project);
    if (!doc || !p) { res.status(404).json({ error: 'link_closed' }); return null; }
    const user = auth.checkInitData(req.body && req.body.initData);
    if (!user) { res.status(401).json({ error: 'unauthorized' }); return null; }
    return { doc, p, user };
  };
  // outside Telegram the page learns only where to go: the text itself is for people with a name
  r.get('/:token', async (req, res) => {
    const doc = await byToken(req.params.token);
    if (!doc) return res.status(404).json({ error: 'link_closed' });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ title: doc.data.title, app: cfg.appName, bot: botName(), start: 'of_' + doc.data.token, ...(isInv(doc.data) ? { kind: 'invoice' } : {}) });
  });
  r.post('/:token/me', async (req, res) => {
    const c = await ctx(req, res); if (!c) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(stateFor(c.doc, c.user, c.p));
  });
  // «Оплатить звёздами»: the bot draws up a Stars invoice for this very person; the page opens it inside Telegram
  r.post('/:token/stars', async (req, res) => {
    const c = await ctx(req, res); if (!c) return;
    const o = c.doc.data, n = isInv(o) ? stars(o.md) : 0;
    if (!n || !cfg.botToken) return res.status(400).json({ error: 'bad_request' });
    try {
      const link = await T.tg('createInvoiceLink', { title: one(o.title, 32), description: one(o.lead || o.title, 255), payload: 'of:' + c.doc.id + ':' + c.user.id, provider_token: '', currency: 'XTR', prices: [{ label: one(o.title, 32), amount: n }] });
      res.json({ link, stars: n });
    } catch (e) { console.error('[offer] no Stars invoice:', e.message); res.status(502).json({ error: 'telegram' }); }
  });
  r.post('/:token/answer', async (req, res) => {
    const c = await ctx(req, res); if (!c) return;
    // an offer is agreed with, an invoice is paid: each takes only its own answer
    const inv = isInv(c.doc.data), k = req.body.kind;
    const kind = k === 'ask' ? 'ask' : k === 'yes' && !inv ? 'yes' : k === 'paid' && inv ? 'paid' : '';
    const worded = kind === 'ask' || kind === 'paid';
    const text = worded ? String(req.body.text == null ? '' : req.body.text).replace(/\u0000/g, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, kind === 'paid' ? MAX_PAID : MAX_ASK) : '';
    if (!kind || (worded && text.length < 2)) return res.status(400).json({ error: 'bad_request' });
    const next = await answer(c.doc, c.user, kind, text);
    if (!next) return res.status(404).json({ error: 'link_closed' });
    res.json(stateFor(next, c.user, c.p));
  });
  return r;
}

module.exports = { init, router, hostRouter, hostStart, payers, start, fromFile, list, onCallback, create, byToken, outline, tally, due, stars, after, shown, split, flow, preCheckout, paidStars, ID_RE };
