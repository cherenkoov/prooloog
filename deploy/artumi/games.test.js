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
    assert.equal(call(guest(1), a, { content: 'Q01' }).ok, false, a);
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

// Вечер со своими часами: wait(минуты) двигает время.
function evening(saved) {
  let t = 1e12;
  const engine = createEngine(CONTENT, saved, { now: () => t });
  const call = (u, action, payload) => engine.call(u, action, payload).out;
  const wait = min => { t += min * 60000; };
  call(host, 'status', { status: 'open' });
  const complete = (u, n) => { for (let i = 0; i < n; i++) { const m = call(u, 'missionGet').state.mission; wait(3); call(u, 'missionDone', { id: m.id }); } };
  return { engine, call, wait, complete };
}

test('награда за миссии: побеждает больший счёт, при равном тот, кто раньше, ведущие не участвуют', () => {
  const { call, complete } = evening();
  assert.equal(call(host, 'championShow').ok, false, 'объявлять некого');
  complete(guest(1), 1); complete(guest(2), 2); complete(guest(1), 1); complete(host2, 4);
  assert.deepEqual(call(host, 'state').state.host.missions, [{ name: 'Гость 2', done: 2 }, { name: 'Гость 1', done: 2 }]);

  // Пока награда не вписана, гость о ней не знает.
  let g = call(guest(1), 'state').state;
  assert.equal(g.prize, ''); assert.equal(g.race, null);
  assert.equal(call(guest(1), 'prizeSave', { text: 'Ужин' }).ok, false);
  assert.equal(call(host, 'prizeSave', { text: 'я'.repeat(121) }).ok, false);
  call(host, 'prizeSave', { text: '  Ужин  на двоих ' });
  g = call(guest(1), 'state').state;
  assert.equal(g.prize, 'Ужин на двоих');
  assert.deepEqual(g.race, { place: 2, total: 2, best: 2 });
  assert.equal(JSON.stringify(g).includes('Гость 2'), false, 'имя лидера до объявления не видно');

  // Объявленный победитель не меняется, даже если его потом обогнали.
  for (const a of ['championShow', 'championHide']) assert.equal(call(guest(1), a).ok, false, a);
  call(host, 'championShow');
  complete(guest(1), 1);
  call(host2, 'championShow');
  assert.deepEqual(call(guest(1), 'state').state.champion, { name: 'Гость 2', done: 2, mine: false });
  assert.equal(call(guest(2), 'state').state.champion.mine, true);
  call(host, 'championHide');
  assert.equal(call(guest(2), 'state').state.champion, null);

  // Репетицию стирают, название награды остаётся.
  call(host, 'championShow');
  call(host, 'status', { status: 'closed' });
  const clean = call(host, 'reset').state;
  assert.equal(clean.champion, null); assert.deepEqual(clean.host.missions, []); assert.equal(clean.prize, 'Ужин на двоих');
});

test('награда за миссии: счёт, сохранённый прошлой версией, не теряется', () => {
  const { engine } = party();
  const saved = JSON.parse(JSON.stringify(engine.dump()));
  delete saved.champion;
  saved.players.g1 = { name: 'Гость 1' };
  saved.missions.g1 = { current: { id: 'a1', mission_id: 'M01' }, seen: ['M01'], done: 2 };
  const { call } = evening(saved);
  assert.equal(call(guest(1), 'missionDone', { id: 'a1' }).state.missionsDone, 3);
  assert.deepEqual(call(host, 'state').state.host.missions, [{ name: 'Гость 1', done: 3 }]);
});

test('миссии: без повторов до конца банка, двойное «Выполнено» считается один раз', () => {
  const { call, wait } = evening();
  let m = call(guest(1), 'missionGet').state.mission;
  const seen = new Set([m.text]);
  for (let i = 1; i < CONTENT.missions.length; i++) {
    m = call(guest(1), 'missionReplace', { id: m.id }).state.mission;
    seen.add(m.text);
  }
  assert.equal(seen.size, CONTENT.missions.length);
  assert.equal(call(guest(1), 'missionDone', { id: m.id }).ok, false, 'сразу после выдачи не засчитываем');
  wait(3);
  call(guest(1), 'missionDone', { id: m.id });
  assert.equal(call(guest(1), 'missionDone', { id: m.id }).state.missionsDone, 1);
});

