'use strict';
// The world of a project: a game page for the people who filled in its club form. Each one has a profile for their
// role (class), a level grown by quests, and sees the product grow: a progress bar, a map of its stages, a way to help.
//
// What a world says (roles, quests, levels, stages) is a file, worlds/<name>.json. What happens in it is kept in the
// server's own collections: `worlds` (id = the project: which steps are done, the link of the group) and `players`
// (id = <project>-<tg>: the role chosen, the quests answered, the help offered). A backup carries both.
//
// XP is worked out from those facts each time and is not money. The coins shown beside it are the club's (src/join.js).
// Nobody sees another person's answers here: a participant gets their own profile and numbers of the network; the owner
// and the coordinators also get the list of players, and mark the steps of the map.
//
// The catalogue shows cards, and a card is only what its person wrote for it and published (`card` of the player). The
// cards are open to everybody who has filled in the form. The team can hold a card back.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const cfg = require('./config');
const db = require('./db');
const auth = require('./auth');
const avatar = require('./avatar');
const join = require('./join');
const T = require('./telegram');
const i18n = require('./i18n');

const PAGE = path.join(__dirname, '..', 'public', 'world.html'), DIR = path.join(__dirname, '..', 'worlds');
const ID_RE = /^[A-Za-z0-9_-]{1,60}$/, MAX_HELP = 20;
const GROUP_RE = /^https:\/\/t\.me\/[A-Za-z0-9_+/-]{3,80}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const many = (s, n) => String(s == null ? '' : s).replace(/\u0000/g, '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, n);
const line = (s, n) => many(s, n * 2).replace(/\s+/g, ' ').slice(0, n);
const pageUrl = (project) => cfg.baseUrl + '/world/' + encodeURIComponent(project);
const fail = (status, code) => Object.assign(new Error(code), { http: status, code });

/* ---------- the world ---------- */
const WORLDS = {};
for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.json') && x !== 'places.json')) { const w = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')); WORLDS[w.project] = w; }
const PLACES = JSON.parse(fs.readFileSync(path.join(DIR, 'places.json'), 'utf8')).places;
// the same world in the language of the one who looks; the rules, the ids and the words of the bot stay as they are
const inLang = (w, lang) => i18n.deep(w, lang, ['match', 'id', 'project', 'form', 'also', 'icon', 'color', 'cast', 'until']);
const worldOf = (project) => (Object.prototype.hasOwnProperty.call(WORLDS, project) ? WORLDS[project] : null);
const serves = (project, form) => { const w = worldOf(project); return !!w && w.form === form; };
const stepsOf = (w) => w.map.reduce((acc, s) => acc.concat(s.steps), []);
const roleById = (w, id) => w.roles.find((r) => r.id === id) || null;

// The roles the answers of the form point to, the likeliest first: every rule that holds adds its weight. The first
// one is always named, another only when it has a strong sign of its own.
const STRONG = 3;
function guess(w, answers) {
  const a = isObj(answers) ? answers : {}, list = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(String);
  const got = [];
  for (const r of w.roles) {
    let n = 0;
    for (const m of r.match) {
      const v = list(a[m.q]);
      // a word counts from its beginning, so that «тур» is not found in «культура»
      if (m.in ? v.some((x) => m.in.includes(x)) : v.some((x) => x.toLowerCase().split(/[^a-zа-яё]+/).some((t) => m.words.some((k) => t.startsWith(k))))) n += m.w;
    }
    if (n) got.push({ id: r.id, n });
  }
  return got.sort((x, y) => y.n - x.n).filter((x, i) => !i || x.n >= STRONG).map((x) => x.id);
}
function levelOf(w, xp) {
  let i = 0;
  while (i + 1 < w.levels.length && xp >= w.levels[i + 1].xp) i++;
  const cur = w.levels[i], next = w.levels[i + 1] || null;
  return { n: i + 1, of: w.levels.length, name: cur.name, xp, from: cur.xp, to: next ? next.xp : null, next: next ? next.name : '' };
}

