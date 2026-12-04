'use strict';
// The path of an intern: one page for an intern and their mentor, inside a project.
//
// - Путь: the steps of the internship (the form, the spec, the first card, its reward, the eight stages of the
//   preparation for development). A step opens when the mentor opens it, or when the card it waits for is accepted.
//   What a closed step holds (its text, its link) never leaves the server for the intern: the reward of the first
//   card is a list the intern must not see before she has made her own.
// - Борд: cards of five sizes with a price and XP (XXS 1 $ … L 35 $). The intern takes her cards and hands them
//   in; the mentor accepts them (that counts the money and the XP) or returns them with a remark.
// - Календарь: the deadlines of the cards and the meetings the mentor puts in.
// - Проект: the stages, the money (earned, paid, the cards that count toward the share), the documents, the team.
//
// Who opens it: the owner and the coordinators of the project (the mentor), and the one member the mentor named the
// intern of this project. Kept in the server's collection `paths`, one document per project; a backup carries it.
const path = require('path');
const express = require('express');
const cfg = require('./config');
const db = require('./db');
const auth = require('./auth');
const T = require('./telegram');
const desk = require('./desk');
const join = require('./join');

const PAGE = path.join(__dirname, '..', 'public', 'path.html');
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/, DATE_RE = /^\d{4}-\d{2}-\d{2}$/, URL_RE = /^https:\/\/[^\s<>"']{3,500}$/;
const MAX_CARDS = 300, MAX_EVENTS = 200, MAX_PAYOUTS = 200, MAX_LOG = 80;
const one = (s, n) => String(s == null ? '' : s).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const many = (s, n) => String(s == null ? '' : s).replace(/\u0000/g, '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const https = () => /^https:\/\//.test(cfg.baseUrl);
let botName = () => '';
const FORM = 'intern';
// the spec of the internship: docs/intern, served at /intern/; the spec step opens it until the mentor sets another link
const SPEC = path.join(__dirname, '..', 'docs', 'intern', 'index.html'), FONTS = path.join(__dirname, '..', 'public', 'works', 'fonts');
const SPEC_FONTS = ['FliegeMono-Light.woff2', 'FliegeMono-Regular.woff2', 'Fyodor-Bold.woff2'];
const specUrl = () => cfg.baseUrl + '/intern/';
const pageUrl = (project, tab) => cfg.baseUrl + '/path/' + encodeURIComponent(project) + (tab ? '#' + tab : '');

// the sizes of a card: what it pays and how much XP it gives
const SIZES = { XXS: { usd: 1, xp: 1, time: '15 минут' }, XS: { usd: 5, xp: 5, time: '2 часа' }, S: { usd: 10, xp: 10, time: '1 день' }, M: { usd: 20, xp: 20, time: '2–3 дня' }, L: { usd: 35, xp: 30, time: 'до 5 дней' } };
const BIG = ['S', 'M', 'L'], SHARE_CARDS = 10;
const RANKS = [[0, 'Путник'], [150, 'Следопыт'], [400, 'Проводник'], [800, 'Мастер маршрута'], [1300, 'Хранитель сети']];
const COLS = ['todo', 'doing', 'review', 'done'];
const KINDS = ['meet', 'demo', 'due'];

// The steps of the path. Their texts live here; only their state and their links are kept per project.
const STEPS = [
  { id: 'form', t: 'Анкета', k: 'Шаг 1 · 5 минут', when: 'Сразу', btn: 'Открыть анкету',
    p: 'Ты рассказываешь, что умеешь и куда хочешь прийти. По анкете наставник подбирает размер карточек и темп.' },
  { id: 'spec', t: 'ТЗ стажировки', k: 'Шаг 2 · читать', when: 'После анкеты', btn: 'Открыть ТЗ целиком',
    p: 'Как устроена стажировка: роли, карточки и оплата, игра, своя страница на 90 дней.',
    facts: [['Формат', 'Карточки на 1–5 дней'], ['Оплата', 'от 1 до 35 $'], ['Доля', '5 % дохода'], ['Ты', 'Соавтор']] },
  { id: 'card1', t: 'Карточка 1: нужды путника', k: 'Шаг 3 · на борде', when: 'Вместе с ТЗ', card: 'k2',
    p: 'Первая карточка — на борде. Её приёмка открывает следующий шаг пути.' },
  { id: 'needs', t: 'Нужды путника', k: 'Награда за карточку 1', when: 'Когда наставник примет карточку 1', btn: 'Открыть список', reward: true,
    p: 'Список нужд, который собрали до тебя. Сравнишь со своим и увидишь, сколько нашла сама.' },
  { id: 'p1', t: 'Исследование', k: 'Этап 1 подготовки', when: 'После списка нужд', prep: true,
    p: 'Интервью с путешественниками по Jobs to Be Done и разбор аналогов. Открывает на борде карточки «3 интервью» и «Аналоги».' },
  { id: 'p2', t: 'Проблема и ценность', k: 'Этап 2', when: 'После этапа 1', prep: true, p: 'Формулировка проблемы, персоны, Value Proposition Canvas, Lean Canvas.' },
  { id: 'p3', t: 'Гипотезы и метрики', k: 'Этап 3', when: 'После этапа 2', prep: true, p: 'Гипотезы, главная метрика и метрики успеха MVP.' },
  { id: 'p4', t: 'Объём MVP', k: 'Этап 4', when: 'После этапа 3', prep: true, p: 'Карта пути путника, story map, приоритизация MoSCoW.' },
  { id: 'p5', t: 'Требования', k: 'Этап 5', when: 'После этапа 4', prep: true, p: 'Истории с критериями «Дано / Когда / Тогда» и нефункциональные требования.' },
  { id: 'p6', t: 'Дизайн', k: 'Этап 6', when: 'После этапа 5', prep: true, p: 'User flow, вайрфреймы, прототип, юзабилити-тест, доступность WCAG 2.2 AA.' },
  { id: 'p7', t: 'Техническое решение', k: 'Этап 7', when: 'После этапа 6', prep: true, p: 'Архитектура, ADR, модель данных, контракт API, план тестов.' },
  { id: 'p8', t: 'Риски и правила', k: 'Этап 8', when: 'После этапа 7', prep: true, p: 'Реестр рисков, персональные данные, безопасность, достоверность фактов.' },
];
const STEP_IDS = STEPS.map((s) => s.id);
// what has to be true before development starts
const READY = ['Проблема и нужды подтверждены интервью', 'Гипотезы и метрики', 'Объём MVP согласован', 'У историй есть критерии приёмки',
  'Прототип прошёл юзабилити-тест', 'Архитектура и API записаны', 'Риски и данные разобраны', 'Бэклог разбит на карточки'];

// The cards the path starts with: the first week of the internship. The mentor changes them on the page.
const START = [
  { id: 'k1', t: 'Первый PR', who: 'i', size: 'S', due: '2026-12-09', desc: 'Любое улучшение, даже опечатка в README, влито через PR.', dod: ['PR влит в main', 'Тесты зелёные'] },
  { id: 'k2', t: 'Карточка 1: нужды путника', who: 'i', size: 'M', due: '2026-12-18', unlocks: 'needs', doc: 'needs.md',
    desc: 'Что нужно путнику в первые 48 часов в новом месте Индии или Азии. Придумай сама, без готовых списков.',
    dod: ['Минимум 10 нужд', 'Для каждой: почему важна там, как решают сейчас, что идёт не так', '3 главные нужды с объяснением', '2+ источника со ссылками', 'Файл docs/eco/needs.md сдан через PR'] },
  { id: 'k3', t: 'Шаблон интервью по Jobs to Be Done', who: 'm', size: 'S', due: '2026-12-16', doc: 'interview-guide.md', desc: 'Вопросы и порядок интервью для этапа 1.', dod: ['Файл docs/eco/interview-guide.md'] },
  { id: 'k4', t: 'Набросок: как «Путник» живёт внутри Prooloog', who: 'm', size: 'L', due: '2026-12-23', doc: 'architecture.md', desc: 'Где страница, где данные, кто что может. Черновик для этапа 7.', dod: ['Схема и короткий текст в docs/eco/architecture.md'] },
  { id: 'k5', t: '3 интервью с путешественниками', who: 'i', size: 'M', due: '2026-12-25', needs: 'p1', doc: 'interviews.md', desc: 'Три разговора по шаблону, выводы по каждому.', dod: ['3 интервью: дата, кто, 3 вывода', 'Общий вывод', 'docs/eco/interviews.md'] },
  { id: 'k6', t: 'Аналоги: чем путники пользуются сейчас', who: 'i', size: 'M', due: '2026-12-25', needs: 'p1', doc: 'competitors.md', desc: 'Приложения, чаты и сайты, которыми путники решают свои нужды.', dod: ['Минимум 6 аналогов', 'Что у каждого хорошо и плохо', 'docs/eco/competitors.md'] },
  { id: 'm1', t: 'Проверить ссылки в ТЗ: все открываются', who: 'i', size: 'XXS', due: '2026-12-08', desc: 'Пройти по ссылкам ТЗ и отметить битые.', dod: ['Список битых ссылок или «все работают» в комментарии'] },
  { id: 'm2', t: 'Поставить часовой пояс и аватар в Prooloog', who: 'i', size: 'XXS', due: '2026-12-07', desc: 'Настроить свой профиль.', dod: ['Часовой пояс и аватар на месте'] },
  { id: 'm3', t: 'Найти 3 чата путешественников в Telegram', who: 'i', size: 'XS', due: '2026-12-12', desc: 'Чаты, где путники в Гоа или Ришикеше спрашивают совета. Пригодятся для интервью.', dod: ['3 ссылки и сколько в каждом участников', 'Записано в комментарии при сдаче'] },
  { id: 'm4', t: 'Описать запуск проекта на Windows', who: 'i', size: 'XS', due: '2026-12-14', desc: 'Что пришлось сделать, чтобы npm install и npm test прошли на твоём компьютере.', dod: ['Раздел в README через PR'] },
  { id: 'k7', t: 'Модель данных: черновик', who: 'm', size: 'M', due: '2026-12-30', doc: 'data-model.md', desc: 'Места, подсказки, предложения путников.', dod: ['docs/eco/data-model.md'] },
];
const START_EVENTS = [
  ['2026-12-07', 'meet', 'Старт: анкета, доступы, запуск проекта'], ['2026-12-09', 'meet', 'Разбор анкеты с наставником'], ['2026-12-11', 'demo', 'Демо и приёмка карточек недели'],
  ['2026-12-14', 'meet', 'Выбор карточек на неделю'], ['2026-12-17', 'meet', 'Встреча «10 лет»: сверка с целью из анкеты'], ['2026-12-18', 'demo', 'Демо, приёмка и оплата'],
];

/* ---------- who is asking ---------- */
const newId = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const clean = (d) => ({
  on: !!d.on, intern: typeof d.intern === 'string' ? d.intern : '',
  steps: isObj(d.steps) ? d.steps : {}, cards: Array.isArray(d.cards) ? d.cards.filter(isObj) : [],
  events: Array.isArray(d.events) ? d.events.filter(isObj) : [], payouts: Array.isArray(d.payouts) ? d.payouts.filter(isObj) : [],
  ready: isObj(d.ready) ? d.ready : {}, log: Array.isArray(d.log) ? d.log.slice(-MAX_LOG) : [],
});
async function keptOf(project) { const doc = await db.getDoc('paths', project); return clean(doc ? doc.data : {}); }
// the mentor: whoever runs the project; the intern: the member the mentor named
async function roleIn(project, user) {
  if (auth.manages(user, project)) return 'mentor';
  const k = await keptOf(project);
  return k.on && k.intern && k.intern === user.id ? 'intern' : '';
}

/* ---------- what the page gets ---------- */
const stateOfStep = (k, id) => { const s = k.steps[id]; return isObj(s) && (s.state === 'open' || s.state === 'done') ? s.state : 'locked'; };
const lockedCard = (k, c) => !!(c.needs && stateOfStep(k, c.needs) === 'locked');
const rankOf = (xp) => RANKS.filter((r) => xp >= r[0]).pop()[1];
function money(k) {
  const mine = k.cards.filter((c) => c.who === 'i' && c.col === 'done');
  const xp = mine.reduce((a, c) => a + (+c.xp || 0), 0), earned = mine.reduce((a, c) => a + (+c.usd || 0), 0);
  const paid = k.payouts.reduce((a, p) => a + (+p.usd || 0), 0);
  return { xp, rank: rankOf(xp), earned, paid, due: Math.max(0, earned - paid), share: mine.filter((c) => BIG.includes(c.size)).length, shareOf: SHARE_CARDS };
}
async function membersOf(project) {
  const owner = String((await auth.ownerId()) || '');
  return (await db.listMembers()).filter((m) => String(m.id) !== owner && Array.isArray(m.projects) && m.projects.includes(project))
    .map((m) => ({ id: String(m.id), name: one(m.name || (m.username ? '@' + m.username : 'Участник'), 60), username: m.username || '' }));
}

async function stateOf(project, user, role) {
  const p = await db.getDoc('projects', project), k = await keptOf(project), team = await desk.teamOf(project), mentor = role === 'mentor';
  const people = await membersOf(project), intern = people.find((x) => x.id === k.intern) || (k.intern ? { id: k.intern, name: 'Стажёр', username: '' } : null);
  const steps = STEPS.map((s) => {
    const st = stateOfStep(k, s.id), kept = isObj(k.steps[s.id]) ? k.steps[s.id] : {};
    const out = { id: s.id, t: s.t, k: s.k, when: s.when, state: st, at: kept.at || '', reward: !!s.reward, prep: !!s.prep };
    // a closed step shows the intern only its name and when it opens
    if (st !== 'locked' || mentor) Object.assign(out, { p: s.p, facts: s.facts || [], card: s.card || '', btn: s.btn || '', link: kept.link || (s.id === 'spec' ? specUrl() : '') });
    return out;
  });
  const cards = k.cards.map((c) => {
    const out = { id: c.id, t: c.t, who: c.who, size: c.size, col: c.col, due: c.due || '', needs: c.needs || '', unlocks: c.unlocks || '', doc: c.doc || '', locked: lockedCard(k, c), at: c.at || '', doneAt: c.doneAt || '' };
    if (!out.locked || mentor) Object.assign(out, { desc: c.desc || '', dod: Array.isArray(c.dod) ? c.dod : [], sub: c.sub || null, back: c.back || null });
    return out;
  });
  return {
    project: { id: project, name: String((p && p.data.name) || '') },
    me: { id: user.id, role, name: mentor ? (team.find((x) => x.id === user.id) || {}).name || 'Наставник' : (intern && intern.name) || 'Стажёр' },
    on: k.on, intern, mentor: team[0] ? { name: team[0].name, username: team[0].username } : null,
    people: mentor ? people : [],
    steps, cards, events: k.events.slice().sort((a, b) => String(a.date).localeCompare(String(b.date))),
    invite: mentor ? await formLink(project).catch(() => '') : '',
    payouts: k.payouts, money: money(k), ready: READY.map((t, i) => ({ t, ok: !!k.ready[i] })),
    sizes: SIZES, ranks: RANKS, log: mentor ? k.log.slice(-30).reverse() : [],
  };
}

/* ---------- changes ---------- */
// the start of a path: the first steps open, the cards and the meetings of the first week
function seed(s, at) {
  ['form', 'spec', 'card1'].forEach((id) => { s.steps[id] = Object.assign({}, s.steps[id], { state: 'open', at }); });
  s.cards = START.map((c) => Object.assign({ col: 'todo', at }, c));
  s.events = START_EVENTS.map(([date, kind, t], i) => ({ id: 'e' + i + Date.now().toString(36), date, kind, t }));
}

// The form of an intern is filled in (src/join.js): she is a member of the project already. She becomes the intern
// of its path, the path starts if it has not, the step of the form is passed, and both sides hear of it.
async function joined(project, user, token) {
  const id = String(user.id), at = new Date().toISOString(), name = auth.fullName(user) || (user.username ? '@' + user.username : 'Стажёр');
  let started = false, other = false;
  await db.mutateDoc('paths', project, (d) => {
    const s = clean(d);
    if (s.on && s.intern && s.intern !== id) { other = true; return d; }
    if (!s.on && !s.cards.length) { seed(s, at); started = true; }
    s.on = true; s.intern = id;
    s.steps.form = Object.assign({}, s.steps.form, { state: 'done', at });
    if (token && !s.steps.form.link) s.steps.form.link = cfg.baseUrl + '/join/' + token;
    s.log.push({ at, by: name, text: started ? 'Анкета стажёра заполнена, путь начат: ' + name : 'Анкета стажёра заполнена: ' + name }); s.log = s.log.slice(-MAX_LOG);
    return s;
  });
  const p = await db.getDoc('projects', project), pn = String((p && p.data.name) || '');
  const team = await desk.teamOf(project);
  for (const m of team) {
    if (m.id === id) continue;
    await notify(project, pn, { to: m.id, kind: other ? 'other' : 'joined', name, started }).catch((e) => console.error('[path] notify:', e.message));
  }
  if (!other) await notify(project, pn, { to: id, kind: 'welcome' }).catch((e) => console.error('[path] notify:', e.message));
  return { started, other };
}
// the link a mentor sends the intern: the form of an intern for this project, through the bot
async function formLink(project) {
  if (!join.form(FORM) || !join.isPath(join.form(FORM)) || !botName() || !https()) return '';
  return join.url(botName(), await join.linkFor(project, FORM));
}

function cardFrom(body, cur) {
  const c = Object.assign({}, cur || {});
  if (body.t !== undefined) c.t = one(body.t, 160);
  if (body.who !== undefined) { if (!['i', 'm'].includes(body.who)) return { error: 'Кто делает: стажёр или наставник' }; c.who = body.who; }
  if (body.size !== undefined) { if (!SIZES[body.size]) return { error: 'Размер: XXS, XS, S, M или L' }; c.size = body.size; }
  if (body.due !== undefined) { const d = String(body.due || ''); if (d && !DATE_RE.test(d)) return { error: 'Срок: дата в виде ГГГГ-ММ-ДД' }; c.due = d; }
  if (body.desc !== undefined) c.desc = many(body.desc, 2000);
  if (body.dod !== undefined) c.dod = (Array.isArray(body.dod) ? body.dod : String(body.dod || '').split('\n')).map((x) => one(x, 240)).filter(Boolean).slice(0, 12);
  for (const f of ['needs', 'unlocks']) if (body[f] !== undefined) { const v = String(body[f] || ''); if (v && !STEP_IDS.includes(v)) return { error: 'Нет такого шага пути' }; c[f] = v; }
  if (body.doc !== undefined) { const v = one(body.doc, 80); if (v && !/^[\w.-]+$/.test(v)) return { error: 'Документ: имя файла, например needs.md' }; c.doc = v; }
  if (!c.t) return { error: 'Напишите название карточки' };
  if (!c.size) c.size = 'S';
  if (!c.who) c.who = 'i';
  return { card: c };
}
const linkFrom = (v) => { const s = one(v, 500); return !s || URL_RE.test(s) ? { link: s } : { error: 'Ссылка должна начинаться с https://' }; };

// One change from the page. Returns { state } or { error }, and tells the other side through the bot.
async function change(project, user, role, body) {
  const mentor = role === 'mentor', at = new Date().toISOString(), op = String(body.op || '');
  const team = await desk.teamOf(project), people = await membersOf(project);
  const myName = mentor ? (team.find((x) => x.id === user.id) || {}).name || 'Наставник' : 'Стажёр';
  let err = null;
  const tell = [];
  await db.mutateDoc('paths', project, (d) => {
    const s = clean(d);
    const note = (text) => { s.log.push({ at, by: myName, text: one(text, 240) }); s.log = s.log.slice(-MAX_LOG); };
    const fail = (e) => { err = e; return d; };
    const need = () => (mentor ? null : 'Это делает наставник');
    const internName = () => (people.find((x) => x.id === s.intern) || {}).name || 'Стажёр';
    if (op === 'setup') {
      if (need()) return fail(need());
      const who = String(body.intern || '');
      if (!people.some((x) => x.id === who)) return fail('Выберите стажёра среди участников проекта');
      if (s.intern && s.intern !== who && s.on) note('Стажёр сменился: ' + internName() + ' → ' + people.find((x) => x.id === who).name);
      const first = !s.on && !s.cards.length;
      s.intern = who; s.on = true;
      if (first) { seed(s, at); note('Путь начат: ' + internName()); }
      tell.push({ to: who, kind: 'welcome' });
    } else if (!s.on) {
      return fail('Путь ещё не начат: наставник выбирает стажёра');
    } else if (op === 'step') {
      if (need()) return fail(need());
      const id = String(body.id || ''), i = STEP_IDS.indexOf(id);
      if (i < 0) return fail('Нет такого шага');
      const cur = isObj(s.steps[id]) ? s.steps[id] : {}, next = Object.assign({}, cur);
      if (body.link !== undefined) { const r = linkFrom(body.link); if (r.error) return fail(r.error); next.link = r.link; }
      const want = body.state === undefined ? stateOfStep(s, id) : String(body.state);
      if (!['locked', 'open', 'done'].includes(want)) return fail('Непонятное состояние шага');
      if (want !== 'locked' && i > 0 && stateOfStep(s, STEP_IDS[i - 1]) === 'locked') return fail('Сначала откройте предыдущий шаг');
      const was = stateOfStep(s, id);
      next.state = want; next.at = was === want ? cur.at || at : at;
      s.steps[id] = next;
      const t = STEPS[i].t;
      if (want !== was) {
        note((want === 'open' ? 'Открыт шаг' : want === 'done' ? 'Пройден шаг' : 'Закрыт шаг') + ' «' + t + '»');
        if (want === 'open' && was === 'locked') tell.push({ to: s.intern, kind: 'step', step: STEPS[i] });
      } else if (body.link !== undefined) note('Ссылка шага «' + t + '»');
    } else if (op === 'card-add') {
      if (need()) return fail(need());
      if (s.cards.length >= MAX_CARDS) return fail('Карточек уже ' + MAX_CARDS);
      const r = cardFrom(body, null);
      if (r.error) return fail(r.error);
      const c = Object.assign(r.card, { id: newId('c'), col: 'todo', at });
      s.cards.push(c);
      note('Карточка: ' + c.t + ' (' + c.size + ')');
      if (c.who === 'i' && !lockedCard(s, c)) tell.push({ to: s.intern, kind: 'card', card: c });
    } else if (op === 'card-set') {
      if (need()) return fail(need());
      const i = s.cards.findIndex((c) => c.id === body.id);
      if (i < 0) return fail('Карточка уже удалена');
      const r = cardFrom(body, s.cards[i]);
      if (r.error) return fail(r.error);
      if (s.cards[i].col === 'done' && (r.card.size !== s.cards[i].size || r.card.who !== s.cards[i].who)) return fail('Принятой карточке размер и исполнителя не меняют');
      s.cards[i] = r.card;
      note('Изменена карточка: ' + r.card.t);
    } else if (op === 'card-del') {
      if (need()) return fail(need());
      const c = s.cards.find((x) => x.id === body.id);
      if (!c) return fail('Карточка уже удалена');
      if (c.col === 'done' && c.who === 'i') return fail('Принятая карточка уже посчитана в деньгах и XP: её не удаляют');
      s.cards = s.cards.filter((x) => x !== c);
      note('Удалена карточка: ' + c.t);
    } else if (op === 'card') {
      const c = s.cards.find((x) => x.id === body.id), act = String(body.act || '');
      if (!c) return fail('Карточка уже удалена');
      if (lockedCard(s, c)) return fail('Карточка ещё закрыта: она откроется вместе с шагом пути');
      const own = c.who === 'i';
      if (act === 'take') {
        if (c.col !== 'todo') return fail('Карточка уже в работе');
        if (!mentor && !own) return fail('Эту карточку делает наставник');
        c.col = 'doing'; c.u = at; note('В работе: ' + c.t);
      } else if (act === 'submit') {
        if (mentor || !own) return fail('Сдаёт карточку стажёр');
        if (c.col !== 'doing') return fail('Сдать можно карточку, которая в работе');
        c.col = 'review'; c.sub = { note: many(body.note, 1500), at }; c.u = at;
        note('На приёмке: ' + c.t);
        team.forEach((m) => tell.push({ to: m.id, kind: 'submit', card: c, by: internName() }));
      } else if (act === 'back') {
        if (need()) return fail(need());
        if (c.col !== 'review') return fail('Вернуть можно карточку с приёмки');
        const why = many(body.note, 1500);
        if (!why) return fail('Напишите, что поправить');
        c.col = 'doing'; c.back = { note: why, at }; c.u = at;
        note('Возвращена: ' + c.t);
        tell.push({ to: s.intern, kind: 'back', card: c });
      } else if (act === 'accept') {
        if (need()) return fail(need());
        if (c.col === 'done') return fail('Карточка уже принята');
        if (own && c.col !== 'review' && c.col !== 'doing') return fail('Принять можно карточку в работе или на приёмке');
        c.col = 'done'; c.doneAt = at; c.u = at;
        if (own) { c.usd = SIZES[c.size].usd; c.xp = SIZES[c.size].xp; }
        note('Принята: ' + c.t + (own ? ' (+' + c.usd + ' $, +' + c.xp + ' XP)' : ''));
        let opened = null;
        if (c.unlocks && stateOfStep(s, c.unlocks) === 'locked') {
          STEPS.filter((x) => x.card === c.id).forEach((x) => { s.steps[x.id] = Object.assign({}, s.steps[x.id], { state: 'done', at }); });
          s.steps[c.unlocks] = Object.assign({}, s.steps[c.unlocks], { state: 'open', at });
          opened = STEPS.find((x) => x.id === c.unlocks);
          note('Открыт шаг «' + opened.t + '»');
        }
        if (own) tell.push({ to: s.intern, kind: 'accept', card: c, step: opened });
      } else if (act === 'move') {
        if (need()) return fail(need());
        const col = String(body.col || '');
        if (!COLS.includes(col) || col === 'done') return fail('Готово ставится кнопкой «Принять»');
        c.col = col; c.u = at; note('Карточка «' + c.t + '» → ' + col);
      } else return fail('Непонятное действие с карточкой');
    } else if (op === 'event-add') {
      if (need()) return fail(need());
      const date = String(body.date || ''), kind = String(body.kind || 'meet'), t = one(body.t, 160);
      if (!DATE_RE.test(date)) return fail('Дата в виде ГГГГ-ММ-ДД');
      if (!KINDS.includes(kind)) return fail('Встреча, демо или срок');
      if (!t) return fail('Напишите, что это за событие');
      if (s.events.length >= MAX_EVENTS) return fail('Событий уже ' + MAX_EVENTS);
      s.events.push({ id: newId('e'), date, kind, t });
      note('В календаре: ' + t);
    } else if (op === 'event-del') {
      if (need()) return fail(need());
      if (!s.events.some((e) => e.id === body.id)) return fail('Событие уже удалено');
      s.events = s.events.filter((e) => e.id !== body.id);
    } else if (op === 'paid') {
      if (need()) return fail(need());
      const usd = Math.round((+body.usd || 0) * 100) / 100;
      if (!(usd > 0 && usd <= 10000)) return fail('Сумма выплаты в долларах');
      if (s.payouts.length >= MAX_PAYOUTS) return fail('Выплат уже ' + MAX_PAYOUTS);
      const pay = { id: newId('p'), usd, at, note: one(body.note, 200) };
      s.payouts.push(pay);
      note('Выплачено ' + usd + ' $');
      tell.push({ to: s.intern, kind: 'paid', pay });
    } else if (op === 'ready') {
      if (need()) return fail(need());
      const i = +body.i;
      if (!(i >= 0 && i < READY.length)) return fail('Нет такого пункта');
      s.ready[i] = !!body.ok;
    } else return fail('Непонятное действие');
    return s;
  });
  if (err) return { error: err };
  const p = await db.getDoc('projects', project), pn = String((p && p.data.name) || '');
  for (const m of tell) if (m.to && m.to !== user.id) await notify(project, pn, m).catch((e) => console.error('[path] notify:', e.message));
  return { state: await stateOf(project, user, role) };
}

// The bot tells the other side what happened on the path.
async function notify(project, pn, m) {
  if (!cfg.botToken) return;
  const c = m.card || {}, size = c.size ? ' (' + c.size + ')' : '';
  let text = '', tab = 'board';
  if (m.kind === 'joined') { text = '🧭 <b>' + esc(m.name) + '</b> заполнила анкету стажёра «' + esc(pn) + '» и стала участником проекта. ' + (m.started ? 'Путь стажёра начат: шаги, карточки первой недели и встречи на месте.' : 'Она стала стажёром пути.'); tab = 'path'; }
  else if (m.kind === 'other') { text = '🧭 <b>' + esc(m.name) + '</b> заполнила анкету стажёра «' + esc(pn) + '» и стала участником проекта. У пути уже есть стажёр, поэтому её туда не записал: сменить можно на странице пути.'; tab = 'path'; }
  else if (m.kind === 'welcome') { text = '🧭 Для тебя открыт путь стажёра в проекте «' + esc(pn) + '»: шаги, карточки с оплатой, календарь. Начни с первого шага.'; tab = 'path'; }
  else if (m.kind === 'step') { text = '🔓 Открыт новый шаг пути: <b>' + esc(m.step.t) + '</b> («' + esc(pn) + '»).'; tab = 'path'; }
  else if (m.kind === 'card') text = '📌 Новая карточка для тебя: <b>' + esc(c.t) + '</b>' + size + (c.due ? '\nСрок: ' + esc(c.due.split('-').reverse().join('.')) : '');
  else if (m.kind === 'submit') text = '📥 ' + esc(m.by) + ' сдал(а) карточку на приёмку: <b>' + esc(c.t) + '</b>' + size + (c.sub && c.sub.note ? '\n\n' + esc(c.sub.note.slice(0, 600)) : '');
  else if (m.kind === 'back') text = '↩️ Карточка вернулась в работу: <b>' + esc(c.t) + '</b>\n\nЧто поправить: ' + esc(String(c.back.note).slice(0, 600));
  else if (m.kind === 'accept') { text = '✅ Принято: <b>' + esc(c.t) + '</b>. +' + c.xp + ' XP, +' + c.usd + ' $ к выплате.' + (m.step ? '\n\n🔓 Открыт шаг пути: <b>' + esc(m.step.t) + '</b>' : ''); if (m.step) tab = 'path'; }
  else if (m.kind === 'paid') { text = '💸 Выплачено ' + m.pay.usd + ' $' + (m.pay.note ? ': ' + esc(m.pay.note) : '') + '.'; tab = 'project'; }
  if (!text) return;
  const markup = https() ? { inline_keyboard: [[{ text: 'Открыть путь', web_app: { url: pageUrl(project, tab) } }]] } : undefined;
  await T.tg('sendMessage', { chat_id: m.to, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: markup });
}

// the paths a person opens: as the intern, or as the mentor of the project
async function pathsOf(user) {
  const out = [];
  for (const d of await db.listDocs('paths')) {
    const k = clean(d.data);
    if (auth.manages(user, d.id) || (k.on && k.intern === user.id)) out.push({ id: d.id, on: k.on, intern: k.on && k.intern === user.id });
  }
  return out;
}

/* ---------- routes ---------- */
function routes(app, limiter, bot) {
  // /intern and /intern/ are one route for express; the page's fonts are relative, so it has to end in a slash
  app.get('/intern/', (req, res) => (req.originalUrl.split('?')[0].endsWith('/') ? res.sendFile(SPEC) : res.redirect(301, '/intern/')));
  app.get('/intern/fonts/:f', (req, res) => (SPEC_FONTS.includes(req.params.f) ? res.sendFile(path.join(FONTS, req.params.f)) : res.status(404).end()));
  if (typeof bot === 'function') botName = bot;
  app.get('/path/:project', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.sendFile(PAGE);
  });
  // the intern is an editor of the project at most: who she is comes from the members list, not from the role
  const gate = async (req, res) => {
    const id = String(req.params.project || '');
    if (!ID_RE.test(id)) { res.status(404).json({ error: 'no_project' }); return null; }
    const body = isObj(req.body) ? req.body : {};
    const u = auth.checkInitData(body.initData || '');
    let uid = u ? String(u.id) : '';
    if (!uid) { const h = String(req.headers.authorization || ''); uid = h.startsWith('Bearer ') ? auth.verifySession(h.slice(7).trim()) || '' : ''; }
    const r = uid ? await auth.roleOf(u || { id: uid }) : null;
    if (!uid || !r) { res.status(401).json({ error: 'unauthorized' }); return null; }
    const user = { id: String(uid), role: r, projects: r === 'owner' ? null : await auth.scopeOf(uid) };
    if (!(await db.getDoc('projects', id))) { res.status(404).json({ error: 'no_project' }); return null; }
    const role = await roleIn(id, user);
    if (!role) { res.status(403).json({ error: 'forbidden' }); return null; }
    return { id, user, role };
  };
  const json = express.json({ limit: '32kb' });
  app.post('/api/path/:project/state', limiter(120, 60000), json, async (req, res, next) => {
    try {
      const g = await gate(req, res); if (!g) return;
      res.setHeader('Cache-Control', 'no-store');
      res.json(await stateOf(g.id, g.user, g.role));
    } catch (e) { next(e); }
  });
  app.post('/api/path/:project/change', limiter(120, 60000), json, async (req, res, next) => {
    try {
      const g = await gate(req, res); if (!g) return;
      const r = await change(g.id, g.user, g.role, isObj(req.body) ? req.body : {});
      if (r.error) return res.status(400).json({ error: r.error });
      res.json(r.state);
    } catch (e) { next(e); }
  });
}

module.exports = { routes, joined, formLink, stateOf, change, pathsOf, pageUrl, SIZES, STEPS, START, READY };
