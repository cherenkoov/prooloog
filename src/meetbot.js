'use strict';
// Club meetings in the Prooloog bot: a guest opens t.me/<bot>?start=meet, registers for the next meeting, pays the
// ticket by card transfer and sends a screenshot, the club's admins confirm it with one tap, the guest gets a one-time
// QR ticket with a table, and the door scans it. Then the bot offers the menu: the guest pre-orders in the mini app until
// 17:00, pays the restaurant (not the club) and sends a screenshot, the restaurant or an admin confirms, and the dish waits
// at the guest's table (reg.food; kv meet:food holds the restaurant's card and who confirms).
//
// Admins: the owner of this Prooloog, the Telegram usernames in MEET_ADMINS and those the owner adds with /meet_admin.
// Each admin presses /start meet once, so that the bot may write to them. An admin sets the meeting with /meet_setup
// (a message of "Key: value" lines), sees the guests with /meet_list, writes to all who paid with /meet_send, opens the
// door scanner with /meet_door. Records: kv meet:event (the meeting), meet:admins (admins' chats), meet:adminnames,
// meet:st:<tg> (where a guest is in the dialog); docs meetregs/<event>:<tg> (a registration).
const crypto = require('crypto');
const path = require('path');
const express = require('express');
const QR = require('qrcode');
const cfg = require('./config');
const db = require('./db');
const auth = require('./auth');

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const doorKey = () => sha('door:meet:' + cfg.webhookSecret).slice(0, 24);
// The restaurant's person who confirms the food payments may have no username: they open this bot link once instead.
const cashKey = () => sha('cash:meet:' + cfg.webhookSecret).slice(0, 12);
const cashLink = () => `https://t.me/${botName()}?start=meetcash_${cashKey()}`;
const cashShare = () => 'https://t.me/share/url?url=' + encodeURIComponent(cashLink()) + '&text=' + encodeURIComponent('Откройте ссылку и нажмите Start: бот будет присылать вам скриншоты оплаты предзаказов еды.');
const envAdmins = () => String(process.env.MEET_ADMINS || '').split(/[\s,]+/).map((x) => x.replace(/^@/, '').toLowerCase()).filter(Boolean);
async function isAdmin(from) {
  if (!from) return false;
  if (String(from.id) === String(await auth.ownerId())) return true;
  const u = String(from.username || '').toLowerCase(); if (!u) return false;
  return envAdmins().includes(u) || ((await db.kvGet('meet:adminnames')) || []).includes(u);
}
const OFFSET = 4; // Georgia is UTC+4 all year
let botName = () => '';
let timer = null;