/* ---------- the people ---------- */
const pid = (project, tg) => project + '-' + tg;
// Everybody who filled in a form of the world, one record a person: the club form first, the team form after it.
async function entriesOf(w) {
  const out = new Map();
  for (const id of [w.form].concat(w.also || [])) {
    const f = join.form(id);
    if (!f) continue;
    for (const d of await join.entries(f)) if (d.data.core && d.data.project === w.project && !out.has(d.data.tg)) out.set(d.data.tg, d.data);
  }
  return out;
}
// has this person filled in a form of the world
async function filled(w, tg) {
  for (const id of [w.form].concat(w.also || [])) { const d = await db.getDoc('joins', (id + '-' + tg).slice(0, 64)); if (d && d.data.core && d.data.project === w.project) return true; }
  return false;
}
async function groupOf(project) { const d = await db.getDoc('worlds', project), g = String((d && d.data.group) || ''); return GROUP_RE.test(g) ? g : ''; }
const playersOf = async (w) => new Map((await db.listDocs('players')).filter((d) => d.data.project === w.project).map((d) => [d.data.tg, d.data]));
// The roles a person has chosen, the main one first. The first players chose a single `role`, which is still kept.
const chosen = (w, p) => (!p ? [] : Array.isArray(p.roles) ? p.roles : [p.role]).filter((id) => roleById(w, id));
const rolesOf = (w, entry, player) => { const c = chosen(w, player); return c.length ? c : entry ? guess(w, entry.answers) : []; };

// Everything a person has done and can do, with the XP of each: the state is worked out here and nowhere else.
function questsOf(w, { entry, player, invited, group }, _) {
  const p = player || {}, done = isObj(p.done) ? p.done : {}, roles = chosen(w, p).map((id) => roleById(w, id)), x = w.xp, out = [];
  out.push({ id: 'form', kind: 'form', title: _('Заполнить анкету'), text: _('С неё начинается профиль.'), xp: x.form, done: !!entry });
  out.push({ id: 'role', kind: 'role', title: _('Выбрать роль'), text: _('Можно несколько. От ролей зависят ваши задания.'), xp: x.role, done: roles.length > 0 });
  out.push({ id: 'card', kind: 'card', title: _('Рассказать о себе в каталоге'), text: _('Создайте свою карточку, чтобы вас могли найти.'), xp: x.card, done: !!(p.card && p.card.at) });
  if (group) out.push({ id: 'group', kind: 'group', title: _('Войти в группу сети'), text: _(roles.length > 1 ? 'В ней есть темы для ваших ролей.' : 'В ней есть тема для вашей роли.'), xp: x.group, done: !!done.group });
  for (const r of roles) for (const q of r.quests) out.push({ id: q.id, role: r.id, kind: 'say', title: q.title, text: q.text, xp: q.xp, done: !!done[q.id], answer: done[q.id] ? String(done[q.id].text || '') : '' });
  if (!entry || entry.form === w.form) out.push({ id: 'more', kind: 'more', title: _('Рассказать о себе подробнее'), text: _('Вторая часть анкеты: по ней мы точнее подбираем знакомства.'), xp: x.more, done: !!(entry && entry.more) });
  out.push({ id: 'invite', kind: 'invite', title: _('Пригласить друга'), text: _('Опыт приходит за каждого, кто заполнит анкету по вашей ссылке.'), xp: x.invite, done: invited > 0, times: invited });
  out.push({ id: 'support', kind: 'support', title: _('Поддержать проект'), text: _('Навыком, временем, местом, знакомством или деньгами.'), xp: x.support, done: Array.isArray(p.help) && p.help.length > 0 });
  // a role left later does not take away what was earned in the one before
  const shown = new Set(out.map((q) => q.id));
  const past = w.roles.reduce((acc, r) => acc.concat(r.quests), []).filter((q) => done[q.id] && !shown.has(q.id)).reduce((n, q) => n + q.xp, 0);
  return { list: out, xp: past + out.reduce((n, q) => n + (q.times ? q.times * q.xp : q.done ? q.xp : 0), 0) };
}
function mapOf(w, saved) {
  const marks = isObj(saved.steps) ? saved.steps : {}, isDone = (s) => (typeof marks[s.id] === 'boolean' ? marks[s.id] : !!s.done);
  let open = false;
  const stages = w.map.map((s) => {
    const steps = s.steps.map((t) => ({ id: t.id, text: t.text, done: isDone(t) })), n = steps.filter((t) => t.done).length, full = n === steps.length;
    // the first stage that is not finished is the one the project is on now
    const state = full ? 'done' : open ? 'next' : 'now';
    if (!full) open = true;
    return { id: s.id, name: s.name, sum: s.sum, state, n, of: steps.length, steps };
  });
  const n = stages.reduce((k, s) => k + s.n, 0), of = stepsOf(w).length;
  return { stages, done: n, of, pct: Math.round((n / of) * 100) };
}

