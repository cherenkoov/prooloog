'use strict';
// A kit: one page a team works from to put something out (an account to set up, posts to publish, a plan by dates).
// It lives in public/kit/<name>/: index.html is the page, kit.json lists the tasks of the plan, the other files are
// what people copy and download (pictures, video).
//
// What the team marks on the page — who does a task, whether it is done, the names of the team — is kept in the
// server's collection `kits`, one document per kit (id = the name of its folder). The link is the key: whoever has it
// can mark. The name of the one who marks comes from Telegram when the page is opened there, otherwise it is the
// name they typed on the page. The page of the dashboard never reads this collection; a backup carries it.
const fs = require('fs');
const path = require('path');
const express = require('express');
const db = require('./db');
const auth = require('./auth');
const attend = require('./attend');

const ROOT = path.join(__dirname, '..', 'public', 'kit');
const NAME_RE = /^[a-z0-9-]{1,60}$/, FILE_RE = /^[A-Za-z0-9_.-]{1,80}\.(jpg|jpeg|png|webp|mp4|json)$/i, TASK_RE = /^[a-z0-9-]{1,40}$/;
const MAX_TEAM = 12, MAX_LOG = 60;
const one = (s, n) => String(s == null ? '' : s).replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// the tasks of a kit as kit.json lists them; read again when the file changes
const plans = new Map();
function planOf(name) {
  const file = path.join(ROOT, name, 'kit.json');
  let st;
  try { st = fs.statSync(file); } catch (e) { return null; }
  const c = plans.get(name);
  if (c && c.mtime === st.mtimeMs) return c.plan;
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.error('[kit]', name, 'kit.json:', e.message); return null; }
  const plan = { title: one(j.title, 120), project: (Array.isArray(j.project) ? j.project : [j.project]).map((x) => one(x, 80)).filter(Boolean), tasks: new Set((Array.isArray(j.tasks) ? j.tasks : []).map((t) => isObj(t) ? String(t.id) : '').filter((id) => TASK_RE.test(id))) };
  plans.set(name, { mtime: st.mtimeMs, plan });
  return plan;
}

// The project of the dashboard a kit belongs to: kit.json names it ("project": "EcoChakra" or a list of its names);
// the first project whose name is one of them, letter case and ё aside. Its team is the kit's team too.
const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
async function projectOf(plan) {
  if (!plan || !plan.project.length) return null;
  const names = plan.project.map(norm);
  return (await db.listDocs('projects')).find((p) => names.includes(norm(p.data && p.data.name))) || null;
}
// the names of the project's team, as the dashboard knows them: those who went through its form, or whose card says so
async function projectTeam(plan) {
  const p = await projectOf(plan);
  if (!p) return { project: '', names: [] };
  const names = [...new Set((await attend.team(p.id)).map((x) => one(x.name || (x.username ? '@' + x.username : ''), 40)).filter(Boolean))];
  return { project: one(p.data.name, 80), names };
}
const view = (d) => ({ tasks: isObj(d.tasks) ? d.tasks : {}, team: Array.isArray(d.team) ? d.team : [], account: typeof d.account === 'string' ? d.account : '', log: Array.isArray(d.log) ? d.log.slice(-20) : [], at: d.at || '' });
async function stateOf(name) {
  const doc = await db.getDoc('kits', name), pt = await projectTeam(planOf(name));
  return Object.assign(view(doc ? doc.data : {}), { project: pt.project, projectTeam: pt.names });
}

// Who is marking: their Telegram name when the page runs inside Telegram, otherwise the name they gave.
function who(body) {
  const u = auth.checkInitData(body && body.initData);
  if (u) return { name: one(auth.fullName(u) || (u.username ? '@' + u.username : ''), 40) || 'Без имени', tg: true };
  return { name: one(body && body.by, 40) || 'Без имени', tg: false };
}

