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
  assert.equal(cards.length, 25);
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

// Агентство: join(номер гостя, отдел) подписывает контракт, desk() возвращает то, что видит ведущий.
function agency(saved) {
  const e = evening(saved), of = u => e.call(u, 'state').state.agency;
  const join = (i, dept, code) => e.call(typeof i === 'number' ? guest(i) : i, 'agencyJoin', { code: code || 'Агент ' + i, dept });
  const desk = () => of(host).host, idOf = i => of(guest(i)).me.id;
  const pay = (to, xp) => e.call(host, 'bonusAdd', { to, xp, after: desk().lastBonus });
  return Object.assign(e, { of, join, desk, idOf, pay });
}
const [D1, D2, D3, D4] = CONTENT.agency.depts.map(d => d.id);

test('агентство: контракт один на гостя, имена не повторяются, отделы ровные, двое вместе проходят', () => {
  const { call, join, of } = agency();
  assert.equal(of(guest(1)).me, null);
  assert.equal(join(1, 'нет такого').ok, false);
  assert.equal(join(1, D1, '   ').ok, false);
  assert.equal(join(1, D1, 'я'.repeat(31)).ok, false);
  assert.equal(join(1, D1, ' Сонный  Олень ').state.agency.me.code, 'Сонный Олень');
  assert.equal(join(1, D2, 'Другой').state.agency.me.code, 'Сонный Олень', 'второе нажатие ничего не меняет');
  assert.equal(join(2, D1, 'сонный олень').state.agency.me.code, 'сонный олень 2');
  assert.equal(join(3, D1).ok, false, 'третьему нужен другой отдел');
  assert.equal(of(guest(3)).depts.find(d => d.id === D1).open, false);
  [D2, D3, D4].forEach((d, i) => assert.equal(join(3 + i, d).ok, true));
  assert.equal(join(6, D1).ok, true, 'отделы выровнялись, место снова есть');
  assert.equal(join(host, D1).ok, true);
  assert.equal(of(guest(1)).depts.find(d => d.id === D1).size, 3, 'ведущий места не занимает');
  assert.equal(call(guest(1), 'feature', { name: 'agency', on: false }).ok, false);
  call(host, 'feature', { name: 'agency', on: false });
  assert.equal(join(7, D2).ok, false);
});

test('агентство: XP за каждое дело один раз, сделанное до контракта засчитывается', () => {
  const { call, join, of, complete } = agency(), X = CONTENT.agency.xp, g = guest(1);
  complete(g, 2);
  const quiz = id => { const r = call(host, 'roundStart', { content: id }).state.round; call(g, 'vote', { round: r.id, option: CONTENT.quiz.find(q => q.id === id).correct_id }); assert.equal(of(host).host.agents.length, 0); call(host, 'roundClose', { round: r.id }); };
  quiz('Q01'); quiz('Q01');
  const guess = () => { const r = call(host, 'guessOpen', { question: 'majority_01' }).state.guess.round; call(g, 'guessAnswer', { round: r.id, option: 'a' }); call(g, 'guessPredict', { round: r.id, option: 'a' }); call(host, 'guessClose', { round: r.id }); call(host, 'guessPublish', { round: r.id }); };
  guess(); guess();
  call(g, 'bingoGet');
  for (const on of [true, false, true]) [0, 1, 2, 3, 4, 5].forEach(cell => call(g, 'bingoMark', { cell, on }));
  let xp = X.join + 2 * X.mission + X.quiz + X.guess + X.bingo;
  assert.equal(join(1, D1).state.agency.me.xp, xp);
  assert.equal(of(g).depts.find(d => d.id === D1).xp, xp);

  assert.equal(call(g, 'agencyCode', { text: 'абракадабра' }).ok, false);
  assert.equal(call(g, 'agencyCode', { text: '!!!' }).ok, false);
  assert.equal(call(g, 'agencyCode', { text: ' салазки. ' }).state.agency.me.xp, xp += X.code);
  assert.equal(call(g, 'agencyCode', { text: 'САЛАЗКИ' }).ok, false);
  assert.equal(of(g).me.xp, xp);
  assert.equal(call(guest(2), 'agencyCode', { text: 'САЛАЗКИ' }).ok, false, 'без контракта шифры не принимаем');
  // исправленное ведущим слово работает сразу
  call(host, 'cardSave', { kind: 'code', id: 'K2', values: { text: 'Ёлочка' } });
  assert.equal(call(g, 'agencyCode', { text: 'елочка' }).ok, true);
  assert.equal(call(g, 'agencyCode', { text: 'варежка' }).ok, false);
});

