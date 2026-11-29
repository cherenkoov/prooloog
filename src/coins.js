'use strict';
// Coins of Prooloog: 1 coin = 1 $. They come as cashback (whoever brought a new person by their referral code gets a
// share of that person's first payment) and pay invoices in dollars, whole or in part. They are not paid out in
// money and are not passed to others.
//
// The collection `coins` is a journal of moves, kept by the server alone: { tg, cents (+ in, − out), kind:
// cashback | spend | refund | grant, invoice, from, name, note, at }. The balance is the sum of a person's moves.
// Amounts are kept in cents, so that 6% of 86 $ is exactly 5,16.
const crypto = require('crypto');
const db = require('./db');

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const KINDS = new Set(['cashback', 'spend', 'refund', 'grant']);
const show = (cents) => {
  const n = Math.abs(Math.round(cents)), s = Math.floor(n / 100) + (n % 100 ? ',' + String(n % 100).padStart(2, '0') : '');
  return (cents < 0 ? '−' : '') + s;
};
// «1 коин», «2 коина», «5 коинов», «5,16 коина»
function word(cents) {
  if (Math.round(cents) % 100) return 'коина';
  const n = Math.abs(Math.round(cents / 100)) % 100, d = n % 10;
  return n > 10 && n < 20 ? 'коинов' : d === 1 ? 'коин' : d >= 2 && d <= 4 ? 'коина' : 'коинов';
}
const label = (cents) => show(cents) + ' ' + word(cents);

async function moves(tg) {
  return (await db.listDocs('coins')).filter((d) => d.data.tg === String(tg)).map((d) => ({ id: d.id, ...d.data })).sort((a, b) => String(a.at).localeCompare(String(b.at)));
}
async function balance(tg) { return (await moves(tg)).reduce((s, m) => s + (Math.round(m.cents) || 0), 0); }
// one move; `id` makes it happen once (a cashback for one payment, say), whatever the repeats
async function add(tg, cents, kind, extra) {
  const c = Math.round(cents);
  if (!tg || !c || !KINDS.has(kind)) return null;
  const id = extra && extra.id ? String(extra.id).slice(0, 80) : 'cn' + crypto.randomBytes(6).toString('hex');
  if (extra && extra.id && await db.getDoc('coins', id)) return null;
  const rec = { tg: String(tg), cents: c, kind, at: new Date().toISOString() };
  for (const k of ['invoice', 'from', 'name', 'note']) if (extra && extra[k]) rec[k] = String(extra[k]).slice(0, 200);
  return db.setDoc('coins', id, rec);
}

const WHAT = { cashback: 'кэшбэк за друга', spend: 'оплата счёта', refund: 'возврат', grant: 'начисление' };
// «/coins»: the balance, the code of one's own and the last moves
async function text(user) {
  const tg = String(user.id), list = await moves(tg), sum = list.reduce((s, m) => s + m.cents, 0);
  const code = (await db.listDocs('refs')).find((d) => d.data.tg === tg);
  const lines = ['<b>Ваши коины: ' + label(sum) + '</b>', '1 коин = 1 $. Коинами можно оплатить счёт целиком или частью: на экране выбора способа оплаты.'];
  if (code) lines.push('', 'Ваш код: <code>' + code.id + '</code>. Им может воспользоваться кто угодно, и вы сами: скидка в счёте. За каждого нового человека, который оплатит по вашему коду, вам придёт кэшбэк коинами.');
  else lines.push('', 'Свой реферальный код вы получите после первой оплаты счёта.');
  if (list.length) lines.push('', 'Последние движения:', ...list.slice(-8).reverse().map((m) => '• ' + (m.cents > 0 ? '+' : '') + show(m.cents) + ' — ' + (WHAT[m.kind] || m.kind) + (m.name ? ' (' + esc(m.name) + ')' : '') + (m.note ? ': ' + esc(m.note) : '')));
  return lines.join('\n');
}

module.exports = { moves, balance, add, text, show, label, word };
