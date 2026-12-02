'use strict';
// The page of a project: /p/<project>. One place where everybody of the project's team finds what is theirs in it,
// instead of a dozen links in the chat. What the page shows depends on who opens it:
//
// - the owner and the project's coordinators: everything, with what waits for them (messages for review, answers to
//   documents), the desk of the team form, the links of the onboarding and the invitation, the invoices;
// - an editor (works in the project): the publishing kits, the map, the documents to answer, the tasks and meetings;
// - a viewer: the same to look at.
// Somebody outside the team (a guest who came by a kit's link, a client with an invoice) never gets this page:
// they keep the one page they were given.
//
// A project has many pages. Most of them the page finds by itself: kits whose kit.json names the project (and, with
// "roles", who sees them), the map, the documents and invoices, the desk, the onboarding. Those who run the project
// add their own: a title, a link and who sees it. These are kept in the server's collection `hubs`, one document per
// project (id = the project's id); the page of the dashboard never reads it, a backup carries it.
//
// The page opens inside Telegram (/project at the bot, initData) or in a browser with the session of the dashboard.
const path = require('path');
const express = require('express');
const cfg = require('./config');
const db = require('./db');
const auth = require('./auth');
const clock = require('./clock');
const join = require('./join');
const kit = require('./kit');
const desk = require('./desk');

const PAGE = path.join(__dirname, '..', 'public', 'hub.html');
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/, PAGE_RE = /^h[a-z0-9]{4,24}$/;
const ROLES = ['owner', 'manager', 'editor', 'viewer'], TEAM = ROLES, LEADS = ['owner', 'manager'];
const LABEL = { owner: 'Владелец', manager: 'Координатор', editor: 'Участник команды', viewer: 'Наблюдатель' };
const MAX_PAGES = 30;
const one = (s, n) => String(s == null ? '' : s).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const pageUrl = (project) => cfg.baseUrl + '/p/' + encodeURIComponent(project);

// The role of this person in this project, or null when the project is not theirs.
// A coordinator of other projects who sees this one as well (it cannot happen today) would be an editor here.
function roleIn(user, project) {
  if (!user) return null;
  if (user.role === 'owner') return 'owner';
  if (Array.isArray(user.projects) && !user.projects.includes(project)) return null;
  if (user.role === 'manager') return auth.manages(user, project) ? 'manager' : 'editor';
  return user.role === 'editor' ? 'editor' : 'viewer';
}