test('агентство: миссии агентов только агентам, по второму кругу XP нет', () => {
  const { call, join, of, complete, engine } = agency(), bank = CONTENT.missions.length + CONTENT.agency.missions.length;
  join(1, D1);
  complete(guest(1), bank);
  complete(guest(2), CONTENT.missions.length);
  assert.equal(new Set(engine.dump().missions.g1.paid).size, bank);
  assert.equal(engine.dump().missions.g2.paid.some(id => id.startsWith('A')), false);
  const { xp } = of(guest(1)).me;
  complete(guest(1), 3);
  assert.equal(of(guest(1)).me.xp, xp);
  assert.equal(call(guest(1), 'state').state.missionsDone, bank + 3, 'прежний счёт миссий не меняется');
});

test('агентство: бонусы ведущих не удваиваются и отменяются', () => {
  const { call, join, of, desk, idOf, pay } = agency();
  join(1, D1); join(2, D2); join(host, D3);
  const p = { to: D1, xp: 20, after: desk().lastBonus };
  assert.equal(call(guest(1), 'bonusAdd', p).ok, false);
  assert.equal(call(host, 'bonusAdd', p).ok, true);
  assert.equal(call(host, 'bonusAdd', p).ok, false, 'повтор того же нажатия');
  assert.equal(call(host2, 'bonusAdd', p).ok, false, 'второй ведущий нажал следом');
  assert.equal(pay(idOf(1), 10).ok, true);
  assert.equal(pay(D1, 7).ok, false);
  assert.equal(pay(of(host).me.id, 10).ok, false, 'ведущие вне конкурса');
  assert.equal(of(guest(1)).me.xp, 15);
  assert.equal(of(guest(1)).depts.find(d => d.id === D1).xp, 35);
  assert.equal(of(guest(1)).depts.find(d => d.id === D3).xp, 0);
  call(host, 'bonusOff', { id: desk().bonuses.find(b => b.xp === 20).id });
  assert.equal(of(guest(1)).depts.find(d => d.id === D1).xp, 15);
  call(host, 'agentMove', { id: idOf(1), dept: D2 });
  assert.equal(of(guest(1)).depts.find(d => d.id === D2).xp, 20);
  const was = of(guest(1)).me.code;
  call(host, 'agentRename', { id: idOf(1) });
  assert.notEqual(of(guest(1)).me.code, was);
});

test('Санта пишет: всем или отделу, без повторов, в чат только тем, кто не отказался', () => {
  const { engine, call, join, of, wait } = agency();
  join(1, D1); join(2, D2); join(3, D1);
  call(guest(3), 'agencyMute', { on: true });
  assert.equal(call(guest(1), 'santaSend', { text: 'Хо' }).ok, false);
  assert.equal(call(host, 'santaSend', { text: '  ' }).ok, false);
  assert.equal(call(host, 'santaSend', { text: 'я'.repeat(801) }).ok, false);
  assert.deepEqual(call(host, 'santaSend', { text: 'Хо-хо', to: 'all', push: true }).push, { text: 'Хо-хо', to: ['g1', 'g2'] });
  assert.equal(call(host2, 'santaSend', { text: 'Хо-хо', to: 'all', push: true }).push, undefined);
  assert.equal(call(host, 'state').push, undefined);
  assert.equal(call(host, 'santaSend', { text: 'Разведка, ко мне', to: D1 }).push, undefined);
  assert.deepEqual(of(guest(3)).orders.map(o => o.text), ['Разведка, ко мне', 'Хо-хо']);
  assert.deepEqual(of(guest(2)).orders.map(o => o.text), ['Хо-хо']);
  assert.deepEqual(of(guest(9)).orders, [], 'кто не в агентстве, писем не получает');
  wait(2);
  assert.equal(call(host, 'santaSend', { text: 'Хо-хо', to: 'all' }).ok, true);
  assert.equal(engine.dump().agency.orders.length, 3);
});