test('квиз: один раунд на двух ведущих, один голос на гостя, итог только после закрытия', () => {
  const { call } = party();
  assert.equal(call(host, 'roundStart', { content: 'Q01' }).ok, true);
  assert.equal(call(host2, 'roundStart', { content: 'Q02' }).ok, false);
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

// Раунд «Угадай большинство»: у каждого гостя пара [свой ответ, прогноз]; прогноза может не быть.
function majority(pairs, close = true) {
  const p = party();
  const round = p.call(host, 'guessOpen', { question: 'majority_01' }).state.guess.round.id;
  pairs.forEach(([a, b], i) => {
    assert.equal(p.call(guest(i), 'guessAnswer', { round, option: a }).ok, true);
    if (b) assert.equal(p.call(guest(i), 'guessPredict', { round, option: b }).ok, true);
  });
  if (close) p.call(host, 'guessClose', { round });
  return Object.assign(p, { round });
}
const times = (n, pair) => Array(n).fill(pair);

test('большинство: проценты 6/3/2/0, баллы и гость без прогноза', () => {
  const { call, round } = majority([...times(6, ['a', 'a']), ...times(3, ['b', 'b']), ['c', 'a'], ['c', null]]);
  const { result } = call(host, 'state').state.guess.host;
  assert.deepEqual(result.options.map(o => [o.count, o.percent]), [[6, 55], [3, 27], [2, 18], [0, 0]]);
  assert.deepEqual([result.right.length, result.wrong.length, result.none], [7, 3, ['Гость 10']]);
  for (let i = 0; i < 2; i++) call(host, 'guessPublish', { round }); // второй раз баллы не добавляет
  call(host, 'guessClose', { round });
  assert.equal(call(host, 'guessCancel', { round }).ok, false);
  const of = i => call(guest(i), 'state').state.guess;
  assert.deepEqual([of(9).points, of(9).last.hit, of(9).last.my], [1, true, 'c']);
  assert.deepEqual([of(6).points, of(6).last.hit], [0, false]);
  assert.deepEqual([of(10).points, of(10).last.guess], [0, null]);
  assert.deepEqual([of(9).place, of(6).place], [1, 8]);
});

test('большинство: при ничьей верны все лидеры', () => {
  const { call, round } = majority([...times(4, ['a', 'b']), ...times(4, ['b', 'a']), ...times(2, ['c', 'c']), ['d', 'd']]);
  call(host, 'guessPublish', { round });
  const { last } = call(guest(0), 'state').state.guess;
  assert.equal(last.tie, true);
  assert.deepEqual(last.options.filter(o => o.leader).map(o => o.id), ['a', 'b']);
  assert.deepEqual([0, 4, 8].map(i => call(guest(i), 'state').state.guess.points), [1, 1, 0]);
});

test('большинство: выбор один раз, старые кнопки и чужие права не действуют', () => {
  const { call, round } = majority([['a', 'a'], ['b', null]], false);
  call(guest(0), 'guessAnswer', { round, option: 'd' });
  call(guest(0), 'guessPredict', { round, option: 'd' });
  const { my, guess } = call(guest(0), 'state').state.guess.round;
  assert.deepEqual([my, guess], ['a', 'a']);
  assert.equal(call(guest(2), 'guessPredict', { round, option: 'a' }).ok, false); // сначала свой ответ
  assert.equal(call(guest(2), 'guessAnswer', { round, option: 'z' }).ok, false);
  for (const a of ['guessOpen', 'guessClose', 'guessCancel', 'guessPublish', 'guessFinish']) assert.equal(call(guest(0), a, { round, question: 'majority_02' }).ok, false, a);
  assert.equal(call(host2, 'roundStart', { content: 'Q01' }).ok, false);
  assert.equal(call(host2, 'guessOpen', { question: 'majority_02' }).ok, false);
  // до закрытия ведущий знает только сколько ответов пришло
  const h = call(host, 'state').state.guess.host;
  assert.deepEqual([h.answers, h.pairs, h.result], [2, 1, null]);
  call(host, 'guessClose', { round });
  assert.equal(call(guest(1), 'guessPredict', { round, option: 'a' }).ok, false);
  const g = call(guest(0), 'state').state.guess; // до публикации результата гость не видит
  assert.deepEqual([g.last, g.points, g.host], [null, 0, undefined]);
  assert.ok(!JSON.stringify(g).includes('percent'));
  call(host, 'guessPublish', { round });
  assert.ok(!JSON.stringify(call(guest(0), 'state')).includes('Гость 1'));
  call(host, 'guessOpen', { question: 'majority_02' });
  assert.equal(call(guest(1), 'guessAnswer', { round, option: 'a' }).ok, false);
});

test('большинство: без голосов раунд отменяется, новая игра начинает счёт заново', () => {
  const { call } = majority([]);
  assert.equal(call(guest(0), 'state').state.guess.last.cancelled, true);
  assert.equal(call(host, 'guessFinish').ok, false);
  const play = () => {
    const round = call(host, 'guessOpen', { question: 'majority_03' }).state.guess.round.id;
    call(guest(0), 'guessAnswer', { round, option: 'a' }); call(guest(0), 'guessPredict', { round, option: 'a' });
    call(host, 'guessClose', { round }); call(host, 'guessPublish', { round });
  };
  play(); play();
  call(host, 'guessOpen', { question: 'majority_04' }); // отменённый раунд не прячет итог игры
  call(host, 'guessCancel', { round: call(host, 'state').state.guess.round.id });
  assert.equal(call(guest(0), 'state').state.guess.points, 2);
  call(host, 'guessFinish');
  const end = call(guest(0), 'state').state.guess;
  assert.deepEqual([end.finished, end.last.cancelled, end.place], [true, undefined, 1]);
  play();
  assert.equal(call(guest(0), 'state').state.guess.points, 1);
});

test('большинство: состояние, сохранённое до этой игры, открывается, а раунд переживает перезапуск', () => {
  const { engine } = party();
  const old = JSON.parse(JSON.stringify(engine.dump()));
  delete old.majority; delete old.features.majority;
  old.rounds.push({ id: 'r1', type: 'poll', content_id: 'P01', status: 'closed', order: ['A'], votes: {}, opened_at: 1, closed_at: 2 }); // голосования больше нет
  const next = createEngine(CONTENT, old);
  const { round } = next.call(host, 'guessOpen', { question: 'majority_01' }).out.state.guess;
  next.call(guest(1), 'guessAnswer', { round: round.id, option: 'b' });
  const again = createEngine(CONTENT, JSON.parse(JSON.stringify(next.dump())));
  assert.equal(again.call(guest(1), 'guessPredict', { round: round.id, option: 'b' }).out.state.guess.round.guess, 'b');
  assert.equal(CONTENT.majority.questions.length, 25);
});

test('правка карточек: только ведущий, видна гостям, переживает перезапуск и удаление данных', () => {
  const { engine, call } = party();
  const save = (u, kind, id, values) => call(u, 'cardSave', { kind, id, values });
  assert.equal(save(guest(1), 'quiz', 'Q01', { question: 'Взлом' }).ok, false);
  assert.equal(save(host, 'quiz', 'Q01', { question: '  ' }).ok, false);
  assert.equal(save(host, 'quiz', 'Q01', { 'option:A': CONTENT.quiz[0].options[1].text }).ok, false); // два одинаковых варианта
  assert.equal(save(host, 'quiz', 'Q01', { question: 'я'.repeat(141) }).ok, false);
  assert.equal(save(host, 'constructor', 'Q01', {}).ok, false);
  const poll = call(host, 'roundStart', { content: 'Q01' }).state.round;
  const out = save(host, 'quiz', 'Q01', { question: 'Новый вопрос?', 'option:A': 'Спать', id: 'x' });
  assert.equal(out.content.host.quiz[0].question, 'Новый вопрос?');
  assert.deepEqual(engine.dump().edits.quiz.Q01, { question: 'Новый вопрос?', 'option:A': 'Спать' });
  assert.equal(call(guest(1), 'state').state.round.question, poll.question); // идущий раунд не меняется под руками
  call(host, 'roundClose', { round: poll.id });
  assert.equal(call(guest(1), 'state').state.last.question, poll.question);
  assert.equal(call(host, 'roundStart', { content: 'Q01' }).state.round.options.find(o => o.id === 'A').text, 'Спать');
  save(host, 'wish', 'W01', { text: 'Новое пожелание' });
  const g = call(guest(1), 'state', { first: true }).content;
  assert.ok(g.presets.includes('Новое пожелание') && g.host === undefined);
  call(host, 'status', { status: 'closed' });
  call(host, 'reset');
  const again = createEngine(CONTENT, JSON.parse(JSON.stringify(engine.dump())));
  const poll1 = () => again.call(host, 'state', { first: true }).out.content.host.quiz[0].question;
  assert.equal(poll1(), 'Новый вопрос?');
  again.call(host, 'cardReset', { kind: 'quiz', id: 'Q01' });
  assert.equal(poll1(), 'Что традиционно съедают испанцы под бой часов в новогоднюю ночь?');
  assert.equal(CONTENT.quiz[0].question, 'Что традиционно съедают испанцы под бой часов в новогоднюю ночь?');
});

test('правка карточек: каждая сохраняется без изменений и ничего не пишет', () => {
  const { engine, call } = party();
  const { cards } = call(host, 'state', { first: true }).content.host;
  assert.equal(cards.length, 11);
  for (const s of cards) for (const c of s.cards) assert.equal(call(host, 'cardSave', { kind: s.kind, id: c.id, values: Object.fromEntries(c.fields) }).ok, true, s.kind + ' ' + c.id);
  assert.ok(Object.values(engine.dump().edits).every(x => !Object.keys(x).length));
});

test('саундтрек: до трёх вариантов, голос можно менять, работает до открытия мероприятия', () => {
  const engine = createEngine(CONTENT), call = (u, a, p) => engine.call(u, a, p).out;
  const vote = (i, ...picks) => call(guest(i), 'trackVote', { picks }).ok;
  assert.equal(vote(1, 'disco'), false); // ещё не открыто
  assert.equal(call(guest(1), 'trackStatus', { status: 'open' }).ok, false);
  call(host, 'trackStatus', { status: 'open' });
  assert.deepEqual([vote(1), vote(1, 'nope'), vote(1, 'disco', 'party', 'modern', 'soviet')], [false, false, false]);
  assert.deepEqual([vote(1, 'disco', 'party'), vote(1, 'soviet', 'russian', 'party'), vote(1, 'disco', 'disco'), vote(2, 'disco', 'eurodance'), vote(3, 'modern')], [true, true, true, true, true]);
  const t = call(host, 'state').state.track;
  assert.equal(t.voters, 3);
  assert.deepEqual(t.rows.slice(0, 3).map(r => [r.id, r.count, r.percent]), [['disco', 2, 67], ['eurodance', 1, 33], ['modern', 1, 33]]);
  assert.deepEqual(Object.keys(call(guest(1), 'state').state.track).sort(), ['likes', 'status', 'vote']); // гость видит только свой голос
  assert.equal(call(guest(1), 'trackReport').report, undefined);
  call(host, 'reset'); // удаление данных репетиции голоса не трогает
  assert.equal(call(host, 'state').state.track.voters, 3);
  call(host, 'trackStatus', { status: 'closed' });
  assert.equal(vote(4, 'disco'), false);
  assert.equal(createEngine(CONTENT, JSON.parse(JSON.stringify(engine.dump()))).call(host, 'state').out.state.track.voters, 3);
  call(host, 'trackClear');
  assert.equal(call(host, 'state').state.track.voters, 0);
});

test('саундтрек: ссылки только на Spotify и YouTube, отчёт и CSV', () => {
  const engine = createEngine(CONTENT), call = (u, a, p) => engine.call(u, a, p).out;
  call(host, 'trackStatus', { status: 'open' });
  const g = { id: 'g1', name: '=Нина' }, wish = p => { const o = call(g, 'trackWish', p); return o.ok && [o.state.track.vote.song, o.state.track.vote.link]; };
  assert.equal(wish({ song: 'ABBA' }), false); // сначала голос
  call(g, 'trackVote', { picks: ['disco'] });
  for (const bad of ['https://evil.com/youtube.com/x', 'javascript:alert(1)', 'https://notyoutube.com/x', 'https://youtube.com.evil.com/x', 'просто текст']) assert.equal(wish({ song: 'ABBA', link: bad }), false, bad);
  // исполнитель и название обязательны, ссылка нет
  for (const p of [{}, { song: '  ' }, { link: 'https://youtu.be/abc' }, { song: 'https://youtu.be/abc' }]) assert.equal(wish(p), false);
  assert.deepEqual(wish({ song: 'ABBA' }), ['ABBA', '']);
  assert.deepEqual(wish({ song: 'ABBA', link: 'youtu.be/abc' }), ['ABBA', 'https://youtu.be/abc']);
  assert.deepEqual(wish({ song: 'Послушай https://open.spotify.com/track/1?si=2' }), ['Послушай', 'https://open.spotify.com/track/1?si=2']);
  assert.deepEqual(wish({ song: 'ABBA; "Dancing Queen"', link: 'https://music.youtube.com/watch?v=1&list=2' }), ['ABBA; "Dancing Queen"', 'https://music.youtube.com/watch?v=1&list=2']);
  const { text, csv } = call(host, 'trackReport').report;
  assert.match(text, /Проголосовали: 1\n\n1\. Disco & Funk \(70–80-е\): 1, 100%/);
  assert.match(text, /=Нина: ABBA; "Dancing Queen"\nhttps:\/\/music/);
  assert.ok(csv.includes('"\'=Нина";"Disco & Funk";"";"";"ABBA; ""Dancing Queen""";"https://music.youtube.com/watch?v=1&list=2";""'));
});

test('саундтрек: ведущий меняет песни в плеере', () => {
  const engine = createEngine(CONTENT), call = (u, a, p) => engine.call(u, a, p).out;
  const songs = (e = engine) => e.call(guest(1), 'state', { first: true }).out.content.track.options[0].songs;
  const save = (...list) => call(host, 'songsSave', { id: 'disco', songs: list.map(([name, link]) => ({ name, link })) }).ok;
  const was = songs(), id = 'xFrGuyw1V8s';
  assert.equal(call(guest(1), 'songsSave', { id: 'disco', songs: [{ name: 'X', link: 'https://youtu.be/' + id }] }).ok, false);
  assert.deepEqual([save(), save(['', '']), save(['ABBA', 'https://open.spotify.com/track/1']), save(['', 'https://youtu.be/' + id]), save(['ABBA', 'https://youtu.be/short']), save(...Array(121).fill(['A', 'https://youtu.be/' + id]))], [false, false, false, false, false, false]);
  assert.deepEqual(songs(), was);
  for (const link of ['https://youtu.be/' + id + '?si=1', 'https://www.youtube.com/watch?v=' + id + '&list=1', 'https://m.youtube.com/watch?app=desktop&v=' + id, 'https://music.youtube.com/watch?v=' + id, 'https://youtube.com/shorts/' + id]) {
    assert.equal(save(['ABBA, Dancing Queen', link], ['', '']), true, link);
    assert.deepEqual(songs(), [[id, 'ABBA, Dancing Queen']]);
  }
  call(host, 'reset'); // песни остаются и после удаления данных, и после перезапуска
  assert.deepEqual(songs(createEngine(CONTENT, JSON.parse(JSON.stringify(engine.dump())))), [[id, 'ABBA, Dancing Queen']]);
  assert.equal(call(host, 'songsReset', { id: 'disco' }).ok, true);
  assert.deepEqual(songs(), was);
});

test('саундтрек: новые списки песен целы и заменяют прежние правки один раз', () => {
  const by = Object.fromEntries(CONTENT.track.options.map(o => [o.id, o.songs]));
  assert.deepEqual(['disco', 'eighties', 'eurodance', 'party'].map(k => by[k].length), [75, 100, 61, 100]);
  Object.values(by).forEach(l => { assert.equal(new Set(l.map(x => x[0])).size, l.length); l.forEach(([id, name]) => { assert.match(id, /^[\w-]{11}$/); assert.ok(name.length <= 100 && name.includes(', '), name); }); });
  const old = JSON.parse(JSON.stringify(createEngine(CONTENT).dump())), own = [['xFrGuyw1V8s', 'Своя, песня']];
  delete old.edits.lists; old.edits.songs = { disco: own, soviet: own };
  const songs = e => e.call(guest(1), 'state', { first: true }).out.content.track.options;
  const e = createEngine(CONTENT, old);
  assert.deepEqual([songs(e)[0].songs.length, songs(e).find(o => o.id === 'soviet').songs], [75, own]);
  e.call(host, 'songsSave', { id: 'disco', songs: [{ name: own[0][1], link: 'https://youtu.be/' + own[0][0] }] });
  assert.deepEqual(songs(createEngine(CONTENT, JSON.parse(JSON.stringify(e.dump()))))[0].songs, own);
});

test('саундтрек: лайки песен в плеере', () => {
  const engine = createEngine(CONTENT), call = (u, a, p) => engine.call(u, a, p).out;
  const [abba, gees] = [CONTENT.track.options[0].songs.find(x => x[1] === 'ABBA, Dancing Queen')[0], CONTENT.track.options[0].songs.find(x => x[1] === "Bee Gees, Stayin' Alive")[0]];
  const like = (i, song, on = true) => call(guest(i), 'trackLike', { song, on });
  assert.equal(like(1, abba).ok, false); // голосование ещё не открыто
  call(host, 'trackStatus', { status: 'open' });
  assert.equal(like(1, 'nope').ok, false);
  like(1, abba); like(1, abba); like(2, abba); like(2, gees);
  assert.deepEqual(like(3, gees).state.track.likes, [gees]);
  assert.deepEqual(like(3, gees, false).state.track.likes, []);
  const t = call(host, 'state').state.track;
  assert.deepEqual(t.liked.map(x => [x.id, x.count]), [[abba, 2], [gees, 1]]);
  assert.equal(t.voters, 0); // лайк это не голос
  // песню заменили: лайки за прежнюю остаются в отчёте
  call(host, 'songsSave', { id: 'disco', songs: [{ name: 'Новая', link: 'https://youtu.be/xFrGuyw1V8s' }] });
  const { text, csv } = call(host, 'trackReport').report;
  assert.match(text, /Лайки в плеере:\nABBA, Dancing Queen: 2\nBee Gees/);
  assert.match(csv, /ABBA, Dancing Queen; Bee Gees/);
  const old = JSON.parse(JSON.stringify(engine.dump())); delete old.track.likes; // состояние, сохранённое до лайков
  assert.equal(createEngine(CONTENT, old).call(guest(1), 'trackLike', { song: 'xFrGuyw1V8s', on: true }).out.ok, true);
});

test('скрипт страницы разбирается без ошибок', () => {
  const { PAGE } = require('./artumi-games.js');
  const scripts = [...PAGE.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length);
  scripts.forEach(m => new (require('node:vm').Script)(m[1]));
});