async function stateOf(raw, user, botName) {
  const _ = i18n.tr(user.lang), w = inLang(raw, user.lang);
  const [people, players, savedDoc] = await Promise.all([entriesOf(w), playersOf(w), db.getDoc('worlds', w.project)]);
  const saved = savedDoc ? savedDoc.data : {}, entry = people.get(user.id) || null, player = players.get(user.id) || null, f = join.form(w.form);
  let club = null;
  if (entry && join.clubOf(f)) {
    await join.codeFor(join.form(entry.form), user.id);
    const s = join.standing(f, await join.members(f, w.project), user.id, botName);
    club = { no: s.no, founder: s.founder, coins: s.coins, bonus: s.founder ? s.bonus : 0, first: s.first, gifts: s.gifts.map((g) => ({ n: g.n, title: _(g.title) })), unit: _(s.unit), invite: s.invite, invited: s.invited.length, link: s.link };
  }
  const gift = club && w.gift && Date.now() < Date.parse(w.gift.until) && !(entry.gifts && entry.gifts[w.gift.id]) ? { coins: w.gift.coins, title: w.gift.title, text: w.gift.text } : null;
  const invited = club ? club.invited : 0, group = GROUP_RE.test(String(saved.group || '')) ? saved.group : '';
  const q = questsOf(w, { entry, player, invited, group }, _);
  const counts = Object.fromEntries(w.roles.map((r) => [r.id, 0]));
  for (const [tg, e] of people) rolesOf(w, e, players.get(tg)).forEach((r) => { counts[r]++; });
  // a link the owner has switched off stays off: opening the page makes no new one
  const link = (await db.listJoinLinks()).find((l) => l.project === w.project && l.form === w.form);
  const out = {
    lang: user.lang, title: w.title, lead: w.lead, manager: user.manager, group,
    roles: w.roles.map((r) => ({ id: r.id, name: r.name, many: r.many, icon: r.icon, color: r.color, sum: r.sum, n: counts[r.id] })),
    people: people.size, helpers: [...players.values()].filter((p) => Array.isArray(p.help) && p.help.length).length,
    cards: [...players.values()].filter((p) => listed(people, p)).length,
    support: w.support, map: mapOf(w, saved),
    me: { name: user.name, joined: !!entry, roles: chosen(w, player), hint: entry ? guess(w, entry.answers) : [], level: levelOf(w, q.xp), quests: q.list, club, gift, form: entry ? { steps: join.ownSteps(join.form(entry.form), entry), answers: entry.answers || {} } : null, card: ownCard(player && player.card), cardHint: entry || user.manager ? cardHint(entry, user) : null, username: user.username, photo: await avatar.urlOf(user.id), help: ((player && player.help) || []).map((h) => ({ kind: h.kind, text: h.text, at: h.at })) },
    form: link ? '/join/' + link.token : '',
  };
  if (user.role === 'owner' && w.cast) out.cast = await castState(raw, saved);
  if (user.manager) {
    const title = {};
    w.roles.forEach((r) => r.quests.forEach((x) => { title[x.id] = x.title; }));
    out.players = [...players.values()].map((p) => {
      const e = people.get(p.tg) || null;
      return {
        name: p.name || (e && e.name) || _('Без имени'), username: p.username || '', roles: rolesOf(w, e, p), at: p.u || '',
        answers: Object.entries(isObj(p.done) ? p.done : {}).filter(([id, v]) => title[id] && v.text).map(([id, v]) => ({ title: title[id], text: v.text })),
        help: (p.help || []).map((h) => ({ kind: (w.support.find((s) => s.id === h.kind) || {}).name || '', text: h.text, at: h.at })),
      };
    }).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  }
  return out;
}