test('комикс: событие приносит свой рисунок, свой текст идёт с Сантой, каждый рисунок нарисован', () => {
  const { call, join, of } = agency(), { PAGE } = require('./artumi-games.js');
  join(1, D1);
  call(host, 'santaSend', { text: 'Олени против', to: 'all', order: 'O02' });
  call(host, 'santaSend', { text: 'Привет из мастерской', to: 'all', order: 'нет такого' });
  assert.deepEqual(of(guest(1)).orders.map(o => [o.scene, o.name]), [['santa', ''], ['strike', CONTENT.agency.orders.find(o => o.id === 'O02').name]]);
  const art = PAGE.slice(PAGE.indexOf('const comic = {'));
  CONTENT.agency.comic.concat(CONTENT.agency.orders).forEach(x => assert.ok(art.includes('\n    ' + x.scene + ': () =>'), x.scene));
  assert.equal(call(guest(2), 'state', { first: true }).content.agency.comic.length, 8);
});

test('приз симпатий и итоги: один голос, не за себя, расклад только после закрытия, таблица заморожена', () => {
  const { call, join, of, desk, idOf, pay, complete } = agency();
  assert.equal(call(host, 'finalShow').ok, false);
  join(1, D1); join(2, D2); join(3, D3); join(host, D4);
  const [a, b, c] = [1, 2, 3].map(idOf), vote = (u, id) => call(u, 'favVote', { id });
  call(host, 'nominee', { id: a, on: true });
  assert.equal(call(host, 'favStatus', { status: 'open' }).ok, false, 'один номинант');
  assert.equal(call(host, 'nominee', { id: of(host).me.id, on: true }).ok, false);
  call(host, 'nominee', { id: b, on: true });
  assert.equal(vote(guest(3), a).ok, false, 'ещё не открыто');
  call(host, 'favStatus', { status: 'open' });
  assert.equal(vote(guest(1), a).ok, false, 'за себя');
  assert.equal(vote(guest(3), c).ok, false, 'не номинант');
  assert.equal(vote(host, a).ok, false);
  vote(guest(3), b); vote(guest(3), a); vote(guest(9), a); vote(guest(1), b);
  assert.deepEqual(desk().fav.rows.map(r => r.votes), [null, null], 'до закрытия расклада нет');
  assert.equal(JSON.stringify(of(guest(3))).includes('"g1"'), false, 'Telegram ID другим не видны');

  complete(guest(2), 1); pay(D3, 50);
  call(host, 'finalShow');
  const f = of(guest(3)).final;
  assert.deepEqual([f.depts, f.fav, f.top[0].code, f.top.length], [[D3], ['Агент 1'], 'Агент 2', 3]);
  assert.equal(call(host, 'favStatus', { status: 'open' }).ok, false);
  assert.equal(pay(D1, 50).ok, false);
  complete(guest(1), 3);
  assert.equal(of(guest(1)).me.xp, 5, 'после объявления счёт не меняется');
  join(4, D4);
  assert.equal(of(guest(4)).me.xp, 5, 'войти можно и после итогов');
  const nom = Object.fromEntries(desk().nominations.map(n => [n.name, n.who]));
  assert.deepEqual(nom['Агент года'], ['Агент 2 (Гость 2)']);
  assert.deepEqual(nom['Приз зрительских симпатий'], ['Агент 1 (Гость 1)']);
  call(host, 'finalHide');
  assert.equal(of(guest(1)).final, null);
  assert.equal(of(guest(1)).me.xp, 35);
});

