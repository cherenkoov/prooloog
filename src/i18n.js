'use strict';
// What the bot says to people other than the owner, in their language.
// For now this covers meetings: the participant's link, the choice of reminders, the reminders themselves.
// To add a language: one more block in S with the same keys, a name in LANGS, month names in MON.
const LANGS = { ru: 'Русский', en: 'English' };
const ORDER = ['ru', 'en'];
const MON = {
  ru: ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
};
const pluralRu = (n, a, b, c) => { const m = n % 100, k = n % 10; return m > 10 && m < 20 ? c : k === 1 ? a : k > 1 && k < 5 ? b : c; };
const S = {
  ru: {
    meeting: 'Встреча',
    tbd: 'дата уточняется',
    rules: { 5: 'за 5 минут', 15: 'за 15 минут', 60: 'за час', 1440: 'за день' },
    will: (when) => 'Напомню ' + when + '.',
    off: 'Напоминания выключены.',
    linkNow: (u) => 'Ссылка на созвон: ' + u + '\nЗа 5 минут до начала пришлю её ещё раз.',
    join: 'Открыть созвон',
    choose: 'Кнопками ниже можно выбрать, когда напоминать.',
    gone: 'Эта ссылка на встречу больше не действует. Попросите у организатора новую.',
    goneShort: 'Эта встреча больше не доступна',
    on: (when) => 'Напомню ' + when,
    removed: 'Напоминание убрано',
    langBtn: '🌐 Язык',
    saved: 'Язык: русский',
    link: 'Ссылка',
    mine: 'Напоминать мне лично',
    enter: 'Войти в созвон',
    going: 'Буду',
    notGoing: 'Не смогу',
    saidYes: 'Отметил: будешь',
    saidNo: 'Отметил: не сможешь',
    notTeam: 'Ты сейчас не в команде этого проекта',
    enterHint: 'Входи по кнопке ниже: так я отмечу, что ты на встрече.',
    before(m) {
      if (m % 1440 === 0) { const d = m / 1440; return 'Через ' + d + ' ' + pluralRu(d, 'день', 'дня', 'дней'); }
      if (m % 60 === 0) { const h = m / 60; return 'Через ' + h + ' ' + pluralRu(h, 'час', 'часа', 'часов'); }
      return 'Через ' + m + ' ' + pluralRu(m, 'минуту', 'минуты', 'минут');
    },
    day: (d) => +d.slice(8, 10) + ' ' + MON.ru[+d.slice(5, 7) - 1],
    // with the year when it is not the current one: a meeting may be far ahead
    dayFull: (d, year) => +d.slice(8, 10) + ' ' + MON.ru[+d.slice(5, 7) - 1] + (d.slice(0, 4) !== String(year) ? ' ' + d.slice(0, 4) : ''),
  },
  en: {
    meeting: 'Meeting',
    tbd: 'date to be confirmed',
    rules: { 5: '5 minutes before', 15: '15 minutes before', 60: '1 hour before', 1440: '1 day before' },
    will: (when) => "I'll remind you " + when + '.',
    off: 'Reminders are off.',
    linkNow: (u) => 'Call link: ' + u + "\nI'll send it again 5 minutes before the start.",
    join: 'Join the call',
    choose: 'Use the buttons below to choose when to be reminded.',
    gone: 'This meeting link no longer works. Please ask the organizer for a new one.',
    goneShort: 'This meeting is no longer available',
    on: (when) => "I'll remind you " + when,
    removed: 'Reminder removed',
    langBtn: '🌐 Language',
    saved: 'Language: English',
    link: 'Link',
    mine: 'Remind me personally',
    enter: 'Join the call',
    going: "I'll be there",
    notGoing: "Can't make it",
    saidYes: 'Noted: you are coming',
    saidNo: 'Noted: you cannot make it',
    notTeam: 'You are not in this project\'s team now',
    enterHint: 'Join with the button below: that is how I note that you are at the meeting.',
    before(m) {
      const one = (n, w) => 'In ' + n + ' ' + w + (n === 1 ? '' : 's');
      if (m % 1440 === 0) return one(m / 1440, 'day');
      if (m % 60 === 0) return one(m / 60, 'hour');
      return one(m, 'minute');
    },
    day: (d) => MON.en[+d.slice(5, 7) - 1] + ' ' + +d.slice(8, 10),
    dayFull: (d, year) => MON.en[+d.slice(5, 7) - 1] + ' ' + +d.slice(8, 10) + (d.slice(0, 4) !== String(year) ? ', ' + d.slice(0, 4) : ''),
  },
};
const ok = (lang) => Object.prototype.hasOwnProperty.call(LANGS, String(lang || ''));
const of = (lang) => S[ok(lang) ? lang : 'ru'];
// The likely language of a person, from the language of their Telegram app. Only a guess: they can always choose.
const guess = (code) => (/^ru\b/i.test(String(code || '')) ? 'ru' : 'en');
// Languages in the order to offer them: the likely one first.
const offer = (code) => { const g = guess(code); return [g].concat(ORDER.filter((x) => x !== g)); };
const PICK = '🌐 Выберите язык · Choose your language';

// The club's own pages and messages (the form, the profile, the words of the bot) are written in Russian in their places,
// and i18n/en.json holds the English of each phrase, keyed by the Russian one. A phrase that is not there stays Russian:
// so does a question reworded in the dashboard until its translation is added. The pages load the same file.
const EN = require('../i18n/en.json');
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// tr('en')('Вам +{0}', 10): a phrase in the language, with its blanks filled in
const tr = (lang) => (s, ...a) => String(lang === 'en' && has(EN, s) ? EN[s] : s).replace(/\{(\d)\}/g, (m, i) => (a[i] === undefined ? m : a[i]));
// a whole definition in the language: every string of it that has a translation, but not the fields named in `skip`
function deep(v, lang, skip) {
  if (lang === 'ru') return v;
  if (typeof v === 'string') return tr(lang)(v);
  if (Array.isArray(v)) return v.map((x) => deep(x, lang, skip));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, skip.includes(k) ? x : deep(x, lang, skip)]));
  return v;
}
// The language of a person of a club: what they chose (kept beside the choice made for meetings); then Russian for those who
// have filled in the form, which was in Russian before there was a choice; then the language of their Telegram.
const NEAR = /^(ru|uk|be|kk|ky|uz|tg|hy|az|ka)\b/i;
async function personal(user, filled) {
  const v = user && user.id ? await require('./db').kvGet('lang:' + user.id) : '';
  return ok(v) ? v : filled || !user || !user.language_code || NEAR.test(user.language_code) ? 'ru' : 'en';
}
const choose = (id, lang) => require('./db').kvSet('lang:' + id, lang);

module.exports = { LANGS, ORDER, ok, of, guess, offer, PICK, EN, tr, deep, personal, choose };
