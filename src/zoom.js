'use strict';
// A master's own Zoom. The master signs in to their Zoom account from the master's settings (src/master.js), and the
// rooms of that project's sessions are made on it. One Zoom app serves every master: a «General app» of the
// Zoom App Marketplace, user-managed, with the scope meeting:write:meeting (or meeting:write) and
// <BASE_URL>/api/zoom/callback as its redirect URL. Its keys: ZOOM_APP_ID and ZOOM_APP_SECRET.
// Until the app is published on the Marketplace, only users of the Zoom account that made it can sign in.
// The owner's own Zoom stays as it was: a Server-to-Server app (ZOOM_ACCOUNT_ID …, src/calls.js).
const crypto = require('crypto');
const cfg = require('./config');
const db = require('./db');

const env = () => ({
  id: process.env.ZOOM_APP_ID || '', secret: process.env.ZOOM_APP_SECRET || '',
  auth: (process.env.ZOOM_AUTH_ROOT || 'https://zoom.us').replace(/\/$/, ''), api: (process.env.ZOOM_API_ROOT || 'https://api.zoom.us/v2').replace(/\/$/, ''),
});
const redirect = () => cfg.baseUrl + '/api/zoom/callback';
const configured = () => { const z = env(); return !!(z.id && z.secret); };
const okLink = (s) => typeof s === 'string' && /^https?:\/\/\S+$/i.test(s);
const keyOf = (pid) => 'zoom.oauth.p:' + pid;
const access = new Map();

// {refresh, at, email?, broken?}
const saved = (pid) => db.kvGet(keyOf(pid));
async function status(pid) {
  const s = await saved(pid);
  return { configured: configured(), connected: !!(s && s.refresh && !s.broken), broken: !!(s && s.broken), at: (s && s.at) || '', email: (s && s.email) || '', redirect: redirect() };
}
const on = async (pid) => configured() && (await status(pid)).connected;

async function startUrl(pid, by) {
  const z = env(), state = crypto.randomBytes(18).toString('base64url');
  await db.kvSet('zoom.state.' + state, { who: String(pid), by: by ? String(by) : '', until: Date.now() + 15 * 60000 });
  return z.auth + '/oauth/authorize?' + new URLSearchParams({ response_type: 'code', client_id: z.id, redirect_uri: redirect(), state }).toString();
}
async function post(params) {
  const z = env();
  const r = await fetch(z.auth + '/oauth/token', { method: 'POST',
    headers: { authorization: 'Basic ' + Buffer.from(z.id + ':' + z.secret).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString(), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => null);
  return { ok: r.ok && !!j, status: r.status, j: j || {} };
}
const keep = (pid, j) => access.set(pid, { v: j.access_token, until: Date.now() + Math.max(60, (+j.expires_in || 3600) - 120) * 1000 });

async function finish(code, state) {
  let st = null;
  if (/^[A-Za-z0-9_-]{10,60}$/.test(String(state || ''))) {
    const k = 'zoom.state.' + state; st = await db.kvGet(k);
    if (st && st.until) await db.kvSet(k, { until: 0 });
    if (st && (!st.until || Date.now() > st.until)) st = null;
  }
  if (!st) return { error: 'Ссылка для входа устарела. Нажмите «Подключить Zoom» в настройках мастера ещё раз.', who: '', by: '' };
  const pid = st.who, out = (error) => ({ error, who: pid, by: st.by || '' });
  const r = await post({ grant_type: 'authorization_code', code: String(code || ''), redirect_uri: redirect() });
  if (!r.ok || !r.j.access_token || !r.j.refresh_token) return out('Zoom не выдал доступ: ' + String(r.j.reason || r.j.error || r.status).slice(0, 200));
  keep(pid, r.j);
  let email = '';
  try {
    const me = await fetch(env().api + '/users/me', { headers: { authorization: 'Bearer ' + r.j.access_token }, signal: AbortSignal.timeout(15000) });
    const mj = await me.json().catch(() => null);
    if (me.ok && mj && typeof mj.email === 'string') email = mj.email.slice(0, 120);
  } catch (e) { /* the e-mail is only for showing which account is connected */ }
  await db.kvSet(keyOf(pid), { refresh: r.j.refresh_token, at: new Date().toISOString(), email });
  return out('');
}
async function disconnect(pid) { await db.kvSet(keyOf(pid), {}); access.delete(pid); }

// Zoom gives a new refresh token with every new access token, and the old one stops working: it is saved at once.
async function token(pid) {
  const a = access.get(pid);
  if (a && a.v && Date.now() < a.until) return a.v;
  const s = await saved(pid);
  if (!s || !s.refresh || s.broken) throw new Error('not connected');
  const r = await post({ grant_type: 'refresh_token', refresh_token: s.refresh });
  if (!r.ok || !r.j.access_token) {
    if (r.j.error === 'invalid_grant' || r.status === 401) { await db.kvSet(keyOf(pid), Object.assign({}, s, { broken: true })); const e = new Error('zoom sign-in expired'); e.expired = true; throw e; }
    throw new Error('token refused: ' + r.status + ' ' + String(r.j.reason || r.j.error || '').slice(0, 80));
  }
  if (r.j.refresh_token) await db.kvSet(keyOf(pid), Object.assign({}, s, { refresh: r.j.refresh_token }));
  keep(pid, r.j);
  return r.j.access_token;
}
// A meeting at a known time is a scheduled one of the session's length; without a time, or repeating, a room that stays open.
async function room(pid, e, tz, minutes) {
  const t = await token(pid);
  const timed = /^\d{4}-\d{2}-\d{2}$/.test(e.date || '') && /^\d{2}:\d{2}$/.test(e.time || '') && !e.repeat;
  const body = Object.assign({ topic: String(e.title || 'Сессия').slice(0, 200) }, timed ? { type: 2, start_time: e.date + 'T' + e.time + ':00', timezone: tz, duration: Math.max(15, Math.min(480, +minutes || 60)) } : { type: 3 });
  const r = await fetch(env().api + '/users/me/meetings', {
    method: 'POST', headers: { authorization: 'Bearer ' + t, 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000),
  });
  const j = await r.json().catch(() => null);
  if (r.status === 401) access.delete(pid);
  if (!r.ok || !j || !okLink(j.join_url)) throw new Error('meeting refused: ' + r.status + ' ' + String((j && j.message) || '').slice(0, 160));
  return { link: j.join_url, id: String(j.id || '') };
}

module.exports = { configured, status, on, startUrl, finish, disconnect, room, redirect, forgetAccess: () => { access.clear(); } };