/* ---------- the catalogue ---------- */
// A card is in the catalogue while it is published, not held by the team, and its person is still in the project.
const listed = (people, p) => !!(p.card && p.card.on && !p.card.held && (people.has(p.tg) || p.card.team));
// Where a card is: the city named first in its words, with the point on the map when we know it. A country alone, or a
// city we do not know, is still a place to choose by, without a point.
function placeOf(text) {
  const t = ' ' + String(text || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-яіїєґ-]+/g, ' ');
  let best = null;
  for (const [name, lat, lon, words] of PLACES) for (const k of words) {
    const at = t.indexOf(' ' + k);
    if (at >= 0 && (!best || (lat !== null) > (best.lat !== null) || ((lat !== null) === (best.lat !== null) && at < best.at))) best = { name, lat, lon, at };
  }
  if (best) return best.lat === null ? { name: best.name } : { name: best.name, lat: best.lat, lon: best.lon };
  const own = line(String(text || '').split(/[,(/]/)[0], 40);
  return { name: own ? own[0].toUpperCase() + own.slice(1) : 'Другое место' };
}
// The words of a card, one rule for saving and for showing: [field, how long it may be, may it have several lines].
const WORDS = [['name', 60], ['city', 80], ['does', 80], ['say', 160], ['about', 800, true], ['give', 400, true], ['want', 400, true]];
const wordsOf = (c) => Object.fromEntries(WORDS.map(([k, n, long]) => [k, long ? many(c[k], n) : line(c[k], n)]));
const formatsOf = (v) => (Array.isArray(v) ? v : []).filter(isObj).slice(0, 6).map((x) => ({ n: line(x.n, 100), p: line(x.p, 40) })).filter((x) => x.n);
// What the form of the card starts with. Nothing of it is seen by anybody until the person publishes it.
function cardHint(entry, user) {
  const a = (entry && entry.answers) || {}, one = (v) => (typeof v === 'string' ? v : ''), how = Array.isArray(a['m.2']) ? a['m.2'] : [];
  return Object.assign(wordsOf({ name: one(a['1.1']) || user.name, city: one(a['3.1']), does: one(a['2.2']), about: one(a['4.2']) }), {
    formats: formatsOf([{ n: a['4.1.m1'] && 'Мастер-класс: ' + one(a['4.1.m1']) }, { n: one(a['4.1.r1']) }]), online: how.includes('Онлайн'), offline: how.some((x) => x !== 'Онлайн'), link: '', tg: !!user.username, photo: true });
}
const ownCard = (c) => (c ? Object.assign(wordsOf(c), { on: !!c.on, held: !!c.held, formats: formatsOf(c.formats), online: !!c.online, offline: !!c.offline, link: c.link || '', tg: !!c.tg, photo: !!c.photo }) : null);
function cleanLink(v) {
  let s = String(v || '').trim().slice(0, 300);
  if (!s) return '';
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s;
  let u; try { u = new URL(s); } catch (e) { throw fail(400, 'bad_url'); }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.') || u.username || u.password) throw fail(400, 'bad_url');
  return u.href;
}
async function catalogue(w, user) {
  const [people, players] = await Promise.all([entriesOf(w), playersOf(w)]);
  if (!user.manager && !people.has(user.id)) throw fail(403, 'form_first');
  const list = [...players.values()].filter((p) => listed(people, p) || (user.manager && p.card && p.card.held)).sort((a, b) => String(b.card.at).localeCompare(String(a.card.at)));
  return { people: await Promise.all(list.map(async (p) => {
    const c = p.card, out = Object.assign(wordsOf(c), { id: c.id, place: placeOf(c.city), formats: formatsOf(c.formats), online: !!c.online, offline: !!c.offline, link: c.link || '', username: c.tg ? p.username || '' : '', photo: c.photo ? await avatar.urlOf(p.tg) : '', roles: rolesOf(w, people.get(p.tg), p), me: p.tg === user.id });
    if (user.manager) out.held = !!c.held;
    return out;
  })) };
}

