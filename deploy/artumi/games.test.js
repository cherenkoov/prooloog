// Запуск: node --test deploy/artumi/games.test.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { createEngine, checkInitData, checkSignature, CONTENT } = require('./artumi-games.js');

const host = { id: 'h1', name: 'Ведущий', host: true };
const host2 = { id: 'h2', name: 'Второй ведущий', host: true };
const guest = i => ({ id: 'g' + i, name: 'Гость ' + i });
function party() {
  const engine = createEngine(CONTENT);
  const call = (u, action, payload) => engine.call(u, action, payload).out;
  call(host, 'status', { status: 'open' });
  return { engine, call };
}

test('вход: только свежая подпись Telegram', () => {
  const sign = (token, age) => {
    const p = { auth_date: String(Math.floor(Date.now() / 1000) - age), user: JSON.stringify({ id: 7, first_name: 'Нина' }) };
    const text = Object.keys(p).sort().map(k => k + '=' + p[k]).join('\n');
    const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
    return new URLSearchParams({ ...p, hash: crypto.createHmac('sha256', secret).update(text).digest('hex') }).toString();
  };
  assert.equal(checkInitData(sign('1:T', 0), '1:T').id, 7);
  assert.equal(checkInitData(sign('другой', 0), '1:T'), null);
  assert.equal(checkInitData(sign('1:T', 49 * 3600), '1:T'), null);
  assert.equal(checkInitData('', '1:T'), null);
});

test('вход без токена: подпись Telegram по ID бота', () => {
  const pair = crypto.generateKeyPairSync('ed25519');
  const pub = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex');
  const sign = (bot, age) => {
    const p = { auth_date: String(Math.floor(Date.now() / 1000) - age), user: JSON.stringify({ id: 7, first_name: 'Нина' }) };
    const text = bot + ':WebAppData\n' + Object.keys(p).sort().map(k => k + '=' + p[k]).join('\n');
    return new URLSearchParams({ ...p, hash: 'aa', signature: crypto.sign(null, Buffer.from(text), pair.privateKey).toString('base64url') }).toString();
  };
  assert.equal(checkSignature(sign('55', 0), '55', pub).id, 7);
  assert.equal(checkSignature(sign('56', 0), '55', pub), null, 'чужой бот');
  assert.equal(checkSignature(sign('55', 49 * 3600), '55', pub), null, 'старая подпись');
  assert.equal(checkSignature(sign('55', 0).replace('first_name', 'last_name'), '55', pub), null, 'подменённые данные');
  assert.equal(checkSignature(sign('55', 0), '55'), null, 'подписано не ключом Telegram');
  assert.equal(checkSignature('', '55', pub), null);
});

test('гость не управляет вечером, закрытое мероприятие не принимает ответы', () => {
  const { call } = party();
  for (const a of ['status', 'feature', 'roundStart', 'roundClose', 'musicStatus', 'wishReview', 'wishesOpen', 'deckNext', 'reset']) {
    assert.equal(call(guest(1), a, { type: 'poll', content: 'P01' }).ok, false, a);
  }
  call(host, 'status', { status: 'closed' });
  assert.equal(call(guest(1), 'bingoGet').ok, false);
});

test('бинго: девять разных фраз, все восемь линий, победа записана один раз', () => {
  for (const line of [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]]) {
    const { call } = party();
    assert.equal(new Set(call(guest(1), 'bingoGet').state.bingo.cells).size, 9);
    line.forEach((cell, i) => assert.equal(call(guest(1), 'bingoMark', { cell, on: true }).state.bingo.won.length, i === 2 ? 3 : 0));
    call(guest(1), 'bingoMark', { cell: line[0], on: false });
    call(guest(1), 'bingoMark', { cell: line[0], on: true });
    assert.equal(call(host, 'state').state.host.winners.length, 1);
  }
});

test('миссии: без повторов до конца банка, двойное «Выполнено» считается один раз', () => {
  const { call } = party();
  let m = call(guest(1), 'missionGet').state.mission;
  const seen = new Set([m.text]);
  for (let i = 1; i < CONTENT.missions.length; i++) {
    m = call(guest(1), 'missionReplace', { id: m.id }).state.mission;
    seen.add(m.text);
  }
  assert.equal(seen.size, CONTENT.missions.length);
  call(guest(1), 'missionDone', { id: m.id });
  assert.equal(call(guest(1), 'missionDone', { id: m.id }).state.missionsDone, 1);
});

test('голосование: один раунд на двух ведущих, один голос на гостя, итог только после закрытия', () => {
  const { call } = party();
  assert.equal(call(host, 'roundStart', { type: 'poll', content: 'P01' }).ok, true);
  assert.equal(call(host2, 'roundStart', { type: 'poll', content: 'P02' }).ok, false);
  const round = call(host2, 'state').state.round.id;
  call(guest(1), 'vote', { round, option: 'A' });
  call(guest(1), 'vote', { round, option: 'B' });
  const before = call(guest(2), 'vote', { round, option: 'B' }).state;
  assert.equal(before.last, null);
  assert.equal(before.host, undefined);
  call(host, 'roundClose', { round });
  call(host2, 'roundClose', { round });
  assert.equal(call(guest(3), 'vote', { round, option: 'A' }).ok, false);
  const { last } = call(guest(1), 'state').state;
  assert.equal(last.total, 2);
  assert.equal(last.options.find(o => o.id === 'B').count, 2);
});

test('квиз: у всех вопросов есть верный вариант, до закрытия гость его не получает', () => {
  for (const q of CONTENT.quiz) {
    assert.ok(q.options.some(o => o.id === q.correct_id), q.id);
    const { call } = party();
    call(host, 'roundStart', { type: 'quiz', content: q.id });
    const out = JSON.stringify(call(guest(1), 'state', { first: true }));
    assert.ok(!out.includes(q.explanation) && !out.includes('correct_id'), q.id);
  }
});

test('пожелания: только после одобрения, не своё, одному гостю и без имени автора', () => {
  const { call } = party();
  call(guest(1), 'wish', { text: 'Пусть будет море' });
  assert.equal(call(guest(2), 'wishDraw').ok, false);
  const [w] = call(host, 'wishesOpen', { on: true }).state.host.wishes;
  assert.deepEqual(Object.keys(w).sort(), ['given', 'id', 'status', 'text']);
  assert.notEqual(call(guest(2), 'wishDraw').state.wishDrawn, 'Пусть будет море');
  call(host, 'wishReview', { id: w.id, status: 'ok' });
  assert.notEqual(call(guest(1), 'wishDraw').state.wishDrawn, 'Пусть будет море');
  assert.equal(call(guest(3), 'wishDraw').state.wishDrawn, 'Пусть будет море');
  assert.notEqual(call(guest(4), 'wishDraw').state.wishDrawn, 'Пусть будет море');
});

test('перезапуск ничего не теряет, удаление данных стирает всё', () => {
  const { engine, call } = party();
  const { cells } = call(guest(1), 'bingoGet').state.bingo;
  const again = createEngine(CONTENT, JSON.parse(JSON.stringify(engine.dump())));
  assert.deepEqual(again.call(guest(1), 'state').out.state.bingo.cells, cells);
  assert.equal(again.call(host, 'reset').out.ok, false);
  again.call(host, 'status', { status: 'closed' });
  assert.equal(again.call(host, 'reset').out.state.host.players, 0);
});
