// Собирает public/demo/artumi.html из artumi-games.js: те же экраны и правила, но без сервера.
// Гости вымышленные, всё живёт в браузере зрителя. Запуск: node deploy/artumi/make-demo.js
'use strict';
const fs = require('fs');
const path = require('path');
const { createEngine, CONTENT, PAGE } = require('./artumi-games.js');

// Выполняется в браузере, а не здесь.
function startDemo(engine) {
  const me = { id: 'me', name: 'Ведущий', host: true };
  const guests = ['Нина', 'Гиорги', 'Марта', 'Лев', 'Тамара', 'Илья'].map((name, i) => ({ id: 'g' + i, name }));
  const crowdVotes = count => {
    const round = engine.call(me, 'state').out.state.round;
    if (!round) return;
    guests.slice(0, count).forEach(u => {
      const option = round.options[Math.floor(Math.random() * round.options.length)].id;
      engine.call(u, 'vote', { round: round.id, option });
    });
  };
  engine.call(me, 'status', { status: 'open' });
  guests.forEach(u => engine.call(u, 'state'));
  engine.call(guests[0], 'music', { text: 'ABBA, Happy New Year' });
  engine.call(guests[3], 'music', { text: 'Boney M., Daddy Cool' });
  engine.call(guests[1], 'wish', { text: 'Пусть в новом году будет повод чаще смеяться до слёз.' });
  engine.call(guests[4], 'wish', { text: 'Желаю тебе отпуск, о котором захочется рассказывать.' });
  engine.call(guests[2], 'bingoGet');
  [0, 1, 2].forEach(cell => engine.call(guests[2], 'bingoMark', { cell, on: true }));
  [[0, 3], [2, 5], [4, 1]].forEach(([i, done]) => { engine.dump().missions['g' + i] = { current: null, seen: [], done, at: i }; });
  engine.call(me, 'trackStatus', { status: 'open' });
  [['disco', 'eurodance'], ['eighties'], ['disco', 'party'], ['eurodance', 'disco'], ['modern']].forEach((picks, i) => engine.call(guests[i], 'trackVote', { picks }));
  engine.call(guests[0], 'trackWish', { song: 'ABBA, Dancing Queen' });
  engine.call(guests[3], 'trackWish', { song: 'Haddaway, What Is Love', link: 'https://youtu.be/HEXWRTEbj1I' });
  const depts = ['citrus', 'lights', 'salad', 'deer'];
  ['Сонный Пингвин', 'Бархатный Барсук', 'Полярный Пряник', 'Внезапный Олень', 'Ледяной Фонарь'].forEach((code, i) => engine.call(guests[i], 'agencyJoin', { code, dept: depts[i % 4] }));
  engine.call(guests[1], 'agencyCode', { text: 'ЛЕДОКОЛ' });
  engine.call(me, 'roundStart', { content: 'Q01' });
  crowdVotes(4);
  const crowdGuess = count => {
    const { round } = engine.call(me, 'state').out.state.guess;
    if (!round || !round.open) return;
    guests.slice(0, count).forEach((u, i) => {
      const any = () => round.options[Math.floor(Math.random() ** 2 * 4)].id;
      engine.call(u, 'guessAnswer', { round: round.id, option: any() });
      if (i !== 5) engine.call(u, 'guessPredict', { round: round.id, option: any() });
    });
  };
  window.ARTUMI_DEMO = async (action, payload) => {
    const { out } = engine.call(me, action, payload);
    if (action === 'roundStart' && out.ok) [1, 3, 6].forEach((n, i) => setTimeout(() => crowdVotes(n), 1500 * (i + 1)));
    if (action === 'guessOpen' && out.ok) [2, 4, 6].forEach((n, i) => setTimeout(() => crowdGuess(n), 1500 * (i + 1)));
    return JSON.parse(JSON.stringify(out));
  };
}

const swap = (html, from, to) => {
  if (!html.includes(from)) throw new Error('Не найдено в странице: ' + from);
  return html.replace(from, () => to);
};
const json = JSON.stringify(CONTENT).replace(/</g, '\\u003c');
let html = PAGE.replace(/<!--TG-->[\s\S]*?<!--\/TG-->\n/, ''); // скрипт Telegram в демо не нужен
html = swap(html, '<meta charset="utf-8">', '<meta charset="utf-8">\n<meta name="robots" content="noindex">');
html = swap(html, '<main id="app">', '<p style="margin:0;padding:8px 16px;background:#05203f;color:#bfd6ea;font-size:14px;text-align:center">Демо. Гости и их ответы вымышленные.</p>\n<main id="app">');
html = swap(html, '<div id="toast" role="status" aria-live="polite"></div>\n',
  '<div id="toast" role="status" aria-live="polite"></div>\n<script>\n{\n' + createEngine + '\n' + startDemo + '\nstartDemo(createEngine(' + json + '));\n}\n</script>\n');
const file = path.join(__dirname, '../../public/demo/artumi.html');
fs.writeFileSync(file, html + '\n');
console.log('Готово: ' + file);