// the pages those who run the project added by hand
const cleanRoles = (v) => { const r = (Array.isArray(v) ? v : []).filter((x) => ROLES.includes(x)); return r.length ? [...new Set(r.concat(LEADS))] : TEAM.slice(); };
const okLink = (u) => /^https:\/\/[^\s<>"]{3,500}$/i.test(u) || /^\/[A-Za-z0-9/_?=&#%.~-]{0,300}$/.test(u);
async function ownPages(project) {
  const d = await db.getDoc('hubs', project);
  return (d && Array.isArray(d.data.pages) ? d.data.pages : []).filter((x) => isObj(x) && PAGE_RE.test(String(x.id)));
}

// Everything the page shows, cut to the role. bot: the bot's name, for the links that open only in Telegram.
async function viewOf(project, user, botName) {
  const p = await db.getDoc('projects', project);
  const role = p ? roleIn(user, project) : null;
  if (!role) return null;
  const lead = LEADS.includes(role), sees = (roles) => (roles || TEAM).includes(role);
  const tme = (start) => (botName ? 'https://t.me/' + botName + '?start=' + start : '');
  const sections = { work: [], docs: [], team: [], own: [] };

  // the desk of the team form: the people who filled it in and the tasks of that work
  if (lead && join.teamFormOf(project)) sections.work.push({ kind: 'desk', title: 'Рабочий стол анкет', sub: 'Все, кто заполнил анкету команды: написать, этапы, задачи', url: '/desk/' + encodeURIComponent(project) });

  // publishing kits that name this project
  for (const name of kit.names()) {
    const plan = kit.planOf(name);
    if (!plan || !plan.project || !sees(plan.roles)) continue;
    const kp = await kit.projectOf(plan).catch(() => null);
    if (!kp || kp.id !== project) continue;
    let sub = 'Тексты, картинки и контент-план';
    if (plan.tasks.size) {
      const st = await kit.stateOf(name), done = [...plan.tasks].filter((id) => st.tasks[id] && st.tasks[id].done).length;
      sub = 'Контент-план: готово ' + done + ' из ' + plan.tasks.size;
    }
    sections.work.push({ kind: 'kit', title: plan.title || name, sub, url: '/kit/' + name });
  }

  // the map of the project: opens only inside Telegram, so that every answer has a name
  for (const m of await db.listDocs('maps')) {
    if (!m.data || m.data.project !== project || !m.data.token) continue;
    sections.work.push({ kind: 'map', title: (m.data.def && m.data.def.title) || 'Карта проекта', sub: 'Обзор, опрос и обучение для команды', url: '/m/' + m.data.token, tg: tme('mp_' + m.data.token) });
  }

  // documents the team answers; invoices are for clients, so only those who run the project see them
  for (const o of await db.listDocs('offers')) {
    if (!o.data || o.data.project !== project || !o.data.token) continue;
    const inv = o.data.kind === 'invoice';
    if (inv && !lead) continue;
    const answers = Array.isArray(o.data.answers) ? o.data.answers : [];
    const yes = answers.filter((a) => a && (a.kind === 'yes' || a.kind === 'paid')).length, ask = answers.filter((a) => a && a.kind === 'ask').length;
    const sub = lead ? (inv ? 'Счёт · оплату отметили: ' + yes : 'Согласны: ' + yes + (ask ? ' · вопросов: ' + ask : '')) : 'Документ на согласование';
    sections.docs.push({ kind: inv ? 'invoice' : 'offer', title: o.data.title || 'Документ', sub, url: '/o/' + o.data.token, tg: tme('of_' + o.data.token), at: o.data.at || '' });
  }
  sections.docs.sort((a, b) => String(b.at).localeCompare(String(a.at)));

  // the onboarding and the invitation: links to hand out, for those who run the project
  if (lead && botName) {
    const team = join.teamFormOf(project), card = join.cardFormOf(project), links = (await db.listJoinLinks()).filter((l) => l.project === project);
    for (const l of links) {
      const f = team && l.form === team.id ? team : card && l.form === card.id ? card : null;
      if (!f) continue;
      sections.team.push({ kind: f === team ? 'join' : 'invite', title: f === team ? 'Анкета команды' : 'Приглашение для гостей', sub: '«' + one(f.title, 80) + '»: ссылку можно переслать', url: join.url(botName, l.token), copy: true });
    }
  }

  // the pages added by hand
  for (const x of await ownPages(project)) {
    if (!lead && !sees(x.roles)) continue; // those who run the project see every page
    sections.own.push({ kind: 'link', id: x.id, title: x.title, sub: x.note || '', url: x.url, roles: lead ? x.roles : undefined });
  }

  // what is going on: the open tasks and the next meetings, for everybody of the team
  const tz = await clock.appTz(), today = clock.parts(Date.now(), tz).d;
  const tasks = (await db.listDocs('tasks')).filter((t) => t.data && t.data.project === project && t.data.status !== 'done')
    .map((t) => ({ title: one(t.data.title, 160), due: /^\d{4}-\d{2}-\d{2}$/.test(t.data.due || '') ? t.data.due : '', doing: t.data.status === 'doing' }))
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
  const events = [];
  for (const e of await db.listDocs('events')) {
    const d = e.data || {};
    if (d.project !== project || !/^\d{4}-\d{2}-\d{2}$/.test(d.date || '')) continue;
    let day = d.date;
    if (d.repeat === 'weekly' && day < today) { const t = new Date(today + 'T00:00:00Z'), w = new Date(day + 'T00:00:00Z').getUTCDay(); t.setUTCDate(t.getUTCDate() + ((w - t.getUTCDay() + 7) % 7)); day = t.toISOString().slice(0, 10); }
    if (day < today) continue;
    events.push({ title: one(d.title, 160), date: day, time: /^\d{2}:\d{2}$/.test(d.time || '') ? d.time : '', weekly: d.repeat === 'weekly' });
  }
  events.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));

  const out = {
    project: { id: project, name: one(p.data.name, 120) || 'Проект', status: p.data.status || '', area: one(p.data.area, 80), next: one(p.data.next, 300) },
    role, label: LABEL[role], lead, today,
    dashboard: '/?project=' + encodeURIComponent(project),
    sections: [
      { key: 'work', title: 'Для работы', items: sections.work },
      { key: 'docs', title: 'Документы', items: sections.docs },
      { key: 'team', title: 'Анкеты и приглашения', items: sections.team },
      { key: 'own', title: 'Свои страницы', items: sections.own },
    ].filter((s) => s.items.length || (s.key === 'own' && lead)),
    tasks: { open: tasks.length, list: tasks.slice(0, 6) },
    events: events.slice(0, 5),
  };
  if (lead) {
    const msgs = (await db.listDocs('messages')).filter((m) => m.data && m.data.project === project && m.data.review === 'pending');
    out.review = msgs.length;
    out.roles = ROLES.map((r) => ({ id: r, label: LABEL[r] }));
  }
  return out;
}