test('агентство: сохранённое до него состояние открывается, перезапуск и удаление данных', () => {
  const old = agency(), saved = JSON.parse(JSON.stringify(old.engine.dump()));
  delete saved.agency; delete saved.features.agency;
  saved.missions.g1 = { current: null, seen: ['M01'], done: 2 };
  const a = agency(saved);
  assert.equal(a.join(1, D1).state.agency.me.xp, 25);
  a.call(guest(1), 'agencyPower', { id: 'calm' });
  a.call(host, 'cardSave', { kind: 'order', id: 'O01', values: { text: 'Приём, приём' } });
  const b = agency(JSON.parse(JSON.stringify(a.engine.dump())));
  assert.equal(b.of(guest(1)).me.power, 'calm');
  b.call(host, 'status', { status: 'closed' });
  assert.equal(b.call(host, 'reset').state.agency.agents, 0);
  assert.equal(b.call(host, 'state', { first: true }).content.host.orders.find(o => o.id === 'O01').text, 'Приём, приём', 'правки текстов остаются');
  assert.equal(JSON.stringify(b.call(guest(1), 'state', { first: true }).content).includes('САЛАЗКИ'), false, 'шифры гостям не отдаём');
});

test('скрипт страницы разбирается без ошибок', () => {
  const { PAGE } = require('./artumi-games.js');
  const scripts = [...PAGE.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.length);
  scripts.forEach(m => new (require('node:vm').Script)(m[1]));
});

// Общие миссии «Санта на связи».
test('общая миссия: один запуск, один итог, подсказок гости не видят', () => {
  const { call, join, of, complete, engine } = agency(), live = u => of(u).live, host = { id: '1', name: 'Саша', host: true }, second = { id: '2', name: 'Коля', host: true };
  join(guest(1), 'citrus'); join(guest(2), 'citrus');
  call(guest(2), 'agencyMute', { on: true });
  const first = engine.call(host, 'liveCaseStart', { caseId: 'L03', push: true }).out;
  assert.deepEqual(first.push.to, [guest(1).id], 'письмо только агентам, которые его ждут');
  const again = engine.call(second, 'liveCaseStart', { caseId: 'L03', push: true }).out;
  assert.ok(again.ok && !again.push, 'второй ведущий не запускает её снова');
  assert.equal(engine.call(second, 'liveCaseStart', { caseId: 'L02' }).out.ok, false, 'поверх идущей нельзя');
  // Видят и агент, и гость без контракта, но не фразу для ведущих.
  const all = JSON.stringify(engine.call(guest(9), 'state', { first: true }).out);
  assert.equal(live(guest(9)).active.title, 'Перехваченная депеша');
  assert.ok(!/хачапури|"cue"|criterion/.test(all));
  assert.ok(/хачапури/.test(JSON.stringify(engine.call(host, 'state', { first: true }).out)));
  assert.equal(engine.call(guest(1), 'liveCaseResolve', { runId: live(host).active.runId, outcome: 'success' }).out.ok, false, 'гость не закрывает');
  const { runId } = live(host).active, xp = of(guest(1)).me.xp;
  call(host, 'liveCaseResolve', { runId, outcome: 'success' });
  call(second, 'liveCaseResolve', { runId, outcome: 'skipped' });
  assert.equal(live(guest(9)).active, null);
  assert.deepEqual(live(guest(9)).log.map(x => x.text), [CONTENT.agency.liveCases.find(c => c.id === 'L03').success]);
  assert.deepEqual(live(guest(9)).found, ['connection']);
  assert.equal(of(guest(1)).me.xp, xp, 'личного XP нет');
  assert.equal(engine.call(host, 'liveCaseStart', { caseId: 'L03' }).out.ok, false, 'второй раз за вечер не проводим');
  // Пропуск не даёт открытия и не виден гостям, вернуться к миссии можно.
  call(host, 'liveCaseStart', { caseId: 'L01' });
  call(host, 'liveCaseResolve', { runId: live(host).active.runId, outcome: 'skipped' });
  assert.equal(live(guest(9)).log.length, 1);
  assert.deepEqual(live(guest(9)).found, ['connection']);
  call(host, 'liveCaseStart', { caseId: 'L01' });
  call(host, 'liveCaseResolve', { runId: live(host).active.runId, outcome: 'alternative', text: ' Своими словами ' });
  assert.equal(live(guest(9)).log[1].text, 'Своими словами');
  // Правка текста не меняет то, что гости уже читают.
  call(host, 'liveCaseStart', { caseId: 'R04' });
  call(host, 'cardSave', { kind: 'live', id: 'R04', values: { text: 'Новый текст' } });
  assert.notEqual(live(guest(9)).active.text, 'Новый текст');
  call(host, 'liveCaseResolve', { runId: live(host).active.runId, outcome: 'success' });
  assert.deepEqual(live(guest(9)).found, ['connection', 'contact', 'understanding']);
});
test('общие миссии: старое состояние открывается, выключатель и закрытое мероприятие не дают запустить', () => {
  const { PAGE } = require('./artumi-games.js');
  const { engine, call } = agency(), host = { id: '1', name: 'Саша', host: true }, old = JSON.parse(JSON.stringify(engine.dump()));
  delete old.agency.live;
  const next = createEngine(CONTENT, old, {});
  assert.deepEqual(next.call(host, 'state').out.state.agency.live, { active: null, log: [], found: [] });
  call(host, 'feature', { name: 'agency', on: false });
  assert.equal(engine.call(host, 'liveCaseStart', { caseId: 'L01' }).out.ok, false);
  next.call(host, 'status', { status: 'closed' });
  assert.equal(next.call(host, 'liveCaseStart', { caseId: 'L01' }).out.ok, false);
  const art = PAGE.slice(PAGE.indexOf('const comic = {'));
  CONTENT.agency.liveCases.forEach(c => assert.ok(art.includes('\n    ' + c.scene + ': () =>'), c.scene));
});