/* ---------- what a person does ---------- */
async function change(w, user, b) {
  const now = new Date().toISOString();
  if (b.op === 'lang') {
    if (!i18n.ok(b.lang)) throw fail(400, 'bad_request');
    await i18n.choose(user.id, b.lang);
    user.lang = b.lang;
    return;
  }
  if (b.op === 'step' || b.op === 'group') {
    if (!user.manager) throw fail(403, 'forbidden');
    if (b.op === 'step') {
      if (!stepsOf(w).some((s) => s.id === b.id) || typeof b.done !== 'boolean') throw fail(400, 'bad_request');
      await db.mutateDoc('worlds', w.project, (d) => Object.assign({}, d, { steps: Object.assign({}, d.steps, { [b.id]: b.done }), u: now, by: user.id }));
    } else {
      const link = String(b.link || '').trim();
      if (link && !GROUP_RE.test(link)) throw fail(400, 'bad_link');
      await db.mutateDoc('worlds', w.project, (d) => Object.assign({}, d, { group: link, u: now, by: user.id }));
    }
    return;
  }
  if (b.op === 'hold') {
    if (!user.manager) throw fail(403, 'forbidden');
    const p = [...(await playersOf(w)).values()].find((x) => x.card && x.card.id === b.id);
    if (!p || typeof b.held !== 'boolean') throw fail(400, 'bad_request');
    await db.mutateDoc('players', pid(w.project, p.tg), (d) => ({ ...d, card: { ...d.card, held: b.held } }));
    return;
  }
  // the form comes first; those who run the project may look around without it
  const entry = (await entriesOf(w)).get(user.id) || null;
  if (!entry && !user.manager) throw fail(409, 'form_first');
  const save = (fn) => db.mutateDoc('players', pid(w.project, user.id), (d) => Object.assign({ project: w.project, tg: user.id, at: now }, d, { name: user.name || d.name || '', username: user.username || d.username || '', u: now }, fn(d)));
  if (b.op === 'answers') {
    if (!entry) throw fail(409, 'form_first');
    await join.editStep(join.form(entry.form), { id: user.id, username: user.username, first_name: user.name }, String(b.step || ''), b.answers);
  } else if (b.op === 'role') {
    const ids = Array.isArray(b.roles) ? [...new Set(b.roles)] : [b.role];
    if (!ids.length || !ids.every((id) => roleById(w, id))) throw fail(400, 'bad_request');
    await save(() => ({ roles: ids, role: ids[0] }));
  } else if (b.op === 'quest') {
    const id = String(b.id || '');
    if (id === 'group') await save((d) => ({ done: Object.assign({}, d.done, { [id]: { at: now } }) }));
    else {
      const text = many(b.text, 1500);
      const cur = await db.getDoc('players', pid(w.project, user.id)), mine = chosen(w, cur && cur.data);
      if (!mine.some((r) => roleById(w, r).quests.some((q) => q.id === id))) throw fail(400, 'bad_request');
      if (text.length < 10) throw fail(400, 'short');
      await save((d) => ({ done: Object.assign({}, d.done, { [id]: { at: (d.done && d.done[id] && d.done[id].at) || now, text } }) }));
    }
  } else if (b.op === 'gift') {
    if (!w.gift || !entry || Date.now() >= Date.parse(w.gift.until)) throw fail(409, 'no_gift');
    await join.give(join.form(entry.form), user.id, w.gift.id, w.gift);
  } else if (b.op === 'card') {
    const c = isObj(b.card) ? b.card : {}, cur = await db.getDoc('players', pid(w.project, user.id));
    if (!chosen(w, cur && cur.data).length) throw fail(409, 'role_first');
    const card = Object.assign(wordsOf(c), { formats: formatsOf(c.formats), online: c.online === true, offline: c.offline === true, link: cleanLink(c.link), tg: c.tg === true && !!user.username, photo: c.photo === true });
    const empty = ['name', 'city', 'does'].filter((k) => card[k].length < 2);
    if (empty.length) throw Object.assign(fail(400, 'card_empty'), { fields: empty });
    // the id in the catalogue is its own: a card does not tell the number of a Telegram account
    await save((d) => ({ card: Object.assign({ id: crypto.randomBytes(8).toString('hex'), at: now }, d.card, card, { on: true, u: now, team: !entry }) }));
    if (card.photo) avatar.soon(user.id);
  } else if (b.op === 'card_off') {
    await save((d) => { if (!d.card) throw fail(400, 'bad_request'); return { card: Object.assign({}, d.card, { on: false }) }; });
  } else if (b.op === 'support') {
    const kind = w.support.find((s) => s.id === b.kind), text = many(b.text, 1000);
    if (!kind) throw fail(400, 'bad_request');
    if (text.length < 3) throw fail(400, 'short');
    await save((d) => {
      const help = Array.isArray(d.help) ? d.help : [];
      if (help.length >= MAX_HELP) throw fail(409, 'enough');
      return { help: help.concat([{ kind: kind.id, text, at: now }]) };
    });
    // the team answers in person: with money nothing is charged here, the person only says what they are ready for
    await join.tell(w.project, user.id, '<b>' + esc(user.name || 'Участник') + '</b>' + (user.username ? ' (@' + esc(user.username) + ')' : '') + ' хочет поддержать «' + esc(w.title) + '»: <b>' + esc(kind.name.toLowerCase()) + '</b>\n\n' + esc(text) + '\n\nОтветьте лично: в профиле человек видит, что команда ему напишет.')
      .catch((e) => console.error('[world] the team was not told:', e.message));
  } else throw fail(400, 'bad_request');
}