/* ---------- Telegram ---------- */
async function tg(method, params) {
  const res = await fetch(`${cfg.tgApiRoot}/bot${cfg.botToken}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(params || {}), signal: AbortSignal.timeout(20000) });
  const j = await res.json().catch(() => null);
  if (!j || !j.ok) throw Object.assign(new Error(`meetbot ${method}: ${(j && j.description) || 'HTTP ' + res.status}`), { code: 'tg_error' });
  return j.result;
}
async function sendPng(chatId, buf, caption, markup) {
  const fd = new FormData();
  fd.append('chat_id', String(chatId));
  if (caption) fd.append('caption', caption);
  if (markup) fd.append('reply_markup', JSON.stringify(markup));
  fd.append('photo', new Blob([buf], { type: 'image/png' }), 'ticket.png');
  const res = await fetch(`${cfg.tgApiRoot}/bot${cfg.botToken}/sendPhoto`, { method: 'POST', body: fd, signal: AbortSignal.timeout(60000) });
  const j = await res.json().catch(() => null);
  if (!j || !j.ok) throw new Error('meetbot sendPhoto: ' + ((j && j.description) || res.status));
  return j.result;
}
const say = (chat, text, markup) => tg('sendMessage', Object.assign({ chat_id: chat, text, disable_web_page_preview: true }, markup ? { reply_markup: markup } : {}));
const sayH = (chat, html, markup) => tg('sendMessage', Object.assign({ chat_id: chat, text: html, parse_mode: 'HTML', link_preview_options: { is_disabled: true } }, markup ? { reply_markup: markup } : {}));
const escT = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
// the page of the meeting in the mini app: programme, speakers, the requisites to copy
const appRow = (text, hash) => (/^https:\/\//.test(cfg.baseUrl) ? [{ text, web_app: { url: cfg.baseUrl + '/meet/event' + (hash || '') } }] : null);
// the club's requisites: the account and the name tap-to-copy in Telegram (<code>)
function payHtml(ev) {
  if (!ev.account) return escT(ev.card || '');
  return (ev.bank ? 'Банк: ' + escT(ev.bank) + '\n' : '') + 'Счёт: <code>' + escT(ev.account) + '</code> 👈 <b>нажми</b>' + (ev.recipient ? '\nПолучатель: <code>' + escT(ev.recipient) + '</code> 👈 <b>нажми</b>' : '') + '\n<i>Нажмите на номер или имя, чтобы скопировать.</i>';
}
const kb = (rows) => ({ inline_keyboard: rows.map((r) => r.map(([text, data]) => ({ text, callback_data: data }))) });

/* ---------- the meeting ---------- */
const KEYS = { 'название': 'title', 'дата': 'when', 'место': 'venue', 'адрес': 'address', 'карта': 'map', 'мест': 'seats', 'цена': 'price', 'реквизиты': 'card', 'спикеры': 'speakers', 'программа': 'plan', 'условия': 'rules', 'за столом': 'perTable' };
const DEFAULT_RULES = 'приходите за 15–20 минут, на входе покажите QR-билет;\nбилет личный и одноразовый, по скриншоту чужого билета не войти;\nотмена до 17:00 дня встречи: деньги вернём или перенесём на следующую встречу;\nзаказ еды от 50 ₾ обязателен для каждого гостя: заранее в приложении до 17:00 или на месте у официанта;\nеда оплачивается отдельно, ресторану, плюс 10% за обслуживание.';
async function meeting() { return (await db.kvGet('meet:event')) || null; }
// "18.12.2026 18:00" in Georgian time -> ms
function parseWhen(s) {
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2})[:.](\d{2})$/.exec(String(s).trim());
  if (!m) return 0;
  return Date.UTC(+m[3], +m[2] - 1, +m[1], +m[4] - OFFSET, +m[5]);
}
const fmt = (ms, o) => new Date(ms).toLocaleString('ru-RU', Object.assign({ timeZone: 'Asia/Tbilisi' }, o || { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }));
const hm = (ms) => fmt(ms, { hour: '2-digit', minute: '2-digit' });
function parseSetup(text, cur) {
  const ev = Object.assign({ seats: 40, price: 35, perTable: 6, rules: DEFAULT_RULES, speakers: '', plan: '', map: '', sent: {} }, cur || {});
  const bad = [];
  String(text).split('\n').slice(1).forEach((line) => {
    const i = line.indexOf(':'); if (i < 0) return;
    const k = KEYS[line.slice(0, i).trim().toLowerCase()]; const v = line.slice(i + 1).trim();
    if (!k) { bad.push(line.slice(0, i).trim()); return; }
    if (k === 'seats' || k === 'price' || k === 'perTable') { if (+v > 0) ev[k] = Math.round(+v); else bad.push(line.slice(0, i).trim()); return; }
    if (k === 'when') { const t = parseWhen(v); if (!t) { bad.push('Дата'); return; } if (t !== ev.at) { ev.at = t; ev.id = new Date(t + OFFSET * 3600e3).toISOString().slice(0, 10); ev.sent = {}; } return; }
    if (k === 'speakers' || k === 'rules' || k === 'plan') ev[k] = v.split(/\s*;\s*/).join('\n'); else ev[k] = v;
  });
  return { ev, bad };
}
const ready = (ev) => ev && ev.id && ev.title && ev.card && ev.at > Date.now() - 6 * 3600e3;
function announce(ev) {
  return `${ev.title}\n🗓 ${fmt(ev.at)}\n📍 ${ev.venue || ''}${ev.address ? ', ' + ev.address : ''}\nУчастие ${ev.price} ₾.`;
}

/* ---------- registrations ---------- */
const regId = (ev, tgId) => ev.id + ':' + tgId;
async function regsOf(ev) { return (await db.listDocs('meetregs')).filter((r) => r.id.startsWith(ev.id + ':')).map((r) => Object.assign({ tg: r.id.slice(ev.id.length + 1) }, r.data)); }
async function getReg(ev, tgId) { const r = await db.getDoc('meetregs', regId(ev, tgId)); return r ? r.data : null; }
const putReg = (ev, tgId, fn) => db.mutateDoc('meetregs', regId(ev, tgId), fn);
const HOLDS = ['review', 'paid', 'came', 'offer'];
async function taken(ev) { return (await regsOf(ev)).filter((r) => HOLDS.includes(r.st)).length; }
const ST = { start: 'интересуется', review: 'оплата на проверке', nopay: 'не видим оплату', paid: 'оплатил', came: 'пришёл', wait: 'лист ожидания', offer: 'предложено место', cancel: 'отменил' };
function nextTable(ev, list) {
  const n = {}; list.forEach((r) => { if (r.table && HOLDS.includes(r.st)) n[r.table] = (n[r.table] || 0) + 1; });
  for (let t = 1; t < 100; t++) if ((n[t] || 0) < (ev.perTable || 6)) return String(t);
  return '';
}
const newCode = () => 'BC-' + crypto.randomBytes(5).toString('base64url').toUpperCase().replace(/[^A-Z0-9]/g, 'X').slice(0, 7);
const ticketUrl = (code) => cfg.baseUrl + '/meet/t/' + code;

/* ---------- admins ---------- */
async function adminChats() { return Object.values((await db.kvGet('meet:admins')) || {}); }
async function toAdmins(fn) { for (const chat of await adminChats()) await fn(chat).catch((e) => console.warn('[meetbot] admin not reached:', e.message)); }

/* ---------- the guest's dialog ---------- */
const getSt = async (id) => (await db.kvGet('meet:st:' + id)) || {};
const setSt = (id, st) => db.kvSet('meet:st:' + id, st);
function faqKb(full) {
  const m = kb([[['📍 Где и когда', 'm:q:when'], ['💳 Цена', 'm:q:price']], [['💬 Вопрос менеджеру', 'm:q:ask']], [[full ? '⏳ Встать в лист ожидания' : '✅ Регистрация', 'm:reg']]]);
  const row = appRow('🎤 Программа и спикеры');
  if (row) m.inline_keyboard.unshift(row); else m.inline_keyboard.splice(1, 0, [{ text: '🎤 Спикеры', callback_data: 'm:q:who' }, { text: '🗒 Программа', callback_data: 'm:q:plan' }]);
  return m;
}
function faq(ev, k) {
  return {
    when: `📍 ${ev.venue || ''}${ev.address ? ', ' + ev.address : ''}${ev.map ? '\n' + ev.map : ''}\n🗓 ${fmt(ev.at)}. Приходите за 15–20 минут.`,
    who: Array.isArray(ev.people) && ev.people.length ? ev.people.map((x) => '🎤 ' + x.name + (x.topic ? ' — ' + x.topic : '')).join('\n') : ev.speakers ? '🎤 ' + ev.speakers.split('\n').join('\n🎤 ') : 'Спикеров объявим чуть позже.',
    plan: Array.isArray(ev.agenda) && ev.agenda.length ? ev.agenda.map((x) => [x.time, x.text].filter(Boolean).join(' — ')).join('\n') : ev.plan || `${hm(ev.at)} знакомство и самопрезентации\n+30 минут спикеры\nпотом ужин, нетворкинг, розыгрыши от партнёров`,
    price: `Участие ${ev.price} ₾, оплата переводом на карту клуба. Заказ еды от 50 ₾ обязателен, он оплачивается отдельно, ресторану.`,
  }[k];
}
async function welcome(chat, ev) {
  if (!ready(ev)) return say(chat, 'Здравствуйте! Это бот мероприятий клуба. Регистрация на следующую встречу скоро откроется, мы напишем здесь.');
  const r = await getReg(ev, chat);
  if (r && ['paid', 'came'].includes(r.st)) return say(chat, `Вы уже зарегистрированы: ${ev.title}, ${fmt(ev.at)}. Ваш стол № ${r.table}. Билет выше в чате; прислать ещё раз?`, (() => { const m = kb([[['🎫 Прислать билет', 'm:ticket']]]); const row = menuRow('🍽 Меню и предзаказ'); if (row) m.inline_keyboard.push(row); return m; })());
  if (r && r.st === 'review') return say(chat, 'Ваш скриншот на проверке. Как только подтвердим оплату, пришлём QR-билет.');
  const full = (await taken(ev)) >= ev.seats;
  return say(chat, `Здравствуйте! Это бот мероприятий клуба.\n\n${announce(ev)}\n\nНажмите «Регистрация» или задайте вопрос кнопками ниже.`, faqKb(full));
}
async function askPay(chat, ev) {
  await setSt(chat, { step: 'shot' });
  const m = kb([[['💬 Вопрос менеджеру', 'm:q:ask']]]); const row = appRow('💳 Реквизиты в приложении', '#pay'); if (row) m.inline_keyboard.unshift(row);
  return sayH(chat, `Стоимость участия <b>${ev.price} ₾</b>. Переведите на счёт клуба:\n\n${payHtml(ev)}\n\nПосле перевода пришлите сюда скриншот.`, m);
}
async function sendTicket(chat, ev, r) {
  const png = await QR.toBuffer(ticketUrl(r.code), { width: 600, margin: 2 });
  await sendPng(chat, png, `🎫 ${ev.title}\n${fmt(ev.at)}\n📍 ${ev.venue || ''}${ev.address ? ', ' + ev.address : ''}\nСтол № ${r.table} · билет ${r.code}\n\nПокажите этот QR на входе. Билет одноразовый.`);
  await offerFood(chat, ev, r).catch((e) => console.warn('[meetbot] menu not offered:', e.message));
}
async function finishForm(from, ev, st) {
  const wait = !!st.wait;
  // The ticket comes right after the screenshot: the payment is checked later, by an admin or at the door,
  // so a guest is never held up waiting for a confirmation. Until it is checked the ticket carries check: true.
  const seat = wait ? {} : { st: 'paid', table: nextTable(ev, await regsOf(ev)), code: newCode(), check: !st.free, free: !!st.free, by: st.free ? 'код-слово' : '', paidAt: Date.now() };
  const out = await putReg(ev, from.id, (r) => Object.assign(r, { st: wait ? 'wait' : 'review', fio: st.fio, phone: st.phone, nick: from.username ? '@' + from.username : '', shot: st.shot || r.shot || null, at: Date.now() }, seat));
  await setSt(from.id, {});
  const r = out.data;
  if (wait) {
    const pos = (await regsOf(ev)).filter((x) => x.st === 'wait').sort((a, b) => a.at - b.at).findIndex((x) => x.tg === String(from.id)) + 1;
    await say(from.id, `Вы в листе ожидания, ${pos}-й. Как только освободится место, бот сразу предложит его вам.`, { remove_keyboard: true });
    return;
  }
  await say(from.id, 'Спасибо, скриншот получили!', { remove_keyboard: true });
  await sayRules(from.id, ev).catch(() => {});
  if (st.free) return toAdmins((chat) => say(chat, `🔑 Вход по код-слову, без оплаты · ${ev.title}, ${fmt(ev.at, { day: 'numeric', month: 'short' })}\nФИО: ${r.fio}\n${r.phone ? 'Телефон: ' + r.phone + '   ' : ''}Telegram: ${r.nick || '—'}\nСтол ${r.table}`));
  const caption = `🧾 Новая оплата · билет уже выдан, стол ${r.table} · ${ev.title}, ${fmt(ev.at, { day: 'numeric', month: 'short' })}\nФИО: ${r.fio}\n${r.phone ? 'Телефон: ' + r.phone + '   ' : ''}Telegram: ${r.nick || '—'}\nСумма: ${ev.price} ₾\nВремя: ${fmt(Date.now(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
  const markup = kb([[['✅ Оплата пришла', 'm:ok:' + from.id], ['❌ Не вижу оплату', 'm:no:' + from.id]]]);
  await toAdmins((chat) => (r.shot && r.shot.photo ? tg('sendPhoto', { chat_id: chat, photo: r.shot.photo, caption, reply_markup: markup })
    : r.shot && r.shot.doc ? tg('sendDocument', { chat_id: chat, document: r.shot.doc, caption, reply_markup: markup })
      : say(chat, caption + '\n(скриншота нет)', markup)));
}
async function offerSeat(ev) {
  const list = await regsOf(ev);
  if (list.filter((r) => HOLDS.includes(r.st)).length >= ev.seats) return null;
  const next = list.filter((r) => r.st === 'wait').sort((a, b) => a.at - b.at)[0];
  if (!next) return null;
  await putReg(ev, next.tg, (r) => Object.assign(r, { st: 'offer', offerAt: Date.now() }));
  await sayH(next.tg, `Освободилось место на ${escT(ev.title)}, ${fmt(ev.at)}! Оплатите участие ${ev.price} ₾ в течение 2 часов:\n\n${payHtml(ev)}\n\nЗатем пришлите сюда скриншот.`).catch(() => {});
  await setSt(next.tg, { step: 'shot', fio: next.fio, phone: next.phone, again: true });
  return next;
}

// Saves a meeting from «Key: value» lines (the command or the form) and tells the admin what came of it.
async function saveSetup(chat, text, ev) {
  const { ev: next, bad } = parseSetup(text, ev);
  await db.kvSet('meet:event', next);
  await say(chat, (bad.length ? '⚠️ Не понял: ' + bad.join(', ') + '\n\n' : '') + (ready(next) ? '✅ Встреча настроена:\n\n' + announce(next) + `\nМест ${next.seats}, за столом ${next.perTable}.\nРеквизиты: ${next.card}\n\nСсылка для анонса: https://t.me/${botName()}?start=meet` : 'Пока не хватает: ' + ['title', 'at', 'card'].filter((k) => !next[k]).map((k) => ({ title: 'Название', at: 'Дата', card: 'Реквизиты' }[k])).join(', ')));
  return { ev: next, bad, ready: !!ready(next) };
}

/* ---------- admin commands ---------- */
async function adminCommand(m, ev) {
  const chat = m.chat.id; const text = String(m.text || '').trim(); const cmd = text.split(/\s|@/)[0].toLowerCase().replace(/^\/meet_/, '/');
  if (cmd === '/setup') {
    if (!text.includes('\n') && /^https:\/\//.test(cfg.baseUrl)) return say(chat, 'Анкета встречи: нажмите кнопку, заполните поля и сохраните. Можно и текстом, как в /meet_help.', { inline_keyboard: [[{ text: '📝 Анкета встречи', web_app: { url: cfg.baseUrl + '/meet/setup' } }]] });
    if (!text.includes('\n')) return say(chat, 'Пришлите одним сообщением, каждое поле с новой строки:\n\n/meet_setup\nНазвание: Форум нетворкинг пати\nДата: 18.12.2026 18:00\nМесто: Music Lab\nАдрес: Шериф Химшиашвили 7а, Батуми\nКарта: https://maps.app.goo.gl/…\nМест: 40\nЦена: 35\nЗа столом: 6\nРеквизиты: банк, номер карты, получатель\nСпикеры: Имя — тема; Имя — тема\n\nНеобязательно: Программа, Условия (пункты через «;»). Новая дата начинает новую встречу со своим списком.');
    // requisites typed as one line replace those the form split into bank, account and recipient
    let cur = ev && /\nреквизиты\s*:/i.test(text) ? Object.assign({}, ev, { bank: '', account: '', recipient: '' }) : ev;
    if (cur && /\nпрограмма\s*:/i.test(text)) { cur = Object.assign({}, cur); delete cur.agenda; }
    return saveSetup(chat, text, cur);
  }
  // an admin is added before any meeting is set up
  if (cmd === '/admin' && text.split(/\s+/)[1]) {
    if (String(m.from.id) !== String(await auth.ownerId())) return say(chat, 'Добавлять администраторов может только владелец.');
    const u = text.split(/\s+/)[1].replace(/^@/, '').toLowerCase(); const list = (await db.kvGet('meet:adminnames')) || [];
    if (!/^[a-z0-9_]{4,40}$/.test(u)) return say(chat, 'Например: /meet_admin @username');
    if (!list.includes(u)) { list.push(u); await db.kvSet('meet:adminnames', list); }
    return say(chat, `@${u} теперь администратор встреч. Пусть откроет https://t.me/${botName()}?start=meet и нажмёт Start: тогда оплаты будут приходить ему.\n\nИнструкция для него: https://t.me/${botName()}?start=kit_meet-admin`);
  }
  if (!ev) return say(chat, 'Сначала настройте встречу: /meet_setup');
  if (cmd === '/list') {
    const list = (await regsOf(ev)).sort((a, b) => a.at - b.at);
    const by = (st) => list.filter((r) => st.includes(r.st));
    const paid = by(['paid', 'came']);
    const line = (r) => '• ' + [r.fio || '—', r.nick, r.phone].filter(Boolean).join(' ') + (r.table ? ' · стол ' + r.table : '');
    const parts = [`${ev.title}, ${fmt(ev.at, { day: 'numeric', month: 'short' })}\nВ боте ${list.length} · оплатили ${paid.length}/${ev.seats} (${paid.length * ev.price} ₾) · пришли ${by(['came']).length}`];
    for (const [st, title] of [['came', 'Пришли'], ['paid', 'Оплатили, ещё не пришли'], ['review', 'На проверке'], ['nopay', 'Не видим оплату'], ['offer', 'Предложено место'], ['wait', 'Лист ожидания'], ['start', 'Начали и не закончили']]) {
      const l = by([st]); if (l.length) parts.push(title + ' (' + l.length + '):\n' + l.map(line).join('\n'));
    }
    let out = parts.join('\n\n');
    while (out.length) { await say(chat, out.slice(0, 3900)); out = out.slice(3900); }
    return;
  }
  if (cmd === '/food') return foodSummary(chat, ev);
  if (cmd === '/app') return say(chat, /^https:\/\//.test(cfg.baseUrl) ? 'Приложение встречи с вкладкой «Админ»: гости, оплаты со скриншотами, еда, вход, рассылка.' : 'Приложение открывается только на сайте с https.', /^https:\/\//.test(cfg.baseUrl) ? { inline_keyboard: [[{ text: '🛠 Админка встречи', web_app: { url: cfg.baseUrl + '/meet/admin' } }]] } : undefined);
  if (cmd === '/cashier') return say(chat, `Проверяющий оплату еды без username: перешлите ему эту ссылку. Он откроет её и нажмёт Start, и скриншоты оплаты еды начнут приходить ему с кнопками.\n\n${cashLink()}`);
  if (cmd === '/door') return say(chat, `Откройте эту ссылку на телефоне, которым будете проверять вход (один раз):\n${cfg.baseUrl}/meet/door/${doorKey()}\n\nДальше сканируйте QR гостя обычной камерой: откроется страница с именем и столом, второй скан того же билета не пройдёт. Без камеры: /meet_in КОД`);
  if (cmd === '/in') { const res = await checkIn(text.split(/\s+/)[1] || ''); return say(chat, res.text); }
  if (cmd === '/send') {
    const body = text.replace(/^\/meet_send(@\w+)?\s*/i, '');
    if (!body) return say(chat, 'Напишите текст после команды: /meet_send Через час начинаем, ждём вас!');
    const list = (await regsOf(ev)).filter((r) => ['paid', 'came'].includes(r.st)); let n = 0;
    for (const r of list) { try { await say(r.tg, body); n++; } catch (e) { /* the guest blocked the bot */ } }
    return say(chat, `Отправлено ${n} из ${list.length}.`);
  }
  if (cmd === '/seats') { const n = +text.split(/\s+/)[1]; if (!(n > 0)) return say(chat, 'Например: /meet_seats 40'); ev.seats = Math.round(n); await db.kvSet('meet:event', ev); const o = await offerSeat(ev); return say(chat, `Мест: ${ev.seats}.` + (o ? ` Место предложено: ${o.fio}.` : '')); }
  if (cmd === '/reset') {
    if (!/да$/i.test(text)) return say(chat, 'Это удалит все регистрации текущей встречи (для очистки после теста). Чтобы подтвердить: /meet_reset да');
    const list = await regsOf(ev); for (const r of list) await db.deleteDoc('meetregs', regId(ev, r.tg));
    return say(chat, `Удалено регистраций: ${list.length}.`);
  }
  return say(chat, `Команды встреч:\n/meet_setup настроить встречу\n/meet_list гости и статусы\n/meet_door включить вход на телефоне\n/meet_in КОД отметить вход вручную\n/meet_send текст всем оплатившим\n/meet_app админка встречи в приложении\n/meet_food предзаказы еды для кухни\n/meet_kitchen отправить в группе кухни, чтобы заказы шли туда\n/meet_cashier ссылка для проверяющего оплату еды без username\n/meet_seats N сколько мест\n/meet_admin @ник добавить администратора (владелец)\n/meet_reset да удалить регистрации после теста\n\nИнструкция: https://t.me/${botName()}?start=kit_meet-admin`);
}

/* ---------- the door ---------- */
async function checkIn(code) {
  const ev = await meeting(); code = String(code || '').trim().toUpperCase();
  if (!ev || !/^BC-[A-Z0-9]{7}$/.test(code)) return { ok: false, text: '⛔ Это не билет текущей встречи.' };
  const hit = (await regsOf(ev)).find((r) => r.code === code);
  if (!hit) return { ok: false, text: '⛔ Билет не найден для этой встречи.' };
  if (hit.st === 'came') return { ok: false, text: `⛔ Билет уже использован в ${hm(hit.cameAt)} (${hit.fio}). Возможно, это скриншот чужого билета: не пропускать, позвать организатора.` };
  if (hit.st !== 'paid') return { ok: false, text: '⛔ Билет не действует: ' + (ST[hit.st] || hit.st) + '.' };
  await putReg(ev, hit.tg, (r) => Object.assign(r, { st: 'came', cameAt: Date.now() }));
  const warn = hit.check ? `Оплата ещё не проверена: посмотрите перевод ${ev.price} ₾ у гостя.` : '';
  return { ok: true, text: `✅ ${hit.fio}, стол № ${hit.table}` + (warn ? '\n⚠️ ' + warn : ''), name: hit.fio, table: hit.table, warn };
}
function page(title, body, color) {
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title>
<style>body{margin:0;font:18px/1.45 system-ui,sans-serif;background:${color || '#f6edcc'};color:#141414;display:grid;place-items:center;min-height:100vh;padding:24px;box-sizing:border-box;text-align:center}main{max-width:480px}b{font-size:30px;display:block;margin-bottom:10px}</style></head><body><main>${body}</main></body></html>`;
}
const escH = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const doorOk = (req) => String(req.headers.cookie || '').split(/;\s*/).some((c) => c === 'meetdoor=' + doorKey());
// The speakers of the first meeting (18.12.2026), from the club's announcements; the form starts from them.
const DEFAULT_PEOPLE = [
  { name: 'Кристина Хорошилова', topic: 'Стратегии продвижения и развития бизнеса на грузинском рынке', about: 'Международный бизнес-консультант в ресторанной сфере с 13-летним опытом. Собственник и управленец, открывает проекты в Европе и Грузии. Проекты в Батуми: Oliva cafe, LuMeRit, Locale и др. Сопровождение и запуск ресторанных проектов.', photo: '/meet/speakers/khoroshilova.jpg' },
  { name: 'Ксения Пушкарская', topic: 'Instagram как инструмент продвижения бизнеса', about: 'Блогер и UGC-креатор. Помогает создавать блог, который не просто «про жизнь», а про влияние, доверие и деньги. Работает с брендами, создаёт контент, который продаёт, и знает, как превратить блог в актив.', photo: '/meet/speakers/pushkarskaya.jpg' },
];
const DEFAULT_PLAN = '18:00 Сбор гостей и знакомство\n18:15 Самопрезентации участников\n18:45 Выступления спикеров\nУжин, нетворкинг и розыгрыши от партнёров';
const PHOTO_RE = /^\/(f\/[A-Za-z0-9_-]{8,40}|meet\/speakers\/[a-z0-9-]{1,40}\.jpg)$/;
function cleanPeople(list) {
  const one = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  return (Array.isArray(list) ? list : []).map((x) => ({ name: one(x && x.name, 80), topic: one(x && x.topic, 160), about: one(x && x.about, 600), photo: PHOTO_RE.test(String(x && x.photo || '')) ? String(x.photo) : '' })).filter((x) => x.name).slice(0, 8);
}
// «18:00 Text» lines into items with an optional time
// the programme as the form keeps it: points, each a time or a stage in words and what happens
function cleanAgenda(list) {
  const one = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  return (Array.isArray(list) ? list : []).map((x) => ({ time: one(x && x.time, 40), text: one(x && x.text, 200) })).filter((x) => x.time || x.text).slice(0, 20);
}
const agendaOf = (ev) => (Array.isArray(ev && ev.agenda) ? ev.agenda : planItems((ev && ev.plan) || DEFAULT_PLAN));
const planItems = (plan) => String(plan || '').split('\n').map((l) => l.trim()).filter(Boolean).map((l) => { const m = /^(\d{1,2}[:.]\d{2})\s*[—–-]?\s*(.*)$/.exec(l); return m ? { time: m[1].replace('.', ':'), text: m[2] } : { time: '', text: l }; });

// the meeting as the form shows it: the date split in two, lists one item a line
function formOf(ev) {
  if (!ev) return { seats: 40, price: 35, perTable: 6, rules: DEFAULT_RULES, agenda: planItems(DEFAULT_PLAN), people: DEFAULT_PEOPLE };
  const d = ev.at ? new Date(ev.at + OFFSET * 3600e3).toISOString() : '';
  return { title: ev.title || '', date: d.slice(0, 10), time: d.slice(11, 16), venue: ev.venue || '', address: ev.address || '', map: ev.map || '', seats: ev.seats, price: ev.price, perTable: ev.perTable,
    bank: ev.bank || '', account: ev.account || (ev.bank ? '' : ev.card || ''), recipient: ev.recipient || '',
    people: Array.isArray(ev.people) ? ev.people : DEFAULT_PEOPLE, agenda: agendaOf(ev), rules: ev.rules || '' };
}
// the form's fields back into the lines of /meet_setup, so that both ways go through parseSetup
function linesOf(f) {
  const one = (v, n) => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').trim().slice(0, n || 300);
  const many = (v) => String(v == null ? '' : v).split(/\r?\n/).map((x) => one(x).replace(/;/g, ',')).filter(Boolean).join('; ').slice(0, 2000);
  const out = ['/meet_setup'];
  const put = (k, v) => out.push(k + ': ' + v);
  put('Название', one(f.title, 120));
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(f.date || '')), tm = /^(\d{2}):(\d{2})$/.exec(String(f.time || ''));
  if (dm && tm) put('Дата', `${dm[3]}.${dm[2]}.${dm[1]} ${tm[1]}:${tm[2]}`);
  put('Место', one(f.venue, 120)); put('Адрес', one(f.address, 200)); put('Карта', one(f.map, 300));
  for (const [k, n] of [['Мест', 'seats'], ['Цена', 'price'], ['За столом', 'perTable']]) if (+f[n] > 0) put(k, Math.round(+f[n]));
  put('Реквизиты', [one(f.bank, 100), one(f.account, 80), one(f.recipient, 100)].filter(Boolean).join(', ') || one(f.card, 300));
  put('Спикеры', cleanPeople(f.people).map((x) => (x.name + (x.topic ? ' — ' + x.topic : '')).replace(/;/g, ',')).join('; '));
  put('Программа', Array.isArray(f.agenda) ? cleanAgenda(f.agenda).map((x) => [x.time, x.text].filter(Boolean).join(' ').replace(/;/g, ',')).join('; ') : many(f.plan)); if (many(f.rules)) put('Условия', many(f.rules));
  return out.join('\n');
}
// The place on the map: coordinates from the map link when it has them, else Google's own answer for «venue, address»
// (read from its embed page once, kept in kv meet:geo). The page draws its own map with the pin exactly in the middle:
// Google's embed put the pin off centre, or left it out, on phones.
function coordsIn(link) {
  const m = /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/.exec(link || '') || /!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/.exec(link || '') || /[?&](?:q|ll|query)=(-?\d{1,2}\.\d+),\s*(-?\d{1,3}\.\d+)/.exec(link || '');
  return m ? { lat: +m[1], lng: +m[2] } : null;
}
let geocode = async (q) => {
  const html = await (await fetch('https://maps.google.com/maps?output=embed&hl=en&q=' + encodeURIComponent(q), { signal: AbortSignal.timeout(5000) })).text();
  const place = /\["0x[0-9a-f]+:0x[0-9a-f]+","[^"]*",\[(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)\]/.exec(html);
  const view = /\[\[\[[\d.]+,(-?\d{1,3}\.\d+),(-?\d{1,2}\.\d+)\]/.exec(html);
  return place ? { lat: +place[1], lng: +place[2] } : view ? { lat: +view[2], lng: +view[1], rough: true } : null;
};
async function geoOf(ev) {
  const own = coordsIn(ev.map); if (own) return own;
  const q = [ev.venue, ev.address].filter(Boolean).join(', '); if (!q) return null;
  const known = await db.kvGet('meet:geo');
  if (known && known.q === q && (known.lat || Date.now() - known.at < 3600e3)) return known.lat ? { lat: known.lat, lng: known.lng } : null;
  // the club is in Batumi: the city helps Google find the place itself rather than the middle of a street
  const city = (x) => (/батуми|batumi/i.test(x) ? x : x + ', Batumi');
  let geo = null;
  for (const c of [...new Set([city(q), ev.venue ? city(ev.venue) : ''])].filter(Boolean)) {
    try { const g = await geocode(c); if (g && (!geo || geo.rough)) geo = g; } catch (e) { console.warn('[meetbot] the place is not found on the map:', e.message); }
    if (geo && !geo.rough) break;
  }
  if (geo) geo = { lat: geo.lat, lng: geo.lng };
  await db.kvSet('meet:geo', Object.assign({ q, at: Date.now() }, geo || {}));
  return geo;
}
// the guest's Telegram avatar as our own file, for a new profile: looked up once a day per guest (kv meet:ava:<tg>)
async function tgAvatar(uid) {
  const key = 'meet:ava:' + uid; const known = await db.kvGet(key);
  if (known && Date.now() - known.at < 86400e3) return known.url || '';
  let url = '';
  try {
    const ph = await tg('getUserProfilePhotos', { user_id: Number(uid), limit: 1 });
    const sizes = ph && ph.photos && ph.photos[0]; const best = sizes && (sizes.find((x) => x.width >= 320) || sizes[sizes.length - 1]);
    if (best) {
      const f = await tg('getFile', { file_id: best.file_id });
      const r = await fetch(`${cfg.tgApiRoot}/file/bot${cfg.botToken}/${f.file_path}`, { signal: AbortSignal.timeout(15000) });
      const buf = Buffer.from(await r.arrayBuffer());
      if (r.ok && buf.length > 100 && buf.length < 2e6 && buf[0] === 0xff && buf[1] === 0xd8) url = '/f/' + await db.putFile('image/jpeg', buf, String(uid));
    }
  } catch (e) { console.warn('[meetbot] avatar:', e.message); }
  await db.kvSet(key, { url, at: Date.now() });
  return url;
}
// a guest's profile from the cabinet: plain text, links only http(s) or @nick, a photo only our own file
function cleanProfile(f, cur, u) {
  const one = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
  const text = (v, n) => String(v == null ? '' : v).replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
  const links = (Array.isArray(f.links) ? f.links : []).map((x) => one(x, 200)).filter((x) => /^https:\/\/[^\s<>"]+$/i.test(x) || /^@[A-Za-z0-9_]{4,40}$/.test(x)).slice(0, 4);
  return { name: one(f.name, 80) || (cur && cur.name) || [u.first_name, u.last_name].filter(Boolean).join(' '), role: one(f.role, 120), about: text(f.about, 600), services: text(f.services, 600), offer: text(f.offer, 400),
    links, photo: /^\/f\/[A-Za-z0-9_-]{8,40}$/.test(String(f.photo || '')) ? String(f.photo) : '', show: f.show !== false, nick: u.username ? '@' + u.username : '', at: Date.now(), since: (cur && cur.since) || Date.now() };
}
// what a guest's page shows: no admin's data
function publicOf(ev, left) {
  return { title: ev.title, when: fmt(ev.at), date: fmt(ev.at, { day: 'numeric', month: 'long' }), time: hm(ev.at), venue: ev.venue || '', address: ev.address || '', map: /^https:\/\//.test(ev.map || '') ? ev.map : '',
    price: ev.price, left, people: Array.isArray(ev.people) ? ev.people : ev.id === '2026-12-18' ? DEFAULT_PEOPLE : [], plan: agendaOf(ev), bank: ev.bank || '', account: ev.account || '', recipient: ev.recipient || '', card: ev.account ? '' : ev.card || '', foodMin: FOOD_MIN, rules: String(ev.rules || '').split('\n').filter(Boolean), bot: botName() };
}

// What the restaurant answered, for the food of the meetings: gathered by an admin on the last screen of the instruction.
const SETS = [['light', 'Лёгкий', 45], ['veg', 'Вегетарианский', 45], ['geo', 'Грузинский', 60], ['big', 'Сытный', 70], ['table4', 'На стол из 4 человек', 190]];
function foodOf(f, by) {
  const one = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n || 200);
  const sets = {}; for (const [k] of SETS) { const v = +((f.sets || {})[k]); if (v > 0 && v < 10000) sets[k] = Math.round(v); }
  // the restaurant's requisites in their own fields, like the club's; card keeps them in one line for the summaries
  const bank = one(f.bank, 100), account = one(f.account, 80), recipient = one(f.recipient, 100);
  return { bank, account, recipient, card: [bank, account, recipient].filter(Boolean).join(', ') || one(f.card, 300), confirm: one(f.confirm, 60).replace(/^@?/, f.confirm ? '@' : ''), kitchen: one(f.kitchen, 200), setsOk: ['yes', 'no', 'changed'].includes(f.setsOk) ? f.setsOk : '', sets, share: one(f.share, 40), note: one(f.note, 600), by, at: Date.now() };
}
function foodText(d) {
  const ok = { yes: 'согласны', no: 'не согласны', changed: 'согласны с изменениями' }[d.setsOk] || '—';
  return `🍽 Данные ресторана для заказа еды (заполнил ${d.by}):\n\nКарта ресторана: ${d.card || '—'}\nПодтверждает оплату: ${d.confirm || '—'}\nЗаказы отправлять: ${d.kitchen || '—'}\nСеты и цены: ${ok}\n` +
    SETS.map(([k, n, p]) => `• ${n}: ${d.sets[k] || p} ₾`).join('\n') + `\nПроцент клуба: ${d.share || '—'}` + (d.note ? `\nКомментарий: ${d.note}` : '');
}

// the button by the message box opens the meeting's app for a guest; the owner keeps Prooloog's own button there
async function meetMenuButton(chat, from) {
  if (!/^https:\/\//.test(cfg.baseUrl) || String(from.id) === String(await auth.ownerId())) return;
  await tg('setChatMenuButton', { chat_id: chat, menu_button: { type: 'web_app', text: 'Встреча', web_app: { url: cfg.baseUrl + '/meet/app' } } }).catch((e) => console.warn('[meetbot] menu button:', e.message));
}

/* ---------- food: «Твоё блюдо уже ждёт» ---------- */
const MENU = require('./meet-menu.json');
// the club sets: the dishes are fixed, the price is the restaurant's (kv meet:food) or the proposal
const SET_DISHES = { light: ['Цезарь с курицей', 'Хачапури по-имеретински'], veg: ['Грибной крем суп', 'Маргарита'], geo: ['Харчо с говядиной', 'Хачапури по-аджарски', 'Салат из огурцов и помидоров'], big: ['Шашлык из говядины на гриле', 'Картофель фри', 'Греческий салат'], table4: ['Мясная доска', 'Ассорти грузинских сыров', 'Хачапури по-мегрельски'] };
const DISHES = {}; MENU.cats.forEach((c) => c.items.forEach((d) => { DISHES[d.id] = d; }));
const byName = (n) => Object.values(DISHES).find((d) => d.name === n);
const imgOf = (d) => (d && d.img ? MENU.img + d.img : '');
function menuOf(food) {
  const sets = SETS.map(([k, n, p]) => ({ id: 'set:' + k, name: 'Сет «' + n + '»', price: (food && food.sets && food.sets[k]) || p, parts: SET_DISHES[k].map((x) => ({ name: x, img: imgOf(byName(x)) })) }));
  return { sets, cats: MENU.cats.map((c) => ({ id: c.id, title: c.title, items: c.items.filter((d) => d.price > 0).map((d) => ({ id: d.id, name: d.name, price: d.price, img: imgOf(d) })) })) };
}
function priced(id, food) { if (DISHES[id]) return { name: DISHES[id].name, price: DISHES[id].price }; const m = /^set:(\w+)$/.exec(id); const s = m && SETS.find(([k]) => k === m[1]); return s ? { name: 'Сет «' + s[1] + '»', price: (food && food.sets && food.sets[s[0]]) || s[2] } : null; }
let clock = () => Date.now(); // the tests move it past 17:00
const foodOpen = (ev) => ready(ev) && clock() < cutoff(ev);
// After 17:00 and through the evening a guest orders to the table: straight to the kitchen, paid to the waiter.
const liveOpen = (ev) => ready(ev) && clock() >= cutoff(ev) && clock() < ev.at + 6 * 3600e3;
// The restaurant's bill: the dishes, 10% for the service on top; a pre-order from 50 ₾ of dishes, the service not counted.
const SERVICE = 0.1; const FOOD_MIN = 50;
const r2 = (x) => Math.round(x * 100) / 100;
function billOf(items) { const sub = items.reduce((a, [, , n, p]) => a + n * p, 0); const service = r2(sub * SERVICE); return { sub, service, total: r2(sub + service) }; }
const orderText = (o) => o.items.map(([, n, q, p]) => `• ${n} × ${q} — ${q * p} ₾`).join('\n') + (o.service ? `\nОбслуживание 10% — ${o.service} ₾` : '') + `\nИтого: ${o.total} ₾`;
const orderOut = (f) => (f ? { st: f.st, items: f.items, sub: f.sub || f.total, service: f.service || 0, total: f.total } : null);
function foodPayHtml(food) {
  if (food && food.account) return (food.bank ? 'Банк: ' + escT(food.bank) + '\n' : '') + 'Счёт: <code>' + escT(food.account) + '</code> 👈 <b>нажми</b>' + (food.recipient ? '\nПолучатель: <code>' + escT(food.recipient) + '</code> 👈 <b>нажми</b>' : '') + '\n<i>Нажмите на номер или имя, чтобы скопировать.</i>';
  return food && food.card ? 'Карта ресторана: <code>' + escT(food.card) + '</code> 👈 <b>нажми</b>\n<i>Нажмите, чтобы скопировать.</i>' : 'Реквизиты ресторана пришлёт менеджер.';
}
const menuRow = (text) => (/^https:\/\//.test(cfg.baseUrl) ? [{ text, web_app: { url: cfg.baseUrl + '/meet/menu' } }] : null);
// the offer right after the ticket
// the club's app: after the ticket and the food the guest makes a profile, which the other guests see
async function offerProfile(chat) {
  if (!/^https:\/\//.test(cfg.baseUrl)) return;
  const p = await db.getDoc('meetprofiles', String(chat)); if (p) return;
  await say(chat, '👤 Создайте профиль в приложении клуба: расскажите о себе, своих услугах и каналах, добавьте предложение для участников клуба.\n\nПрофиль увидят другие гости встречи, и вы заранее поймёте, с кем знакомиться. Там же ваш билет и заказ.', { inline_keyboard: [[{ text: '👤 Создать профиль', web_app: { url: cfg.baseUrl + '/meet/me#profile' } }]] }).catch((e) => console.warn('[meetbot] profile not offered:', e.message));
}
async function offerFood(chat, ev, r) {
  if (liveOpen(ev)) { const row = menuRow('🍽 Заказать к столу'); if (row) await say(chat, `🍽 Заказ еды от ${FOOD_MIN} ₾ обязателен. Закажи в приложении: заказ сразу уйдёт на кухню, его принесут к столу № ${r.table}, оплата официанту.`, { inline_keyboard: [row] }).catch(() => {}); return offerProfile(chat); }
  if (!foodOpen(ev) || (r.food && ['review', 'paid'].includes(r.food.st))) return offerProfile(chat);
  const row = menuRow('🍽 Выбрать блюдо'); if (!row) return;
  // the food is a must for every guest (from 50 ₾ of dishes): ahead in the app, or with the waiter on the spot
  await say(chat, `🍽 Твоё блюдо уже ждёт!\n\nЗаказ еды от ${FOOD_MIN} ₾ обязателен для каждого гостя. Закажи ужин заранее, до 17:00 ${fmt(ev.at, { day: 'numeric', month: 'long' })}: кухня приготовит его к началу, и он будет на твоём столе № ${r.table}, когда ты придёшь. Без очереди и ожидания. Не успеешь до 17:00, закажи на месте у официанта.\n\nСчёт: блюда плюс 10% за обслуживание, оплачивается отдельно, ресторану.`, { inline_keyboard: [row] });
}
// who confirms the payments for food: the admins and the restaurant's person from kv meet:food
// The restaurant's requisites came or changed: the guests whose order waits for the payment get them in the bot.
async function toUnpaid(food) {
  const ev = await meeting(); if (!ready(ev) || !foodOpen(ev)) return;
  for (const r of (await regsOf(ev)).filter((x) => x.food && x.food.st === 'pay')) {
    const o = r.food; const ok = o.service && o.sub >= FOOD_MIN; const row = menuRow('🍽 Открыть меню');
    if (ok) { await setSt(r.tg, { step: 'foodshot' }); await sayH(r.tg, `🍽 Реквизиты ресторана для вашего предзаказа на <b>${o.total} ₾</b> (стол № ${r.table}). Оплатите до 17:00:\n${foodPayHtml(food)}\n\nПосле перевода пришлите сюда скриншот.`).catch(() => {}); }
    else await say(r.tg, `🍽 Реквизиты ресторана готовы, можно оплатить предзаказ до 17:00. Предзаказ теперь от ${FOOD_MIN} ₾ за блюда, плюс 10% за обслуживание: откройте меню и оформите заказ заново.`, row ? { inline_keyboard: [row] } : undefined).catch(() => {});
  }
}
async function foodConfirmer(from) { if (await isAdmin(from)) return true; const cs = await db.kvGet('meet:cashier'); if (cs && from && String(cs.id) === String(from.id)) return true; const f = (await db.kvGet('meet:food')) || {}; return !!(f.confirm && from && from.username && f.confirm.toLowerCase() === '@' + from.username.toLowerCase()); }
async function toFood(fn) {
  const chats = new Set((await adminChats()).map(String)); const f = (await db.kvGet('meet:food')) || {};
  const c = f.confirm && ((await db.kvGet('meet:nicks')) || {})[f.confirm.slice(1).toLowerCase()]; if (c) chats.add(String(c));
  const cs = await db.kvGet('meet:cashier'); if (cs && cs.chat) chats.add(String(cs.chat));
  for (const chat of chats) await fn(chat).catch((e) => console.warn('[meetbot] food not told:', e.message));
}
async function foodShot(m, ev, st) {
  const photo = m.photo && m.photo.length ? m.photo[m.photo.length - 1].file_id : '';
  const doc = m.document && /^image\/|pdf/.test(m.document.mime_type || '') ? m.document.file_id : '';
  if (!photo && !doc) return say(m.chat.id, 'Пришлите, пожалуйста, скриншот оплаты ресторану картинкой.');
  const out = await putReg(ev, m.from.id, (r) => { if (r.food && r.food.st === 'pay') Object.assign(r.food, { st: 'review', shot: photo ? { photo } : { doc }, shotAt: Date.now() }); return r; });
  await setSt(m.from.id, {});
  const r = out.data; if (!r.food || r.food.st !== 'review') return say(m.chat.id, 'Заказ не найден. Откройте меню ещё раз.');
  await say(m.chat.id, 'Спасибо! Скриншот отправлен ресторану. Как только оплату подтвердят, заказ уйдёт на кухню.');
  const caption = `🍽 Предзаказ · стол № ${r.table}\n${r.fio}${r.nick ? ' ' + r.nick : ''}\n\n${orderText(r.food)}`;
  const markup = kb([[['✅ Оплата есть', 'm:fok:' + m.from.id], ['❌ Не вижу оплату', 'm:fno:' + m.from.id]]]);
  await toFood((chat) => (photo ? tg('sendPhoto', { chat_id: chat, photo, caption, reply_markup: markup }) : tg('sendDocument', { chat_id: chat, document: doc, caption, reply_markup: markup })));
}
async function foodTap(q, ev, chat, data) {
  const [act, id] = data.split(':'); const by = '@' + (q.from.username || q.from.id);
  const mark = (t) => tg('editMessageCaption', { chat_id: chat, message_id: q.message.message_id, caption: (q.message.caption || '') + '\n\n' + t }).catch(() => {});
  return mark((await decideFood(ev, id, act === 'fok', by, chat)).text);
}
// the restaurant's answer on a food payment, from the bot's buttons or the admin's app
async function decideFood(ev, id, ok, by, from) {
  const r = await getReg(ev, id);
  if (!r || !r.food || r.food.st !== 'review') return { done: false, text: 'Уже обработано' + (r && r.food && r.food.by ? ' (' + r.food.by + ')' : '') };
  if (ok) {
    await putReg(ev, id, (x) => Object.assign(x, { food: Object.assign(x.food, { st: 'paid', by, paidAt: Date.now() }) }));
    const sent = await toKitchen(`🍽 ახალი შეკვეთა / New order\nმაგიდა / Table № ${r.table} · ${kitchenDate(ev)}\n\n${kitchenLines(r.food.items)}\n\n✅ გადახდილია / Paid`);
    await toFood((c) => (String(c) === String(from) ? Promise.resolve() : say(c, (sent ? '✅ Передано в группу кухни. ' : '⚠️ Группа кухни не подключена (/meet_kitchen в группе). ') + `👨‍🍳 На кухню · стол № ${r.table} · ${r.fio}\nК ${hm(ev.at)}, ${fmt(ev.at, { day: 'numeric', month: 'long' })}\n\n${orderText(r.food)}\n\nПодтвердил оплату ${by}`)));
    await say(id, `✅ Оплата получена! Твоё блюдо уже ждёт: заказ передан на кухню, его подадут на твой стол № ${r.table}.\n\n${orderText(r.food)}`).catch(() => {});
    await offerProfile(id);
    return { done: true, text: '✅ Оплата есть · ' + by };
  }
  await putReg(ev, id, (x) => Object.assign(x, { food: Object.assign(x.food, { st: 'pay', by }) }));
  await setSt(id, { step: 'foodshot' });
  await sayH(id, `Ресторан пока не видит оплату заказа на ${r.food.total} ₾. Проверьте перевод и пришлите скриншот ещё раз.\n\n${foodPayHtml((await db.kvGet('meet:food')) || {})}`).catch(() => {});
  return { done: true, text: '❌ Не видим оплату · ' + by };
}
// for the kitchen: the staff is Georgian, so every dish goes in English and Georgian
const SET_KA = { light: ['Light', 'მსუბუქი'], veg: ['Vegetarian', 'ვეგეტარიანული'], geo: ['Georgian', 'ქართული'], big: ['Hearty', 'მაძღარი'], table4: ['For a table of 4', '4 კაციან მაგიდაზე'] };
const kaEn = (d, ru) => (d ? [d.en, d.ka].filter(Boolean).join(' / ') : ru);
function kitchenLines(items) {
  return items.map(([id, ru, n]) => {
    const m = /^set:(\w+)$/.exec(id);
    if (!m) return `• ${kaEn(DISHES[id], ru)} × ${n}`;
    const t = SET_KA[m[1]] || [ru, '']; const parts = (SET_DISHES[m[1]] || []).map((x) => '   – ' + kaEn(byName(x), x));
    return `• Set «${t[0]}» / სეტი «${t[1]}» × ${n}\n${parts.join('\n')}`;
  }).join('\n');
}
const kitchenDate = (ev) => `${hm(ev.at)}, ${new Date(ev.at + OFFSET * 3600e3).toISOString().slice(0, 10).split('-').reverse().join('.')}`;
async function toKitchen(text) { const k = await db.kvGet('meet:kitchen'); if (!k || !k.chat) return false; await say(k.chat, text).catch((e) => console.warn('[meetbot] kitchen not reached:', e.message)); return true; }
async function kitchenSummary(ev) {
  const list = (await regsOf(ev)).filter((r) => r.food && r.food.st === 'paid');
  if (!list.length) return toKitchen(`📋 ${kitchenDate(ev)}\nწინასწარი შეკვეთები არ არის.\nNo pre-orders.`);
  const n = {}; list.forEach((r) => r.food.items.forEach(([id, ru, q]) => { n[id] = n[id] || [id, ru, 0]; n[id][2] += q; }));
  return toKitchen(`📋 წინასწარი შეკვეთები / Pre-orders · ${kitchenDate(ev)}\nშეკვეთა / Orders: ${list.length}\n\nსულ / Total:\n${kitchenLines(Object.values(n))}\n\nმაგიდების მიხედვით / By table:\n${list.sort((a, b) => (+a.table || 0) - (+b.table || 0)).map((r) => `#${r.table}: ${r.food.items.map(([id, ru, q]) => (DISHES[id] ? DISHES[id].en || ru : /^set:(\w+)/.test(id) ? 'Set ' + (SET_KA[id.slice(4)] || [ru])[0] : ru) + (q > 1 ? ' × ' + q : '')).join(', ')}`).join('\n')}`);
}
async function foodSummary(chat, ev) {
  const list = (await regsOf(ev)).filter((r) => r.food && r.food.st === 'paid');
  if (!list.length) return say(chat, 'Оплаченных предзаказов пока нет.');
  const n = {}; list.forEach((r) => r.food.items.forEach(([, name, qt]) => { n[name] = (n[name] || 0) + qt; }));
  const sum = list.reduce((a, r) => a + r.food.total, 0);
  return say(chat, `🍽 Предзаказы · ${ev.title}\nОплачено: ${list.length}, на ${sum} ₾\n\nВсего блюд:\n${Object.entries(n).map(([k, v]) => `• ${k} × ${v}`).join('\n')}\n\nПо столам:\n${list.sort((a, b) => (+a.table || 0) - (+b.table || 0)).map((r) => `Стол ${r.table} · ${r.fio}: ${r.food.items.map(([, name, qt]) => name + (qt > 1 ? ' × ' + qt : '')).join(', ')}`).join('\n')}`);
}

function routes(app, limiter) {
  // the menu in the mini app: anyone may look, a guest with a ticket orders until 17:00 of the meeting's day
  // The meeting's app with real data: one bottom menu over the pages (public/meet-nav.js). /meet/app is where the
  // bot's menu button leads: a guest with a ticket lands in the cabinet, anyone else on the meeting's page.
  app.get('/meet/nav.js', (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.type('application/javascript').sendFile(path.join(__dirname, '..', 'public', 'meet-nav.js')); });
  // the admin's side of the app: everything about the meeting on one page, the same decisions as the bot's buttons
  app.get('/meet/admin', (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(__dirname, '..', 'public', 'meet-admin.html')); });
  const adminOf = async (req) => { const body = req.body && typeof req.body === 'object' ? req.body : {}; const u = auth.checkInitData(String(body.initData || '')); return u && await isAdmin(u) ? u : null; };
  app.post('/meet/api/whoami', limiter(60, 60000), express.json({ limit: '8kb' }), async (req, res, next) => { try { res.json({ admin: !!(await adminOf(req)) }); } catch (e) { next(e); } });
  app.post('/meet/api/admin', limiter(60, 60000), express.json({ limit: '8kb' }), async (req, res, next) => {
    try {
      const u = await adminOf(req); if (!u) return res.status(403).json({ error: 'forbidden' });
      const ev = await meeting(); if (!ev || !ev.id) return res.json({ event: null, setup: cfg.baseUrl + '/meet/setup' });
      const list = (await regsOf(ev)).sort((a, b) => (a.at || 0) - (b.at || 0));
      const profs = new Set((await db.listDocs('meetprofiles')).map((d) => d.id));
      const by = (sts) => list.filter((r) => sts.includes(r.st));
      const food = list.filter((r) => r.food); const fpaid = food.filter((r) => r.food.st === 'paid');
      const dishes = {}; fpaid.forEach((r) => r.food.items.forEach(([, n, q]) => { dishes[n] = (dishes[n] || 0) + q; }));
      const fd = (await db.kvGet('meet:food')) || {}; const kitchen = await db.kvGet('meet:kitchen');
      res.json({
        event: { title: ev.title, when: fmt(ev.at), seats: ev.seats, price: ev.price, perTable: ev.perTable, open: ready(ev), foodOpen: foodOpen(ev) },
        stats: { inBot: list.length, paid: by(['paid', 'came']).length, came: by(['came']).length, review: list.filter((r) => r.st === 'review' || (r.check && ['paid', 'came'].includes(r.st))).length, wait: by(['wait', 'offer']).length, sum: by(['paid', 'came']).filter((r) => !r.free).length * ev.price, free: list.filter((r) => r.free && ['paid', 'came'].includes(r.st)).length,
          foodPaid: fpaid.length, foodSum: fpaid.reduce((a, r) => a + r.food.total, 0), foodReview: food.filter((r) => r.food.st === 'review').length, profiles: list.filter((r) => profs.has(r.tg)).length },
        guests: list.map((r) => ({ tg: r.tg, fio: r.fio || '', phone: r.phone || '', nick: r.nick || '', st: r.st, stText: ST[r.st] || r.st, table: r.table || '', code: r.code || '', at: r.at || 0, by: r.by || '', check: !!r.check, free: !!r.free, extra: (r.extra || []).reduce((a, o) => r2(a + o.total), 0), unpaid: !!r.unpaid, shot: !!(r.shot && r.shot.photo),
          food: r.food ? { st: r.food.st, total: r.food.total, items: r.food.items.map(([, n, q]) => [n, q]), shot: !!(r.food.shot && r.food.shot.photo), by: r.food.by || '' } : null, profile: profs.has(r.tg) })),
        dishes: Object.entries(dishes).sort((a, b) => b[1] - a[1]),
        restaurant: { card: fd.card || '', bank: fd.bank || '', account: fd.account || '', recipient: fd.recipient || '', nick: fd.confirm || '', confirm: [fd.confirm, ((await db.kvGet('meet:cashier')) || {}).name].filter(Boolean).join(', '), cashShare: cashShare(), kitchen: kitchen ? kitchen.title || 'подключена' : '' },
        links: { setup: cfg.baseUrl + '/meet/setup', kit: cfg.baseUrl + '/kit/meet-admin?from=admin', kitBot: `https://t.me/${botName()}?start=kit_meet-admin`, door: cfg.baseUrl + '/meet/door/' + doorKey(), invite: `https://t.me/${botName()}?start=meet` },
      });
    } catch (e) { next(e); }
  });
  app.post('/meet/api/admin/act', limiter(60, 60000), express.json({ limit: '16kb' }), async (req, res, next) => {
    try {
      const u = await adminOf(req); if (!u) return res.status(403).json({ error: 'forbidden' });
      const body = req.body; const ev = await meeting(); if (!ready(ev)) return res.status(400).json({ error: 'Встреча не настроена' });
      const by = u.username ? '@' + u.username : String(u.id); const id = String(body.tg || '').replace(/\D/g, '');
      if (body.act === 'ticket') return res.json(await decideTicket(ev, id, !!body.ok, by));
      if (body.act === 'food') return res.json(await decideFood(ev, id, !!body.ok, by, u.id));
      // an admin removes a guest's food order (a test, a mistake); a paid one is taken back from the kitchen too
      if (body.act === 'foodDel') {
        const r = await getReg(ev, id); if (!r || !r.food) return res.status(400).json({ error: 'Заказа нет' });
        await putReg(ev, id, (x) => { delete x.food; return x; });
        if (r.food.st === 'paid') await toKitchen(`❌ შეკვეთა გაუქმდა / Order cancelled\nმაგიდა / Table № ${r.table} · ${kitchenDate(ev)}\n\n${kitchenLines(r.food.items)}`).catch(() => {});
        await setSt(id, {}).catch(() => {});
        return res.json({ done: true, text: 'Заказ удалён' });
      }
      // an admin seats a guest at another table: the guest hears of it, and the kitchen if a paid order waits
      if (body.act === 'table') {
        const t = Math.round(+body.table); if (!(t >= 1 && t <= 99)) return res.status(400).json({ error: 'Номер стола от 1 до 99' });
        const r = await getReg(ev, id); if (!r || !r.table) return res.status(400).json({ error: 'У гостя нет стола' });
        if (String(t) === String(r.table)) return res.json({ done: false, text: 'Уже за этим столом' });
        await putReg(ev, id, (x) => Object.assign(x, { table: String(t) }));
        await say(id, `🪑 Ваш стол теперь № ${t}. QR-билет тот же.`).catch(() => {});
        if ((r.food && r.food.st === 'paid') || (r.extra && r.extra.length)) await toKitchen(`🪑 მაგიდა შეიცვალა / Table changed: № ${r.table} → № ${t}`).catch(() => {});
        return res.json({ done: true, text: `Стол ${r.table} → ${t}` });
      }
      if (body.act === 'in') { const r = await getReg(ev, id); if (!r || !r.code) return res.status(400).json({ error: 'Нет билета' }); const out = await checkIn(r.code); return res.json({ done: out.ok, text: out.text }); }
      if (body.act === 'send') {
        const text = String(body.text || '').trim().slice(0, 3500); if (!text) return res.status(400).json({ error: 'Пустой текст' });
        const list = (await regsOf(ev)).filter((r) => ['paid', 'came'].includes(r.st)); let n = 0;
        for (const r of list) { try { await say(r.tg, text); n++; } catch (e) { /* the guest blocked the bot */ } }
        return res.json({ done: true, text: `Отправлено ${n} из ${list.length}` });
      }
      if (body.act === 'shot') {
        const r = await getReg(ev, id); const sh = body.food ? r && r.food && r.food.shot : r && r.shot;
        if (!sh || !sh.photo) return res.status(404).json({ error: 'Скриншот не картинкой: смотрите в боте' });
        const f = await tg('getFile', { file_id: sh.photo });
        const img = await fetch(`${cfg.tgApiRoot}/file/bot${cfg.botToken}/${f.file_path}`, { signal: AbortSignal.timeout(20000) });
        const buf = Buffer.from(await img.arrayBuffer());
        return res.json({ data: 'data:image/jpeg;base64,' + buf.toString('base64') });
      }
      res.status(400).json({ error: 'unknown' });
    } catch (e) { next(e); }
  });
  app.get('/meet/app', (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(__dirname, '..', 'public', 'meet-app.html')); });
  for (const [route, file] of [['/meet/me', 'meet-me.html'], ['/meet/people', 'meet-people.html']]) app.get(route, (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(__dirname, '..', 'public', file)); });
  // the cabinet: the ticket with its QR, the food order and the guest's profile (meetprofiles/<tg>), saved here too
  app.post('/meet/api/me', limiter(60, 60000), express.json({ limit: '32kb' }), async (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const u = auth.checkInitData(String(body.initData || ''));
      if (!u) return res.status(403).json({ error: 'forbidden' });
      const ev = await meeting(); const r = ready(ev) ? await getReg(ev, u.id) : null;
      const ticket = !!(r && ['paid', 'came'].includes(r.st));
      let prof = await db.getDoc('meetprofiles', String(u.id)); prof = prof ? prof.data : null;
      if (body.profile && typeof body.profile === 'object') {
        if (!ticket && !prof) return res.status(400).json({ error: 'Профиль можно создать после покупки билета.' });
        prof = cleanProfile(body.profile, prof, u);
        await db.mutateDoc('meetprofiles', String(u.id), () => prof);
      }
      res.json({
        event: ready(ev) ? { title: ev.title, when: fmt(ev.at), venue: [ev.venue, ev.address].filter(Boolean).join(', ') } : null,
        reg: r ? { st: r.st, stText: ST[r.st] || r.st, fio: r.fio || '', table: ticket ? r.table : '', code: ticket ? r.code : '' } : null,
        qr: ticket && r.st === 'paid' ? await QR.toDataURL(ticketUrl(r.code), { width: 480, margin: 1 }) : '',
        order: r ? orderOut(r.food) : null, foodOpen: foodOpen(ev),
        profile: prof || { name: (r && r.fio) || [u.first_name, u.last_name].filter(Boolean).join(' '), photo: ticket ? await tgAvatar(u.id) : '', show: true, fresh: true },
        bot: botName(), admin: await isAdmin(u),
      });
    } catch (e) { next(e); }
  });
  // the participants: profiles of this meeting's guests who agreed to be seen, shown only to the other guests
  app.post('/meet/api/people', limiter(60, 60000), express.json({ limit: '8kb' }), async (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const u = auth.checkInitData(String(body.initData || ''));
      if (!u) return res.status(403).json({ error: 'forbidden' });
      const ev = await meeting(); if (!ready(ev)) return res.json({ people: [], allowed: false });
      const list = (await regsOf(ev)).filter((r) => ['paid', 'came'].includes(r.st));
      const mine = list.some((r) => r.tg === String(u.id)) || await isAdmin(u);
      if (!mine) return res.json({ people: [], allowed: false, count: list.length });
      const profs = new Map((await db.listDocs('meetprofiles')).map((d) => [d.id, d.data]));
      const people = list.map((r) => [r, profs.get(r.tg)]).filter(([, p]) => p && p.show && p.name)
        .map(([r, p]) => ({ name: p.name, role: p.role, about: p.about, services: p.services, offer: p.offer, links: p.links, photo: p.photo, nick: r.nick || '', table: r.table || '', me: r.tg === String(u.id) }));
      res.json({ people, allowed: true, count: list.length });
    } catch (e) { next(e); }
  });
  app.get('/meet/menu', (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(__dirname, '..', 'public', 'meet-menu.html')); });
  app.post('/meet/api/menu', limiter(60, 60000), express.json({ limit: '16kb' }), async (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const u = body.initData ? auth.checkInitData(String(body.initData)) : null;
      const ev = await meeting(); const food = (await db.kvGet('meet:food')) || {};
      const r = u && ready(ev) ? await getReg(ev, u.id) : null;
      const ticket = !!(r && ['paid', 'came'].includes(r.st));
      const out = { menu: menuOf(food), open: foodOpen(ev), until: ready(ev) ? '17:00, ' + fmt(ev.at, { day: 'numeric', month: 'long' }) : '', ticket, table: ticket ? r.table : '', order: r ? orderOut(r.food) : null, live: liveOpen(ev), extra: (r && r.extra) || [], min: FOOD_MIN, service: SERVICE * 100, card: ticket ? food.card || '' : '', pay: ticket ? { bank: food.bank || '', account: food.account || '', recipient: food.recipient || '' } : null, bot: botName() };
      if (!body.items) return res.json(out);
      if (!u) return res.status(403).json({ error: 'forbidden' });
      if (!ticket) return res.status(400).json({ error: 'Заказ доступен гостям с билетом.' });
      if (!out.open && out.live) {
        // an order to the table during the evening: the kitchen gets it at once, the guest pays the waiter
        const its = []; for (const [id, qt] of Object.entries(body.items || {}).slice(0, 40)) { const d = priced(id, food); const n = Math.round(+qt); if (d && n > 0 && n < 21) its.push([id, d.name, n, d.price]); }
        if (!its.length) return res.status(400).json({ error: 'Выберите хотя бы одно блюдо.' });
        const o = Object.assign({ items: its }, billOf(its), { pay: body.pay === 'transfer' ? 'transfer' : 'waiter', at: Date.now() });
        const byCard = o.pay === 'transfer' && !!(food.account || food.card);
        const first = !(r.food && r.food.st === 'paid') && !(r.extra && r.extra.length);
        if (first && o.sub < FOOD_MIN) return res.status(400).json({ error: `Заказ еды от ${FOOD_MIN} ₾ за блюда. Добавьте блюд ещё на ${r2(FOOD_MIN - o.sub)} ₾.` });
        const saved = await putReg(ev, u.id, (x) => Object.assign(x, { extra: (x.extra || []).concat([o]) }));
        const sent = await toKitchen(`🔔 შეკვეთა მაგიდასთან / Order to the table\nმაგიდა / Table № ${r.table}\n\n${kitchenLines(its)}\n\n${byCard ? '💳 გადარიცხვით / Paid by transfer' : '💵 გადახდა ადგილზე / Pay at the table'}: ${o.total} ₾`);
        await toAdmins((c) => say(c, `🔔 Заказ к столу № ${r.table} · ${r.fio || ''}\n${orderText(o)}\n${byCard ? 'Оплата переводом: скриншот придёт сюда.' : 'Оплата официанту.'}${sent ? '' : '\n⚠️ Группа кухни не подключена: передайте заказ на кухню.'}`)).catch(() => {});
        if (byCard) { await setSt(u.id, { step: 'liveshot', total: o.total }); await sayH(u.id, `✅ Заказ передан на кухню, его принесут к столу № ${r.table}.\n\n${escT(orderText(o))}\n\nПереведите ресторану <b>${o.total} ₾</b>:\n${foodPayHtml(food)}\n\nПосле перевода пришлите сюда скриншот.`).catch(() => {}); }
        else await say(u.id, `✅ Заказ передан на кухню, его принесут к столу № ${r.table}.\n\n${orderText(o)}\n\nОплата официанту на месте.`).catch(() => {});
        return res.json(Object.assign(out, { extra: saved.data.extra, sent: true }));
      }
      if (!out.open) return res.status(400).json({ error: 'Предзаказ закрыт в 17:00. Закажите у официанта на месте.' });
      if (r.food && ['review', 'paid'].includes(r.food.st)) return res.status(400).json({ error: 'Заказ уже оплачен. Добавить блюда можно у официанта.' });
      const items = []; for (const [id, qt] of Object.entries(body.items || {}).slice(0, 40)) { const d = priced(id, food); const n = Math.round(+qt); if (d && n > 0 && n < 21) items.push([id, d.name, n, d.price]); }
      if (!items.length) return res.status(400).json({ error: 'Выберите хотя бы одно блюдо.' });
      const order = Object.assign({ st: 'pay', items }, billOf(items), { at: Date.now() });
      if (order.sub < FOOD_MIN) return res.status(400).json({ error: `Предзаказ от ${FOOD_MIN} ₾ за блюда. Добавьте блюд ещё на ${r2(FOOD_MIN - order.sub)} ₾.` });
      await putReg(ev, u.id, (x) => Object.assign(x, { food: order }));
      await setSt(u.id, { step: 'foodshot' });
      await sayH(u.id, `🍽 Ваш предзаказ к столу № ${r.table}:\n\n${escT(orderText(order))}\n\nОплатите ресторану <b>${order.total} ₾</b> до 17:00:\n${foodPayHtml(food)}\n\nПосле перевода пришлите сюда скриншот.`).catch((e) => console.warn('[meetbot] order not told:', e.message));
      res.json(Object.assign(out, { order: orderOut(order) }));
    } catch (e) { next(e); }
  });
  app.post('/meet/api/food', limiter(30, 60000), express.json({ limit: '32kb' }), async (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const u = auth.checkInitData(String(body.initData || ''));
      if (!u || !(await isAdmin(u))) return res.status(403).json({ error: 'forbidden' });
      if (!body.fields || typeof body.fields !== 'object') return res.json({ food: (await db.kvGet('meet:food')) || null, sets: SETS });
      const old = (await db.kvGet('meet:food')) || {};
      // the admin page sends only the requisites and the confirmer: the rest of the restaurant's answers stay
      const d = foodOf(body.merge ? Object.assign({}, old, body.fields) : body.fields, u.username ? '@' + u.username : [u.first_name, u.last_name].filter(Boolean).join(' '));
      await db.kvSet('meet:food', d);
      if (d.card && d.card !== old.card) await toUnpaid(d).catch((e) => console.warn('[meetbot] unpaid orders not told:', e.message));
      // the owner and the other admins hear of it, the one who filled it in sees it too
      const chats = new Set((await adminChats()).map(String)); chats.add(String(u.id));
      const owner = await auth.ownerId(); if (owner) chats.add(String(owner));
      for (const c of chats) await say(c, foodText(d)).catch((e) => console.warn('[meetbot] food not told:', e.message));
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  // the form of a meeting, opened from /meet_setup inside Telegram; only an admin of meetings reads or saves it
  app.get('/meet/setup', (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(__dirname, '..', 'public', 'meet-setup.html')); });
  app.post('/meet/api/setup', limiter(30, 60000), express.json({ limit: '32kb' }), async (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const u = auth.checkInitData(String(body.initData || ''));
      if (!u || !(await isAdmin(u))) return res.status(403).json({ error: 'forbidden' });
      const ev = await meeting();
      if (!body.fields || typeof body.fields !== 'object') return res.json({ form: formOf(ev) });
      const f = body.fields;
      if (!String(f.title || '').trim() || !String(f.account || f.card || '').trim() || !f.date || !f.time) return res.status(400).json({ error: 'missing' });
      const known = (await db.kvGet('meet:admins')) || {};
      if (!known[String(u.id)]) { known[String(u.id)] = u.id; await db.kvSet('meet:admins', known); }
      const one = (v, n) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
      const extra = { bank: one(f.bank, 100), account: one(f.account, 80), recipient: one(f.recipient, 100), people: cleanPeople(f.people) };
      if (Array.isArray(f.agenda)) extra.agenda = cleanAgenda(f.agenda);
      const r = await saveSetup(u.id, linesOf(f), Object.assign({}, ev || {}, extra)).catch(async (e) => { console.warn('[meetbot] setup not told:', e.message); return { ev: await meeting(), bad: [] }; });
      res.json({ ok: true, ready: !!ready(r.ev), bad: r.bad, link: botName() ? 'https://t.me/' + botName() + '?start=meet' : '' });
    } catch (e) { next(e); }
  });
  // the page of the meeting for guests: programme, speakers and the requisites to copy
  app.use('/meet/speakers', express.static(path.join(__dirname, '..', 'public', 'meet', 'speakers'), { maxAge: '7d', index: false }));
  // the venue's TVs: the club's emblem over the whole screen
  app.get('/meet/tv', (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(__dirname, '..', 'public', 'meet-tv.html')); });
  app.use('/meet/tv', express.static(path.join(__dirname, '..', 'public', 'meet', 'tv'), { maxAge: '1h', index: false }));
  app.get('/meet/event', (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(__dirname, '..', 'public', 'meet-event.html')); });
  app.get('/meet/api/event', limiter(120, 60000), async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const ev = await meeting();
      if (!ready(ev)) return res.json({ event: null });
      res.json({ event: Object.assign(publicOf(ev, Math.max(0, ev.seats - (await taken(ev)))), { geo: await geoOf(ev) }) });
    } catch (e) { next(e); }
  });
  // a speaker's photo from the form: a JPEG the page has already made small
  app.post('/meet/api/photo', limiter(30, 60000), express.json({ limit: '1mb' }), async (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const u = auth.checkInitData(String(body.initData || ''));
      // an admin's speakers, or a guest's own photo for the profile
      let may = u && await isAdmin(u);
      if (u && !may) { const ev = await meeting(); const r = ready(ev) ? await getReg(ev, u.id) : null; may = !!(r && ['paid', 'came'].includes(r.st)) || !!(await db.getDoc('meetprofiles', String(u.id))); }
      if (!may) return res.status(403).json({ error: 'forbidden' });
      const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(body.data || ''));
      const buf = m ? Buffer.from(m[1], 'base64') : null;
      if (!buf || buf.length < 100 || buf.length > 600000 || buf[0] !== 0xff || buf[1] !== 0xd8) return res.status(400).json({ error: 'bad_image' });
      res.json({ url: '/f/' + await db.putFile('image/jpeg', buf, String(u.id)) });
    } catch (e) { next(e); }
  });
  app.get('/meet/door/:key', limiter(30, 60000), (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (String(req.params.key) !== doorKey()) return res.status(404).type('text').send('Not found');
    res.setHeader('Set-Cookie', `meetdoor=${doorKey()}; Path=/meet; Max-Age=${3 * 86400}; HttpOnly; Secure; SameSite=Lax`);
    res.send(page('Вход', '<b>Вход включён на этом телефоне</b>Сканируйте QR гостя обычной камерой: откроется страница с именем и столом.'));
  });
  app.get('/meet/t/:code', limiter(120, 60000), async (req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      if (!doorOk(req)) return res.send(page('Билет', '<b>🎫 Билет на встречу клуба</b>Покажите этот QR на входе.'));
      const r = await checkIn(req.params.code);
      res.send(page('Вход', `<b>${escH(r.ok ? '✅ ' + r.name + ', стол № ' + r.table : r.text)}</b>${r.warn ? '<p>⚠️ <b style="display:inline;font-size:inherit">' + escH(r.warn) + '</b></p>' : ''}${r.ok ? 'Выдайте наклейку-бейдж.' : ''}`, r.ok ? '#8fd0b9' : '#ec7c55'));
    } catch (e) { next(e); }
  });
}