test('каталог общих миссий полный, номера не повторяются, тексты помещаются в правку', () => {
  const l = CONTENT.agency.liveCases, ids = l.concat(CONTENT.agency.missions).map(x => x.id);
  assert.deepEqual(l.map(x => x.id).join(' '), 'S01 L01 L02 L03 L04 L05 L06 L07 L08 R01 R02 R03 R04 R05 R06 R07 R08 R09 D01 D02 D03 D04 D05');
  assert.equal(new Set(ids).size, ids.length);
  l.forEach(c => { ['title', 'text', 'task', 'purpose', 'success', 'alternative', 'duration', 'cue', 'criterion', 'other'].forEach(k => assert.ok(c[k], c.id + ' ' + k)); assert.ok(c.text.length <= 400 && c.task.length <= 200 && c.success.length <= 250 && c.alternative.length <= 250, c.id); });
  const { call, of } = agency(), host = { id: '1', name: 'Саша', host: true };
  call(host, 'liveCaseStart', { caseId: 'D02' });
  call(host, 'liveCaseResolve', { runId: of(host).live.active.runId, outcome: 'success' });
  assert.deepEqual(of(guest(9)).live.found, [], 'танец не даёт открытия');
});

test('саундтрек: список для диджея', () => {
  const engine = createEngine(CONTENT), call = (u, a, p) => engine.call(u, a, p).out;
  const wind = CONTENT.track.options.flatMap(o => o.songs).find(x => x[1] === 'Earth, Wind & Fire, September')[0];
  call(host, 'trackStatus', { status: 'open' });
  call({ id: 'g1', name: 'Нина' }, 'trackLike', { song: wind, on: true });
  const { songs } = call(host, 'trackReport').report, rows = songs.split('\r\n');
  assert.ok(rows[1].startsWith('"1";"' + wind + '";"Earth, Wind & Fire";"September";') && rows[1].endsWith(';"1";"https://youtu.be/' + wind + '"'), rows[1]);
  assert.equal(rows.length - 1, new Set(CONTENT.track.options.flatMap(o => o.songs).map(x => x[0])).size);
  assert.ok(!songs.includes('Нина'), 'имён гостей нет');
});

