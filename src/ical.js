'use strict';
// A calendar read by its iCal address: Google Calendar («Секретный адрес в формате iCal»), Apple iCloud (a public
// calendar), Outlook. No keys and no sign-in: the address itself is the access, so it is kept on the server only.
// From it the server takes busy times: the events that block time (not «free»/transparent ones, not cancelled ones),
// with their repeats, exceptions and changed occurrences, inside a window of time.
const clock = require('./clock');

const HOSTS = ['calendar.google.com', 'icloud.com', 'outlook.office365.com', 'outlook.live.com', 'calendar.yahoo.com', 'fastmail.com'];
const extra = () => String(process.env.ICAL_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const hostOk = (h) => { h = String(h || '').toLowerCase(); return HOSTS.concat(extra()).some((x) => h === x || h.endsWith('.' + x)); };
// The address as the person pasted it → a URL the server may fetch, or '' when it may not.
function clean(s) {
  s = String(s || '').trim().replace(/^webcals?:\/\//i, 'https://');
  let u; try { u = new URL(s); } catch (e) { return ''; }
  if (u.username || u.password || s.length > 1000) return '';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && extra().includes(u.hostname.toLowerCase()))) return '';
  return hostOk(u.hostname) ? u.toString() : '';
}
// For showing: the host and the start of the path, never the secret part
const masked = (s) => { try { const u = new URL(s); return u.hostname + '/…' + u.pathname.slice(-8, -4).replace(/./g, '•'); } catch (e) { return ''; } };

async function download(url) {
  let at = url;
  for (let hop = 0; hop < 4; hop++) {
    const r = await fetch(at, { redirect: 'manual', headers: { accept: 'text/calendar, */*' }, signal: AbortSignal.timeout(15000) });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      const next = clean(new URL(r.headers.get('location'), at).toString());
      if (!next) throw new Error('redirect to a host that is not allowed');
      at = next; continue;
    }
    if (!r.ok) throw new Error('calendar answered ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 5 * 1024 * 1024) throw new Error('calendar too big');
    const text = buf.toString('utf8');
    if (!/BEGIN:VCALENDAR/.test(text)) throw new Error('not an iCal calendar');
    return text;
  }
  throw new Error('too many redirects');
}