// One change from the page. Returns the new state, or { error } in the words the page shows.
async function change(name, plan, body, by) {
  const at = new Date().toISOString(), pt = await projectTeam(plan);
  let err = null;
  const next = await db.mutateDoc('kits', name, (d) => {
    const s = view(d);
    s.log = Array.isArray(d.log) ? d.log : [];
    const note = (text) => { s.log.push({ at, by: by.name, text: one(text, 200) }); s.log = s.log.slice(-MAX_LOG); };
    if (body.op === 'mark') {
      const id = String(body.task || '');
      if (!plan.tasks.has(id)) { err = 'Такой задачи нет в плане'; return d; }
      const t = isObj(s.tasks[id]) ? s.tasks[id] : {};
      if (typeof body.done === 'boolean' && body.done !== !!t.done) { t.done = body.done; note((body.done ? 'Сделано: ' : 'Снова в работе: ') + id); }
      if (typeof body.who === 'string') {
        const w = one(body.who, 40);
        if (w && !s.team.includes(w) && !pt.names.includes(w)) { err = 'Сначала добавьте этого человека в команду'; return d; }
        if (w !== (t.who || '')) { t.who = w; note((w ? 'Ответственный ' + w + ': ' : 'Без ответственного: ') + id); }
      }
      t.at = at; t.by = by.name;
      s.tasks[id] = t;
    } else if (body.op === 'team') {
      const add = one(body.add, 40), del = one(body.remove, 40);
      if (add) {
        if (s.team.includes(add) || pt.names.includes(add)) { err = 'Такое имя уже есть'; return d; }
        if (s.team.length >= MAX_TEAM) { err = 'В команде уже ' + MAX_TEAM + ' человек'; return d; }
        s.team.push(add); note('В команду добавлен(а) ' + add);
      } else if (del) {
        if (pt.names.includes(del)) { err = 'Этот человек в команде проекта «' + pt.project + '»: убрать его можно в дэшборде'; return d; }
        if (!s.team.includes(del)) { err = 'Такого имени нет'; return d; }
        s.team = s.team.filter((x) => x !== del);
        Object.values(s.tasks).forEach((t) => { if (isObj(t) && t.who === del) t.who = ''; });
        note('Из команды убран(а) ' + del);
      } else { err = 'Нужно имя'; return d; }
    } else if (body.op === 'account') {
      // the account the team already has: its @name, written once so that everybody sees which one it is
      const u = String(body.username == null ? '' : body.username).trim().replace(/^@/, '').replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/\/.*$/, '');
      if (u && !/^[A-Za-z0-9._]{1,30}$/.test(u)) { err = 'Имя аккаунта: латинские буквы, цифры, точка и подчёркивание, до 30 знаков'; return d; }
      if (u !== s.account) { s.account = u; note(u ? 'Аккаунт: @' + u : 'Имя аккаунта убрано'); }
    } else { err = 'Непонятное действие'; return d; }
    s.at = at;
    return s;
  });
  return err ? { error: err } : Object.assign(view(next.data), { project: pt.project, projectTeam: pt.names });
}

function routes(app, limiter) {
  const folder = (req, res, next) => {
    const name = String(req.params.name);
    if (!NAME_RE.test(name) || !fs.existsSync(path.join(ROOT, name, 'index.html'))) return next('route');
    req.kit = name;
    next();
  };
  app.get('/kit/:name', folder, (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.sendFile(path.join(ROOT, req.kit, 'index.html'));
  });
  app.get('/kit/:name/state', folder, async (req, res, next) => {
    try { res.setHeader('Cache-Control', 'no-store'); res.json(await stateOf(req.kit)); } catch (e) { next(e); }
  });
  app.post('/kit/:name/state', limiter(120, 60000), folder, express.json({ limit: '16kb' }), async (req, res, next) => {
    try {
      const plan = planOf(req.kit);
      if (!plan) return res.status(404).json({ error: 'Плана нет' });
      const body = isObj(req.body) ? req.body : {};
      const r = await change(req.kit, plan, body, who(body));
      if (r.error) return res.status(400).json(r);
      res.json(r);
    } catch (e) { next(e); }
  });
  // pictures and video of the kit; ?dl=1 asks the browser to save the file instead of showing it
  app.get('/kit/:name/:file', folder, (req, res, next) => {
    const file = String(req.params.file);
    if (!FILE_RE.test(file)) return next();
    if (req.query.dl) res.attachment(file);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.sendFile(path.join(ROOT, req.kit, file), (e) => { if (e && !res.headersSent) next(); });
  });
}

module.exports = { routes, planOf, change, stateOf, NAME_RE };
