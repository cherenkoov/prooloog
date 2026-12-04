'use strict';
// A master's project (project.master.on): a project for one person who receives clients — a coach, a consultant,
// someone who leads practices. Its page shows only what a master needs (sessions, booking, the form before a session,
// settings) and its calls are made on the master's own accounts: Google Meet and Zoom are signed in to per project,
// never borrowed from the owner of the server.
//
// project.master: {on, min (minutes of a session), gap (minutes between sessions), tz, call: 'meet' | 'zoom' | 'link',
//   link (the master's own standing link), hours: {'1'..'7': {on, from, to}} (1 is Monday), calendar: 'google' | 'apple' | 'notion' | '',
//   lead (minutes from now before the first free slot), named (false until the master names a project made by an invite)}
// Kept on the server only (kv), never in the project: master.ical.<project> {url, at, ok, err, n} — the secret iCal
// address of the master's calendar; master.feed.<project> {ver} — the version of the calendar link of the sessions.
const express = require('express');
const db = require('./db');
const auth = require('./auth');
const google = require('./google');
const zoom = require('./zoom');
const T = require('./telegram');
const crypto = require('crypto');
const cfg = require('./config');
const clock = require('./clock');
const ical = require('./ical');

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const isOn = (d) => !!(d && d.master && d.master.on);
const DEFAULTS = { min: 60, gap: 15, call: 'meet', link: '', tz: '', calendar: '', lead: 120 };
function settings(d) {
  const m = Object.assign({}, DEFAULTS, (d && d.master) || {});
  m.min = Math.max(15, Math.min(480, Math.round(+m.min) || 60));
  m.gap = Math.max(0, Math.min(120, Math.round(+m.gap) || 0));
  m.lead = Math.max(0, Math.min(10080, Math.round(+m.lead) || 0));
  if (!['meet', 'zoom', 'link'].includes(m.call)) m.call = 'meet';
  const h = {};
  for (const k of ['1', '2', '3', '4', '5', '6', '7']) {
    const o = (m.hours && m.hours[k]) || {}, ok = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t || '');
    h[k] = { on: o.on === undefined ? +k <= 5 : !!o.on, from: ok(o.from) ? o.from : '10:00', to: ok(o.to) ? o.to : '18:00' };
  }
  m.hours = h;
  return m;
}
const gWho = (pid) => 'p:' + pid;

// Calendars a master can connect, in the order they are offered. Any calendar that gives an iCal address works without
// keys (Google, Apple iCloud, Outlook); Google also by sign-in when the server has Google keys.
async function calendars(pid) {
  const g = await google.status(gWho(pid)), c = await icalState(pid);
  return [
    { id: 'ical', name: 'Google, Apple или Outlook по ссылке iCal', state: c.url ? (c.ok ? 'connected' : 'error') : 'ready', how: 'Секретный адрес календаря в формате iCal' },
    { id: 'google', name: 'Google Calendar входом в Google', state: g.calendar ? 'connected' : g.configured ? 'ready' : 'unavailable', how: 'Тем же входом, что и для Meet' },
    { id: 'notion', name: 'Notion', state: 'soon', how: 'Входом в Notion и выбором базы с датами' },
  ];
}
const view = (s) => ({ configured: s.configured, connected: s.connected, broken: s.broken, at: s.at, email: s.email || '' });
async function overview(pid) {
  const c = await icalState(pid);
  return { google: view(await google.status(gWho(pid))), zoom: view(await zoom.status(pid)), calendars: await calendars(pid),
    ical: { set: !!c.url, shown: c.url ? ical.masked(c.url) : '', ok: !!c.ok, err: c.err || '', at: c.at || '', n: +c.n || 0 }, feed: await feedUrl(pid) };
}