/* ---------- updates: the Prooloog bot passes on what belongs to meetings ---------- */
const MEET_CMD = /^\/(meet(_[a-z]+)?|start\s+meet|start\s+meetcash_[a-f0-9]+)\b/i;
const KITCHEN_CMD = /^\/meet_kitchen(@\w+)?(\s|$)/i;
// Does this private message belong to a meeting's dialog? A meeting command, or the guest is in the middle of one.
async function claims(m) {
  if (!m || !m.chat || !m.from || m.from.is_bot) return false;
  const text = String(m.text || '').trim();
  // the kitchen's group: an admin binds it with /meet_kitchen, nothing else in groups is the meetings'
  if (m.chat.type !== 'private') return KITCHEN_CMD.test(text);
  if (MEET_CMD.test(text)) return true;
  if (text.startsWith('/')) return false;
  return !!(await getSt(m.from.id)).step;
}
async function handleMessage(m) {
  const ev = await meeting(); const text = String(m.text || '').trim();
  if (m.chat.type !== 'private') {
    if (!KITCHEN_CMD.test(text) || !(await isAdmin(m.from))) return;
    await db.kvSet('meet:kitchen', { chat: m.chat.id, title: m.chat.title || '', by: m.from.username ? '@' + m.from.username : String(m.from.id), at: Date.now() });
    return say(m.chat.id, '✅ ეს ჯგუფი ახლა მიიღებს წინასწარ შეკვეთებს კლუბის შეხვედრებიდან.\nThis group now receives the pre-orders from the club meetings.');
  }
  if (m.from.username) { const nk = (await db.kvGet('meet:nicks')) || {}; const u = m.from.username.toLowerCase(); if (nk[u] !== m.chat.id) { nk[u] = m.chat.id; await db.kvSet('meet:nicks', nk); } }
  const admin = await isAdmin(m.from);
  if (admin) {
    const known = (await db.kvGet('meet:admins')) || {};
    if (known[String(m.from.id)] !== m.chat.id) { known[String(m.from.id)] = m.chat.id; await db.kvSet('meet:admins', known); }
    if (/^\/meet_(setup|list|door|in|send|seats|reset|admin|help|food|app|cashier)\b/i.test(text)) return adminCommand(m, ev);
  }
  const cash = /^\/start\s+meetcash_([a-f0-9]+)$/i.exec(text);
  if (cash) {
    if (cash[1].toLowerCase() !== cashKey()) return say(m.chat.id, 'Ссылка устарела. Попросите администратора встреч прислать новую (/meet_cashier).');
    const name = [m.from.first_name, m.from.last_name].filter(Boolean).join(' ') + (m.from.username ? ' @' + m.from.username : '');
    await db.kvSet('meet:cashier', { id: String(m.from.id), chat: m.chat.id, name, at: Date.now() });
    await toAdmins((c) => say(c, `🍽 ${name} теперь подтверждает оплату еды: скриншоты предзаказов будут приходить ему.`)).catch(() => {});
    return say(m.chat.id, '✅ Готово! Сюда будут приходить скриншоты оплаты предзаказов еды. Проверьте перевод и нажмите «Оплата есть»: заказ уйдёт на кухню.\n\nWhen a guest pays for food, the screenshot comes here. Check the transfer and tap «Оплата есть»: the order goes to the kitchen.');
  }
  if (/^\/meet_cancel\b/i.test(text)) return cancel(m.from, ev);
  if (/^\/(start\s+meet|meet)\b/i.test(text)) { await setSt(m.chat.id, {}); await meetMenuButton(m.chat.id, m.from); if (admin) await say(m.chat.id, 'Вы администратор встреч: оплаты будут приходить сюда. Команды: /meet_help'); return welcome(m.chat.id, ev); }
  if (/^\/meet_/i.test(text)) return say(m.chat.id, admin ? 'Команды: /meet_help' : 'Ближайшая встреча: /meet');
  const st = await getSt(m.from.id);
  if (st.step === 'ask' && text) {
    await setSt(m.from.id, {});
    await toAdmins((chat) => say(chat, `💬 Вопрос от ${[m.from.first_name, m.from.last_name].filter(Boolean).join(' ')}${m.from.username ? ' @' + m.from.username : ''} (id ${m.from.id}):\n${text}`));
    return say(m.chat.id, 'Передали менеджеру, он ответит вам в Telegram.');
  }
  if (!ready(ev)) { await setSt(m.from.id, {}); return welcome(m.chat.id, ev); }
  if (st.step === 'foodshot') return foodShot(m, ev, st);
  if (st.step === 'liveshot') {
    // the screenshot of an order to the table paid by transfer: the restaurant's confirmer and the admins see it
    const photo = m.photo && m.photo.length ? m.photo[m.photo.length - 1].file_id : '';
    const doc = m.document && /^image\/|pdf/.test(m.document.mime_type || '') ? m.document.file_id : '';
    if (!photo && !doc) return say(m.chat.id, 'Пришлите, пожалуйста, скриншот перевода картинкой. Или оплатите официанту.');
    await setSt(m.from.id, {}); const r = ready(ev) ? await getReg(ev, m.from.id) : null;
    const caption = `💳 Оплата заказа к столу № ${(r && r.table) || '?'} · ${(r && r.fio) || ''}\nСумма: ${st.total} ₾. Проверьте перевод; заказ уже на кухне.`;
    await toFood((c) => (photo ? tg('sendPhoto', { chat_id: c, photo, caption }) : tg('sendDocument', { chat_id: c, document: doc, caption })));
    return say(m.chat.id, 'Спасибо! Скриншот передан ресторану.');
  }
  if (st.step === 'shot') {
    const photo = m.photo && m.photo.length ? m.photo[m.photo.length - 1].file_id : '';
    const doc = m.document && /^image\/|pdf/.test(m.document.mime_type || '') ? m.document.file_id : '';
    // the club's code word lets in without paying for the ticket: «богдан», in any case
    const free = !photo && !doc && isCodeWord(text);
    if (!photo && !doc && !free) return say(m.chat.id, 'Пришлите, пожалуйста, скриншот перевода картинкой.');
    const next = Object.assign({}, st, free ? { free: true, shot: null } : { shot: photo ? { photo } : { doc } });
    if (free) await say(m.chat.id, '🔑 Код-слово принято: билет без оплаты.');
    if (st.again && st.fio && st.phone) return finishForm(m.from, ev, next);
    await setSt(m.from.id, Object.assign(next, { step: 'fio' }));
    return say(m.chat.id, 'Спасибо! Теперь напишите, пожалуйста, фамилию, имя и отчество.');
  }
  if (st.step === 'fio') {
    if (text.split(/\s+/).length < 2 || text.length > 120) return say(m.chat.id, 'Напишите фамилию и имя (отчество по желанию), например: Иванов Иван Иванович');
    await setSt(m.from.id, Object.assign(st, { step: 'phone', fio: text }));
    return say(m.chat.id, 'И телефон: нажмите кнопку ниже или напишите номер.', { keyboard: [[{ text: '📱 Поделиться номером', request_contact: true }]], resize_keyboard: true, one_time_keyboard: true });
  }
  if (st.step === 'phone') {
    const phone = m.contact && m.contact.user_id === m.from.id ? m.contact.phone_number : text;
    if (String(phone).replace(/\D/g, '').length < 9) return say(m.chat.id, 'Нажмите «Поделиться номером» или напишите номер, например +995 555 12 34 56');
    return finishForm(m.from, ev, Object.assign(st, { phone: String(phone).startsWith('+') ? phone : '+' + String(phone) }));
  }
  await setSt(m.from.id, {});
  return welcome(m.chat.id, ev);
}
async function cancel(from, ev) {
  if (!ready(ev)) return;
  const r = await getReg(ev, from.id);
  if (!r || ['cancel', 'came'].includes(r.st)) return say(from.id, 'У вас нет активной регистрации.');
  const held = HOLDS.includes(r.st);
  await putReg(ev, from.id, (x) => Object.assign(x, { st: 'cancel', cancelAt: Date.now() }));
  await setSt(from.id, {});
  const before = Date.now() < cutoff(ev);
  await say(from.id, r.st === 'wait' ? 'Вы вышли из листа ожидания.' : 'Регистрация отменена.' + (['paid', 'review'].includes(r.st) ? (before ? ' Деньги вернём или перенесём на следующую встречу: менеджер свяжется с вами.' : ' После 17:00 дня встречи деньги не возвращаются.') : ''));
  if (['paid', 'review'].includes(r.st)) await toAdmins((chat) => say(chat, `↩️ Отменил участие: ${r.fio} ${r.nick || ''} ${r.phone || ''}${before ? ' (до 17:00: вернуть или перенести оплату)' : ''}`));
  if (held) { const o = await offerSeat(ev); if (o) await toAdmins((chat) => say(chat, `Место предложено из листа ожидания: ${o.fio}.`)); }
}
function cutoff(ev) { const d = new Date(ev.at + OFFSET * 3600e3); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 17 - OFFSET, 0); }
async function onTap(q) {
  const chat = q.message && q.message.chat && q.message.chat.id; const data = String(q.data || '').replace(/^m:/, ''); const from = q.from;
  await tg('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {});
  const ev = await meeting();
  if (!ready(ev)) return say(chat, 'Регистрация сейчас закрыта.');
  if (data.startsWith('q:')) {
    const k = data.slice(2);
    if (k === 'ask') { await setSt(from.id, Object.assign(await getSt(from.id), { step: 'ask' })); return say(chat, 'Напишите вопрос одним сообщением, передадим менеджеру.'); }
    return say(chat, faq(ev, k), faqKb((await taken(ev)) >= ev.seats));
  }
  if (data === 'reg') {
    const r = await getReg(ev, from.id);
    if (r && ['paid', 'came', 'review'].includes(r.st)) return welcome(chat, ev);
    const full = (await taken(ev)) >= ev.seats;
    if (!r) await putReg(ev, from.id, (x) => Object.assign(x, { st: 'start', at: Date.now(), nick: from.username ? '@' + from.username : '' }));
    if (full) { await setSt(from.id, { step: 'fio', wait: true }); return say(chat, 'Мест сейчас нет. Запишем вас в лист ожидания, оплачивать пока не нужно. Напишите фамилию, имя и отчество.'); }
    return askPay(chat, ev);
  }
  if (data === 'agree') {
    const r = await getReg(ev, from.id); if (!r || r.st !== 'paid') return;
    if (!r.agreed) await putReg(ev, from.id, (x) => Object.assign(x, { agreed: true }));
    return sendTicket(chat, ev, r);
  }
  if (data === 'ticket') { const r = await getReg(ev, from.id); if (r && r.st === 'paid') return sendTicket(chat, ev, r); return; }
  if (data === 'cancel') return say(chat, 'Точно отменить участие?', kb([[['Да, отменить', 'm:cancel!'], ['Нет', 'm:noop']]]));
  if (data === 'cancel!') return cancel(from, ev);
  if (data === 'noop') return;
  if (data === 'repay') { const r = (await getReg(ev, from.id)) || {}; await askPay(chat, ev); return setSt(from.id, { step: 'shot', again: true, fio: r.fio, phone: r.phone }); }
  if (/^(fok|fno):\d+$/.test(data) && await foodConfirmer(from)) return foodTap(q, ev, chat, data);
  if (/^(ok|no):\d+$/.test(data) && await isAdmin(from)) {
    const [act, id] = data.split(':');
    const mark = (t) => (q.message.caption !== undefined ? tg('editMessageCaption', { chat_id: chat, message_id: q.message.message_id, caption: q.message.caption + '\n\n' + t }) : tg('editMessageText', { chat_id: chat, message_id: q.message.message_id, text: (q.message.text || '') + '\n\n' + t })).catch(() => {});
    return mark((await decideTicket(ev, id, act === 'ok', '@' + from.username)).text);
  }
}
const isCodeWord = (t) => String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я]/g, '') === 'богдан';
const sayRules = (id, ev) => say(id, `✅ Вы зарегистрированы на ${ev.title}, ${fmt(ev.at)}, ${ev.venue || ''}${ev.address ? ', ' + ev.address : ''}.\n\nУсловия участия:\n• ${ev.rules.split('\n').join('\n• ')}`, kb([[['Ознакомлен(а), прислать билет', 'm:agree']]]));
// an admin's answer on a ticket payment, from the bot's buttons or the admin's app
async function decideTicket(ev, id, ok, by) {
  const list = await regsOf(ev); const cur = list.find((r) => r.tg === String(id));
  if (cur && cur.check && ['paid', 'came'].includes(cur.st)) {
    // the ticket is out already: the answer only marks the payment, or takes the ticket back
    if (ok) { await putReg(ev, id, (r) => Object.assign(r, { check: false, by, checkedAt: Date.now() })); return { done: true, text: `✅ Оплата подтверждена · ${by}` }; }
    if (cur.st === 'came') { await putReg(ev, id, (r) => Object.assign(r, { check: false, unpaid: true, by })); return { done: true, text: `❌ Не видим оплату · ${by}. Гость уже прошёл: возьмите оплату на месте.` }; }
    await putReg(ev, id, (r) => Object.assign(r, { st: 'nopay', check: false, by }));
    await say(id, 'Мы не видим оплату, поэтому билет пока не действует. Проверьте, пожалуйста, перевод и пришлите скриншот ещё раз или задайте вопрос менеджеру. Оплатить можно и на входе.', kb([[['📎 Прислать скриншот ещё раз', 'm:repay']], [['💬 Вопрос менеджеру', 'm:q:ask']]])).catch(() => {});
    return { done: true, text: `❌ Не видим оплату · ${by}. Билет отключён.` };
  }
  if (!cur || cur.st !== 'review') return { done: false, text: cur ? `Уже обработано: ${ST[cur.st]}${cur.by ? ' (' + cur.by + ')' : ''}` : 'Регистрация не найдена' };
  if (ok) {
    const table = nextTable(ev, list); const code = newCode();
    await putReg(ev, id, (r) => Object.assign(r, { st: 'paid', table, code, by, paidAt: Date.now() }));
    await sayRules(id, ev).catch(() => {});
    return { done: true, text: `✅ Подтвердил ${by} · стол ${table}` };
  }
  await putReg(ev, id, (r) => Object.assign(r, { st: 'nopay', by }));
  await say(id, 'Мы пока не видим оплату. Проверьте, пожалуйста, перевод и пришлите скриншот ещё раз или задайте вопрос менеджеру.', kb([[['📎 Прислать скриншот ещё раз', 'm:repay']], [['💬 Вопрос менеджеру', 'm:q:ask']]])).catch(() => {});
  return { done: true, text: `❌ Не видим оплату · ${by}` };
}

