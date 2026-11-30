'use strict';
// Google sign-ins. The owner signs in once (the bot's /google gives the link); the server keeps the refresh token and
// from then on makes a room of its own for every Meet call that has no link.
// A master (a project with project.master.on, see src/master.js) signs in to a Google account of their own from the
// master's settings: the rooms of that project's sessions are made on the master's account, never on the owner's.
// The master's sign-in also asks for the calendar (events and busy times), which the booking of sessions needs.
// Needs an OAuth client of a Google Cloud project: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, with
// <BASE_URL>/api/google/callback among its redirect URIs, the Google Meet REST API and the Google Calendar API on.
const crypto = require('crypto');
const cfg = require('./config');
const db = require('./db');

const SCOPE = 'https://www.googleapis.com/auth/meetings.space.created';
const CAL = ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.freebusy'];
const MASTER_SCOPES = [SCOPE].concat(CAL);
const env = () => ({
  id: process.env.GOOGLE_CLIENT_ID || '', secret: process.env.GOOGLE_CLIENT_SECRET || '',
  auth: process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
  token: process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
  meet: (process.env.GOOGLE_MEET_ROOT || 'https://meet.googleapis.com/v2').replace(/\/$/, ''),
});
const redirect = () => cfg.baseUrl + '/api/google/callback';
const configured = () => { const g = env(); return !!(g.id && g.secret); };
const okLink = (s) => typeof s === 'string' && /^https?:\/\/\S+$/i.test(s);
// whose sign-in: '' is the owner's, 'p:<project id>' a master's
const keyOf = (who) => who ? 'google.oauth.' + who : 'google.oauth';
const access = new Map();

// {refresh, at, scopes?, broken?}: broken is set when Google refuses the stored token, until a new sign-in
const saved = (who) => db.kvGet(keyOf(who || ''));
async function status(who) {
  const s = await saved(who), scopes = String((s && s.scopes) || '').split(' ');
  return { configured: configured(), connected: !!(s && s.refresh && !s.broken), broken: !!(s && s.broken), at: (s && s.at) || '', redirect: redirect(),
    calendar: !!(s && s.refresh && !s.broken && CAL.every((x) => scopes.includes(x))) };
}
const on = async (who) => configured() && (await status(who)).connected;

// The sign-in link. The state is a one-time code, so only the one who got the link can finish; it remembers whose
// sign-in it is and who asked for it.
async function startUrl(who, by) {
  const g = env(), state = crypto.randomBytes(18).toString('base64url');
  await db.kvSet('google.state.' + state, { who: who || '', by: by ? String(by) : '', until: Date.now() + 15 * 60000 });
  return g.auth + '?' + new URLSearchParams({ client_id: g.id, redirect_uri: redirect(), response_type: 'code', scope: who ? MASTER_SCOPES.join(' ') : SCOPE, access_type: 'offline', prompt: 'consent', state }).toString();
}
async function post(params) {
  const g = env();
  const r = await fetch(g.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(Object.assign({ client_id: g.id, client_secret: g.secret }, params)).toString(), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => null);
  return { ok: r.ok && !!j, status: r.status, j: j || {} };
}
// The state of a sign-in, used up on the first try. null when it is unknown or old.
async function takeState(state) {
  if (!/^[A-Za-z0-9_-]{10,60}$/.test(String(state || ''))) return null;
  const k = 'google.state.' + state, st = await db.kvGet(k);
  if (!st || !st.until) return null;
  await db.kvSet(k, { until: 0 });
  return Date.now() > st.until ? null : st;
}
// Google comes back here after the person agreed. {error: '' on success, otherwise what went wrong in words, who, by}
async function finish(code, state) {
  const st = await takeState(state);
  if (!st) return { error: 'Ссылка для входа устарела. Попросите новую: владелец пишет боту /google, мастер нажимает «Подключить» в настройках.', who: '', by: '' };
  const who = st.who || '', by = st.by || '', out = (error) => ({ error, who, by });
  const r = await post({ code: String(code || ''), grant_type: 'authorization_code', redirect_uri: redirect() });
  if (!r.ok || !r.j.access_token) return out('Google не выдал доступ: ' + String(r.j.error_description || r.j.error || r.status).slice(0, 200));
  if (!r.j.refresh_token) return out('Google не выдал долгий ключ. Отзовите доступ приложения на myaccount.google.com/permissions и войдите ещё раз.');
  if (r.j.scope && !String(r.j.scope).split(' ').includes(SCOPE)) return out('На экране Google не было отмечено разрешение создавать встречи Meet. Войдите ещё раз и оставьте галочку.');
  await db.kvSet(keyOf(who), { refresh: r.j.refresh_token, at: new Date().toISOString(), scopes: String(r.j.scope || (who ? MASTER_SCOPES.join(' ') : SCOPE)) });
  access.set(who, { v: r.j.access_token, until: Date.now() + Math.max(60, (+r.j.expires_in || 3600) - 120) * 1000 });
  return out('');
}
async function disconnect(who) { await db.kvSet(keyOf(who || ''), {}); access.delete(who || ''); }

async function token(who) {
  who = who || '';
  const a = access.get(who);
  if (a && a.v && Date.now() < a.until) return a.v;
  const s = await saved(who);
  if (!s || !s.refresh || s.broken) throw new Error('not connected');
  const r = await post({ refresh_token: s.refresh, grant_type: 'refresh_token' });
  if (!r.ok || !r.j.access_token) {
    // invalid_grant: the token was revoked or has expired (a Google app in «Testing» keeps it 7 days)
    if (r.j.error === 'invalid_grant') { await db.kvSet(keyOf(who), Object.assign({}, s, { broken: true })); const e = new Error('google sign-in expired'); e.expired = true; throw e; }
    throw new Error('token refused: ' + r.status + ' ' + String(r.j.error || '').slice(0, 80));
  }
  access.set(who, { v: r.j.access_token, until: Date.now() + Math.max(60, (+r.j.expires_in || 3600) - 120) * 1000 });
  return r.j.access_token;
}
// A new meeting space. The link lives as long as it is used; who may join without knocking follows the account's own Meet settings.
async function room(who) {
  const g = env(), t = await token(who);
  const r = await fetch(g.meet + '/spaces', { method: 'POST', headers: { authorization: 'Bearer ' + t, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => null);
  if (r.status === 401) access.delete(who || '');
  if (!r.ok || !j || !okLink(j.meetingUri)) throw new Error('space refused: ' + r.status + ' ' + String((j && j.error && j.error.message) || '').slice(0, 200));
  return { link: j.meetingUri, id: String(j.name || '') };
}

module.exports = { configured, status, on, startUrl, finish, disconnect, room, redirect, SCOPE, MASTER_SCOPES, forgetAccess: () => { access.clear(); } };