/* ---------- the master's calendar by its iCal address ---------- */
const icalState = async (pid) => (await db.kvGet('master.ical.' + pid)) || {};
const cache = new Map();
// Busy times of the master's own calendar between two moments. The calendar is read at most every 5 minutes.
async function calBusy(pid, from, to, tz, fresh) {
  const c = await icalState(pid);
  if (!c.url) return [];
  let hit = cache.get(pid);
  if (fresh || !hit || hit.url !== c.url || Date.now() - hit.at > 5 * 60000) {
    try {
      const text = await ical.download(c.url);
      hit = { url: c.url, at: Date.now(), text };
      cache.set(pid, hit);
      if (!c.ok || c.err) await db.kvSet('master.ical.' + pid, Object.assign({}, c, { ok: true, err: '', at: new Date().toISOString() }));
    } catch (e) {
      await db.kvSet('master.ical.' + pid, Object.assign({}, c, { ok: false, err: String(e.message).slice(0, 160), at: new Date().toISOString() }));
      if (!hit || hit.url !== c.url) throw e;
    }
  }
  return ical.busy(hit.text, from, to, tz);
}
// Save (or with '' remove) the address. It is checked at once: a calendar that cannot be read is not kept.
async function setIcal(pid, raw) {
  cache.delete(pid);
  if (!raw) { await db.kvSet('master.ical.' + pid, {}); return { ok: true }; }
  const url = ical.clean(raw);
  if (!url) return { error: 'bad_url' };
  let text;
  try { text = await ical.download(url); } catch (e) { return { error: 'unreadable', detail: String(e.message).slice(0, 160) }; }
  const n = ical.parse(text, 'UTC').length;
  await db.kvSet('master.ical.' + pid, { url, ok: true, err: '', at: new Date().toISOString(), n });
  cache.set(pid, { url, at: Date.now(), text });
  return { ok: true, n };
}

/* ---------- free time ---------- */
// The sessions already in the project, as busy times of the session's length (repeating ones by their repeat).
async function sessionsBusy(pid, from, to, m) {
  const tz = await clock.appTz(), out = [], len = m.min * 60000;
  for (const d of await db.listDocs('events')) {
    const e = d.data;
    if (e.project !== pid || !/^\d{4}-\d{2}-\d{2}$/.test(e.date || '') || !/^\d{2}:\d{2}$/.test(e.time || '') || e.cancelled) continue;
    const s0 = clock.wallToMs(e.date, e.time, tz), step = e.repeat === 'daily' ? 86400000 : e.repeat === 'weekly' ? 7 * 86400000 : 0;
    if (!step) { if (s0 < to && s0 + len > from) out.push({ s: s0, e: s0 + len }); continue; }
    for (let k = Math.max(0, Math.floor((from - s0) / step)), s = s0 + k * step; s < to && k < 1000; k++, s = s0 + k * step) if (s + len > from && s >= s0) out.push({ s, e: s + len });
  }
  return out;
}
// Free slots for a client: by the master's days and hours, a session's length, a break around every busy time,
// not sooner than `lead` minutes from now. [{d, t, at}] in the master's zone, at in ms.
async function slots(pid, d, days, now) {
  const m = settings(d), tz = m.tz || await clock.appTz(), out = [];
  now = now || Date.now();
  days = Math.max(1, Math.min(60, +days || 14));
  const first = clock.parts(now, tz).d, from = now, to = now + (days + 1) * 86400000;
  let busy = await sessionsBusy(pid, from - 86400000, to, m);
  let calErr = '';
  try { busy = busy.concat(await calBusy(pid, from - 86400000, to, tz)); } catch (e) { calErr = e.message; }
  const len = m.min * 60000, gap = m.gap * 60000, step = Math.max(15, m.min + m.gap) * 60000, start = now + m.lead * 60000;
  const base = Date.parse(first + 'T00:00:00Z');
  for (let i = 0; i < days; i++) {
    const day = new Date(base + i * 86400000).toISOString().slice(0, 10), wd = String(((new Date(base + i * 86400000).getUTCDay() + 6) % 7) + 1), h = m.hours[wd];
    if (!h.on || h.to <= h.from) continue;
    const end = clock.wallToMs(day, h.to, tz);
    for (let s = clock.wallToMs(day, h.from, tz); s + len <= end; s += step) {
      if (s < start) continue;
      if (busy.some((b) => s < b.e + gap && s + len + gap > b.s)) continue;
      out.push({ d: day, t: clock.parts(s, tz).t, at: s });
    }
  }
  return { tz, min: m.min, slots: out, calendar: calErr ? 'error' : (await icalState(pid)).url ? 'ok' : 'none' };
}