/* ---------- reminders: a day and two hours before ---------- */
async function tick() {
  const ev = await meeting(); if (!ready(ev)) return;
  const now = Date.now(); const sent = ev.sent || {};
  const due = [['d1', ev.at - 86400e3, (r) => `Завтра встречаемся! ${ev.title}, ${hm(ev.at)}, ${ev.venue || ''}${ev.address ? ', ' + ev.address : ''}. Приходите за 15–20 минут. Ваш стол № ${r.table}.`],
    ['h2', ev.at - 2 * 3600e3, (r) => `Через 2 часа начинаем: ${ev.venue || ''}${ev.address ? ', ' + ev.address : ''}${ev.map ? '\n' + ev.map : ''}\nВаш стол № ${r.table}. QR-билет выше в чате.`]];
  if (!sent.food && now >= cutoff(ev) && now < cutoff(ev) + 3600e3 && await db.kvClaim('meet:sent:' + ev.id + ':food', { at: now })) {
    ev.sent = Object.assign(sent, { food: now }); await db.kvSet('meet:event', ev);
    await kitchenSummary(ev).catch((e) => console.warn('[meetbot] kitchen summary:', e.message));
  }
  for (const [k, at, text] of due) {
    if (sent[k] || now < at || now > at + 3600e3) continue;
    const claimed = await db.kvClaim('meet:sent:' + ev.id + ':' + k, { at: now }); if (!claimed) continue;
    ev.sent = Object.assign(sent, { [k]: now }); await db.kvSet('meet:event', ev);
    for (const r of (await regsOf(ev)).filter((x) => x.st === 'paid')) await say(r.tg, text(r)).catch(() => {});
  }
}

function use(o) { if (o && o.bot) botName = o.bot; if (o && o.geocode) geocode = o.geocode; if (o && o.clock) clock = o.clock; }
function start() { if (cfg.botToken && !timer) { timer = setInterval(() => tick().catch((e) => console.error('[meetbot] reminders:', e.message)), 60000); timer.unref(); } }
function stop() { if (timer) { clearInterval(timer); timer = null; } }

module.exports = { linesOf, formOf, publicOf, planItems, routes, use, start, stop, claims, handleMessage, onTap, tick, checkIn, parseSetup, doorKey };