/* ---------- a word from the bot ---------- */
// The owner sends the news of the world (`cast` of its file) from the page: a try to themselves, to a chat of the project,
// to the participants. Who has got it is written down one by one, so that pressing again, or a restart in the middle,
// sends it only to those who have not. The team is told in its chat and is left out of the participants' list.
const sending = new Set();
async function audience(w) {
  const team = new Set((await auth.managersOf(w.project)).concat(String(await auth.ownerId())));
  return [...(await entriesOf(w)).values()].filter((d) => !team.has(String(d.tg))).map((d) => ({ tg: String(d.tg), name: d.name || (d.username ? '@' + d.username : 'Без имени') }));
}
const chatsOf = async (w) => (await db.listDocs('chats')).filter((c) => c.data.on !== false && c.data.project === w.project && c.data.tg).map((c) => ({ id: c.id, tg: String(c.data.tg), title: String(c.data.title || 'Чат') }));
const castOf = (w, saved) => { const c = isObj(saved.casts) ? saved.casts[w.cast.id] : null; return { sent: {}, failed: {}, chats: {}, ...(c || {}) }; };
async function castState(w, saved) {
  const c = castOf(w, saved), list = await audience(w);
  return { team: w.cast.team, people: w.cast.people, busy: sending.has(w.project), chats: (await chatsOf(w)).map((x) => ({ id: x.id, title: x.title, at: c.chats[x.id] || '' })),
    total: list.length, sent: list.filter((p) => c.sent[p.tg]).length, failed: list.filter((p) => !c.sent[p.tg] && c.failed[p.tg]).map((p) => p.name) };
}
async function cast(w, user, b, botName) {
  if (user.role !== 'owner') throw fail(403, 'forbidden');
  const text = many(b.text, 3500), saved = ((await db.getDoc('worlds', w.project)) || { data: {} }).data;
  if (!w.cast || !['test', 'chat', 'people'].includes(b.to)) throw fail(400, 'bad_request');
  if (text.length < 10) throw fail(400, 'short');
  const mark = (fn) => db.mutateDoc('worlds', w.project, (d) => { const c = castOf(w, d); fn(c); return { ...d, casts: { ...d.casts, [w.cast.id]: c } }; });
  const group = GROUP_RE.test(String(saved.group || '')) ? [[{ text: 'Войти в группу', url: saved.group }]] : [];
  const own = (_) => ({ inline_keyboard: [[{ text: _('Забрать подарок'), web_app: { url: pageUrl(w.project) } }], [{ text: _('Каталог сети'), web_app: { url: pageUrl(w.project) + '?tab=folk' } }]].concat(group.map((r) => [{ text: _(r[0].text), url: r[0].url }])) });
  // a group takes no web_app button: there it is a link that opens the profile through the bot
  const common = { inline_keyboard: (botName ? [[{ text: 'Открыть профиль', url: 'https://t.me/' + botName + '?start=w_' + w.project }]] : []).concat(group) };
  // a text changed by hand goes out as it was written; the one prepared in the file has its English
  const send = (to, kb, body) => T.tg('sendMessage', { chat_id: to, text: esc(body || text), parse_mode: 'HTML', link_preview_options: { is_disabled: true }, reply_markup: kb });
  if (b.to === 'test') { await send(user.id, b.kind === 'team' ? common : own(String)).catch(() => { throw fail(409, 'not_sent'); }); return; }
  if (sending.has(w.project)) throw fail(409, 'sending');
  sending.add(w.project);
  try {
    if (b.to === 'chat') {
      const chat = (await chatsOf(w)).find((c) => c.id === b.chat);
      if (!chat) throw fail(400, 'bad_request');
      if (castOf(w, saved).chats[chat.id]) throw fail(409, 'already');
      await send(chat.tg, common).catch((e) => { console.error('[world] chat:', e.message); throw fail(409, 'not_sent'); });
      await mark((c) => { c.chats = { ...c.chats, [chat.id]: new Date().toISOString() }; });
      return;
    }
    const was = castOf(w, saved), list = (await audience(w)).filter((p) => !was.sent[p.tg]);
    // the answer does not wait for the whole list: the page asks how it goes
    (async () => {
      for (const p of list) {
        let err = '';
        try { const _ = i18n.tr(await i18n.personal({ id: p.tg }, true)); await send(p.tg, own(_), _(text)); } catch (e) { err = e.message; }
        await mark((c) => { if (err) c.failed = { ...c.failed, [p.tg]: err.slice(0, 200) }; else { c.sent = { ...c.sent, [p.tg]: new Date().toISOString() }; c.failed = { ...c.failed }; delete c.failed[p.tg]; } });
        await new Promise((ok) => setTimeout(ok, 60));
      }
    })().catch((e) => console.error('[world] cast:', e.message)).finally(() => sending.delete(w.project));
    b.kept = true;
  } finally { if (!b.kept) sending.delete(w.project); }
}