/* ---------- the calendar link of the sessions: the master subscribes to it in any calendar app ---------- */
async function feedVer(pid) { const f = await db.kvGet('master.feed.' + pid); return (f && +f.ver) || 1; }
const feedSig = (pid, ver) => crypto.createHmac('sha256', cfg.sessionSecret).update('feed:' + pid + ':' + ver).digest('base64url').slice(0, 32);
async function feedUrl(pid) { return cfg.baseUrl + '/cal/' + encodeURIComponent(pid) + '/' + feedSig(pid, await feedVer(pid)) + '.ics'; }
async function newFeed(pid) { await db.kvSet('master.feed.' + pid, { ver: (await feedVer(pid)) + 1 }); return feedUrl(pid); }
const icsText = (s) => String(s || '').replace(/[\\;,]/g, (c) => '\\' + c).replace(/\r?\n/g, '\\n');
const icsTime = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
function fold(line) { const out = []; while (Buffer.byteLength(line) > 74) { let n = 74; while (Buffer.byteLength(line.slice(0, n)) > 74) n--; out.push(line.slice(0, n)); line = ' ' + line.slice(n); } out.push(line); return out.join('\r\n'); }
async function feed(req, res) {
  const pid = String(req.params.project || ''), sig = String(req.params.sig || '').replace(/\.ics$/, '');
  const p = ID_RE.test(pid) ? await db.getDoc('projects', pid) : null;
  const good = p && isOn(p.data) && sig.length === 32 && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(feedSig(pid, await feedVer(pid))));
  if (!good) return res.status(404).type('text').send('not found');
  const m = settings(p.data), tz = await clock.appTz(), since = Date.now() - 60 * 86400000, L = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Prooloog//Master//RU', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:' + icsText('Prooloog: ' + (p.data.name || 'сессии')), 'X-PUBLISHED-TTL:PT15M', 'REFRESH-INTERVAL;VALUE=DURATION:PT15M'];
  const stamp = icsTime(Date.now());
  for (const d of await db.listDocs('events')) {
    const e = d.data;
    if (e.project !== pid || e.cancelled || !/^\d{4}-\d{2}-\d{2}$/.test(e.date || '') || !/^\d{2}:\d{2}$/.test(e.time || '')) continue;
    const s = clock.wallToMs(e.date, e.time, tz);
    if (!e.repeat && s < since) continue;
    L.push('BEGIN:VEVENT', 'UID:' + d.id + '@prooloog', 'DTSTAMP:' + stamp, 'DTSTART:' + icsTime(s), 'DTEND:' + icsTime(s + m.min * 60000), 'SUMMARY:' + icsText(e.title || 'Сессия'));
    if (e.repeat === 'daily' || e.repeat === 'weekly') L.push('RRULE:FREQ=' + e.repeat.toUpperCase());
    if (e.link) L.push('URL:' + icsText(e.link), 'LOCATION:' + icsText(e.link));
    if (e.note || e.link) L.push('DESCRIPTION:' + icsText([e.note, e.link].filter(Boolean).join('\n')));
    L.push('END:VEVENT');
  }
  L.push('END:VCALENDAR');
  res.setHeader('Cache-Control', 'no-store');
  res.type('text/calendar; charset=utf-8').send(L.map(fold).join('\r\n') + '\r\n');
}

/* ---------- a master's own project from an invite ---------- */
// The invite «Ссылка для мастера»: the person gets a new project of their own (a master's) and coordinates it.
async function makeProject(from) {
  const id = 'm' + crypto.randomBytes(6).toString('base64url').replace(/[^A-Za-z0-9]/g, 'x');
  const name = (String(auth.fullName(from) || from.username || 'Мастер').trim() || 'Мастер').slice(0, 80);
  const all = await db.listDocs('projects'), order = all.reduce((x, p) => Math.max(x, +p.data.order || 0), 0) + 1;
  const d = await db.setDoc('projects', id, { name, status: 'active', area: 'Мастера', order, master: { on: true, named: false }, u: new Date().toISOString() });
  return d;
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
  // The master's calendar by its iCal address: {url} saves it (checked at once), {url: ''} removes it.
  r.put('/:project/ical', auth.guard('manage'), async (req, res) => {
    const p = await one(req, res); if (!p) return;
    const out = await setIcal(p.id, String((req.body && req.body.url) || '').trim());
    if (out.error) return res.status(400).json(out);
    res.json(Object.assign({ on: isOn(p.data) }, await overview(p.id)));
  });
  // Free slots for the coming days, as a client will see them
  r.get('/:project/slots', auth.guard('manage'), async (req, res) => {
    const p = await one(req, res); if (!p) return;
    res.setHeader('Cache-Control', 'no-store');
    res.json(await slots(p.id, p.data, +req.query.days || 14));
  });
  // A new calendar link of the sessions: the old one stops working
  r.post('/:project/feed', auth.guard('manage'), async (req, res) => {
    const p = await one(req, res); if (!p) return;
    await newFeed(p.id);
    res.json(Object.assign({ on: isOn(p.data) }, await overview(p.id)));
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

module.exports = { isOn, settings, DEFAULTS, room, tell, connected, calendars, overview, router, gWho, slots, feed, feedUrl, setIcal, makeProject };