test('корпорация: шкала считается из сделанного, повторы ничего не снимают, финал её замораживает', () => {
  const a = agency(), host = { id: '1', name: 'Саша', host: true }, hp = () => a.of(host).corp.hp;
  const run = (caseId, outcome = 'success', extra = {}) => { assert.equal(a.call(host, 'liveCaseStart', { caseId }).ok, true, caseId); return a.call(host, 'liveCaseResolve', Object.assign({ runId: a.of(host).live.active.runId, outcome }, extra)); };
  // Готовые миссии подставляем прямо в сохранённое: считается число разных заданий у каждого гостя.
  const did = (uid, n, x) => { const m = a.engine.dump().missions; m[uid] = Object.assign({ current: null, seen: [], done: n + 3, repeats: 3, paid: Array.from({ length: n }, (_, i) => 'M' + i) }, x); };
  assert.equal(hp(), 100); assert.equal(a.of(guest(9)).corp, null, 'до второго письма гости шкалу не видят');
  run('S01'); assert.equal(hp(), 85);
  run('L01'); assert.equal(hp(), 85, 'второй «Контакт» уже ничего не снимает');
  did('g1', 1); assert.equal(hp(), 83, 'повторы миссии не считаются');
  run('L02'); assert.equal(hp(), 68);
  did('1', 1, { host: true }); assert.equal(hp(), 66, 'миссии ведущих тоже считаются: шкала общая');
  did('1', 0, { host: true });
  run('L03', 'skipped'); assert.equal(hp(), 68);
  run('R06'); assert.equal(hp(), 68, 'без подтверждения открытия нет');
  a.call(host, 'santaSend', { text: 'Отчёт', order: 'A02' });
  assert.deepEqual(a.of(guest(9)).corp, { hp: 68, shown: true, over: false });
  assert.deepEqual(a.of(guest(9)).orders.map(o => o.text), ['Отчёт'], 'письмо истории видно и без контракта');
  assert.equal(a.call(host, 'santaSend', { text: 'Ещё', order: 'A02' }).ok, false, 'письмо выходит один раз');
  run('R02', 'success', { find: true }); assert.equal(hp(), 53, 'ведущий подтвердил, что залы связались');
  did('g1', 9); assert.equal(hp(), 37);
  assert.equal(a.call(host, 'santaSend', { text: 'Хватит', order: 'V05b' }).ok, false, 'финала ещё не было');
  run('L06'); assert.equal(hp(), 27);
  did('g1', 40); assert.equal(hp(), 27, 'после финала шкала стоит');
  assert.equal(a.call(host, 'santaSend', { text: 'Каникулы', order: 'V05a' }).ok, false);
  assert.equal(a.call(host, 'santaSend', { text: 'Хватит', order: 'V05b' }).ok, true);
  const b = agency(JSON.parse(JSON.stringify(a.engine.dump())));
  assert.equal(b.of(host).corp.hp, 27, 'перезапуск ничего не меняет');
});

test('корпорация: четыре открытия, пятнадцать миссий и финал дают ноль', () => {
  const a = agency(), host = { id: '1', name: 'Саша', host: true };
  a.engine.dump().missions.g1 = { current: null, seen: [], done: 20, paid: Array.from({ length: 20 }, (_, i) => 'M' + i) };
  ['L01', 'L02', 'L03', 'L05', 'L06'].forEach(caseId => { a.call(host, 'liveCaseStart', { caseId }); a.call(host, 'liveCaseResolve', { runId: a.of(host).live.active.runId, outcome: 'success' }); });
  assert.equal(a.of(host).corp.hp, 0);
  assert.equal(a.call(host, 'santaSend', { text: 'Каникулы', order: 'V05a' }).ok, true);
});

test('суперсила: своя, готовая и смена', () => {
  const a = agency(), me = () => a.of(guest(1)).me;
  a.join(1, D1);
  assert.equal(a.call(guest(1), 'agencyPower', { id: 'custom', text: '  ' }).ok, false);
  assert.equal(a.call(guest(1), 'agencyPower', { id: 'custom', text: 'Варю лучший кофе' }).ok, true);
  assert.deepEqual([me().power, me().powerText], ['custom', 'Варю лучший кофе']);
  a.call(guest(1), 'agencyPower', { id: 'dance' });
  assert.deepEqual([me().power, me().powerText], ['dance', '']);
  assert.equal(a.call(guest(1), 'agencyPower', { id: 'constructor' }).ok, false);
});