/* ---------- routes ---------- */
function routes(app, limiter, bot) {
  app.get('/world/:project', (req, res, next) => {
    if (!worldOf(req.params.project)) return next();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.sendFile(PAGE);
  });
  // Inside Telegram the person is known by initData, whether they are in the dashboard or not; in a browser only a
  // member of the dashboard is, by its session.
  const gate = async (req, res) => {
    const id = String(req.params.project || ''), w = ID_RE.test(id) ? worldOf(id) : null, body = isObj(req.body) ? req.body : {};
    if (!w || !(await db.getDoc('projects', id))) { res.status(404).json({ error: 'no_project' }); return null; }
    const u = auth.checkInitData(body.initData || ''), h = String(req.headers.authorization || '');
    const uid = u ? String(u.id) : h.startsWith('Bearer ') ? auth.verifySession(h.slice(7).trim()) || '' : '';
    if (!uid) { res.status(401).json({ error: 'unauthorized', bot: bot() }); return null; }
    const role = await auth.roleOf(u || { id: uid }), who = u || (role ? await auth.profileOf(uid, role) : {});
    const user = { id: uid, role, projects: role && role !== 'owner' ? await auth.scopeOf(uid) : null, name: u ? auth.fullName(u) : who.name || '', username: who.username || '' };
    user.manager = !!role && auth.manages(user, id);
    user.lang = await i18n.personal(u || { id: uid }, await filled(w, uid));
    return { w, user };
  };
  const json = express.json({ limit: '32kb' });
  const act = (fn, out) => async (req, res, next) => {
    try {
      const g = await gate(req, res); if (!g) return;
      if (fn) await fn(g, req.body);
      res.setHeader('Cache-Control', 'no-store');
      res.json(out ? await out(g.w, g.user) : await stateOf(g.w, g.user, bot()));
    } catch (e) { if (e.http) return res.status(e.http).json({ error: e.code, fields: e.fields }); next(e); }
  };
  app.post('/api/world/:project/state', limiter(120, 60000), json, act());
  app.post('/api/world/:project/people', limiter(60, 60000), json, act(null, catalogue));
  app.post('/api/world/:project/cast', limiter(20, 60000), json, act((g, b) => cast(g.w, g.user, b, bot())));
  app.post('/api/world/:project/change', limiter(60, 60000), json, act((g, b) => change(g.w, g.user, b)));
}