// A change from those who run the project: add or remove a page of their own.
async function change(project, user, body) {
  if (!LEADS.includes(roleIn(user, project))) return { status: 403, error: 'Свои страницы добавляют владелец и координаторы проекта' };
  let err = null;
  await db.mutateDoc('hubs', project, (d) => {
    const pages = (Array.isArray(d.pages) ? d.pages : []).filter((x) => isObj(x) && PAGE_RE.test(String(x.id)));
    if (body.op === 'add') {
      const title = one(body.title, 80), url = one(body.url, 500), note = one(body.note, 160);
      if (!title) { err = 'Нужно название'; return d; }
      if (!okLink(url)) { err = 'Ссылка должна начинаться с https:// или с / (страница этого сервера)'; return d; }
      if (pages.length >= MAX_PAGES) { err = 'Страниц уже ' + MAX_PAGES; return d; }
      pages.push({ id: 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title, url, note, roles: cleanRoles(body.roles), at: new Date().toISOString(), by: String(user.id) });
    } else if (body.op === 'remove') {
      const n = pages.length;
      const left = pages.filter((x) => x.id !== String(body.id || ''));
      if (left.length === n) { err = 'Такой страницы нет'; return d; }
      return Object.assign({}, d, { pages: left });
    } else { err = 'Непонятное действие'; return d; }
    return Object.assign({}, d, { pages });
  });
  return err ? { status: 400, error: err } : { ok: true };
}

function routes(app, limiter, botName) {
  app.get('/p/:project', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.sendFile(PAGE);
  });
  const json = express.json({ limit: '16kb' });
  const gate = async (req, res) => {
    const id = String(req.params.project || '');
    if (!ID_RE.test(id)) { res.status(404).json({ error: 'no_project' }); return null; }
    const user = await desk.userOf(req);
    if (!user) { res.status(401).json({ error: 'unauthorized' }); return null; }
    return { id, user };
  };
  app.post('/api/hub/:project', limiter(120, 60000), json, async (req, res, next) => {
    try {
      const g = await gate(req, res);
      if (!g) return;
      // those who run the project may look at the page as a member or a viewer sees it ({ as: 'editor' | 'viewer' })
      const as = isObj(req.body) && ['editor', 'viewer'].includes(req.body.as) ? req.body.as : '';
      const lead = LEADS.includes(roleIn(g.user, g.id));
      const v = await viewOf(g.id, as && lead ? { id: g.user.id, role: as, projects: [g.id] } : g.user, botName());
      if (!v) return res.status(404).json({ error: 'no_project' });
      if (lead) { v.canPreview = true; v.preview = as; }
      res.setHeader('Cache-Control', 'no-store');
      res.json(v);
    } catch (e) { next(e); }
  });
  app.post('/api/hub/:project/page', limiter(60, 60000), json, async (req, res, next) => {
    try {
      const g = await gate(req, res);
      if (!g) return;
      if (!(await db.getDoc('projects', g.id)) || !roleIn(g.user, g.id)) return res.status(404).json({ error: 'no_project' });
      const r = await change(g.id, g.user, isObj(req.body) ? req.body : {});
      if (r.error) return res.status(r.status).json({ error: r.error });
      res.json(await viewOf(g.id, g.user, botName()));
    } catch (e) { next(e); }
  });
}

module.exports = { routes, viewOf, change, roleIn, pageUrl, LABEL };