/* ---------- parsing ---------- */
function lines(text) { return String(text).replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n'); }
function prop(line) {
  const i = line.indexOf(':'); if (i < 0) return null;
  const head = line.slice(0, i).split(';'), params = {};
  for (const p of head.slice(1)) { const j = p.indexOf('='); if (j > 0) params[p.slice(0, j).toUpperCase()] = p.slice(j + 1).replace(/^"|"$/g, ''); }
  return { name: head[0].toUpperCase(), params, value: line.slice(i + 1) };
}
const tzOk = (z) => { try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch (e) { return false; } };
// A date-time value → {d: 'YYYY-MM-DD', t: 'HH:MM', zone, day: true for a whole day}. zone is 'UTC' for values ending in Z.
function when(value, params, deftz) {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(String(value).trim());
  if (!m) return null;
  const d = m[1] + '-' + m[2] + '-' + m[3];
  if (!m[4]) return { d, t: '00:00', zone: deftz, day: true };
  const z = m[7] ? 'UTC' : params && params.TZID && tzOk(params.TZID) ? params.TZID : deftz;
  return { d, t: m[4] + ':' + m[5], zone: z, day: false };
}
const msOf = (w) => w.zone === 'UTC' ? Date.parse(w.d + 'T' + w.t + ':00Z') : clock.wallToMs(w.d, w.t, w.zone);
function duration(s) {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(String(s || '').trim());
  if (!m) return 0;
  return (m[1] === '-' ? -1 : 1) * ((+m[2] || 0) * 604800 + (+m[3] || 0) * 86400 + (+m[4] || 0) * 3600 + (+m[5] || 0) * 60 + (+m[6] || 0)) * 1000;
}
function parse(text, deftz) {
  const out = []; let cur = null, depth = 0;
  for (const line of lines(text)) {
    if (/^BEGIN:VEVENT$/i.test(line)) { cur = { exdates: [] }; depth = 0; continue; }
    if (!cur) continue;
    if (/^BEGIN:/i.test(line)) { depth++; continue; }
    if (/^END:VEVENT$/i.test(line)) { out.push(cur); cur = null; continue; }
    if (/^END:/i.test(line)) { depth--; continue; }
    if (depth > 0) continue; // inside VALARM
    const p = prop(line); if (!p) continue;
    if (p.name === 'DTSTART') cur.start = when(p.value, p.params, deftz);
    else if (p.name === 'DTEND') cur.end = when(p.value, p.params, deftz);
    else if (p.name === 'DURATION') cur.dur = duration(p.value);
    else if (p.name === 'RRULE') cur.rrule = p.value;
    else if (p.name === 'EXDATE') for (const v of p.value.split(',')) { const w = when(v, p.params, deftz); if (w) cur.exdates.push(w); }
    else if (p.name === 'RECURRENCE-ID') cur.rid = when(p.value, p.params, deftz);
    else if (p.name === 'UID') cur.uid = p.value;
    else if (p.name === 'STATUS') cur.status = p.value.toUpperCase();
    else if (p.name === 'TRANSP') cur.transp = p.value.toUpperCase();
  }
  return out;
}

/* ---------- repeats ---------- */
const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const ymd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const iso = (x) => x.toISOString().slice(0, 10);
const addDays = (x, n) => new Date(x.getTime() + n * 86400000);
function rule(s) { const o = {}; for (const kv of String(s).split(';')) { const i = kv.indexOf('='); if (i > 0) o[kv.slice(0, i).toUpperCase()] = kv.slice(i + 1); } return o; }
// The nth (1.., or -1 for the last) weekday of a month
function nthDay(y, mo, wd, n) {
  if (n > 0) { const first = new Date(Date.UTC(y, mo, 1)); const d = 1 + ((wd - first.getUTCDay() + 7) % 7) + (n - 1) * 7; const x = new Date(Date.UTC(y, mo, d)); return x.getUTCMonth() === mo ? x : null; }
  const last = new Date(Date.UTC(y, mo + 1, 0)); const d = last.getUTCDate() - ((last.getUTCDay() - wd + 7) % 7) + (n + 1) * 7; const x = new Date(Date.UTC(y, mo, d)); return x.getUTCMonth() === mo ? x : null;
}
// The dates (YYYY-MM-DD, by the event's own clock) on which a repeating event starts, up to `until` (a date).
function dates(start, rr, untilDate) {
  const r = rule(rr), freq = r.FREQ, step = Math.max(1, +r.INTERVAL || 1), count = +r.COUNT || 0, out = [];
  let stop = untilDate;
  if (r.UNTIL) { const u = when(r.UNTIL, null, start.zone); if (u) { const ud = u.zone === 'UTC' && !u.day ? new Date(Date.parse(u.d + 'T' + u.t + ':00Z')).toISOString().slice(0, 10) : u.d; if (ud < stop) stop = ud; } }
  const s0 = ymd(start.d), byday = r.BYDAY ? r.BYDAY.split(',') : null, bymd = r.BYMONTHDAY ? r.BYMONTHDAY.split(',').map(Number) : null;
  const push = (x) => { const d = iso(x); if (d < start.d || d > stop) return true; if (count && out.length >= count) return false; out.push(d); return true; };
  let guard = 0;
  if (freq === 'DAILY') {
    for (let x = s0; iso(x) <= stop && guard++ < 4000; x = addDays(x, step)) {
      if (byday && !byday.some((b) => DAYS.indexOf(b.slice(-2)) === x.getUTCDay())) continue;
      if (!push(x)) break;
    }
  } else if (freq === 'WEEKLY') {
    const wds = byday ? byday.map((b) => DAYS.indexOf(b.slice(-2))).filter((n) => n >= 0).sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)) : [s0.getUTCDay()];
    const monday = addDays(s0, -((s0.getUTCDay() + 6) % 7));
    outer: for (let w = monday; iso(w) <= stop && guard++ < 2000; w = addDays(w, 7 * step)) {
      for (const wd of wds) if (!push(addDays(w, (wd + 6) % 7))) break outer;
    }
  } else if (freq === 'MONTHLY' || freq === 'YEARLY') {
    const months = freq === 'YEARLY' ? 12 * step : step, y0 = s0.getUTCFullYear(), m0 = s0.getUTCMonth();
    outer: for (let k = 0; guard++ < 600; k += months) {
      const y = y0 + Math.floor((m0 + k) / 12), mo = (m0 + k) % 12;
      if (iso(new Date(Date.UTC(y, mo, 1))) > stop) break;
      let list = [];
      if (byday && freq === 'MONTHLY') {
        for (const b of byday) { const n = parseInt(b, 10), wd = DAYS.indexOf(b.slice(-2)); if (wd < 0) continue; if (n) { const x = nthDay(y, mo, wd, n); if (x) list.push(x); } else for (let x = nthDay(y, mo, wd, 1); x && x.getUTCMonth() === mo; x = addDays(x, 7)) list.push(x); }
      } else {
        for (const md of bymd || [s0.getUTCDate()]) { const x = md > 0 ? new Date(Date.UTC(y, mo, md)) : new Date(Date.UTC(y, mo + 1, md + 1)); if (x.getUTCMonth() === mo) list.push(x); }
      }
      list.sort((a, b) => a - b);
      for (const x of list) if (!push(x)) break outer;
    }
  } else out.push(start.d);
  return out;
}

// Busy intervals [{s, e}] (ms) that overlap [from, to], from the text of a calendar.
function busy(text, from, to, deftz) {
  const evs = parse(text, deftz), out = [], moved = new Set(), untilDate = new Date(to + 86400000).toISOString().slice(0, 10);
  for (const e of evs) if (e.rid && e.uid) moved.add(e.uid + '|' + msOf(e.rid));
  for (const e of evs) {
    if (!e.start || e.status === 'CANCELLED') continue;
    const blocks = e.transp ? e.transp !== 'TRANSPARENT' : !e.start.day; // a whole day blocks only when marked busy
    if (!blocks) continue;
    const s0 = msOf(e.start);
    let len = e.end ? msOf(e.end) - s0 : e.dur || (e.start.day ? 86400000 : 0);
    if (!(len > 0)) len = e.start.day ? 86400000 : 0;
    if (!len) continue;
    const at = (d) => msOf({ d, t: e.start.t, zone: e.start.zone });
    const starts = e.rrule && !e.rid ? dates(e.start, e.rrule, untilDate).map(at) : [s0];
    const ex = new Set(e.exdates.map(msOf));
    for (const s of starts) {
      if (ex.has(s) || (!e.rid && e.uid && e.rrule && moved.has(e.uid + '|' + s))) continue;
      if (s < to && s + len > from) out.push({ s, e: s + len });
    }
  }
  return out.sort((a, b) => a.s - b.s);
}

module.exports = { clean, masked, hostOk, download, parse, busy, dates };