/* ---------- the bot ---------- */
// «/profile» and the link t.me/<bot>?start=w_<project>: a button that opens the world. Without a project, every world
// there is a project for on this server.
// only: 'filled' when the person must have filled in a form of the world: null for anybody else.
async function hello(user, project, only) {
  const list = [];
  for (const w of project ? [worldOf(project)].filter(Boolean) : Object.values(WORLDS)) if (await db.getDoc('projects', w.project)) list.push({ w, in: await filled(w, user.id) });
  const mine = list.filter((x) => x.in);
  if (only ? !mine.length : !list.length) return null;
  const lang = await i18n.personal(user, mine.length > 0), _ = i18n.tr(lang), other = lang === 'en' ? 'ru' : 'en', rows = [];
  for (const x of only ? mine : list) {
    rows.push([{ text: _(x.in ? 'Мой профиль' : 'Открыть') + ' · ' + _(x.w.title), web_app: { url: pageUrl(x.w.project) } }]);
    const group = x.in ? await groupOf(x.w.project) : '';
    if (group) rows.push([{ text: _('Войти в группу'), url: group }]);
  }
  rows.push([{ text: '🌐 ' + i18n.LANGS[other], callback_data: 'wl:' + other + ':' + (project || '') }]);
  if (mine.length && !(await auth.roleOf(user))) menu(user.id, _);
  return { text: _(mine.length ? 'Ваш профиль: роль, баланс, задания, люди сети и карта того, как растёт проект.' : 'Профиль участника открывается после короткой анкеты. По кнопке ниже можно посмотреть проект и заполнить её.') +
    (only === 'text' ? '\n\n' + _('Сообщения в этом чате читает только бот. Команде и участникам пишите в группе сети.') : ''), kb: { inline_keyboard: rows } };
}
// «🌐 English» under that word
async function onLang(user, lang, project) {
  if (!i18n.ok(lang)) return null;
  await i18n.choose(user.id, lang);
  return hello(user, project);
}
// the button beside the input of the bot's chat leads a participant to their profile, not to the dashboard they cannot open
function menu(chat, _) {
  const w = Object.values(WORLDS)[0];
  T.tg('setChatMenuButton', { chat_id: chat, menu_button: { type: 'web_app', text: _('Профиль'), web_app: { url: pageUrl(w.project) } } }).catch(() => {});
}

module.exports = { routes, stateOf, worldOf, serves, guess, placeOf, levelOf, hello, onLang, menu, groupOf, pageUrl };
