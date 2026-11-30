'use strict';
// A master's project (project.master.on): a project for one person who receives clients — a coach, a consultant,
// someone who leads practices. Its page shows only what a master needs (sessions, booking, the form before a session,
// settings) and its calls are made on the master's own accounts: Google Meet and Zoom are signed in to per project,
// never borrowed from the owner of the server.
//
// project.master: {on, min (minutes of a session), gap (minutes between sessions), tz, call: 'meet' | 'zoom' | 'link',
//   link (the master's own standing link), hours: {'1'..'7': {on, from, to}} (1 is Monday), calendar: 'google' | 'apple' | 'notion' | ''}
const express = require('express');
const db = require('./db');
const auth = require('./auth');
const google = require('./google');
const zoom = require('./zoom');
const T = require('./telegram');

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const isOn = (d) => !!(d && d.master && d.master.on);
const DEFAULTS = { min: 60, gap: 15, call: 'meet', link: '', tz: '', calendar: '' };
function settings(d) {
  const m = Object.assign({}, DEFAULTS, (d && d.master) || {});
  m.min = Math.max(15, Math.min(480, Math.round(+m.min) || 60));
  m.gap = Math.max(0, Math.min(120, Math.round(+m.gap) || 0));
  if (!['meet', 'zoom', 'link'].includes(m.call)) m.call = 'meet';
  return m;
}
const gWho = (pid) => 'p:' + pid;

// Calendars a master can connect, in the order they are offered. Google shares the master's Google sign-in.
async function calendars(pid) {
  const g = await google.status(gWho(pid));
  return [
    { id: 'google', name: 'Google Calendar', state: g.calendar ? 'connected' : g.configured ? 'ready' : 'unavailable', how: 'Входом в Google: тем же, что и для Meet' },
    { id: 'apple', name: 'Apple Calendar (iCloud)', state: 'soon', how: 'Apple ID и пароль приложения с appleid.apple.com' },
    { id: 'notion', name: 'Notion', state: 'soon', how: 'Входом в Notion и выбором базы с датами' },
  ];
}
const view = (s) => ({ configured: s.configured, connected: s.connected, broken: s.broken, at: s.at, email: s.email || '' });
async function overview(pid) {
  return { google: view(await google.status(gWho(pid))), zoom: view(await zoom.status(pid)), calendars: await calendars(pid) };
}

// The room of a session in a master's project, on the master's own account. null when the master has not connected one.
async function room(pid, d, e, tz) {
  const m = settings(d);
  if (e.call === 'meet' && await google.on(gWho(pid))) { const r = await google.room(gWho(pid)); return { link: r.link, meetId: r.id }; }
  if (e.call === 'zoom' && await zoom.on(pid)) { const r = await zoom.room(pid, e, m.tz || tz, m.min); return { link: r.link, zoomId: r.id }; }
  return null;
}
// Who hears that a master's sign-in stopped working: the coordinators of the project, or the owner when there are none.
async function tell(pid, text) {
  let to = await auth.managersOf(pid).catch(() => []);
  if (!to.length) { const o = await auth.ownerId(); to = o ? [o] : []; }
  for (const id of to) await T.tg('sendMessage', { chat_id: id, text }).catch(() => {});
}

// After a sign-in: the one who started it hears how it went.
async function connected(svc, pid, by) {
  const p = await db.getDoc('projects', pid), name = p ? String(p.data.name || '') : '';
  const what = svc === 'zoom' ? 'Zoom подключён: встречи сессий создаются на твоём аккаунте Zoom.' : 'Google подключён: комнаты Meet для сессий создаются на твоём аккаунте, календарь готов к записи.';
  if (by) await T.tg('sendMessage', { chat_id: by, text: (name ? 'Проект «' + name + '». ' : '') + what }).catch(() => {});
}

function router() {
  const r = express.Router();
  const one = async (req, res) => {
    const id = String(req.params.project || ''), p = ID_RE.test(id) ? await db.getDoc('projects', id) : null;
    if (!p) { res.status(404).json({ error: 'no_project' }); return null; }
    if (!auth.manages(req.user, p.id)) { res.status(403).json({ error: 'forbidden' }); return null; }
    return p;
  };
  r.get('/:project', auth.guard('manage'), async (req, res) => {
    const p = await one(req, res); if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(Object.assign({ on: isOn(p.data) }, await overview(p.id)));
  });
  // {svc: 'google' | 'zoom'} → {url}: the sign-in page of the service. It comes back to /api/google|zoom/callback.
  r.post('/:project/connect', auth.guard('manage'), async (req, res) => {
    const p = await one(req, res); if (!p) return;
    const svc = String((req.body && req.body.svc) || '');
    if (svc !== 'google' && svc !== 'zoom') return res.status(400).json({ error: 'bad_service' });
    if (!isOn(p.data)) return res.status(409).json({ error: 'not_master' });
    if (svc === 'google' ? !google.configured() : !zoom.configured()) return res.status(409).json({ error: 'not_configured' });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ url: svc === 'google' ? await google.startUrl(gWho(p.id), req.user.id) : await zoom.startUrl(p.id, req.user.id) });
  });
  r.delete('/:project/connect', auth.guard('manage'), async (req, res) => {
    const p = await one(req, res); if (!p) return;
    const svc = String(req.query.svc || '');
    if (svc === 'google') await google.disconnect(gWho(p.id));
    else if (svc === 'zoom') await zoom.disconnect(p.id);
    else return res.status(400).json({ error: 'bad_service' });
    res.json(Object.assign({ on: isOn(p.data) }, await overview(p.id)));
  });
  return r;
}

module.exports = { isOn, settings, DEFAULTS, room, tell, connected, calendars, overview, router, gWho };
