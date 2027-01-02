'use strict';
// End-to-end checks of the server against a real Postgres, with stand-ins for Telegram and the Claude API.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');

const PORT = 18080, BOT = '123456:TESTTOKEN', BASE = 'http://127.0.0.1:' + PORT;
const tgCalls = [], tgFiles = {}, tgMember = {}, tgPhotos = {}, tgAdmins = {};
const sttCalls = [];
let sttAnswer = { text: '' };
let aiMode = 'ok';
const aiScript = []; // answers the Claude stand-in gives next, in order (without stream)

function listen(handler) { return new Promise((res) => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => res(s)); }); }
function body(req) { return new Promise((res) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => res(Buffer.concat(c))); }); }

let tgSrv, aiSrv, sttSrv, srv;

test.before(async () => {
  // Telegram stand-in: records every call, serves files the bot "received".
  tgSrv = await listen(async (req, res) => {
    const raw = await body(req);
    const m = /^\/bot[^/]+\/(\w+)/.exec(req.url);
    const f = /^\/file\/bot[^/]+\/(.+)$/.exec(req.url);
    if (f) { const b = tgFiles[decodeURIComponent(f[1])]; if (!b) { res.statusCode = 404; return res.end(); } return res.end(b); }
    if (!m) { res.statusCode = 404; return res.end(); }
    const method = m[1];
    let params = {};
    if (/multipart/.test(req.headers['content-type'] || '')) {
      const txt = raw.toString('utf8'), i = txt.indexOf('{"app"');
      params = { multipart: true, chat_id: (/name="chat_id"\r\n\r\n(\d+)/.exec(txt) || [])[1], caption: (/name="caption"\r\n\r\n([^\r]*)/.exec(txt) || [])[1], json: i >= 0 ? txt.slice(i, txt.lastIndexOf('}') + 1) : '' };
    } else { try { params = JSON.parse(raw.toString('utf8') || '{}'); } catch (e) { params = {}; } }
    tgCalls.push({ method, params });
    let result = true;
    if (method === 'getMe') result = { id: 1, is_bot: true, username: 'prooloog_test_bot' };
    if (method === 'getChatMember') {
      const st = tgMember[String(params.user_id)];
      if (st === 'error') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: member list is inaccessible' })); }
      result = { status: st || 'member', user: { id: params.user_id } };
    }
    if (method === 'getChatAdministrators') result = tgAdmins[String(params.chat_id)] || [];
    if (method === 'sendMessage' || method === 'editMessageText' || method === 'sendDocument' || method === 'sendPhoto') result = { message_id: 1000 + tgCalls.length };
    if (method === 'createInvoiceLink') result = 'https://t.me/$fake' + tgCalls.length;
    if (method === 'getUserProfilePhotos') { const ph = tgPhotos[String(params.user_id)]; result = { total_count: ph ? 1 : 0, photos: ph ? [ph] : [] }; }
    if (method === 'getFile') result = { file_id: params.file_id, file_path: 'files/' + params.file_id, file_size: (tgFiles['files/' + params.file_id] || Buffer.alloc(0)).length };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: true, result }));
  });
  // Claude API stand-in: one streamed answer in the documented event format.
  aiSrv = await listen(async (req, res) => {
    const raw = await body(req);
    aiSrv.last = { headers: req.headers, body: JSON.parse(raw.toString('utf8')) };
    if (aiMode === 'badkey') { res.statusCode = 401; res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } })); }
    if (!aiSrv.last.body.stream) {
      res.setHeader('content-type', 'application/json');
      const base = { id: 'msg_2', type: 'message', role: 'assistant', model: aiSrv.last.body.model, content: [{ type: 'text', text: 'На этой неделе главное: пилот блога.' }], stop_reason: 'end_turn', usage: { input_tokens: 1200, output_tokens: 80 } };
      return res.end(JSON.stringify(Object.assign(base, aiScript.shift() || {})));
    }
    res.setHeader('content-type', 'text/event-stream');
    const ev = (name, data) => res.write('event: ' + name + '\ndata: ' + JSON.stringify(data) + '\n\n');
    ev('message_start', { type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [], usage: { input_tokens: 100, output_tokens: 1 } } });
    ev('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
    ev('ping', { type: 'ping' });
    ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'skip me' } });
    ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Привет' } });
    ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ', Алекс' } });
    if (aiMode === 'overloaded') ev('error', { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } });
    else ev('message_delta', { type: 'message_delta', delta: { stop_reason: aiMode === 'long' ? 'max_tokens' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
    ev('message_stop', { type: 'message_stop' });
    res.end();
  });
  // Speech-to-text stand-in: the OpenAI-compatible call, a file and a model in, { text } out.
  sttSrv = await listen(async (req, res) => {
    const raw = (await body(req)).toString('latin1');
    sttCalls.push({ url: req.url, auth: req.headers.authorization, model: (/name="model"\r\n\r\n([^\r]*)/.exec(raw) || [])[1], file: (/name="file"; filename="([^"]*)"/.exec(raw) || [])[1], bytes: raw.length });
    res.setHeader('content-type', 'application/json');
    if (sttAnswer.status) res.statusCode = sttAnswer.status;
    res.end(JSON.stringify(sttAnswer.status ? { error: { message: 'no' } } : { text: sttAnswer.text }));
  });
  Object.assign(process.env, {
    STT_API_KEY: 'stt-test', STT_API_ROOT: 'http://127.0.0.1:' + sttSrv.address().port + '/v1',
    PORT: String(PORT), DATABASE_URL: process.env.TEST_DATABASE_URL || 'postgres://prooloog@127.0.0.1:54329/prooloog_test',
    BOT_TOKEN: BOT, TG_API_ROOT: 'http://127.0.0.1:' + tgSrv.address().port, APP_URL: 'https://prooloog.test',
    OWNER_USERNAME: 'Alex_Owner', SESSION_SECRET: 'test-session-secret', WEBHOOK_SECRET: 'test-hook+secret/=',
    ANTHROPIC_API_KEY: 'sk-test', AI_API_ROOT: 'http://127.0.0.1:' + aiSrv.address().port, BACKUP_DAYS: '7',
    SEED_FILE: path.join(__dirname, 'fixture-seed.json'), GROUP_ASK_MS: '0', AUTH_LIMIT: '500',
    // the checks have forms of their own: they serve every project and carry a poll, whatever the live forms say
    FORMS_DIR: path.join(__dirname, 'forms'),
  });
  const db = require('../src/db');
  await db.init(process.env.DATABASE_URL);
  await db.q('DROP TABLE IF EXISTS docs, kv, members, invites, login_codes, bot_state, files, sent_reminders, invite_links, join_links');
  await db.close();
  srv = await require('../src/server').start();
  await new Promise((r) => setTimeout(r, 300));   // bot.setup() talks to the Telegram stand-in
});
test.after(async () => { await srv.stop(); tgSrv.close(); aiSrv.close(); sttSrv.close(); });

/* ---------- helpers ---------- */
const cfg = () => require('../src/config');
function initData(user, ageSec = 0, token = BOT) {
  const p = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000) - ageSec), query_id: 'AAE', user: JSON.stringify(user), signature: 'abc' });
  const check = [...p.entries()].map(([k, v]) => k + '=' + v).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  p.set('hash', crypto.createHmac('sha256', secret).update(check).digest('hex'));
  return p.toString();
}
async function call(method, url, { token, json, raw, type, headers } = {}) {
  const h = Object.assign({}, headers);
  if (token) h.authorization = 'Bearer ' + token;
  let b;
  if (json !== undefined) { b = JSON.stringify(json); h['content-type'] = 'application/json'; }
  if (raw) { b = raw; h['content-type'] = type; }
  const r = await fetch(BASE + url, { method, headers: h, body: b });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch (e) { /* not json */ }
  return { status: r.status, json: j, text, headers: r.headers };
}
const OWNER = { id: 777001, first_name: 'Alex', last_name: 'Owner', username: 'alex_owner' };
const BOB = { id: 777002, first_name: 'Bob', username: 'bob_editor' };
const EVE = { id: 777003, first_name: 'Eve', username: 'eve_stranger' };
let mid = 100;
async function update(u) {
  const c = cfg();
  const r = await fetch(BASE + '/tg/' + c.webhookPath, { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': c.webhookSecret }, body: JSON.stringify(u) });
  assert.equal(r.status, 200);
}
const msg = (from, extra) => ({ update_id: ++mid, message: Object.assign({ message_id: ++mid, date: Math.floor(Date.now() / 1000), chat: { id: from.id, type: 'private' }, from }, extra) });
const tap = (from, data) => ({ update_id: ++mid, callback_query: { id: 'cq' + (++mid), from, data, message: { message_id: 5000, chat: { id: from.id, type: 'private' } } } });
const lastSay = () => [...tgCalls].reverse().find((c) => c.method === 'sendMessage' || c.method === 'editMessageText');
const sinceMark = (n, method) => tgCalls.slice(n).filter((c) => !method || c.method === method);
let ownerToken, bobToken;

/* ---------- tests ---------- */
test('a kit: the page, its files and the marks of the team', async () => {
  // the page and its files open without a login; a name or a file outside the pattern is not found
  const page = await call('GET', '/kit/ecochakra-instagram');
  assert.equal(page.status, 200);
  assert.match(page.text, /EcoChakra: запуск Instagram/);
  assert.equal((await call('GET', '/kit/ecochakra-instagram/kit.json')).json.tasks.length > 5, true);
  const pic = await call('GET', '/kit/ecochakra-instagram/avatar.jpg?dl=1');
  assert.equal(pic.status, 200);
  assert.match(pic.headers.get('content-disposition') || '', /attachment/);
  assert.equal((await call('GET', '/kit/ecochakra-instagram/index.js')).status, 404);
  // a kit to read, without tasks: the page opens, its plan is empty, a mark has nothing to land on
  const app = await call('GET', '/kit/ecochakra-app');
  assert.equal(app.status, 200);
  assert.match(app.text, /Три видения/);
  assert.match(app.text, /Этапы и идея/);
  assert.equal((await call('POST', '/kit/ecochakra-app/state', { json: { op: 'mark', task: 'any', done: true } })).status, 400);
  assert.equal((await call('GET', '/kit/nothing-here')).status, 404);
  // a kit for a guest: slides with their PDF beside them
  assert.equal((await call('GET', '/kit/ecochakra-petr')).status, 200);
  assert.equal((await call('GET', '/kit/ecochakra-petr/ecochakra-petr.pdf')).status, 200);
  assert.equal((await call('GET', '/kit/ecochakra-zvonok-petr')).status, 200);
  assert.equal((await call('GET', '/kit/..%2Fserver')).status, 404);
  assert.equal((await call('GET', '/kit/ecochakra-instagram/..%2F..%2Fpackage.json')).status, 404);
  const st0 = await call('GET', '/kit/ecochakra-instagram/state');
  assert.deepEqual(st0.json.team, []);
  // the team: names are added once; a task gets only somebody from the team
  let r = await call('POST', '/kit/ecochakra-instagram/state', { json: { op: 'team', add: 'Таня', by: 'Саша' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.team, ['Таня']);
  assert.equal((await call('POST', '/kit/ecochakra-instagram/state', { json: { op: 'team', add: 'Таня', by: 'Саша' } })).status, 400);
  assert.equal((await call('POST', '/kit/ecochakra-instagram/state', { json: { op: 'mark', task: 'avatar', who: 'Незнакомец', by: 'Саша' } })).status, 400);
  assert.equal((await call('POST', '/kit/ecochakra-instagram/state', { json: { op: 'mark', task: 'no-such-task', done: true } })).status, 400);
  r = await call('POST', '/kit/ecochakra-instagram/state', { json: { op: 'mark', task: 'avatar', who: 'Таня', by: 'Саша' } });
  assert.equal(r.json.tasks.avatar.who, 'Таня');
  assert.equal(r.json.tasks.avatar.by, 'Саша');
  // inside Telegram the name comes from Telegram, not from what the page says
  r = await call('POST', '/kit/ecochakra-instagram/state', { json: { op: 'mark', task: 'avatar', done: true, by: 'Кто-то', initData: initData(BOB) } });
  assert.equal(r.json.tasks.avatar.done, true);
  assert.equal(r.json.tasks.avatar.by, 'Bob');
  assert.match(r.json.log.map((l) => l.text).join('\n'), /Сделано: avatar/);
  // a name taken out of the team leaves its tasks without anyone
  r = await call('POST', '/kit/ecochakra-instagram/state', { json: { op: 'team', remove: 'Таня', by: 'Саша' } });
  assert.deepEqual(r.json.team, []);
  assert.equal(r.json.tasks.avatar.who, '');
  assert.equal((await call('GET', '/kit/ecochakra-instagram/state')).json.tasks.avatar.done, true);
  // the account the team already has: a link or an @name is kept as the name alone; a wrong name is refused
  r = await call('POST', '/kit/ecochakra-instagram/state', { json: { op: 'account', username: 'https://www.instagram.com/eco.chakra/', by: 'Саша' } });
  assert.equal(r.json.account, 'eco.chakra');
  assert.equal((await call('POST', '/kit/ecochakra-instagram/state', { json: { op: 'account', username: 'эко чакра' } })).status, 400);
  assert.equal((await call('GET', '/kit/ecochakra-instagram/state')).json.account, 'eco.chakra');
});

test('page, health and the webhook lock', async () => {
  assert.equal((await call('GET', '/healthz')).text, 'ok');
  // a demo page is a file in public/demo, opened without a login; a name outside the pattern or without a file is not found
  const demo = await call('GET', '/demo/ecochakra');
  assert.equal(demo.status, 200);
  assert.match(demo.text, /EcoChakra/);
  const bukovy = await call('GET', '/demo/bukovy');
  assert.equal(bukovy.status, 200);
  assert.match(bukovy.text, /Буковы: прототип школы/);
  const meetup = await call('GET', '/demo/meetup');
  assert.equal(meetup.status, 200);
  assert.match(meetup.text, /Business Club: прототип встреч и заказа еды/);
  const goodgirls = await call('GET', '/demo/goodgirls');
  assert.equal(goodgirls.status, 200);
  assert.match(goodgirls.text, /Good Girls Dance/);
  for (const p of ['pole.jpg', 'hero.webp']) assert.equal((await call('GET', '/demo/img/goodgirls/' + p)).status, 200);
  assert.equal((await call('GET', '/demo/img/goodgirls/none.jpg')).status, 404);
  const hiring = await call('GET', '/demo/hiring');
  assert.equal(hiring.status, 200);
  assert.match(hiring.text, /Схемы найма/);
  const hiringEn = await call('GET', '/demo/hiring-en');
  assert.equal(hiringEn.status, 200);
  assert.match(hiringEn.text, /Hiring maps/);
  const research = await call('GET', '/demo/hiring-research');
  assert.equal(research.status, 200);
  assert.match(research.text, /AI in hiring: a case study/);
  assert.match(research.text, /href="\/demo\/hiring-en"/);
  const musiclab = await call('GET', '/demo/musiclab');
  assert.equal(musiclab.status, 200);
  assert.match(musiclab.text, /Онлайн-заказ для Music Lab/);
  const artumi = await call('GET', '/demo/artumi');
  assert.equal(artumi.status, 200);
  assert.match(artumi.text, /Новогодняя ночь в ARTUMI/);
  assert.equal((await call('GET', '/demo/nothing-here')).status, 404);
  assert.equal((await call('GET', '/demo/..%2Fserver')).status, 404);
  const p = await call('GET', '/');
  assert.match(p.text, /<title>Prooloog<\/title>/);
  assert.match(p.text, /telegram-web-app\.js[\s\S]*\/shim\.js[\s\S]*<\/head>/);
  assert.equal(p.headers.get('referrer-policy'), 'no-referrer');
  assert.match((await call('GET', '/shim.js')).text, /window\.claude/);
  const bad = await fetch(BASE + '/tg/' + cfg().webhookPath, { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'nope' }, body: '{}' });
  assert.equal(bad.status, 404);
  assert.equal((await fetch(BASE + '/tg/wrong', { method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': cfg().webhookSecret }, body: '{}' })).status, 404);
  assert.match(cfg().webhookSecret, /^[A-Za-z0-9_-]+$/);
});

test('bot setup registers the webhook and commands', () => {
  const hook = tgCalls.find((c) => c.method === 'setWebhook');
  assert.ok(hook, 'setWebhook called');
  assert.equal(hook.params.url, 'https://prooloog.test/tg/' + cfg().webhookPath);
  assert.equal(hook.params.secret_token, cfg().webhookSecret);
  assert.ok(tgCalls.find((c) => c.method === 'setMyCommands'));
});

test('the first start brings in the seed data', async () => {
  const db = require('../src/db');
  assert.equal((await db.listDocs('projects')).length, 3);
  assert.ok(await db.kvGet('seeded'));
});

test('sign-in: forged data, strangers, the owner', async () => {
  assert.equal((await call('POST', '/api/auth/telegram', { json: { initData: 'user=%7B%7D&hash=00' } })).status, 401);
  assert.equal((await call('POST', '/api/auth/telegram', { json: { initData: initData(OWNER, 0, '999:OTHER') } })).status, 401, 'signed with another bot token');
  assert.equal((await call('POST', '/api/auth/telegram', { json: { initData: initData(OWNER, 90000) } })).status, 401, 'too old');
  const eve = await call('POST', '/api/auth/telegram', { json: { initData: initData(EVE) } });
  assert.equal(eve.status, 403); assert.equal(eve.json.error, 'no_access');
  const o = await call('POST', '/api/auth/telegram', { json: { initData: initData(OWNER) } });
  assert.equal(o.status, 200); assert.equal(o.json.role, 'owner'); assert.equal(o.json.user.name, 'Alex Owner'); assert.equal(o.json.caps.ai, true);
  ownerToken = o.json.token;
  // nobody else can take the owner seat afterwards, even with the same username
  const fake = await call('POST', '/api/auth/telegram', { json: { initData: initData({ id: 555, first_name: 'X', username: 'alex_owner' }) } });
  assert.equal(fake.status, 403);
  assert.equal((await call('GET', '/api/me', { token: ownerToken })).json.role, 'owner');
  assert.equal((await call('GET', '/api/me')).status, 401);
  assert.equal((await call('GET', '/api/me', { token: ownerToken.slice(0, -2) + 'xx' })).status, 401);
});

test('documents: set, deep update, delete, limits', async () => {
  const t = ownerToken;
  assert.equal((await call('GET', '/api/db/projects', { token: t })).json.docs.length, 3);
  assert.equal((await call('PUT', '/api/db/posts/o1', { token: t, json: { data: { title: 'Пост', variants: { a: { text: 'x', st: 'draft' }, b: { text: 'y' } }, tags: [1, 2] } } })).json.version, 1);
  const up = await call('PATCH', '/api/db/posts/o1', { token: t, json: { data: { variants: { a: { st: 'ready' } }, tags: [3] } } });
  assert.equal(up.json.version, 2);
  const d = (await call('GET', '/api/db/posts', { token: t })).json.docs[0];
  assert.deepEqual(d.data, { title: 'Пост', variants: { a: { text: 'x', st: 'ready' }, b: { text: 'y' } }, tags: [3] });
  assert.equal((await call('PATCH', '/api/db/posts/missing', { token: t, json: { data: { a: 1 } } })).status, 404);
  assert.equal((await call('PUT', '/api/db/secrets/x', { token: t, json: { data: {} } })).status, 404);
  assert.equal((await call('PUT', '/api/db/posts/bad%20id', { token: t, json: { data: {} } })).status, 400);
  assert.equal((await call('PUT', '/api/db/posts/o2', { token: t, json: { data: [1] } })).status, 400);
  assert.equal((await call('PUT', '/api/db/posts/o2', { token: t, raw: '{"data":{"__proto__":{"polluted":1},"ok":2}}', type: 'application/json' })).status, 200);
  assert.equal(({}).polluted, undefined);
  assert.deepEqual((await call('GET', '/api/db/posts', { token: t })).json.docs.find((x) => x.id === 'o2').data, { ok: 2 });
  assert.equal((await call('PUT', '/api/db/posts/big', { token: t, json: { data: { x: 'я'.repeat(300000) } } })).status, 413);
  assert.equal((await call('DELETE', '/api/db/posts/o1', { token: t })).status, 200);
  assert.equal((await call('DELETE', '/api/db/posts/o2', { token: t })).status, 200);
  assert.equal((await call('GET', '/api/db/posts', { token: t })).json.docs.length, 0);
});

async function openStream(token) {
  const ac = new AbortController();
  const r = await fetch(BASE + '/api/stream?t=' + encodeURIComponent(token), { signal: ac.signal });
  assert.equal(r.status, 200);
  const events = [], reader = r.body.getReader(), dec = new TextDecoder();
  let buf = '';
  (async () => { try { for (;;) { const x = await reader.read(); if (x.done) break; buf += dec.decode(x.value, { stream: true }); let i; while ((i = buf.indexOf('\n\n')) >= 0) { const b = buf.slice(0, i); buf = buf.slice(i + 2); const e = (/^event: (.+)$/m.exec(b) || [])[1], d = (/^data: (.+)$/m.exec(b) || [])[1]; if (e) events.push({ event: e, data: JSON.parse(d) }); } } } catch (e) { /* aborted */ } })();
  await new Promise((r2) => setTimeout(r2, 100));
  return { events, close: () => ac.abort() };
}

test('the bot: start, strangers, one-time browser link', async () => {
  let n = tgCalls.length;
  await update(msg(EVE, { text: '/start' }));
  assert.match(lastSay().params.text, /закрытый дэшборд/);
  assert.match(lastSay().params.text, /\/invite @eve_stranger/);
  n = tgCalls.length;
  await update(msg(OWNER, { text: '/start' }));
  const start = sinceMark(n, 'sendMessage')[0];
  assert.deepEqual(start.params.reply_markup.inline_keyboard[0][0].web_app, { url: 'https://prooloog.test/' });
  assert.equal(sinceMark(n, 'setChatMenuButton')[0].params.menu_button.web_app.url, 'https://prooloog.test/');
  await update(msg(OWNER, { text: '/login' }));
  const url = lastSay().params.reply_markup.inline_keyboard[0][0].url;
  const code = /\?k=([\w-]+)$/.exec(url)[1];
  const a = await call('POST', '/api/auth/code', { json: { code } });
  assert.equal(a.status, 200); assert.equal(a.json.role, 'owner');
  assert.equal((await call('POST', '/api/auth/code', { json: { code } })).status, 401, 'the link works once');
  assert.equal((await call('POST', '/api/auth/code', { json: { code: 'x'.repeat(32) } })).status, 401);
});

test('a kit by the bot: the page opens in Telegram, the guest\'s words go to the project', async () => {
  const db = require('../src/db');
  const WHO = { id: 777099, first_name: 'Alina', username: 'alina_guest' };
  // a stranger before the link: the closed door, nothing kept
  let n = tgCalls.length;
  await update(msg(WHO, { text: 'Привет' }));
  assert.match(lastSay().params.text, /закрытый дэшборд/);
  // the link of a kit without its project yet: the page opens, words still go nowhere
  await update(msg(WHO, { text: '/start kit_portal-casting-sheet' }));
  let s = lastSay();
  assert.match(s.params.text, /Google Таблицу/);
  assert.equal(s.params.reply_markup.inline_keyboard[0][0].web_app.url, 'https://prooloog.test/kit/portal-casting-sheet');
  assert.doesNotMatch(s.params.text, /передам их команде/);
  await update(msg(WHO, { text: 'Привет' }));
  assert.match(lastSay().params.text, /закрытый дэшборд/);
  // the project kit.json names (by its name) appears: words land in its messages and the owner hears of them
  await db.setDoc('projects', 'p-portal', { name: 'Portal Dance Family' });
  await update(msg(WHO, { text: '/start kit_portal-casting-sheet' }));
  assert.match(lastSay().params.text, /передам их команде/);
  n = tgCalls.length;
  await update(msg(WHO, { text: 'https://script.google.com/macros/s/abc/exec' }));
  const told = sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(OWNER.id));
  assert.ok(told, 'the owner is told');
  assert.match(told.params.text, /script\.google\.com/);
  assert.match(lastSay().params.text, /Передал команде/);
  const m = (await db.listDocs('messages')).find((x) => x.data.src === 'kit');
  assert.equal(m.data.project, 'p-portal');
  assert.equal(m.data.review, 'pending');
  assert.match(m.data.text, /script\.google\.com/);
  // the page never shows who came by the link, and marks keep them
  assert.equal((await call('GET', '/kit/portal-casting-sheet/state')).json.guests, undefined);
  await call('POST', '/kit/portal-casting-sheet/state', { json: { op: 'team', add: 'Алина', by: 'Саша' } });
  assert.equal((await db.getDoc('kits', 'portal-casting-sheet')).data.guests.length, 1);
  // a kit names its own button and the words before it
  await update(msg(WHO, { text: '/start kit_ecochakra-petr' }));
  s = lastSay();
  assert.equal(s.params.reply_markup.inline_keyboard[0][0].text, 'Открыть презентацию');
  assert.equal(s.params.reply_markup.inline_keyboard[0][0].web_app.url, 'https://prooloog.test/kit/ecochakra-petr');
  assert.match(s.params.text, /презентация откроется прямо здесь/);
  // an unknown kit
  await update(msg(WHO, { text: '/start kit_nothing-here' }));
  assert.match(lastSay().params.text, /больше не доступна/);
  await db.deleteDoc('projects', 'p-portal');
  for (const x of (await db.listDocs('messages')).filter((y) => y.data.src === 'kit')) await db.deleteDoc('messages', x.id);
});

test('a client reply is saved for review and the project stays untouched', async () => {
  const db = require('../src/db');
  const before = await db.getDoc('projects', 'p-india');
  const s = await openStream(ownerToken);
  // 1. everything in one message
  const u1 = msg(OWNER, { text: 'от Ravi Kumar, индия: Пришли визитку до пятницы.\nСъёмка 2 декабря.' });
  await update(u1);
  let m = await db.getDoc('messages', 'gt' + u1.message.message_id);
  assert.equal(m.data.project, 'p-india'); assert.equal(m.data.review, 'pending'); assert.equal(m.data.proposal, null);
  assert.equal(m.data.text, 'Пришли визитку до пятницы.\nСъёмка 2 декабря.'); assert.equal(m.data.from, 'Ravi Kumar');
  assert.equal(m.data.contact, 'c-ravi', 'matched the contact by name');
  assert.match(lastSay().params.text, /Кастинги в Индии[\s\S]*ждёт ревью\.$/);
  assert.equal(lastSay().params.reply_markup.inline_keyboard[0][0].web_app.url, 'https://prooloog.test/?open=msg-gt' + u1.message.message_id);
  // 2. a forwarded message: the bot asks for the project
  const u2 = msg(OWNER, { text: 'Can you send the showreel today?', forward_origin: { type: 'user', date: 1795000000, sender_user: { id: 9, first_name: 'Ravi', username: 'ravi_cast' } } });
  await update(u2);
  assert.match(lastSay().params.text, /В какой проект сохранить/);
  const keys = lastSay().params.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  assert.ok(keys.includes('p:p-india') && keys.includes('x'));
  assert.equal(await db.getDoc('messages', 'gt' + u2.message.message_id), null, 'nothing saved before the project is chosen');
  await update(tap(OWNER, 'p:p-india'));
  m = await db.getDoc('messages', 'gt' + u2.message.message_id);
  assert.equal(m.data.from, 'Ravi'); assert.equal(m.data.contact, 'c-ravi', 'matched by Telegram username'); assert.equal(m.data.text, 'Can you send the showreel today?');
  assert.equal(lastSay().method, 'editMessageText');
  // 3. header first, then a voice message
  await update(msg(OWNER, { text: 'от Ravi, блог' }));
  assert.match(lastSay().params.text, /Жду сообщение[\s\S]*Личный блог/);
  const u3 = msg(OWNER, { voice: { file_id: 'VOICEFILE12345', duration: 14 } });
  await update(u3);
  m = await db.getDoc('messages', 'gt' + u3.message.message_id);
  assert.equal(m.data.project, 'p-blog'); assert.equal(m.data.file.kind, 'audio'); assert.equal(m.data.file.tg, 'VOICEFILE12345'); assert.equal(m.data.text, '');
  assert.match(lastSay().params.text, /Расшифровка голосового появится/, 'a speech-to-text key is set: the words are on their way');
  await require('../src/stt').idle();
  m = await db.getDoc('messages', 'gt' + u3.message.message_id);
  assert.deepEqual([m.data.text, m.data.stt.error, m.data.file.tg], ['', 'no_file', 'VOICEFILE12345'], 'no file, no words: the record stays as it was');
  // 4. unknown project in the header
  const u4 = msg(OWNER, { text: 'от Мария, марс: привет' });
  await update(u4);
  assert.match(lastSay().params.text, /Не нашёл проект «марс»/);
  await update(tap(OWNER, 'p:p-hub'));
  m = await db.getDoc('messages', 'gt' + u4.message.message_id);
  assert.equal(m.data.project, 'p-hub'); assert.equal(m.data.from, 'Мария'); assert.equal(m.data.text, 'привет');
  // 5. a text file with the header in its caption
  tgFiles['files/TXTFILE1234567'] = Buffer.from('Первая строка письма.\nВторая строка.', 'utf8');
  const u5 = msg(OWNER, { caption: 'от Ravi, индия', document: { file_id: 'TXTFILE1234567', file_name: 'reply.txt', mime_type: 'text/plain', file_size: 60 } });
  await update(u5);
  m = await db.getDoc('messages', 'gt' + u5.message.message_id);
  assert.equal(m.data.text, 'Первая строка письма.\nВторая строка.'); assert.deepEqual(m.data.file, { kind: 'text', name: 'reply.txt' });
  // the project was never changed by any of this
  const after = await db.getDoc('projects', 'p-india');
  assert.equal(after.version, before.version); assert.deepEqual(after.data, before.data);
  // and the open dashboard heard about the new messages
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(s.events.filter((e) => e.event === 'doc' && e.data.coll === 'messages').length >= 5);
  s.close();
});

test('plain text goes to the inbox or becomes a client reply; cancel works', async () => {
  const db = require('../src/db');
  const u1 = msg(OWNER, { text: 'Ravi, блог нужен завтра' });      // looks like a header, is not one
  await update(u1);
  assert.match(lastSay().params.text, /Что сделать с этим текстом/);
  await update(tap(OWNER, 'k:i'));
  assert.equal((await db.getDoc('inbox', 'it' + u1.message.message_id)).data.text, 'Ravi, блог нужен завтра');
  const u2 = msg(OWNER, { text: 'Привет, как дела' });
  await update(u2);
  await update(tap(OWNER, 'k:m'));
  assert.match(lastSay().params.text, /В какой проект/);
  await update(tap(OWNER, 'x'));
  assert.match(lastSay().params.text, /Ничего не сохранено/);
  assert.equal(await db.getDoc('messages', 'gt' + u2.message.message_id), null);
  await update(tap(OWNER, 'p:p-india'));
  assert.match(lastSay().params.text, /нечего сохранять/);
  await update(msg(OWNER, { sticker: { file_id: 'S' } }));
  assert.match(lastSay().params.text, /Пока понимаю/);
});

test('team: invite, roles, owner-only data, removal', async () => {
  await update(msg(OWNER, { text: '/invite @Bob_Editor editor' }));
  assert.match(lastSay().params.text, /Пригласил @Bob_Editor как редактора/);
  const b = await call('POST', '/api/auth/telegram', { json: { initData: initData(BOB) } });
  assert.equal(b.json.role, 'editor'); bobToken = b.json.token;
  assert.equal((await call('PUT', '/api/db/tasks/t1', { token: bobToken, json: { data: { title: 'Задача Боба' } } })).status, 200);
  assert.equal((await call('GET', '/api/db/money', { token: bobToken })).status, 403);
  assert.equal((await call('GET', '/api/db/messages', { token: bobToken })).status, 403);
  assert.equal((await call('PUT', '/api/db/subs/s1', { token: bobToken, json: { data: { title: 'x' } } })).status, 403);
  assert.equal((await call('GET', '/api/export', { token: bobToken })).status, 403);
  // live updates: Bob never hears about owner-only collections
  const sb = await openStream(bobToken), so = await openStream(ownerToken);
  await call('PUT', '/api/db/money/m1', { token: ownerToken, json: { data: { amount: 5 } }, headers: { 'x-client': 'tab-1' } });
  await call('PUT', '/api/db/tasks/t2', { token: ownerToken, json: { data: { title: 'Общая' } }, headers: { 'x-client': 'tab-1' } });
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(sb.events.map((e) => e.data.coll), ['tasks']);
  assert.deepEqual(so.events.map((e) => e.data.coll), ['money', 'tasks']);
  assert.equal(so.events[0].data.src, 'tab-1');
  sb.close(); so.close();
  // the bot works for the team: an editor's client reply is saved for review, and those who run the project hear of it
  let bn = tgCalls.length;
  await update(msg(BOB, { text: 'от Ravi, индия: тест' }));
  const bobSaid = sinceMark(bn, 'sendMessage').map((c) => [String(c.params.chat_id), c.params.text, c.params.reply_markup]);
  const toBob = bobSaid.find((x) => x[0] === String(BOB.id)), toOwner = bobSaid.find((x) => x[0] === String(OWNER.id));
  assert.match(toBob[1], /Сохранил в проект <b>Кастинги в Индии<\/b> от <b>Ravi<\/b>[\s\S]*подтверждают координаторы проекта/);
  assert.equal(toBob[2], undefined, 'no review button for somebody who cannot open the review');
  assert.match(toOwner[1], /<b>Bob<\/b> сохранил\(а\) в проект <b>Кастинги в Индии<\/b> сообщение от <b>Ravi<\/b>/);
  const bobMsg = (await call('GET', '/api/db/messages', { token: ownerToken })).json.docs.filter((d) => d.data.by === 'Bob');
  assert.equal(bobMsg.length, 1); assert.deepEqual([bobMsg[0].data.project, bobMsg[0].data.review, bobMsg[0].data.text], ['p-india', 'pending', 'тест']);
  assert.equal((await call('GET', '/api/db/projects', { token: ownerToken })).json.docs.find((d) => d.id === 'p-india').data.next, 'Домонтировать видеовизитку', 'the project is untouched');
  await call('DELETE', '/api/db/messages/' + bobMsg[0].id, { token: ownerToken });
  // plain text: an editor with every project gets «в ответ клиента» and «во входящие», never a session with Claude
  await update(msg(BOB, { text: 'просто мысль' }));
  assert.deepEqual(lastSay().params.reply_markup.inline_keyboard.flat().map((b) => b.callback_data), ['k:m', 'k:i', 'x']);
  await update(tap(BOB, 'x'));
  // what belongs to the whole dashboard stays with the owner, and the bot says why instead of «only the owner»
  await update(msg(BOB, { text: '/backup' }));
  assert.match(lastSay().params.text, /относится ко всему дэшборду[\s\S]*в боте она тебе не открыта/);
  await update(msg(BOB, { text: '/onboard индия' }));
  assert.match(lastSay().params.text, /Это делают координаторы проекта/);
  await update(msg(BOB, { text: '/help' }));
  assert.match(lastSay().params.text, /перешли мне его сообщение[\s\S]*подтверждают координаторы/);
  // viewer
  await update(msg(OWNER, { text: '/invite @eve_stranger' }));
  const e = await call('POST', '/api/auth/telegram', { json: { initData: initData(EVE) } });
  assert.equal(e.json.role, 'viewer');
  assert.equal((await call('PUT', '/api/db/tasks/t3', { token: e.json.token, json: { data: { title: 'x' } } })).status, 403);
  assert.equal((await call('GET', '/api/db/tasks', { token: e.json.token })).status, 200);
  await update(msg(OWNER, { text: '/members' }));
  assert.match(lastSay().params.text, /Bob[\s\S]*редактор[\s\S]*Eve[\s\S]*зритель/);
  await update(msg(OWNER, { text: '/remove @bob_editor' }));
  assert.equal((await call('GET', '/api/db/tasks', { token: bobToken })).status, 403, 'removed member loses access at once');
});

test('pictures: upload and public link', async () => {
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const up = await call('POST', '/api/files', { token: ownerToken, raw: jpg, type: 'image/jpeg' });
  assert.match(up.json.url, /^\/f\/[\w-]+$/);
  const r = await fetch(BASE + up.json.url);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), jpg);
  assert.equal((await call('POST', '/api/files', { token: ownerToken, raw: Buffer.from('<svg/>'), type: 'image/svg+xml' })).status, 400);
  assert.equal((await call('POST', '/api/files', { raw: jpg, type: 'image/jpeg' })).status, 401);
});

test('voice from Telegram is served to the owner only', async () => {
  tgFiles['files/VOICEFILE12345'] = Buffer.from('OggS-fake-audio');
  const r = await fetch(BASE + '/api/tg/file/VOICEFILE12345?t=' + encodeURIComponent(ownerToken));
  assert.equal(r.status, 200); assert.equal(Buffer.from(await r.arrayBuffer()).toString(), 'OggS-fake-audio');
  assert.equal((await fetch(BASE + '/api/tg/file/VOICEFILE12345')).status, 401);
});

test('backup to the chat and restore from the file', async () => {
  const db = require('../src/db');
  let n = tgCalls.length;
  await update(msg(OWNER, { text: '/backup' }));
  const doc = sinceMark(n, 'sendDocument')[0];
  assert.ok(doc, 'backup file sent'); assert.equal(doc.params.chat_id, String(OWNER.id));
  const backup = JSON.parse(doc.params.json);
  assert.equal(backup.app, 'prooloog'); assert.ok(backup.docs.messages && backup.docs.projects['p-india']);
  // change data after the backup, then restore
  await call('PUT', '/api/db/tasks/after-backup', { token: ownerToken, json: { data: { title: 'лишняя' } } });
  await call('DELETE', '/api/db/projects/p-blog', { token: ownerToken });
  tgFiles['files/BACKUPFILE12345'] = Buffer.from(doc.params.json, 'utf8');
  const s = await openStream(ownerToken);
  await update(msg(OWNER, { caption: '/restore', document: { file_id: 'BACKUPFILE12345', file_name: 'prooloog-backup-2026-11-18.json', mime_type: 'application/json', file_size: 1000 } }));
  assert.match(lastSay().params.text, /будут заменены/);
  assert.equal(await db.getDoc('projects', 'p-blog'), null, 'nothing changes before confirmation');
  await update(tap(OWNER, 'rs:y'));
  assert.match(lastSay().params.text, /данные заменены/);
  assert.ok(await db.getDoc('projects', 'p-blog'));
  assert.equal(await db.getDoc('tasks', 'after-backup'), null);
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(s.events.some((e) => e.event === 'reload'));
  s.close();
  // not a backup
  tgFiles['files/JUNKFILE1234567'] = Buffer.from('{"hello":1}');
  await update(msg(OWNER, { caption: '/restore', document: { file_id: 'JUNKFILE1234567', file_name: 'x.json', mime_type: 'application/json', file_size: 11 } }));
  assert.match(lastSay().params.text, /не похоже на копию/);
  // export and import over the API
  const ex = await call('GET', '/api/export', { token: ownerToken });
  assert.equal(ex.json.app, 'prooloog');
  const imp = await call('POST', '/api/import', { token: ownerToken, json: { app: 'prooloog', docs: { inbox: { i9: { text: 'из импорта' } } }, mode: 'merge' } });
  assert.equal(imp.json.imported, 1);
  assert.ok(await db.getDoc('projects', 'p-india'), 'merge keeps the rest');
});

test('a deletion leaves a mark for later merges', async () => {
  assert.equal((await call('PUT', '/api/db/tasks/t-gone-1', { token: ownerToken, json: { data: { title: 'to delete', project: 'p-a', u: '2026-11-18T10:00:00.000Z' } } })).status, 200);
  assert.equal((await call('DELETE', '/api/db/tasks/t-gone-1', { token: ownerToken })).status, 200);
  const marks = (await call('GET', '/api/db/gone', { token: ownerToken })).json.docs;
  const m = marks.find((x) => x.id === 'tasks-t-gone-1');
  assert.ok(m, 'mark exists');
  assert.equal(m.data.c, 'tasks'); assert.equal(m.data.i, 't-gone-1'); assert.ok(m.data.at > '2026-11-18T10:00:00.000Z');
  // deleting something that is not there leaves nothing
  await call('DELETE', '/api/db/tasks/t-never-was', { token: ownerToken });
  assert.ok(!(await call('GET', '/api/db/gone', { token: ownerToken })).json.docs.some((x) => x.id === 'tasks-t-never-was'));
  // marks are the owner's only: Eve is a viewer
  const eve = await call('POST', '/api/auth/telegram', { json: { initData: initData(EVE) } });
  assert.equal(eve.json.role, 'viewer');
  assert.equal((await call('GET', '/api/db/gone', { token: eve.json.token })).status, 403);
});

test('the dashboard can ask the bot to send the copy to the chat', async () => {
  const n = tgCalls.length;
  assert.equal((await call('POST', '/api/backup/send', { token: ownerToken })).status, 200);
  const doc = sinceMark(n, 'sendDocument')[0];
  assert.equal(doc.params.chat_id, String(OWNER.id));
  assert.equal(JSON.parse(doc.params.json).app, 'prooloog');
  assert.equal((await call('POST', '/api/backup/send', {})).status, 401);
});

test('scheduled backup: once the period has passed', async () => {
  const db = require('../src/db'), bot = require('../src/bot');
  await db.kvSet('last_backup', { at: Date.now() - 8 * 864e5 });
  const n = tgCalls.length;
  await bot.maybeBackup();
  assert.equal(sinceMark(n, 'sendDocument').length, 1);
  await bot.maybeBackup();
  assert.equal(sinceMark(n, 'sendDocument').length, 1, 'not again until the next period');
});

test('Claude answers through the server', async () => {
  aiMode = 'ok';
  const r = await call('POST', '/api/ai', { token: ownerToken, json: { input: [{ role: 'user', content: 'Контекст' }, { role: 'user', content: 'Вопрос' }] } });
  assert.equal(r.status, 200);
  const lines = r.text.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines, [{ d: 'Привет' }, { d: ', Алекс' }, { done: true, truncated: false }]);
  assert.equal(aiSrv.last.headers.authorization, 'Bearer sk-test');
  assert.equal(aiSrv.last.headers['anthropic-version'], '2026-10-21');
  assert.equal(aiSrv.last.body.stream, true);
  assert.deepEqual(aiSrv.last.body.messages, [{ role: 'user', content: 'Контекст\n\nВопрос' }]);
  aiMode = 'long';
  assert.deepEqual(JSON.parse((await call('POST', '/api/ai', { token: ownerToken, json: { input: 'Привет' } })).text.trim().split('\n').pop()), { done: true, truncated: true });
  aiMode = 'overloaded';
  assert.deepEqual(JSON.parse((await call('POST', '/api/ai', { token: ownerToken, json: { input: 'Привет' } })).text.trim().split('\n').pop()), { error: 'upstream' });
  aiMode = 'badkey';
  const bad = await call('POST', '/api/ai', { token: ownerToken, json: { input: 'Привет' } });
  assert.equal(bad.status, 502); assert.equal(bad.json.error, 'not_granted');
  assert.equal((await call('POST', '/api/ai', { token: ownerToken, json: { input: '' } })).status, 400);
  assert.equal((await call('POST', '/api/ai', { json: { input: 'x' } })).status, 401);
});

test('Claude usage is counted per day, with a cost estimate', async () => {
  await new Promise((r) => setTimeout(r, 150));
  const days = (await call('GET', '/api/db/usage', { token: ownerToken })).json.docs;
  assert.equal(days.length, 1);
  const u = days[0].data;
  assert.ok(u.n >= 1 && u.by.page.n === u.n, 'page requests are counted');
  assert.equal(u.in, 100 * u.n); assert.ok(u.out >= u.n);
  assert.ok(Math.abs(u.cost - (u.in * 2 + u.out * 10) / 1e6) < 1e-9, 'cost by the price list of the model');
  assert.equal(u.models['claude-sonnet-5-5'], u.n);
});

test('a session with Claude in the bot: a talk, actions on the data, memory at the end', async () => {
  aiMode = 'ok';
  const session = require('../src/session'), dbm = require('../src/db');
  const docs = async (coll) => (await call('GET', '/api/db/' + coll, { token: ownerToken })).json.docs;
  const lastMsg = () => aiSrv.last.body.messages[aiSrv.last.body.messages.length - 1];
  const say = (text) => ({ content: [{ type: 'text', text }], stop_reason: 'end_turn' });
  const use = (id, name, input, text) => ({ content: (text ? [{ type: 'text', text }] : []).concat([{ type: 'tool_use', id, name, input }]), stop_reason: 'tool_use' });
  await call('PUT', '/api/db/projects/p-ask', { token: ownerToken, json: { data: { name: 'Проект для вопроса', status: 'active', order: 1 } } });
  await call('PATCH', '/api/db/settings/main', { token: ownerToken, json: { data: { meet: { zoom: 'https://zoom.us/j/555' } } } });

  // «/ask вопрос» opens a session; the answer carries the button that ends it
  await update(msg(OWNER, { text: '/ask Что у меня на этой неделе?' }));
  assert.equal(lastSay().params.text, 'На этой неделе главное: пилот блога.');
  assert.deepEqual(lastSay().params.reply_markup.inline_keyboard, [[{ text: 'Завершить сессию', callback_data: 'as:end' }]]);
  const sent = aiSrv.last.body;
  assert.equal(sent.stream, undefined);
  assert.match(sent.system, /ДАННЫЕ ДЭШБОРДА СЕЙЧАС[\s\S]*Проект для вопроса/);
  assert.match(sent.system, /постоянные ссылки владельца: Zoom https:\/\/zoom\.us\/j\/555/);
  assert.deepEqual(sent.tools.map((t) => t.name), ['status', 'list', 'get', 'write', 'add_message', 'create', 'remember']);
  assert.ok(sent.tools.every((t) => t.input_schema && t.input_schema.type === 'object' && !t.inputSchema), 'tools in the shape the API takes');
  assert.equal(lastMsg().content, 'Что у меня на этой неделе?');
  // from now on a plain message is a turn of the talk, with what was said before
  await update(msg(OWNER, { text: 'А потом?' }));
  assert.deepEqual(aiSrv.last.body.messages.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.equal(lastSay().params.text, 'На этой неделе главное: пилот блога.');
  await new Promise((r) => setTimeout(r, 150));
  const u = (await docs('usage'))[0].data;
  assert.equal(u.by.bot.n, 2); assert.equal(u.by.bot.in, 2400);
  await update(msg(OWNER, { text: '/usage' }));
  assert.match(lastSay().params.text, /запросов \d+[\s\S]*\$/);

  // Claude acts: a meeting is created, and Claude gets the participant's links back
  aiScript.push(use('tu_1', 'create', { collection: 'events', data: { title: 'Созвон с Джоном', project: 'p-ask', date: '2031-06-01', time: '10:00', call: 'zoom', link: 'https://zoom.us/j/555', rem: [15], lang: 'en' } }, 'Назначаю.'),
    say('**Готово**: встреча назначена на 1 июня в 10:00.'));
  await update(msg(OWNER, { text: 'Назначь созвон с Джоном 1 июня в 10 утра, он говорит по-английски' }));
  assert.equal(lastSay().params.text, 'Готово: встреча назначена на 1 июня в 10:00.', 'plain text for Telegram');
  const ev = (await docs('events')).find((d) => d.data.title === 'Созвон с Джоном');
  assert.match(ev.id, /^e[0-9a-f]{10}$/);
  assert.deepEqual([ev.data.project, ev.data.date, ev.data.time, ev.data.call, ev.data.link, ev.data.rem, ev.data.lang], ['p-ask', '2031-06-01', '10:00', 'zoom', 'https://zoom.us/j/555', [15], 'en']);
  assert.match(ev.data.share, /^[0-9a-f]{24}$/);
  const back = aiSrv.last.body.messages, tr = lastMsg().content[0];
  assert.deepEqual([tr.type, tr.tool_use_id, tr.is_error], ['tool_result', 'tu_1', undefined]);
  assert.match(tr.content, new RegExp('"english":"https://t\\.me/prooloog_test_bot\\?start=even_' + ev.data.share + '"'));
  assert.deepEqual(back[back.length - 2].content.map((b) => b.type), ['text', 'tool_use'], 'the tool call goes back as it came');
  // a tool that fails tells Claude so, and the talk goes on
  aiScript.push(use('tu_2', 'write', { ops: [{ op: 'merge', collection: 'nope', id: 'x', data: { a: 1 } }] }), say('Такой коллекции нет.'));
  await update(msg(OWNER, { text: 'Поменяй что-нибудь в nope' }));
  assert.deepEqual([lastMsg().content[0].is_error, /Unknown collection/.test(lastMsg().content[0].content)], [true, true]);
  assert.equal(lastSay().params.text, 'Такой коллекции нет.');
  // a forwarded message inside a session goes to Claude with its author
  await update(msg(OWNER, { text: 'Давайте в четверг', forward_origin: { type: 'hidden_user', sender_user_name: 'Наташа', date: Math.floor(Date.now() / 1000) } }));
  assert.equal(lastMsg().content, 'Пересланное сообщение от Наташа:\nДавайте в четверг');
  // «запомни»: a note in the memory at once
  aiScript.push(use('tu_3', 'remember', { text: 'Созвоны с Джоном ведём на английском' }), say('Запомнил.'));
  await update(msg(OWNER, { text: 'Запомни: с Джоном говорим по-английски' }));
  assert.deepEqual((await docs('memory')).map((d) => [d.data.kind, d.data.text]), [['note', 'Созвоны с Джоном ведём на английском']]);

  // the button ends the session: Claude writes what to remember, the talk is kept next to it
  aiScript.push(say('Созвон с Джоном и неделя\n- Назначен созвон с Джоном на 1 июня, 10:00, на английском\n- Главное на неделе: пилот блога'));
  let n = tgCalls.length;
  await update(tap(OWNER, 'as:end'));
  assert.equal(lastSay().params.text, 'Сессия с Claude завершена. Запомнил:\n\nСозвон с Джоном и неделя\n- Назначен созвон с Джоном на 1 июня, 10:00, на английском\n- Главное на неделе: пилот блога\n\nВсё, что в памяти: /memory');
  assert.ok(sinceMark(n, 'editMessageReplyMarkup').length, 'the button is gone from the old answer');
  assert.match(aiSrv.last.body.system, /^Ты ведёшь память ассистента/);
  assert.match(aiSrv.last.body.messages[0].content, /^Владелец: Что у меня на этой неделе\?\n\nClaude: На этой неделе главное: пилот блога\./);
  const mem = (await docs('memory')).find((d) => d.data.kind === 'session').data;
  assert.deepEqual([mem.title, mem.why, mem.turns, mem.talk.length, mem.talk[0].r, mem.src], ['Созвон с Джоном и неделя', 'button', 12, 12, 'u', 'bot']);
  assert.equal((await call('GET', '/api/db/memory', { token: bobToken })).status, 403, 'the memory is the owner\'s');
  // the session is over: a plain text is a note or a client reply again
  await update(msg(OWNER, { text: 'Просто заметка' }));
  assert.match(lastSay().params.text, /Что сделать с этим текстом/);
  await update(tap(OWNER, 'x'));
  await update(tap(OWNER, 'as:end'));
  assert.match(lastSay().params.text, /уже завершена/);

  // the next session knows what the earlier ones left
  await update(msg(OWNER, { text: '/ask' }));
  assert.match(lastSay().params.text, /^Сессия с Claude открыта\./);
  await update(msg(OWNER, { text: 'Что ты помнишь?' }));
  assert.match(aiSrv.last.body.system, /ПАМЯТЬ ПРОШЛЫХ СЕССИЙ[\s\S]*Назначен созвон с Джоном на 1 июня[\s\S]*Созвоны с Джоном ведём на английском/);
  assert.equal(aiSrv.last.body.messages.length, 1, 'a new session starts clean');
  // 30 minutes of silence close it, quietly, with its memory
  const s = await dbm.kvGet(session.KEY);
  await dbm.kvSet(session.KEY, Object.assign({}, s, { lastAt: Date.now() - 31 * 60000 }));
  aiScript.push(say('Вопрос о памяти\n- Владелец спрашивал, что помнит ассистент'));
  n = tgCalls.length;
  assert.equal(await session.sweep(), true);
  const quiet = sinceMark(n, 'sendMessage')[0].params;
  assert.match(quiet.text, /^Сессия с Claude закрыта: 30 минут было тихо\. Запомнил:\n\nВопрос о памяти/);
  assert.equal(quiet.disable_notification, true);
  assert.equal(await session.sweep(), false);
  assert.equal((await docs('memory')).filter((d) => d.data.why === 'idle').length, 1);
  // what is in the memory, and how to clear it
  await update(msg(OWNER, { text: '/memory' }));
  assert.match(lastSay().params.text, /<b>Память Claude<\/b>: записей 3[\s\S]*Вопрос о памяти[\s\S]*\/forget/);
  await update(msg(OWNER, { text: '/forget' }));
  assert.match(lastSay().params.text, /записей: 3\. Стереть всё\? Тогда напиши: \/forget да/);
  assert.equal((await docs('memory')).length, 3);
  await update(msg(OWNER, { text: '/forget да' }));
  assert.equal((await docs('memory')).length, 0);
  // a bad key is explained, not hidden; nothing is remembered about a talk that never happened
  aiMode = 'badkey';
  await update(msg(OWNER, { text: '/ask ещё вопрос' }));
  assert.match(lastSay().params.text, /не принял ключ/);
  aiMode = 'ok';
  await update(msg(OWNER, { text: '/end' }));
  assert.match(lastSay().params.text, /^Сессия с Claude завершена\.$/);
  assert.equal((await docs('memory')).length, 0);
  await update(msg(OWNER, { text: '/end' }));
  assert.match(lastSay().params.text, /Сессии с Claude сейчас нет/);
});

test('connector for Claude: address from the bot, tools, review rule, merge', async () => {
  await update(msg(EVE, { text: '/connect' }));
  assert.match(lastSay().params.text, /в боте она тебе не открыта/);
  await update(msg(OWNER, { text: '/connect' }));
  const url = /<code>(https:\/\/prooloog\.test\/mcp\/[A-Za-z0-9_-]{20,})<\/code>/.exec(lastSay().params.text);
  assert.ok(url, 'the owner gets the address');
  const pathOf = (u) => u.replace('https://prooloog.test', '');
  const rpc = (p, method, params, id = 1) => call('POST', p, { json: { jsonrpc: '2.0', id, method, params }, headers: { accept: 'application/json, text/event-stream' } });
  const mp = pathOf(url[1]);
  assert.equal((await rpc('/mcp/wrong-token-wrong-token-wrong', 'tools/list')).status, 404);
  assert.equal((await call('GET', mp)).status, 405);
  const init = await rpc(mp, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal(init.json.result.protocolVersion, '2025-06-18');
  assert.ok(init.json.result.capabilities.tools);
  assert.equal((await rpc(mp, 'initialize', { protocolVersion: '2099-01-01' })).json.result.protocolVersion, '2025-06-18');
  assert.equal((await call('POST', mp, { json: { jsonrpc: '2.0', method: 'notifications/initialized' } })).status, 202);
  const tools = (await rpc(mp, 'tools/list')).json.result.tools.map((t) => t.name);
  assert.deepEqual(tools, ['status', 'list', 'get', 'write', 'add_message', 'answers', 'sync']);
  const tool = async (name, args) => { const r = await rpc(mp, 'tools/call', { name, arguments: args }); return { err: !!r.json.result.isError, v: r.json.result.isError ? r.json.result.content[0].text : JSON.parse(r.json.result.content[0].text) }; };
  const st = await tool('status', {});
  assert.ok(st.v.records.projects >= 1 && /^\d{4}-\d{2}-\d{2}$/.test(st.v.today));
  assert.ok((await tool('list', { collection: 'projects' })).v.records.some((r) => r.id === 'p-ask'));
  assert.equal((await tool('list', { collection: 'nope' })).err, true);
  // direct changes: set, merge, delete with a mark
  const w = await tool('write', { ops: [{ op: 'set', collection: 'tasks', id: 't-mcp', data: { title: 'Из Claude', project: 'p-ask', status: 'todo' } }, { op: 'merge', collection: 'tasks', id: 't-mcp', data: { due: '2026-11-20' } }] });
  assert.equal(w.err, false);
  const got = await tool('get', { collection: 'tasks', id: 't-mcp' });
  assert.equal(got.v.data.title, 'Из Claude'); assert.equal(got.v.data.due, '2026-11-20'); assert.ok(got.v.data.u);
  await tool('write', { ops: [{ op: 'delete', collection: 'tasks', id: 't-mcp' }] });
  assert.equal((await tool('get', { collection: 'tasks', id: 't-mcp' })).v.missing, true);
  assert.ok((await tool('get', { collection: 'gone', id: 'tasks-t-mcp' })).v.data.at);
  // a client message waits for review, the project stays as it was
  const before = (await tool('get', { collection: 'projects', id: 'p-ask' })).v.data;
  const am = await tool('add_message', { project: 'p-ask', from: 'Наташа', text: 'Давайте созвонимся завтра', items: [{ t: 'next', to: 'Созвон с Наташей' }, { bad: 1 }] });
  const m = (await tool('get', { collection: 'messages', id: am.v.saved.id })).v.data;
  assert.equal(m.review, 'pending'); assert.equal(m.proposal.items.length, 1); assert.equal(m.src, 'claude');
  assert.deepEqual((await tool('get', { collection: 'projects', id: 'p-ask' })).v.data, before);
  assert.equal((await tool('add_message', { project: 'p-none', text: 'x' })).err, true);
  // merge: the fresher record wins, a deletion mark deletes, an older copy changes nothing
  await tool('write', { ops: [{ op: 'set', collection: 'tasks', id: 't-old', data: { title: 'Здесь свежее', project: 'p-ask' } }, { op: 'set', collection: 'tasks', id: 't-del', data: { title: 'Удалят с той стороны', project: 'p-ask' } }] });
  const sy = await tool('sync', { docs: {
    tasks: { 't-new': { title: 'Новая с той стороны', project: 'p-ask', u: '2026-11-18T10:00:00.000Z' }, 't-old': { title: 'Там старее', project: 'p-ask', u: '2020-01-01T00:00:00.000Z' }, 'bad id!': { title: 'x' } },
    gone: { 'tasks-t-del': { c: 'tasks', i: 't-del', at: '2099-01-01T00:00:00.000Z', u: '2099-01-01T00:00:00.000Z' } },
    nope: { a: { b: 1 } },
  } });
  assert.deepEqual(sy.v.changedHere, { added: 1, updated: 0, deleted: 1, kept: 1 });
  assert.equal(sy.v.docs.tasks['t-new'].title, 'Новая с той стороны');
  assert.equal(sy.v.docs.tasks['t-old'].title, 'Здесь свежее');
  assert.equal(sy.v.docs.tasks['t-del'], undefined);
  assert.ok(sy.v.docs.gone['tasks-t-del']);
  // a new address switches the old one off
  await update(msg(OWNER, { text: '/connect new' }));
  assert.equal((await rpc(mp, 'tools/list')).status, 404);
});

test('reminders: rules of the event, the call link, a participant with rules of their own', async () => {
  const remind = require('../src/remind'), clock = require('../src/clock');
  await call('PUT', '/api/db/settings/main', { token: ownerToken, json: { data: { capacity: 40, tz: 'Asia/Kolkata' } } });
  clock.forget();
  await call('PUT', '/api/db/events/e-rem', { token: ownerToken, json: { data: { title: 'Созвон с Наташей', project: 'p-ask', date: '2026-12-01', time: '10:00', rem: [60, 15], link: 'https://zoom.us/j/123', share: 'sharetoken123456' } } });
  const start = clock.wallToMs('2026-12-01', '10:00', 'Asia/Kolkata');
  assert.equal(new Date(start).toISOString(), '2026-12-01T04:30:00.000Z');
  const texts = (n) => sinceMark(n, 'sendMessage').map((c) => [String(c.params.chat_id), c.params.text]);
  let n = tgCalls.length;
  assert.equal(await remind.tick(start - 61 * 60000), 0, 'too early');
  assert.equal(await remind.tick(start - 60 * 60000 + 1000), 1);
  assert.match(texts(n)[0][1], /Через 1 час: <b>Созвон с Наташей<\/b>[\s\S]*1 дек, 10:00 · Проект для вопроса[\s\S]*zoom\.us/);
  assert.equal(texts(n)[0][0], String(OWNER.id));
  assert.equal(await remind.tick(start - 60 * 60000 + 30000), 0, 'never twice');
  // a participant opens the bot by the link of the event: the language first, the likely one offered first
  const subOf = async (u) => (await call('GET', '/api/db/evsubs', { token: ownerToken })).json.docs.find((x) => x.data.event === 'e-rem' && x.data.tg === String(u.id));
  const keys = (c) => c.params.reply_markup.inline_keyboard.map((row) => row.map((b) => [b.text, b.callback_data]));
  const EVR = Object.assign({}, EVE, { language_code: 'ru' });
  n = tgCalls.length;
  await update(msg(EVR, { text: '/start ev_sharetoken123456' }));
  assert.equal(lastSay().params.text, '<b>Созвон с Наташей</b>\n🌐 Выберите язык · Choose your language');
  assert.deepEqual(keys(lastSay()), [[['Русский', 'el:e-rem:ru'], ['English', 'el:e-rem:en']]]);
  let sub = await subOf(EVE);
  assert.deepEqual([sub.data.rem, sub.data.lang, sub.data.asked], [[5], 'ru', false], 'subscribed at once, in the likely language, even if the question is never answered');
  await update(tap(EVR, 'el:e-rem:ru'));
  assert.equal(lastSay().method, 'editMessageText');
  assert.equal(lastSay().params.text, '<b>Созвон с Наташей</b>\n1 дек, 10:00 (UTC+5:30)\n\nСсылка на созвон: https://zoom.us/j/123\nЗа 5 минут до начала пришлю её ещё раз.\n\nНапомню за 5 минут.\nКнопками ниже можно выбрать, когда напоминать.', 'the call link comes at once, right after the language');
  assert.deepEqual(keys(lastSay()), [[['Открыть созвон', undefined]], [['✓ за 5 минут', 'er:e-rem:5'], ['за 15 минут', 'er:e-rem:15']], [['за час', 'er:e-rem:60'], ['за день', 'er:e-rem:1440']], [['🌐 Язык', 'el:e-rem:ask']]]);
  assert.equal(lastSay().params.reply_markup.inline_keyboard[0][0].url, 'https://zoom.us/j/123');
  await update(tap(EVR, 'er:e-rem:15'));
  sub = await subOf(EVE);
  assert.deepEqual([sub.data.rem, sub.data.lang, sub.data.asked], [[15, 5], 'ru', true]);
  // the choice is remembered: the next link opens without a question
  await call('PUT', '/api/db/events/e-rem2', { token: ownerToken, json: { data: { title: 'Вторая встреча', date: '2026-12-02', time: '11:00', share: 'sharetoken2222222' } } });
  await update(msg(Object.assign({}, EVE, { language_code: 'en' }), { text: '/start ev_sharetoken2222222' }));
  assert.match(lastSay().params.text, /^<b>Вторая встреча<\/b>\n2 дек, 11:00 \(UTC\+5:30\)\n\nНапомню за 5 минут\.\nКнопками/);
  await update(msg(EVR, { text: '/start ev_nosuchtoken000000' }));
  assert.match(lastSay().params.text, /больше не действует\. Попросите у организатора/);
  // the organizer fixed English in the link: no question, whatever the person's Telegram says
  const JOHN = { id: 777301, first_name: 'John', language_code: 'de' };
  await update(msg(JOHN, { text: '/start even_sharetoken123456' }));
  assert.equal(lastSay().params.text, "<b>Созвон с Наташей</b>\nDec 1, 10:00 (UTC+5:30)\n\nCall link: https://zoom.us/j/123\nI'll send it again 5 minutes before the start.\n\nI'll remind you 5 minutes before.\nUse the buttons below to choose when to be reminded.");
  assert.deepEqual(keys(lastSay()).flat().map((b) => b[0]), ['Join the call', '✓ 5 minutes before', '15 minutes before', '1 hour before', '1 day before', '🌐 Language']);
  n = tgCalls.length;
  await update(tap(JOHN, 'er:e-rem:60'));
  assert.equal(sinceMark(n, 'answerCallbackQuery')[0].params.text, "I'll remind you 1 hour before");
  assert.deepEqual([(await subOf(JOHN)).data.lang, (await subOf(JOHN)).data.asked], ['en', true]);
  await update(msg(JOHN, { text: '/start even_nosuchtoken000000' }));
  assert.match(lastSay().params.text, /^This meeting link no longer works/);
  // the link leaves the choice, the person's Telegram is not in Russian: English is offered first
  const ANA = { id: 777302, first_name: 'Ana', language_code: 'es' };
  await update(msg(ANA, { text: '/start ev_sharetoken123456' }));
  assert.deepEqual(keys(lastSay()), [[['English', 'el:e-rem:en'], ['Русский', 'el:e-rem:ru']]]);
  assert.deepEqual([(await subOf(ANA)).data.lang, (await subOf(ANA)).data.asked], ['en', false]);
  // 15 minutes before: the owner and the participant who asked for it; 5 minutes before: the link goes to everybody, each in their language
  n = tgCalls.length;
  assert.equal(await remind.tick(start - 15 * 60000 + 2000), 2);
  assert.deepEqual(texts(n).map((x) => x[0]).sort(), [String(OWNER.id), String(EVE.id)].sort());
  assert.match(texts(n).find((x) => x[0] === String(EVE.id))[1], /Через 15 минут[\s\S]*\(UTC\+5:30\)[\s\S]*zoom\.us/);
  n = tgCalls.length;
  assert.equal(await remind.tick(start - 5 * 60000 + 2000), 4);
  const to = (u) => texts(n).find((x) => x[0] === String(u.id))[1];
  assert.equal(to(EVE), '⏰ Через 5 минут: <b>Созвон с Наташей</b>\n1 дек, 10:00 (UTC+5:30)\nСсылка: https://zoom.us/j/123');
  assert.equal(to(JOHN), '⏰ In 5 minutes: <b>Созвон с Наташей</b>\nDec 1, 10:00 (UTC+5:30)\nLink: https://zoom.us/j/123');
  assert.match(to(ANA), /^⏰ In 5 minutes:/, 'no answer to the question: the likely language');
  assert.match(to(OWNER), /^⏰ Через 5 минут:[\s\S]*Ссылка: https:\/\/zoom\.us\/j\/123/);
  // the language can be changed later with the button under the meeting
  await update(tap(ANA, 'el:e-rem:ask'));
  assert.match(lastSay().params.text, /Выберите язык · Choose your language/);
  n = tgCalls.length;
  await update(tap(ANA, 'el:e-rem:ru'));
  assert.equal(sinceMark(n, 'answerCallbackQuery')[0].params.text, 'Язык: русский');
  assert.match(lastSay().params.text, /Напомню за 5 минут/);
  assert.deepEqual([(await subOf(ANA)).data.lang, (await subOf(ANA)).data.asked], ['ru', true]);
  const i18n = require('../src/i18n');
  assert.equal(i18n.of('en').before(1), 'In 1 minute'); assert.equal(i18n.of('en').before(120), 'In 2 hours'); assert.equal(i18n.of('en').before(1440), 'In 1 day');
  assert.equal(i18n.guess('ru-RU'), 'ru'); assert.equal(i18n.guess(undefined), 'en'); assert.deepEqual(i18n.offer('hi'), ['en', 'ru']);
  assert.equal(await remind.tick(start + 11 * 60000), 0, 'nothing after the start');
  // a daily event without rules and without a link stays silent; with a rule it fires every day
  await call('PUT', '/api/db/events/e-day', { token: ownerToken, json: { data: { title: 'Эфир', date: '2026-12-01', time: '08:00', repeat: 'daily', rem: [10] } } });
  const d2 = clock.wallToMs('2026-12-03', '08:00', 'Asia/Kolkata');
  n = tgCalls.length;
  assert.equal(await remind.tick(d2 - 10 * 60000 + 1000), 1);
  assert.match(texts(n)[0][1], /Через 10 минут: <b>Эфир<\/b>\n3 дек, 08:00/);
  assert.equal(remind.before(2880), 'Через 2 дня'); assert.equal(remind.before(90), 'Через 90 минут');
  assert.deepEqual(remind.rules([5, '15', 5, 0, 99999, 60]), [60, 15, 5]);
  await call('PUT', '/api/db/settings/main', { token: ownerToken, json: { data: { capacity: 40 } } });
  clock.forget();
});

test('invite link: access to chosen projects at a chosen level', async () => {
  const CAROL = { id: 777006, first_name: 'Carol', username: 'carol_guest' }, DAN = { id: 777007, first_name: 'Dan', username: 'dan_guest' };
  const put = (path, data, token = ownerToken) => call('PUT', '/api/db/' + path, { token, json: { data } });
  await put('projects/p-a2', { name: 'Открытый проект', status: 'active', order: 50 });
  await put('projects/p-b2', { name: 'Закрытый проект', status: 'active', order: 51 });
  await put('tasks/ta-1', { title: 'В открытом', project: 'p-a2' });
  await put('tasks/tb-1', { title: 'В закрытом', project: 'p-b2' });
  await put('inbox/in-free', { text: 'Мысль без проекта' });
  // only the owner makes links; a link needs real projects
  assert.equal((await call('POST', '/api/share/links', { token: ownerToken, json: { role: 'viewer', projects: ['nope'] } })).status, 400);
  const link = await call('POST', '/api/share/links', { token: ownerToken, json: { role: 'viewer', projects: ['p-a2', 'nope'] } });
  assert.equal(link.status, 200); assert.deepEqual(link.json.projects, ['p-a2']);
  assert.match(link.json.url, /^https:\/\/t\.me\/prooloog_test_bot\?start=inv_[A-Za-z0-9_-]{16,}$/);
  const share0 = (await call('GET', '/api/share', { token: ownerToken })).json;
  assert.ok(share0.links.some((l) => l.token === link.json.token && l.url === link.json.url));
  // the owner opening his own link changes nothing; a guest gets in
  await update(msg(OWNER, { text: '/start inv_' + link.json.token }));
  assert.match(lastSay().params.text, /собственная ссылка/);
  let n = tgCalls.length;
  await update(msg(CAROL, { text: '/start inv_' + link.json.token }));
  const said = sinceMark(n, 'sendMessage').map((c) => [String(c.params.chat_id), c.params.text]);
  assert.match(said.find((x) => x[0] === String(CAROL.id))[1], /открыт доступ[\s\S]*Открытый проект[\s\S]*можно смотреть/);
  assert.match(said.find((x) => x[0] === String(OWNER.id))[1], /Carol[\s\S]*вход по приглашению[\s\S]*зритель/);
  await update(msg(DAN, { text: '/start inv_' + link.json.token }));
  assert.match(lastSay().params.text, /уже использована/);
  assert.equal((await call('POST', '/api/auth/telegram', { json: { initData: initData(DAN) } })).status, 403);
  // Carol sees one project and what belongs to it
  const c = await call('POST', '/api/auth/telegram', { json: { initData: initData(CAROL) } });
  assert.equal(c.json.role, 'viewer'); assert.deepEqual(c.json.projects, ['p-a2']);
  const ct = c.json.token, ids = async (coll) => (await call('GET', '/api/db/' + coll, { token: ct })).json.docs.map((d) => d.id);
  assert.deepEqual(await ids('projects'), ['p-a2']);
  assert.deepEqual(await ids('tasks'), ['ta-1']);
  assert.deepEqual(await ids('inbox'), []);
  assert.equal((await call('GET', '/api/db/settings', { token: ct })).status, 200);
  assert.equal((await call('GET', '/api/db/money', { token: ct })).status, 403);
  assert.equal((await put('tasks/ta-2', { title: 'x', project: 'p-a2' }, ct)).status, 403, 'a viewer never writes');
  assert.equal((await call('GET', '/api/share', { token: ct })).status, 403);
  // the owner raises her to editor of the same project
  assert.equal((await call('PATCH', '/api/share/members/' + CAROL.id, { token: ownerToken, json: { role: 'editor', projects: ['p-a2'] } })).status, 200);
  assert.equal((await put('tasks/ta-2', { title: 'От Carol', project: 'p-a2' }, ct)).status, 200);
  // the chat with a person: the bot sends the owner a message where the name opens the person's profile
  const chatMark = tgCalls.length;
  assert.equal((await call('POST', '/api/share/members/' + CAROL.id + '/chat', { token: ownerToken })).json.ok, true);
  const chatSay = sinceMark(chatMark, 'sendMessage')[0];
  assert.ok(chatSay && String(chatSay.params.chat_id) === String(OWNER.id) && chatSay.params.text.includes('<a href="tg://user?id=' + CAROL.id + '">Carol</a>'), 'the owner gets the link to the person');
  assert.equal((await call('POST', '/api/share/members/' + CAROL.id + '/chat', { token: ct })).status, 403, 'only the owner asks for it');
  assert.equal((await call('POST', '/api/share/members/999000111/chat', { token: ownerToken })).status, 404);
  assert.equal((await put('tasks/tb-2', { title: 'Чужое', project: 'p-b2' }, ct)).status, 403);
  assert.equal((await put('tasks/ta-3', { title: 'Без проекта' }, ct)).status, 403);
  assert.equal((await call('PATCH', '/api/db/tasks/ta-2', { token: ct, json: { data: { project: 'p-b2' } } })).status, 403, 'cannot move a record out');
  assert.equal((await call('PATCH', '/api/db/tasks/tb-1', { token: ct, json: { data: { title: 'взлом' } } })).status, 403);
  assert.equal((await call('DELETE', '/api/db/tasks/tb-1', { token: ct })).status, 403);
  assert.equal((await put('projects/p-new', { name: 'Новый' }, ct)).status, 403);
  assert.equal((await call('DELETE', '/api/db/projects/p-a2', { token: ct })).status, 403);
  assert.equal((await call('PATCH', '/api/db/projects/p-a2', { token: ct, json: { data: { next: 'Шаг от Carol' } } })).status, 200);
  assert.equal((await call('PATCH', '/api/db/settings/main', { token: ct, json: { data: { capacity: 1 } } })).status, 403);
  assert.equal((await put('tasks/ta-2', { title: 'Проект потерялся' }, ct)).status, 403, 'a full rewrite cannot drop the project');
  // live updates follow the same border: nothing about other projects, not even an id
  const wait = () => new Promise((r) => setTimeout(r, 150));
  const docs = (st) => st.events.filter((e) => e.event === 'doc').map((e) => [e.data.coll, e.data.id, e.data.data && e.data.data.title]);
  const sc = await openStream(ct);
  await put('tasks/tb-3', { title: 'Закрытая новость', project: 'p-b2' });
  await put('tasks/ta-4', { title: 'Открытая новость', project: 'p-a2' });
  await put('projects/p-b2', { name: 'Закрытый проект', status: 'paused', order: 51 });
  await call('DELETE', '/api/db/tasks/tb-3', { token: ownerToken });
  await call('PATCH', '/api/db/tasks/ta-4', { token: ownerToken, json: { data: { project: 'p-b2' } } });
  await wait();
  assert.deepEqual(docs(sc), [['tasks', 'ta-4', 'Открытая новость'], ['tasks', 'ta-4', null]], 'a record that leaves her project is taken away, the rest is silence');
  // the list for the owner
  const share = (await call('GET', '/api/share', { token: ownerToken })).json;
  const row = share.members.find((m) => m.id === String(CAROL.id));
  assert.equal(row.role, 'editor'); assert.deepEqual(row.projects, ['p-a2']);
  assert.ok(!share.links.some((l) => l.token === link.json.token), 'a used link is gone from the list');
  // the owner moves her to the other project as a viewer: the open stream follows at once
  assert.equal((await call('PATCH', '/api/share/members/' + CAROL.id, { token: ownerToken, json: { role: 'viewer', projects: ['p-b2'] } })).status, 200);
  await put('tasks/ta-5', { title: 'Уже не её', project: 'p-a2' });
  await put('tasks/tb-4', { title: 'Теперь её', project: 'p-b2' });
  await wait();
  assert.ok(sc.events.some((e) => e.event === 'reload'), 'her page is told to load again');
  assert.deepEqual(docs(sc).slice(2), [['tasks', 'tb-4', 'Теперь её']]);
  assert.deepEqual(await ids('projects'), ['p-b2']);
  assert.equal((await put('tasks/tb-5', { title: 'x', project: 'p-b2' }, ct)).status, 403, 'a viewer again');
  // a second link adds projects and the higher level
  const l3 = await call('POST', '/api/share/links', { token: ownerToken, json: { role: 'editor', projects: ['p-a2'] } });
  await update(msg(CAROL, { text: '/start inv_' + l3.json.token }));
  assert.deepEqual((await ids('projects')).sort(), ['p-a2', 'p-b2']);
  assert.equal((await call('GET', '/api/me', { token: ct })).json.role, 'editor');
  await update(msg(OWNER, { text: '/members' }));
  assert.match(lastSay().params.text, /Carol[\s\S]*редактор, (Открытый проект, Закрытый проект|Закрытый проект, Открытый проект)/);
  // an invitation by name shows up next to the links and can be taken back
  await update(msg(OWNER, { text: '/invite @late_guest viewer' }));
  assert.deepEqual((await call('GET', '/api/share', { token: ownerToken })).json.names, [{ username: 'late_guest', role: 'viewer' }]);
  assert.equal((await call('DELETE', '/api/share/names/late_guest', { token: ownerToken })).json.ok, true);
  assert.deepEqual((await call('GET', '/api/share', { token: ownerToken })).json.names, []);
  // the door closes: the stream ends, the token opens nothing
  const before = sc.events.length;
  assert.equal((await call('DELETE', '/api/share/members/' + CAROL.id, { token: ownerToken })).status, 200);
  await put('tasks/tb-6', { title: 'После закрытия', project: 'p-b2' });
  await wait();
  assert.deepEqual(sc.events.slice(before).map((e) => e.event), ['reload'], 'one last word, then nothing');
  sc.close();
  assert.equal((await call('GET', '/api/db/tasks', { token: ct })).status, 403);
  assert.equal((await call('GET', '/api/stream?t=' + encodeURIComponent(ct))).status, 403);
  // an unused link can be taken back
  const l2 = await call('POST', '/api/share/links', { token: ownerToken, json: { role: 'editor', projects: null } });
  assert.equal(l2.json.projects, null);
  assert.equal((await call('DELETE', '/api/share/links/' + l2.json.token, { token: ownerToken })).json.ok, true);
  await update(msg(DAN, { text: '/start inv_' + l2.json.token }));
  assert.match(lastSay().params.text, /уже использована или устарела/);
});

test('work chat: tied to a project, collects for review, answers on buttons, lets members look', async () => {
  const remind = require('../src/remind'), clock = require('../src/clock');
  const GID = -1001234500001, CH = 'g1001234500001', chat = { id: GID, type: 'supergroup', title: 'Команда EcoChakra' };
  const NAT = { id: 777101, first_name: 'Наташа', username: 'natakhas_t' }, PETR = { id: 777102, first_name: 'Пётр' };
  const sec = () => Math.floor(Date.now() / 1000);
  const gmsg = (from, extra, c) => ({ update_id: ++mid, message: Object.assign({ message_id: ++mid, date: sec(), chat: c || chat, from }, extra) });
  const gtap = (from, data, c) => ({ update_id: ++mid, callback_query: { id: 'cq' + (++mid), from, data, message: { message_id: 7000, chat: c || chat } } });
  const member = (c, from, status) => ({ update_id: ++mid, my_chat_member: { chat: c, from, date: sec(), old_chat_member: { status: 'left', user: { id: 1, is_bot: true } }, new_chat_member: { status, user: { id: 1, is_bot: true } } } });
  const said = (n, chatId) => sinceMark(n).filter((c) => (c.method === 'sendMessage' || c.method === 'editMessageText') && String(c.params.chat_id) === String(chatId));
  const put = (path, data) => call('PUT', '/api/db/' + path, { token: ownerToken, json: { data } });
  const patch = (path, data) => call('PATCH', '/api/db/' + path, { token: ownerToken, json: { data } });
  const docs = async (coll) => (await call('GET', '/api/db/' + coll, { token: ownerToken })).json.docs;
  const kept = async (prefix) => (await docs('messages')).filter((d) => d.data.src === 'chat' && d.id.startsWith(prefix)).sort((a, b) => a.id.localeCompare(b.id));
  const cbs = (c) => c.params.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  await put('projects/p-eco', { name: 'EcoChakra', status: 'active', order: 60, next: 'Созвон с Наташей' });
  await put('tasks/t-eco-1', { title: 'Карта участников', project: 'p-eco', status: 'doing', due: '2031-01-15', order: 1 });
  await put('tasks/t-eco-2', { title: 'Анкета в Google Forms', project: 'p-eco', status: 'todo', order: 2 });
  await put('tasks/t-eco-3', { title: 'Готовая задача', project: 'p-eco', status: 'done', order: 3 });
  await put('milestones/m-eco-1', { title: 'Запуск бота сообщества', project: 'p-eco', date: '2031-02-10', done: false, order: 1 });
  const tasksBefore = (await docs('tasks')).length;

  // someone adds the bot: nothing in the chat, a question to the owner
  let n = tgCalls.length;
  await update(member(chat, NAT, 'member'));
  assert.equal(said(n, GID).length, 0);
  const ask = said(n, OWNER.id)[0];
  assert.match(ask.params.text, /Меня добавили в чат <b>Команда EcoChakra<\/b> \(добавил Наташа\)[\s\S]*молчу и ничего не сохраняю/);
  assert.ok(cbs(ask).includes('gl:' + CH + ':p-eco') && cbs(ask).includes('gl:' + CH + ':-'));
  // not tied to a project: neither saved nor answered
  await update(gmsg(NAT, { text: 'Всем привет' }));
  await update(gmsg(NAT, { text: '/project' }));
  assert.equal(said(n, GID).length, 0);
  assert.equal((await kept('g')).length, 0);
  // only the owner ties a chat to a project
  await update(tap(NAT, 'gl:' + CH + ':p-eco'));
  assert.equal((await docs('chats')).find((d) => d.id === CH).data.project, '');
  n = tgCalls.length;
  await update(tap(OWNER, 'gl:' + CH + ':p-eco'));
  const hello = said(n, GID)[0];
  assert.match(hello.params.text, /помогаю вести проект <b>EcoChakra<\/b>[\s\S]*то, что адресовано мне[\s\S]*видят только координаторы проекта[\s\S]*\/project[\s\S]*\/task/, 'says honestly what it keeps and for whom');
  assert.deepEqual(cbs(hello), ['gp:new', 'gp:sug']);
  assert.ok(said(n, OWNER.id).some((c) => /сделай меня администратором/.test(c.params.text)), 'the owner learns how to let it see everything');
  let ch = (await docs('chats')).find((d) => d.id === CH).data;
  assert.deepEqual([ch.project, ch.collect, ch.read, ch.app, ch.remind, ch.on, ch.tg], ['p-eco', 'all', true, false, false, true, String(GID)]);
  assert.equal((await call('GET', '/api/db/chats', { token: bobToken })).status, 403, 'chats are the owner\'s');
  // made an administrator: it now sees everything and says so
  n = tgCalls.length;
  await update(member(chat, OWNER, 'administrator'));
  assert.match(said(n, GID)[0].params.text, /Теперь я вижу все сообщения этого чата/);

  // what is said is kept in one record per day, waiting for review; nothing is answered, the project is untouched
  n = tgCalls.length;
  await update(gmsg(NAT, { text: 'Давайте созвонимся в четверг' }));
  await update(gmsg(PETR, { text: 'Я за', reply_to_message: { message_id: 1, from: NAT, text: 'Давайте созвонимся в четверг' } }));
  await update(gmsg(NAT, { voice: { file_id: 'voice-1', duration: 42 } }));
  await update(gmsg({ id: 5, is_bot: true, first_name: 'OtherBot' }, { text: 'реклама' }));
  let dg = await kept('gc');
  assert.equal(dg.length, 1);
  const d0 = dg[0].data, lines = d0.text.split('\n');
  assert.deepEqual([d0.project, d0.review, d0.proposal, d0.count, d0.from, d0.chat], ['p-eco', 'pending', null, 3, 'Чат «Команда EcoChakra»', CH]);
  assert.match(lines[0], /^\[\d\d:\d\d\] Наташа: Давайте созвонимся в четверг$/);
  assert.match(lines[1], /^\[\d\d:\d\d\] Пётр: ↪ Наташа: Я за$/);
  assert.match(lines[2], /^\[\d\d:\d\d\] Наташа: \[голосовое 0:42\]$/);
  const voice = (await kept('gv'))[0].data;
  assert.deepEqual([voice.file.tg, voice.file.kind, voice.file.dur, voice.from, voice.review, voice.project], ['voice-1', 'audio', 42, 'Наташа', 'pending', 'p-eco'], 'a voice message can be played in the dashboard');
  assert.deepEqual(d0.people, ['Наташа', 'Пётр']);
  assert.equal(said(n, GID).length, 0, 'collecting is silent');
  assert.equal((await docs('projects')).find((x) => x.id === 'p-eco').data.next, 'Созвон с Наташей');
  // a part the owner has reviewed is closed: later messages start the next one
  await patch('messages/' + dg[0].id, { review: 'done' });
  await update(gmsg(PETR, { text: 'После ревью' }));
  dg = await kept('gc');
  assert.deepEqual(dg.map((d) => d.id), [dg[0].id, dg[0].id + '-2']);
  assert.equal(dg[0].data.count, 3);
  assert.match(dg[1].data.text, /^\[\d\d:\d\d\] Пётр: После ревью$/);
  assert.equal(dg[1].data.from, 'Чат «Команда EcoChakra», часть 2');
  assert.equal((await docs('chats')).find((d) => d.id === CH).data.n, 4);

  // /project: the state of the project, for anyone in the chat
  n = tgCalls.length;
  await update(gmsg(PETR, { text: '/project@prooloog_test_bot' }));
  const card = said(n, GID)[0];
  assert.equal(card.params.text, '<b>EcoChakra</b> · в работе\nСледующий шаг: Созвон с Наташей\nБлижайшая верста: 10 фев — Запуск бота сообщества\nЗадач в работе: 1, в очереди: 1');
  assert.deepEqual(cbs(card), ['gp:tasks', 'gp:ms', 'gp:ev', 'gp:sug']);
  n = tgCalls.length;
  await update(gmsg(PETR, { text: '/project@some_other_bot' }));
  assert.equal(said(n, GID).length, 0, 'a command for another bot');
  n = tgCalls.length;
  await update(gtap(PETR, 'gp:tasks'));
  const ed = sinceMark(n, 'editMessageText')[0];
  assert.equal(ed.params.text, '<b>EcoChakra</b> · задачи\n\n• 15 янв — Карта участников <i>в работе</i>\n• Анкета в Google Forms');
  assert.deepEqual(cbs(ed), ['gp:card']);
  n = tgCalls.length;
  await update(gtap(PETR, 'gp:ms'));
  assert.match(sinceMark(n, 'editMessageText')[0].params.text, /вёрсты\n\n• 10 фев — Запуск бота сообщества$/);

  // suggestions wait for the owner like any client reply
  n = tgCalls.length;
  await update(gmsg(NAT, { text: '/task Собрать список участников' }));
  let sug = await kept('gs');
  assert.equal(sug.length, 1);
  assert.deepEqual(sug[0].data.proposal.items, [{ t: 'task', title: 'Собрать список участников', due: '' }]);
  assert.deepEqual([sug[0].data.review, sug[0].data.from, sug[0].data.project, sug[0].data.proposal.by], ['pending', 'Наташа (@natakhas_t)', 'p-eco', 'bot']);
  assert.match(said(n, GID)[0].params.text, /^Записал задачу\. В проекте она появится, когда её подтвердит координатор\.$/);
  assert.equal((await docs('tasks')).length, tasksBefore, 'no task appears by itself');
  // the button asks for the task in a reply, and the reply is taken
  n = tgCalls.length;
  await update(gtap(PETR, 'gp:sug'));
  const pr = said(n, GID)[0];
  assert.match(pr.params.text, /^✍️ Задача для проекта «EcoChakra»\.\n<a href="tg:\/\/user\?id=777102">Пётр<\/a>, напиши её ответом/);
  assert.deepEqual([pr.params.reply_markup.force_reply, pr.params.reply_markup.selective], [true, true]);
  await update(gmsg(PETR, { text: 'Снять видео для анонса', reply_to_message: { message_id: 1, from: { id: 1, is_bot: true }, text: '✍️ Задача для проекта «EcoChakra».\nПётр, напиши её ответом на это сообщение.' } }));
  await update(gmsg(PETR, { text: '/note', reply_to_message: { message_id: 2, from: NAT, text: 'Бюджет до 500 долларов' } }));
  sug = await kept('gs');
  assert.deepEqual(sug.map((d) => d.data.proposal.items[0]).slice(1), [{ t: 'task', title: 'Снять видео для анонса', due: '' }, { t: 'cm', text: 'Наташа: Бюджет до 500 долларов', tag: 'insight' }]);
  assert.equal((await kept('gc')).reduce((a, d) => a + d.data.count, 0), 4, 'commands and answers to the bot are not chat talk');

  // the project in the app: closed until the owner opens it for this chat
  const login = (u) => call('POST', '/api/auth/telegram', { json: { initData: initData(u) } });
  n = tgCalls.length;
  await update(gtap(NAT, 'gp:app'));
  assert.match(sinceMark(n, 'answerCallbackQuery')[0].params.text, /не открыт/);
  assert.equal((await login(NAT)).status, 403);
  await patch('chats/' + CH, { app: true });
  n = tgCalls.length;
  await update(gmsg(PETR, { text: '/project' }));
  assert.deepEqual(cbs(said(n, GID)[0]), ['gp:tasks', 'gp:ms', 'gp:ev', 'gp:sug', 'gp:app']);
  // someone who is no longer in the chat
  tgMember[String(PETR.id)] = 'left';
  n = tgCalls.length;
  await update(gtap(PETR, 'gp:app'));
  assert.match(sinceMark(n, 'answerCallbackQuery')[0].params.text, /только участникам/);
  assert.equal((await login(PETR)).status, 403);
  // a member: looks only, this project only; the owner is told
  n = tgCalls.length;
  await update(gtap(NAT, 'gp:app'));
  assert.equal(sinceMark(n, 'answerCallbackQuery')[0].params.url, 'https://t.me/prooloog_test_bot?start=open');
  assert.match(said(n, OWNER.id)[0].params.text, /Наташа \(@natakhas_t\): доступ «смотреть» к проекту <b>EcoChakra<\/b> из чата «Команда EcoChakra»/);
  const nat = await login(NAT);
  assert.equal(nat.json.role, 'viewer'); assert.deepEqual(nat.json.projects, ['p-eco']);
  const natGet = (coll) => call('GET', '/api/db/' + coll, { token: nat.json.token });
  assert.deepEqual((await natGet('projects')).json.docs.map((d) => d.id), ['p-eco']);
  assert.equal((await natGet('messages')).status, 403);
  assert.equal((await natGet('chats')).status, 403);
  n = tgCalls.length;
  await update(gtap(NAT, 'gp:app'));
  assert.equal(said(n, OWNER.id).length, 0, 'the owner is told once');
  // a public chat where Telegram will not say who is a member: no access by the button
  await patch('chats/' + CH, { pub: true });
  tgMember[String(PETR.id)] = 'error';
  await update(gtap(PETR, 'gp:app'));
  assert.equal((await login(PETR)).status, 403);
  await patch('chats/' + CH, { pub: false });

  // the owner writes to the chat from the dashboard
  n = tgCalls.length;
  assert.equal((await call('POST', '/api/chats/' + CH + '/post', { token: ownerToken, json: { text: 'Созвон <завтра> в 18:00', buttons: true } })).status, 200);
  assert.equal(said(n, GID)[0].params.text, 'Созвон &lt;завтра&gt; в 18:00');
  assert.deepEqual(cbs(said(n, GID)[0]), ['gp:new', 'gp:sug', 'gp:app']);
  assert.equal((await call('POST', '/api/chats/' + CH + '/post', { token: nat.json.token, json: { text: 'x' } })).status, 403);
  assert.equal((await call('POST', '/api/chats/' + CH + '/post', { token: ownerToken, json: { text: '  ' } })).status, 400);
  assert.equal((await call('POST', '/api/chats/g999/post', { token: ownerToken, json: { text: 'x' } })).status, 404);

  // reminders of the project's events come to the chat when the owner turns them on
  await put('events/e-eco', { title: 'Общий созвон', project: 'p-eco', date: '2031-03-05', time: '12:00', rem: [15], link: 'https://meet.google.com/abc', share: 'ecosharetoken123' });
  const tz = await clock.appTz(), start = clock.wallToMs('2031-03-05', '12:00', tz);
  n = tgCalls.length;
  await remind.tick(start - 15 * 60000 + 1000);
  assert.equal(said(n, GID).length, 0, 'off until asked');
  await patch('chats/' + CH, { remind: true });
  await put('events/e-eco', { title: 'Общий созвон', project: 'p-eco', date: '2031-03-06', time: '12:00', rem: [15], link: 'https://meet.google.com/abc', share: 'ecosharetoken123' });
  const start2 = clock.wallToMs('2031-03-06', '12:00', tz);
  n = tgCalls.length;
  await remind.tick(start2 - 15 * 60000 + 1000);
  const rm = said(n, GID)[0];
  assert.match(rm.params.text, /Через 15 минут: <b>Общий созвон<\/b>/);
  assert.equal(rm.params.reply_markup.inline_keyboard[0][0].url, 'https://t.me/prooloog_test_bot?start=ev_ecosharetoken123');
  n = tgCalls.length;
  await remind.tick(start2 - 5 * 60000 + 1000);
  assert.match(said(n, GID)[0].params.text, /Через 5 минут[\s\S]*Ссылка: https:\/\/meet\.google\.com\/abc/);
  await put('events/e-eco-en', { title: 'Team call', project: 'p-eco', date: '2031-03-07', time: '12:00', rem: [15], share: 'ecosharetoken456', lang: 'en' });
  n = tgCalls.length;
  await remind.tick(clock.wallToMs('2031-03-07', '12:00', tz) - 15 * 60000 + 1000);
  const en = said(n, GID)[0];
  assert.match(en.params.text, /^⏰ In 15 minutes: <b>Team call<\/b>\nMar 7, 12:00/);
  assert.deepEqual([en.params.reply_markup.inline_keyboard[0][0].text, en.params.reply_markup.inline_keyboard[0][0].url], ['Remind me personally', 'https://t.me/prooloog_test_bot?start=even_ecosharetoken456']);

  // «only what is addressed to the bot»
  await patch('chats/' + CH, { collect: 'ask' });
  const total = async () => (await kept('gc')).reduce((a, d) => a + d.data.count, 0);
  const t0 = await total();
  await update(gmsg(PETR, { text: 'Это мимо бота' }));
  assert.equal(await total(), t0);
  await update(gmsg(PETR, { text: '@prooloog_test_bot запомни: площадка свободна с 10 утра' }));
  assert.equal(await total(), t0 + 1);
  n = tgCalls.length;
  await update(gmsg(PETR, { text: '@prooloog_test_bot' }));
  assert.match(said(n, GID)[0].params.text, /^<b>EcoChakra<\/b> · в работе/, 'the name alone is a question');
  await patch('chats/' + CH, { collect: 'off', read: false });
  const t1 = await total();
  n = tgCalls.length;
  await update(gmsg(PETR, { text: '@prooloog_test_bot ещё одно' }));
  await update(gtap(PETR, 'gp:tasks'));
  assert.equal(await total(), t1);
  assert.equal(said(n, GID).length, 0);
  assert.match(sinceMark(n, 'answerCallbackQuery')[0].params.text, /не открыт/);
  // the bot starts to keep more than before: the chat is told at once
  n = tgCalls.length;
  await patch('chats/' + CH, { collect: 'all', read: true });
  assert.match(said(n, GID)[0].params.text, /Сохраняю сообщения этого чата в переписку проекта\. Их видят только координаторы проекта/);
  n = tgCalls.length;
  await patch('chats/' + CH, { collect: 'ask', remind: false });
  assert.equal(said(n, GID).length, 0, 'keeping less needs no announcement');
  // a deleted project: the chat falls silent and lets go of it
  await put('projects/p-tmp', { name: 'Временный', status: 'active', order: 70 });
  n = tgCalls.length;
  await patch('chats/' + CH, { project: 'p-tmp', collect: 'all' });
  assert.match(said(n, GID)[0].params.text, /помогаю вести проект <b>Временный<\/b>/, 'tied from the dashboard: the chat is told too');
  await call('DELETE', '/api/db/projects/p-tmp', { token: ownerToken });
  n = tgCalls.length;
  await update(gmsg(PETR, { text: 'Кто-нибудь тут?' }));
  await update(gmsg(PETR, { text: '/project' }));
  assert.equal(said(n, GID).length, 0);
  assert.equal((await docs('chats')).find((d) => d.id === CH).data.project, '');
  assert.equal((await kept('gc')).filter((d) => d.data.project === 'p-tmp').length, 0);
  await patch('chats/' + CH, { project: 'p-eco' });

  // the group became a supergroup: same settings under the new id
  await update(gmsg(OWNER, { migrate_to_chat_id: -1009990000002 }));
  const after = await docs('chats');
  assert.ok(!after.some((d) => d.id === CH));
  const moved = after.find((d) => d.id === 'g1009990000002').data;
  assert.deepEqual([moved.project, moved.app, moved.tg], ['p-eco', true, '-1009990000002']);
  // the bot is removed: the record stays, nothing can be sent
  await update(member({ id: -1009990000002, type: 'supergroup', title: 'Команда EcoChakra' }, OWNER, 'left'));
  assert.equal((await docs('chats')).find((d) => d.id === 'g1009990000002').data.on, false);
  assert.equal((await call('POST', '/api/chats/g1009990000002/post', { token: ownerToken, json: { text: 'x' } })).status, 404);

  // the «add to a chat» link of a project: the chat is tied at once, without questions
  const G2 = { id: -1005550000003, type: 'supergroup', title: 'Блог: съёмки' };
  n = tgCalls.length;
  await update(gmsg(EVE, { text: '/start@prooloog_test_bot p_p-eco' }, G2));
  assert.equal(said(n, G2.id).length, 0, 'a stranger cannot tie a chat');
  await update(gmsg(OWNER, { text: '/start@prooloog_test_bot p_p-eco' }, G2));
  assert.match(said(n, G2.id)[0].params.text, /помогаю вести проект <b>EcoChakra<\/b>/);
  await update(member(G2, OWNER, 'member'));
  assert.equal(said(n, OWNER.id).filter((c) => /К какому проекту/.test(c.params.text)).length, 0);
  assert.equal((await docs('chats')).find((d) => d.id === 'g1005550000003').data.project, 'p-eco');
  // the owner takes the bot out from the dashboard
  n = tgCalls.length;
  assert.equal((await call('POST', '/api/chats/g1005550000003/leave', { token: ownerToken })).status, 200);
  assert.ok(sinceMark(n, 'leaveChat').some((c) => String(c.params.chat_id) === String(G2.id)));
  assert.equal((await docs('chats')).find((d) => d.id === 'g1005550000003').data.on, false);
  await call('DELETE', '/api/share/members/' + NAT.id, { token: ownerToken });
});

test('onboarding: a link for a chat, the form, access to one project, a poll', async () => {
  const FAY = { id: 777010, first_name: 'Fay', last_name: 'Mason', username: 'fay_hub' }, GUS = { id: 777011, first_name: 'Gus' };
  const post = (tok, path, json) => call('POST', '/api/join/' + tok + path, { json });
  const said2 = (from) => sinceMark(from, 'sendMessage').filter((c) => String(c.params.chat_id) === String(OWNER.id)).map((c) => c.params.text);
  const put = (path, data) => call('PUT', '/api/db/' + path, { token: ownerToken, json: { data } });
  await put('projects/p-net', { name: 'Сеть мастеров', status: 'idea', order: 60 });
  await put('tasks/te-1', { title: 'Собрать анкеты', project: 'p-net' });
  // only the owner gets a link; the same link comes back the second time
  await update(msg(BOB, { text: '/onboard Сеть мастеров' }));
  assert.doesNotMatch(lastSay().params.text, /start=join_/);
  await update(msg(OWNER, { text: '/onboard сеть мастеров' }));
  const tok = /start=join_([A-Za-z0-9_-]{12,40})/.exec(lastSay().params.text)[1];
  assert.match(lastSay().params.text, /выбрать время встречи 19 ноября/);
  await update(msg(OWNER, { text: '/onboard Сеть мастеров' }));
  assert.equal(/start=join_([A-Za-z0-9_-]+)/.exec(lastSay().params.text)[1], tok);
  // a name the bot cannot place: the project is picked from buttons, a stranger's tap does nothing
  await update(msg(OWNER, { text: '/onboard неизвестный' }));
  assert.match(lastSay().params.text, /Не нашёл проект/);
  assert.ok(lastSay().params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'ob:p-net'));
  let n0 = tgCalls.length;
  await update(tap(FAY, 'ob:p-net'));
  assert.equal(sinceMark(n0, 'sendMessage').length, 0);
  await update(tap(OWNER, 'ob:p-net'));
  assert.equal(/start=join_([A-Za-z0-9_-]+)/.exec(lastSay().params.text)[1], tok);
  // a stranger opens the link in the bot and gets the button to the form
  await update(msg(FAY, { text: '/start join_' + tok }));
  assert.match(lastSay().params.text, /ЭкоЧакра[\s\S]*Сеть мастеров/);
  assert.equal(lastSay().params.reply_markup.inline_keyboard[0][0].web_app.url, 'https://prooloog.test/join/' + tok);
  await update(msg(FAY, { text: '/start join_AAAAAAAAAAAAAAAA' }));
  assert.match(lastSay().params.text, /больше не действует/);
  // the page and the form are public by the link; a wrong link shows nothing
  assert.match((await call('GET', '/join/' + tok)).text, /telegram-web-app\.js/);
  const pub = await call('GET', '/api/join/' + tok);
  assert.equal(pub.json.project, 'Сеть мастеров'); assert.equal(pub.json.form.id, 'ecochakra'); assert.equal(pub.json.bot, 'prooloog_test_bot');
  assert.equal((await call('GET', '/api/join/AAAAAAAAAAAAAAAA')).status, 404);
  // who you are comes from Telegram only
  assert.equal((await post(tok, '/me', { initData: 'user=%7B%22id%22%3A1%7D&hash=00' })).status, 401);
  const me0 = await post(tok, '/me', { initData: initData(FAY) });
  assert.equal(me0.json.joined, false); assert.equal(me0.json.user.name, 'Fay Mason'); assert.equal(me0.json.polls[0].voters, 0);
  // no vote and no extended part before the form
  assert.equal((await post(tok, '/vote', { initData: initData(FAY), poll: 'meet-1119-time', picks: ['10:00'] })).status, 409);
  assert.equal((await post(tok, '/submit', { initData: initData(FAY), part: 'more', answers: { '8.2': '500' } })).status, 409);
  // required answers are checked on the server
  const core = {
    '1.1': 'Fay Mason', '1.2': '+995 555 12 34 56', '1.3': 'fay@example.com', '1.5': ['Telegram'],
    '2.1': ['Владелец пространства / хаба', 'Другое: гончар'], '2.2': 'Керамика', '3.1': 'Батуми, Грузия', '3.2': 'Планирую создать',
    '4.1': ['Провести ретрит / событие'], '5.1': ['Ретриты и выездные форматы'], '6.1': ['Амбассадор', 'Эксперт-консультант'],
    '7.1': '2–5', '8.1': ['Обсуждаемо'], '9.1': 'Пока затрудняюсь ответить', '10.5': 'Пока затрудняюсь ответить',
  };
  const badTry = await post(tok, '/submit', { initData: initData(FAY), part: 'core', answers: Object.assign({}, core, { '1.3': 'not-mail', '3.2': 'выдумка', '5.1': ['Сеть точек и хабов на карте', 'Ретриты и выездные форматы', 'Ремесло, мастерские, ручная работа', 'Обучение и передача знаний'], '7.1': undefined }) });
  assert.equal(badTry.status, 400); assert.deepEqual(badTry.json.fields.sort(), ['1.3', '3.2', '5.1', '7.1']);
  assert.equal((await require('../src/db').getMember(String(FAY.id))), null);
  // the form goes through: access to this one project, a contact, a word to both sides
  let n = tgCalls.length;
  const done = await post(tok, '/submit', { initData: initData(FAY), part: 'core', answers: Object.assign({ junk: 'x', '8.2': 'не из этой части' }, core) });
  assert.equal(done.status, 200); assert.equal(done.json.joined, true); assert.equal(done.json.people, 1);
  assert.equal(done.json.answers.junk, undefined); assert.equal(done.json.answers['8.2'], undefined);
  const said = sinceMark(n, 'sendMessage').map((c) => [String(c.params.chat_id), c.params.text]);
  assert.match(said.find((x) => x[0] === String(FAY.id))[1], /^Добро пожаловать в «ЭкоЧакру»![\s\S]*вы в проекте <b>Сеть мастеров/);
  // then one question about the answers: the first whose condition holds and whose answers are all there
  const toFay = said.filter((x) => x[0] === String(FAY.id)).map((x) => x[1]);
  assert.equal(toFay.length, 2); assert.equal(toFay[1], 'Вы отметили: Владелец пространства / хаба, гончар. С чего начнёте?');
  assert.match(said.find((x) => x[0] === String(OWNER.id))[1], /Fay Mason<\/b> \(@fay_hub\)[\s\S]*Сеть мастеров[\s\S]*Город: Батуми, Грузия[\s\S]*Роль: Амбассадор; Эксперт-консультант/);
  const f = await call('POST', '/api/auth/telegram', { json: { initData: initData(FAY) } });
  assert.equal(f.json.role, 'editor'); assert.deepEqual(f.json.projects, ['p-net']);
  const ft = f.json.token, ids = async (coll) => (await call('GET', '/api/db/' + coll, { token: ft })).json.docs.map((d) => d.id);
  assert.deepEqual(await ids('projects'), ['p-net']); assert.deepEqual(await ids('tasks'), ['te-1']);
  assert.equal((await call('GET', '/api/db/contacts', { token: ft })).status, 403);
  assert.equal((await call('GET', '/api/db/joins', { token: ft })).status, 404);
  assert.equal((await call('GET', '/api/db/joins', { token: ownerToken })).status, 404);
  assert.equal((await call('PUT', '/api/db/tasks/te-2', { token: ft, json: { data: { title: 'Моя задача', project: 'p-net' } } })).status, 200);
  assert.equal((await call('PUT', '/api/db/tasks/tx-9', { token: ft, json: { data: { title: 'В чужой проект', project: 'p-india' } } })).status, 403);
  const contact = (await call('GET', '/api/db/contacts', { token: ownerToken })).json.docs.find((d) => d.id === 'jn-' + FAY.id);
  assert.equal(contact.data.name, 'Fay Mason'); assert.equal(contact.data.tg, '@fay_hub'); assert.equal(contact.data.email, 'fay@example.com');
  assert.deepEqual(contact.data.projects, ['p-net']); assert.match(contact.data.notes, /Анкета «ЭкоЧакра»[\s\S]*Сфера: Керамика/);
  assert.deepEqual([contact.data.team, contact.data.rel], [['p-net'], 'Команда'], 'the team form puts the person into the team of the project');
  // sending the form again changes the answers, the contact stays one, nobody is told twice
  n = tgCalls.length;
  const again = await post(tok, '/submit', { initData: initData(FAY), part: 'core', answers: Object.assign({}, core, { '2.2': 'Керамика и чай' }) });
  assert.equal(again.json.answers['2.2'], 'Керамика и чай'); assert.equal(again.json.people, 1);
  assert.equal(sinceMark(n, 'sendMessage').length, 0);
  const c2 = (await call('GET', '/api/db/contacts', { token: ownerToken })).json.docs.filter((d) => /^jn-/.test(d.id));
  assert.equal(c2.length, 1); assert.equal((c2[0].data.notes.match(/Анкета «ЭкоЧакра»/g) || []).length, 1); assert.match(c2[0].data.notes, /Керамика и чай/);
  // the next message is the reply to that question: on the card, told to the owner, thanked; only once
  n = tgCalls.length;
  await update(msg(FAY, { text: 'С гончарной мастерской <для гостей>' }));
  const rep = sinceMark(n, 'sendMessage').map((c) => [String(c.params.chat_id), c.params.text]);
  assert.equal(rep.find((x) => x[0] === String(FAY.id))[1], 'Спасибо! Ответ у команды.');
  assert.match(rep.find((x) => x[0] === String(OWNER.id))[1], /Fay Mason<\/b> ответил\(а\) на вопрос после анкеты «ЭкоЧакра»[\s\S]*С чего начнёте\?[\s\S]*<blockquote>С гончарной мастерской &lt;для гостей&gt;<\/blockquote>[\s\S]*@fay_hub/);
  const c3 = (await call('GET', '/api/db/contacts', { token: ownerToken })).json.docs.find((d) => d.id === 'jn-' + FAY.id);
  assert.match(c3.data.notes, /Вопрос после анкеты: Вы отметили[\s\S]*Ответ: С гончарной мастерской <для гостей>/);
  n = tgCalls.length;
  await update(msg(FAY, { text: 'Ещё одна мысль' }));
  assert.doesNotMatch(sinceMark(n, 'sendMessage').map((c) => c.params.text).join('\n'), /ответил\(а\) на вопрос после анкеты/);
  // sending the form again keeps the reply on the card
  await post(tok, '/submit', { initData: initData(FAY), part: 'core', answers: Object.assign({}, core, { '2.2': 'Керамика и чай' }) });
  assert.match((await call('GET', '/api/db/contacts', { token: ownerToken })).json.docs.find((d) => d.id === 'jn-' + FAY.id).data.notes, /Ответ: С гончарной мастерской/);
  // the extended part: everything optional, saved step by step, core answers stay
  const more = await post(tok, '/submit', { initData: initData(FAY), part: 'more', answers: { '3.3': 'Да, по договорённости', '10.2': ['Генерирую идеи', 'Обучаю других'], '11.6': 'керамика' } });
  assert.equal(more.json.more, true); assert.equal(more.json.answers['1.1'], 'Fay Mason'); assert.deepEqual(more.json.answers['10.2'], ['Генерирую идеи', 'Обучаю других']);
  assert.equal((await post(tok, '/submit', { initData: initData(FAY), part: 'more', answers: { '10.2': ['Генерирую идеи', 'Обучаю других', 'Организую процессы'] } })).status, 400);
  // two polls after the form: the hour (several picks) and the platform (one pick); names are shown
  const evs = async () => (await call('GET', '/api/db/events', { token: ownerToken })).json.docs.find((d) => d.id === 'ev-meet-1119');
  const P = (r, id) => r.json.polls.find((x) => x.id === id), whoOf = (r, id) => Object.fromEntries(P(r, id).opts.filter((o) => o.n).map((o) => [o.t, o.who]));
  await call('PATCH', '/api/db/settings/main', { token: ownerToken, json: { data: { tz: 'Asia/Tbilisi' } } }); require('../src/clock').forget();
  assert.equal(await evs(), undefined);
  n = tgCalls.length;
  const v1 = await post(tok, '/vote', { initData: initData(FAY), poll: 'meet-1119-time', picks: ['18:00', '11:00', '03:00'] });
  assert.deepEqual(P(v1, 'meet-1119-time').mine, ['11:00', '18:00']); assert.equal(P(v1, 'meet-1119-time').lead, '11:00');
  // the choice of the majority is the start of the meeting in the project's calendar (the app lives by Tbilisi time here)
  let ev = await evs();
  assert.deepEqual([ev.data.project, ev.data.title, ev.data.date, ev.data.time, ev.data.call], ['p-net', 'Встреча команды «ЭкоЧакра»', '2026-11-19', '11:00', '']);
  assert.match(said2(n)[0], /Большинство за 11:00 по Тбилиси \(UTC\+4\): голосов 1 из 1\.[\s\S]*стоит на 19 ноября, 11:00\./);
  const v2 = await post(tok, '/vote', { initData: initData(OWNER), poll: 'meet-1119-time', picks: ['18:00'] });
  assert.equal(v2.json.owner, true); assert.equal(v2.json.joined, false); assert.equal(v2.json.people, 1);
  assert.deepEqual(whoOf(v2, 'meet-1119-time'), { '11:00': ['Fay Mason'], '18:00': ['Fay Mason', 'Alex Owner'] });
  assert.equal(P(v2, 'meet-1119-time').lead, '18:00'); assert.equal((await evs()).data.time, '18:00');
  // the platform: one pick; a known platform takes the owner's standing link, Discord goes into the title
  await call('PATCH', '/api/db/settings/main', { token: ownerToken, json: { data: { meet: { zoom: 'https://zoom.us/j/111' } } } });
  const c1 = await post(tok, '/vote', { initData: initData(FAY), poll: 'meet-1119-call', picks: ['Zoom', 'Discord'] });
  assert.deepEqual(P(c1, 'meet-1119-call').mine, ['Zoom']);
  ev = await evs(); assert.deepEqual([ev.data.call, ev.data.link, ev.data.title], ['zoom', 'https://zoom.us/j/111', 'Встреча команды «ЭкоЧакра»']);
  await post(tok, '/vote', { initData: initData(FAY), poll: 'meet-1119-call', picks: ['Discord'] });
  ev = await evs(); assert.deepEqual([ev.data.call, ev.data.link, ev.data.title], ['other', '', 'Встреча команды «ЭкоЧакра» · Discord']);
  // a vote that does not move the majority writes nothing; a changed vote moves the meeting
  const ver = ev.version; n = tgCalls.length;
  await post(tok, '/vote', { initData: initData(FAY), poll: 'meet-1119-time', picks: ['18:00', '20:00'] });
  assert.equal((await evs()).version, ver); assert.equal(said2(n).length, 0);
  const v3 = await post(tok, '/vote', { initData: initData(FAY), poll: 'meet-1119-time', picks: ['14:00'] });
  assert.deepEqual(whoOf(v3, 'meet-1119-time'), { '14:00': ['Fay Mason'], '18:00': ['Alex Owner'] }); assert.equal(P(v3, 'meet-1119-time').voters, 2);
  assert.equal((await evs()).data.time, '14:00', 'equal votes: the earlier hour');
  // the participant sees the meeting in the project; the owner's own title and link survive later votes
  assert.ok((await ids('events')).includes('ev-meet-1119'));
  await call('PATCH', '/api/db/events/ev-meet-1119', { token: ownerToken, json: { data: { title: 'Знакомство команды', link: 'https://discord.gg/abc' } } });
  await post(tok, '/vote', { initData: initData(FAY), poll: 'meet-1119-time', picks: ['18:00'] });
  ev = await evs(); assert.deepEqual([ev.data.title, ev.data.link, ev.data.time], ['Знакомство команды', 'https://discord.gg/abc', '18:00']);
  // the calendar follows the app's own time zone
  await call('PATCH', '/api/db/settings/main', { token: ownerToken, json: { data: { tz: 'Asia/Kolkata' } } }); require('../src/clock').forget();
  await post(tok, '/vote', { initData: initData(FAY), poll: 'meet-1119-time', picks: ['21:00'] });
  await post(tok, '/vote', { initData: initData(OWNER), poll: 'meet-1119-time', picks: ['21:00'] });
  ev = await evs(); assert.deepEqual([ev.data.date, ev.data.time], ['2026-11-19', '22:30']);
  await call('PATCH', '/api/db/settings/main', { token: ownerToken, json: { data: { tz: 'Asia/Tbilisi' } } }); require('../src/clock').forget();
  assert.equal((await post(tok, '/vote', { initData: initData(GUS), poll: 'meet-1119-time', picks: ['12:00'] })).status, 409);
  assert.equal((await post(tok, '/vote', { initData: initData(FAY), poll: 'nope', picks: [] })).status, 400);
  await update(msg(OWNER, { text: '/votes' }));
  assert.match(lastSay().params.text, /Встреча 19 ноября: во сколько\?<\/b> · проголосовали: 2 · время по Тбилиси[\s\S]*✅ 21:00 — 2: Fay Mason, Alex Owner[\s\S]*Где созваниваемся\?[\s\S]*✅ Discord — 1: Fay Mason/);
  await update(msg(FAY, { text: '/votes' }));
  assert.match(lastSay().params.text, /Это делают координаторы проекта/);
  // answers as a table, and in the backup; the owner's own access did not change
  n = tgCalls.length;
  await update(msg(OWNER, { text: '/answers' }));
  const docs = sinceMark(n, 'sendDocument');
  assert.equal(docs.length, 1); assert.match(docs[0].params.caption, /ответов 2/);
  const tbl = await require('../src/join').csv(require('../src/join').form('ecochakra'));
  assert.match(tbl.body.toString('utf8'), /"Fay Mason","@fay_hub","Fay Mason","\+995 555 12 34 56"[\s\S]*"Владелец пространства \/ хаба; Другое: гончар"[\s\S]*"21:00","Discord"/);
  const exp = (await call('GET', '/api/export', { token: ownerToken })).json;
  assert.equal(exp.docs.joins['ecochakra-' + FAY.id].answers['2.2'], 'Керамика и чай');
  assert.equal((await call('GET', '/api/me', { token: ownerToken })).json.role, 'owner');
  assert.equal(await require('../src/db').getMember(String(OWNER.id)), null);
  // a person without a username joins too; someone with access to all projects keeps it
  const g = await post(tok, '/submit', { initData: initData(GUS), part: 'core', answers: Object.assign({}, core, { '1.1': 'Gus' }) });
  assert.equal(g.json.people, 2);
  assert.deepEqual((await require('../src/db').getMember(String(GUS.id))).projects, ['p-net']);
  await post(tok, '/submit', { initData: initData(BOB), part: 'core', answers: Object.assign({}, core, { '1.1': 'Bob' }) });
  const share = (await call('GET', '/api/share', { token: ownerToken })).json;
  assert.deepEqual(share.members.find((m) => m.id === String(FAY.id)).projects, ['p-net']);
  const bobNow = share.members.find((m) => m.id === String(BOB.id));
  if (bobNow) assert.equal(bobNow.projects === null || bobNow.projects.includes('p-net'), true);
  // switched off: the link stops working, people who came in stay
  await update(msg(OWNER, { text: '/onboard off Сеть мастеров' }));
  assert.match(lastSay().params.text, /выключена/);
  assert.equal((await call('GET', '/api/join/' + tok)).status, 404);
  assert.equal((await post(tok, '/me', { initData: initData(FAY) })).status, 404);
  assert.deepEqual(await ids('projects'), ['p-net']);
  await update(msg(OWNER, { text: '/onboard Сеть мастеров' }));
  assert.notEqual(/start=join_([A-Za-z0-9_-]+)/.exec(lastSay().params.text)[1], tok);
});

test('onboarding in the dashboard: the owner sees the link, the people, their answers and the poll', async () => {
  const FAY = { id: 777010 }, ob = (m, path, token = ownerToken) => call(m, '/api/onboard/' + path, { token, json: m === 'POST' ? {} : undefined });
  const v = (await ob('GET', 'p-net')).json;
  assert.match(v.link.url, /^https:\/\/t\.me\/prooloog_test_bot\?start=join_[A-Za-z0-9_-]{12,40}$/);
  assert.match(v.link.text, /^Коллеги, анкету «ЭкоЧакра» можно заполнить в Telegram[\s\S]*встречи 19 ноября[\s\S]*start=join_/);
  assert.deepEqual([v.form.id, v.form.title, v.forms.length >= 1], ['ecochakra', 'ЭкоЧакра', true]);
  assert.deepEqual(v.people.map((x) => x.name).sort(), ['Alex Owner', 'Bob', 'Fay Mason', 'Gus']);
  const fay = v.people.find((x) => x.tg === String(FAY.id));
  assert.deepEqual([fay.username, fay.core, fay.answers['2.2'], /^\d{4}-\d\d-\d\dT/.test(fay.at)], ['fay_hub', true, 'Керамика и чай', true]);
  assert.ok(fay.summary.length >= 3 && fay.summary.every((x) => typeof x === 'string' && x.includes(': ')), 'the short summary of the answers');
  assert.ok(v.form.questions.some((q) => q.id === '2.2' && q.label));
  assert.deepEqual([v.polls.map((x) => x.id), v.polls[0].kind, v.polls[0].opts.every((o) => o.n > 0), v.polls[1].opts.map((o) => o.t)], [['meet-1119-time', 'meet-1119-call'], 'time', true, ['Zoom', 'Google Meet', 'Discord']]);
  // the answers side by side: who chose what
  const st = v.stats.find((q) => q.id === '3.2');
  const plan = st.opts.find((o) => o.t === 'Планирую создать');
  assert.ok(plan.n >= 3 && plan.who.includes('Fay Mason') && plan.who.includes('Gus'));
  assert.ok(st.opts.every((o, i) => i === 0 || st.opts[i - 1].n >= o.n), 'the most chosen first');
  assert.ok(v.stats.every((q) => q.label && q.opts.every((o) => o.n === o.who.length && o.n > 0)));
  assert.ok(v.stats.find((q) => q.id === '2.1').opts.some((o) => o.t === 'Другое'), 'free «other» answers are counted together');
  assert.equal(v.polls[0].opts.reduce((n, o) => n + o.n, 0) >= 1, true);
  // a project nobody came to: no link yet, nothing to show
  await call('PUT', '/api/db/projects/p-ob2', { token: ownerToken, json: { data: { name: 'Без онбординга', status: 'idea', order: 61 } } });
  const empty = (await ob('GET', 'p-ob2')).json;
  assert.deepEqual([empty.link, empty.people, empty.polls.map((p) => p.voters)], [null, [], [0, 0]]);
  // the link is made in the dashboard, the same one comes back, and it can be switched off
  const on = (await ob('POST', 'p-ob2')).json;
  assert.match(on.link.url, /start=join_/);
  assert.equal((await ob('POST', 'p-ob2')).json.link.url, on.link.url);
  assert.equal((await call('GET', '/api/join/' + on.link.url.split('join_')[1])).status, 200);
  assert.equal((await ob('DELETE', 'p-ob2')).json.link, null);
  assert.equal((await call('GET', '/api/join/' + on.link.url.split('join_')[1])).status, 404);
  // the table of answers of this project goes to the owner's chat
  let n = tgCalls.length;
  assert.deepEqual((await ob('POST', 'p-net/csv')).json, { ok: true, n: 4 });
  const doc = sinceMark(n, 'sendDocument')[0];
  assert.equal(String(doc.params.chat_id), String(OWNER.id)); assert.match(doc.params.caption, /Сеть мастеров[\s\S]*ответов 4/);
  assert.equal((await ob('POST', 'p-ob2/csv')).status, 409);
  // only the owner; an unknown project is not found
  assert.equal((await ob('GET', 'p-net', bobToken)).status, 403);
  assert.equal((await ob('POST', 'p-net', bobToken)).status, 403);
  assert.equal((await ob('GET', 'p-nope')).status, 404);
  await call('DELETE', '/api/db/projects/p-ob2', { token: ownerToken });
});

test('invitation: a standing link with a QR code, a branching form, a card without access, the showcase', async () => {
  const join = require('../src/join'), dbm = require('../src/db');
  const IDA = { id: 777020, first_name: 'Ida', last_name: 'Reed', username: 'ida_body' }, JON = { id: 777021, first_name: 'Jon' }, FAY = { id: 777010, first_name: 'Fay', last_name: 'Mason', username: 'fay_hub' };
  const MASTER = 'Мастер: телесные практики, терапия';
  const post = (tok, path, json) => call('POST', '/api/join/' + tok + path, { json });
  const ob = (m, path, json, token = ownerToken) => call(m, '/api/onboard/' + path, { token, json });
  const contacts = async () => (await call('GET', '/api/db/contacts', { token: ownerToken })).json.docs;
  await call('PUT', '/api/db/projects/p-club', { token: ownerToken, json: { data: { name: 'Клуб', status: 'active', order: 70, why: 'внутреннее описание', notes: 'внутренние заметки' } } });
  await call('PUT', '/api/db/tasks/tc-1', { token: ownerToken, json: { data: { title: 'Внутренняя задача', project: 'p-club' } } });
  // two kinds of forms: the team form stays the default of /onboard, the invitation has its own command
  assert.deepEqual([join.teamFormOf('p-any').id, join.cardFormOf('p-any').id], ['ecochakra', 'ecochakra-club']);
  let n = tgCalls.length;
  await update(msg(OWNER, { text: '/club клуб' }));
  const sent = sinceMark(n, 'sendMessage').map((c) => c.params.text);
  const tok = /start=join_([A-Za-z0-9_-]{12,40})/.exec(sent[0])[1];
  assert.equal(sinceMark(n, 'sendPhoto').length, 1, 'the QR code comes as a picture');
  assert.match(sent[1], /клуб «ЭкоЧакра»[\s\S]*start=join_/); assert.match(sent[2], /Система долголетия[\s\S]*выберите «Мастер»[\s\S]*start=join_/);
  await update(msg(OWNER, { text: '/club Клуб' }));
  assert.ok(sinceMark(n, 'sendMessage').slice(3).some((c) => c.params.text.includes('start=join_' + tok)), 'the link is the same every time');
  await update(msg(BOB, { text: '/club Клуб' }));
  assert.doesNotMatch(lastSay().params.text, /start=join_/);
  // the team link of the same project is another link with the team form
  const teamTok = (await ob('POST', 'p-club', {})).json.link.url.split('join_')[1];
  assert.notEqual(teamTok, tok); assert.equal((await call('GET', '/api/join/' + teamTok)).json.form.id, 'ecochakra');
  // the dashboard: the invitation with its link, both texts and the QR code
  const v0 = (await ob('GET', 'p-club')).json;
  assert.equal(v0.invite.link.url, 'https://t.me/prooloog_test_bot?start=join_' + tok);
  assert.ok(v0.invite.link.guest.includes(v0.invite.link.url) && v0.invite.link.master.includes(v0.invite.link.url));
  assert.deepEqual([v0.invite.form.id, v0.invite.people, v0.forms.map((f) => f.id)], ['ecochakra-club', [], ['ecochakra']]);
  const qr = await ob('GET', 'p-club/qr');
  assert.match(qr.json.svg, /^<svg[\s\S]*<path/); assert.equal(qr.json.url, v0.invite.link.url);
  assert.equal((await ob('GET', 'p-club/qr', undefined, bobToken)).status, 403);
  // the bot greets a stranger without promising the project
  await update(msg(IDA, { text: '/start join_' + tok }));
  assert.match(lastSay().params.text, /ЭкоЧакра: клуб/); assert.doesNotMatch(lastSay().params.text, /окажетесь в проекте/);
  const pub = (await call('GET', '/api/join/' + tok)).json;
  assert.deepEqual([pub.access, pub.form.id, pub.form.steps[0].qs[0].label, pub.form.steps[pub.form.steps.filter((x) => x.part === 'core').length - 1].title], ['card', 'ecochakra-club', 'Кто вы?', 'Согласие']);
  const me0 = (await post(tok, '/me', { initData: initData(IDA) })).json;
  assert.deepEqual([me0.joined, me0.show, me0.people], [false, null, 0], 'no showcase before the form');
  const base = {
    '0.1': 'Участник клуба', '1.1': 'Ida Reed', '1.2': '+995 555 00 00 01', '1.3': 'ida@example.com', '1.5': ['Telegram'],
    '2.1': ['Путешественник / участник сети'], '2.2': 'Телесные практики', '3.1': 'Батуми, Грузия', '3.2': 'Нет, но хочу быть участником сети',
    '4.1': ['Медиа и продвижение'], '9.3': ['Знания и обучение'], '5.1': ['Обучение и передача знаний'], '6.1': ['Участник сети / путешественник'],
    '7.1': 'До 2', '8.1': ['Обсуждаемо'], '9.1': 'Пока затрудняюсь ответить', '10.5': 'Пока затрудняюсь ответить',
  };
  // without the consent nothing is saved: no answers, no card
  const noYes = await post(tok, '/submit', { initData: initData(IDA), part: 'core', answers: base });
  assert.equal(noYes.status, 400); assert.equal(noYes.json.error, 'no_consent');
  assert.equal(await dbm.getDoc('joins', 'ecochakra-club-' + IDA.id), null);
  assert.ok(!(await contacts()).some((d) => d.id === 'jn-' + IDA.id));
  // a master must answer the master's questions; a guest is never asked them
  const m1 = await post(tok, '/submit', { initData: initData(IDA), part: 'core', agree: true, answers: Object.assign({}, base, { '0.1': MASTER }) });
  assert.equal(m1.status, 400); assert.deepEqual(m1.json.fields.sort(), ['m.1', 'm.2', 'm.3', 'm.4']);
  // the follow-ups of an option are kept only while the option is chosen
  const mast = { '0.1': MASTER, 'm.1': ['Цигун / тайцзи', 'Другое: шиацу'], 'm.2': ['Групповые занятия'], 'm.3': '3–7 лет', 'm.4': 'Да, готов(а)' };
  n = tgCalls.length;
  const done = await post(tok, '/submit', { initData: initData(IDA), part: 'core', agree: true, answers: Object.assign({}, base, mast, {
    '4.1': ['Экспертная помощь: консультации, лекции'], '4.1.e1': ['Наставничество'], '4.1.e2': 'Здоровье спины', '4.1.e3': '3–7 лет', '4.1.m1': 'не выбрано, не должно сохраниться' }) });
  assert.equal(done.status, 200);
  assert.deepEqual([done.json.joined, done.json.agreed, done.json.people, done.json.answers['4.1.e2'], done.json.answers['4.1.m1']], [true, true, 0, 'Здоровье спины', undefined]);
  assert.equal(done.json.show.title, 'Клуб'); assert.match(done.json.show.text, /ЭкоЧакра/); assert.ok(done.json.show.points.length >= 2);
  assert.doesNotMatch(JSON.stringify(done.json.show), /внутрен/, 'nothing internal in the showcase');
  // no access to the project: only a card among its contacts, marked as a master
  assert.equal(await dbm.getMember(String(IDA.id)), null);
  assert.notEqual((await call('POST', '/api/auth/telegram', { json: { initData: initData(IDA) } })).status, 200);
  const card = (await contacts()).find((d) => d.id === 'jn-' + IDA.id).data;
  assert.deepEqual([card.name, card.tg, card.projects, card.master, card.team, card.rel], ['Ida Reed', '@ida_body', ['p-club'], true, undefined, '']);
  assert.match(card.role, /^Мастер: Цигун/); assert.match(card.notes, /Анкета «ЭкоЧакра: клуб»[\s\S]*Кто вы: Мастер[\s\S]*Направление: Цигун[\s\S]*Город: Батуми/);
  assert.ok(!(await join.teamOf('p-club')).some((d) => d.data.tg === String(IDA.id)), 'a guest is not in the team the meetings are sent to');
  const said = sinceMark(n, 'sendMessage').map((c) => [String(c.params.chat_id), c.params.text, c.params.reply_markup]);
  const toIda = said.find((x) => x[0] === String(IDA.id)), toOwner = said.find((x) => x[0] === String(OWNER.id));
  assert.match(toIda[1], /Анкета принята/); assert.equal(toIda[2].inline_keyboard[0][0].web_app.url, 'https://prooloog.test/join/' + tok);
  assert.match(toOwner[1], /Ida Reed<\/b> \(@ida_body\)[\s\S]*как <b>мастер<\/b>[\s\S]*доступа к проекту у человека нет/);
  assert.match((await dbm.getDoc('joins', 'ecochakra-club-' + IDA.id)).data.agreed, /^\d{4}-/);
  // the owner writes the showcase himself in the project
  await call('PUT', '/api/db/projects/p-club', { token: ownerToken, json: { data: { name: 'Клуб', status: 'active', order: 70, why: 'внутреннее описание', show: 'Клуб для своих.\nВстречи по субботам.' } } });
  assert.deepEqual((await post(tok, '/me', { initData: initData(IDA) })).json.show, { title: 'Клуб', text: 'Клуб для своих.\nВстречи по субботам.', points: [] });
  // sent again as a guest: the option is gone and so are its follow-ups; the card is the same one and keeps the mark
  n = tgCalls.length;
  const again = await post(tok, '/submit', { initData: initData(IDA), part: 'core', agree: true, answers: Object.assign({}, base, { 'm.1': ['Йога'], '4.1.e2': 'осталось от прошлого раза' }) });
  assert.deepEqual([again.json.answers['m.1'], again.json.answers['4.1.e2'], again.json.answers['0.1']], [undefined, undefined, 'Участник клуба']);
  assert.equal(sinceMark(n, 'sendMessage').length, 0);
  const cs = (await contacts()).filter((d) => d.id === 'jn-' + IDA.id || d.data.tg === '@ida_body');
  assert.equal(cs.length, 1); assert.equal(cs[0].data.master, true); assert.equal((cs[0].data.notes.match(/Анкета «ЭкоЧакра: клуб»/g) || []).length, 1);
  // where the owner has put a card, it stays: a team member who fills in the invitation is still in the team,
  // and a guest the owner moved into the team keeps the place after sending the form again
  const fay0 = (await contacts()).find((d) => d.id === 'jn-' + FAY.id).data;
  await post(tok, '/submit', { initData: initData(FAY), part: 'core', agree: true, answers: Object.assign({}, base, { '1.1': 'Fay Mason' }) });
  const fay1 = (await contacts()).find((d) => d.id === 'jn-' + FAY.id).data;
  assert.deepEqual([fay1.team, fay1.rel, fay1.projects.sort(), fay1.name], [fay0.team, fay0.rel, ['p-club', 'p-net'], fay0.name]);
  assert.deepEqual((await call('POST', '/api/auth/telegram', { json: { initData: initData(FAY) } })).json.projects, ['p-net'], 'the invitation adds no access');
  await call('PUT', '/api/db/contacts/jn-' + IDA.id, { token: ownerToken, json: { data: Object.assign({}, cs[0].data, { rel: 'Команда', team: ['p-club'] }) } });
  await post(tok, '/submit', { initData: initData(IDA), part: 'core', agree: true, answers: base });
  const ida2 = (await contacts()).find((d) => d.id === 'jn-' + IDA.id).data;
  assert.deepEqual([ida2.rel, ida2.team], ['Команда', ['p-club']]);
  // the dashboard sees who came by the invitation, apart from the team form
  const v = (await ob('GET', 'p-club')).json;
  assert.deepEqual(v.invite.people.map((x) => [x.name, x.master]).sort(), [['Fay Mason', false], ['Ida Reed', false]]);
  assert.deepEqual(v.people, []);
  n = tgCalls.length;
  assert.deepEqual((await call('POST', '/api/onboard/p-club/csv?form=invite', { token: ownerToken })).json, { ok: true, n: 2 });
  assert.match(sinceMark(n, 'sendDocument')[0].params.caption, /ЭкоЧакра: клуб/);
  // the whole onboarding of the project as one file, csv or json: both forms, this project only
  const exp = (body, token = ownerToken) => call('POST', '/api/onboard/p-club/export', { token, json: body });
  const ej = (await exp({ format: 'json' })).json, data = JSON.parse(ej.text);
  assert.deepEqual([ej.n, /^onboarding-p-club-\d{4}-\d\d-\d\d\.json$/.test(ej.filename), data.project, data.people], [2, true, { id: 'p-club', name: 'Клуб' }, 2]);
  assert.deepEqual(data.forms.map((f) => [f.id, f.kind, f.people.length]), [['ecochakra-club', 'invite', 2]]);
  // the same answers through the connector for Claude: contacts only when asked for
  const mcp = require('../src/mcp'), proj = data.project.id, ans = await mcp.call('answers', { project: proj, form: 'ecochakra-club' });
  assert.equal(ans.total, 2); assert.equal(ans.people.length, 2); assert.equal(ans.people[0].stage, 'new');
  assert.ok(ans.people.every((x) => x.answers['0.1'] && !('1.2' in x.answers) && !('1.3' in x.answers) && !('1.4' in x.answers)));
  assert.ok(!ans.forms[0].questions.some((q) => ['1.2', '1.3', '1.4'].includes(q.id)));
  assert.ok((await mcp.call('answers', { project: proj, form: 'ecochakra-club', contacts: true })).people.every((x) => x.answers['1.2']));
  assert.equal((await mcp.call('answers', { project: proj, form: 'ecochakra-club', limit: 1, offset: 1 })).people.length, 1);
  await assert.rejects(mcp.call('answers', { project: 'p-none' }), /Unknown project/);
  const pIda = data.forms[0].people.find((x) => x.telegramId === String(IDA.id));
  assert.deepEqual([pIda.username, pIda.answers['3.1'], pIda.contact, /^\d{4}-/.test(pIda.consentAt)], ['ida_body', 'Батуми, Грузия', 'jn-' + IDA.id, true]);
  assert.ok(data.forms[0].questions.find((q) => q.id === '0.1').options.includes(MASTER));
  const ec = (await exp({ format: 'csv' })).json, lines = ec.text.split('\r\n');
  assert.match(ec.filename, /\.csv$/); assert.equal(lines.length, 3);
  assert.match(lines[0], /^\ufeff"Анкета","Дата"[\s\S]*"0\.1 Кто вы\?"[\s\S]*"3\.1 /); assert.ok(lines.some((l) => /"ЭкоЧакра: клуб".*"@ida_body".*"Батуми, Грузия"/.test(l)));
  n = tgCalls.length;
  assert.deepEqual((await exp({ format: 'json', send: true })).json, { ok: true, n: 2, sent: true });
  assert.match(sinceMark(n, 'sendDocument')[0].params.caption, /Онбординг проекта «Клуб»: ответов 2, формат JSON/);
  const net = JSON.parse((await call('POST', '/api/onboard/p-net/export', { token: ownerToken, json: { format: 'json' } })).json.text);
  assert.ok(net.forms.every((f) => f.kind === 'team') && net.forms[0].people.length >= 3 && net.forms[0].polls.length === 2, 'another project: its own people, with the polls');
  assert.equal((await exp({ format: 'csv' }, bobToken)).status, 403);
  assert.equal((await call('POST', '/api/onboard/p-india/export', { token: ownerToken, json: {} })).status, 409);
  n = tgCalls.length;
  await update(msg(OWNER, { text: '/answers json клуб' }));
  assert.match(sinceMark(n, 'sendDocument')[0].params.caption, /«Клуб»: ответов 2, формат JSON/);
  await update(msg(OWNER, { text: '/answers Клуб' }));
  assert.match(sinceMark(n, 'sendDocument')[1].params.caption, /«Клуб»: ответов 2\. Открывается/);
  // each link is switched off on its own
  assert.equal((await call('DELETE', '/api/onboard/p-club', { token: ownerToken })).json.invite.link.url, v.invite.link.url);
  assert.equal((await call('GET', '/api/join/' + teamTok)).status, 404); assert.equal((await call('GET', '/api/join/' + tok)).status, 200);
  assert.equal((await call('DELETE', '/api/onboard/p-club?form=invite', { token: ownerToken })).json.invite.link, null);
  assert.equal((await call('GET', '/api/join/' + tok)).status, 404);
  assert.equal((await post(tok, '/submit', { initData: initData(JON), part: 'core', agree: true, answers: base })).status, 404);
  const back = (await ob('POST', 'p-club', { form: 'invite' })).json;
  assert.match(back.invite.link.url, /start=join_/); assert.notEqual(back.invite.link.url, v.invite.link.url);
  await update(msg(OWNER, { text: '/club off Клуб' }));
  assert.match(lastSay().params.text, /Приглашение в <b>Клуб<\/b> выключено/);
  assert.equal((await ob('GET', 'p-club')).json.invite.link, null);
  // cards made before the team was kept on the card get it once, by the answers of the team form
  const gus = (await contacts()).find((d) => d.id === 'jn-777011');
  await call('PUT', '/api/db/contacts/jn-777011', { token: ownerToken, json: { data: Object.assign({}, gus.data, { team: undefined, rel: '' }) } });
  await dbm.kvSet('team.oncard', null);
  assert.ok((await join.migrateTeam()) >= 1);
  assert.deepEqual((await contacts()).find((d) => d.id === 'jn-777011').data.team, ['p-net']);
  assert.ok(!(await contacts()).find((d) => d.id === 'jn-' + IDA.id).data.team.includes('p-net'));
  assert.equal(await join.migrateTeam(), 0, 'only once');
});

test('the club: the first places, a link of one\'s own, coins for those who came, «who invited you»', async () => {
  const dbm = require('../src/db');
  const ANN = { id: 777030, first_name: 'Ann', last_name: 'Lee', username: 'ann_lee' }, BEN = { id: 777031, first_name: 'Ben' };
  const CAT = { id: 777032, first_name: 'Cat', username: 'cat_c' }, DAN = { id: 777033, first_name: 'Dan', username: 'dan_d' };
  const post = (tok, path, json) => call('POST', '/api/join/' + tok + path, { json });
  const base = {
    '0.1': 'Участник клуба', '1.1': 'Гость', '1.2': '+995 555 00 00 02', '1.3': 'guest@example.com', '1.5': ['Telegram'],
    '2.1': ['Путешественник / участник сети'], '2.2': 'Телесные практики', '3.1': 'Тбилиси, Грузия', '3.2': 'Нет, но хочу быть участником сети',
    '4.1': ['Медиа и продвижение'], '9.3': ['Знания и обучение'], '5.1': ['Обучение и передача знаний'], '6.1': ['Участник сети / путешественник'],
    '7.1': 'До 2', '8.1': ['Обсуждаемо'], '9.1': 'Пока затрудняюсь ответить', '10.5': 'Пока затрудняюсь ответить',
  };
  const fill = (who, extra) => post(tok, '/submit', { initData: initData(who), part: 'core', agree: true, answers: Object.assign({}, base, { '1.1': who.first_name }, extra) });
  const club = async (who) => (await post(tok, '/me', { initData: initData(who) })).json.club;
  await call('PUT', '/api/db/projects/p-circle', { token: ownerToken, json: { data: { name: 'Круг друзей', status: 'active', order: 71 } } });
  const tok = await require('../src/join').linkFor('p-circle', 'ecochakra-club');
  let n;
  // before anybody: the owner sees the common counter, a stranger sees nothing of it before the form
  assert.deepEqual(await club(OWNER), { first: 100, bonus: 100, invite: 10, unit: 'Эко-Коинов', total: 0, no: 0, founder: false, invited: [], gifts: [], coins: 0, link: '', by: '' });
  assert.equal(await club(ANN), null);
  // the first one: place №1, 100 coins, a link of her own; the bot says so
  n = tgCalls.length;
  assert.equal((await fill(ANN)).status, 200);
  const a1 = await club(ANN);
  assert.deepEqual([a1.no, a1.founder, a1.coins, a1.total], [1, true, 100, 1]);
  const code = /^https:\/\/t\.me\/prooloog_test_bot\?start=jr_([0-9a-f]{8})$/.exec(a1.link)[1];
  assert.match(sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(ANN.id)).params.text, /участник №1 из первых 100: вам начислено 100 Эко-Коинов/);
  assert.equal((await club(ANN)).link, a1.link, 'the link stays the same');
  // Ben comes by her link: the bot names her, the form counts him to her, she hears «+1»
  await update(msg(BEN, { text: '/start jr_' + code }));
  assert.match(lastSay().params.text, /Вас пригласил\(а\) Ann/); assert.equal(lastSay().params.reply_markup.inline_keyboard[0][0].web_app.url, 'https://prooloog.test/join/' + tok);
  assert.ok(await dbm.getDoc('clubrefs', 'ecochakra-club-' + BEN.id));
  n = tgCalls.length;
  await fill(BEN);
  const toAnn = sinceMark(n, 'sendMessage').filter((c) => String(c.params.chat_id) === String(ANN.id)).map((c) => c.params.text);
  assert.equal(toAnn.length, 1); assert.match(toAnn[0], /\+1: <b>Ben<\/b>[\s\S]*вам \+10 Эко-Коинов[\s\S]*Вы пригласили: 1\. У вас 110 Эко-Коинов/);
  assert.match(sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(OWNER.id)).params.text, /по приглашению <b>Ann Lee<\/b>[\s\S]*Участник клуба №2/);
  assert.equal(await dbm.getDoc('clubrefs', 'ecochakra-club-' + BEN.id), null, 'the waiting link is used up');
  assert.deepEqual([(await club(ANN)).coins, (await club(ANN)).invited, (await club(BEN)).by, (await club(BEN)).no], [110, ['Ben'], 'Ann Lee', 2]);
  // Cat came by the common link and names Ann in the form: counted too
  await fill(CAT, { '1.6': 'https://t.me/Ann_Lee' });
  assert.deepEqual([(await club(ANN)).coins, (await club(CAT)).by], [120, 'Ann Lee']);
  // counted once: Ben's own answer later does not move him to Cat; naming oneself or a stranger counts for nobody
  n = tgCalls.length;
  await fill(BEN, { '1.6': '@cat_c' });
  assert.equal((await club(BEN)).by, 'Ann Lee'); assert.equal(sinceMark(n, 'sendMessage').length, 0, 'sending the form again tells nobody');
  await fill(DAN, { '1.6': '@dan_d' });
  await fill(DAN, { '1.6': '@nobody_here' });
  assert.equal((await club(DAN)).by, '');
  // a newcomer may not name somebody who came after them
  assert.equal((await club(CAT)).invited.length, 0);
  // her own link does not count her, a wrong code is refused
  await update(msg(ANN, { text: '/start jr_' + code }));
  assert.equal(await dbm.getDoc('clubrefs', 'ecochakra-club-' + ANN.id), null);
  await update(msg(DAN, { text: '/start jr_00000000' }));
  assert.match(lastSay().params.text, /больше не действует/);
  // /coins: the club's coins with the place and the link, without the coins of invoices she has none of
  await update(msg(ANN, { text: '/coins' }));
  assert.match(lastSay().params.text, /Круг друзей: 120 Эко-Коинов[\s\S]*Участник №1 из первых 100: \+100[\s\S]*Вы пригласили: 2 \(\+10 за каждого\)[\s\S]*start=jr_/);
  assert.doesNotMatch(lastSay().params.text, /1 коин = 1 \$/);
  // a backup carries the waiting links
  assert.ok(cfg().serverOnly.includes('clubrefs'));
});

test('call links: a Zoom link appears by itself when a meeting is made', async () => {
  const put = (path, data) => call('PUT', '/api/db/' + path, { token: ownerToken, json: { data } });
  const ev = async (id) => (await call('GET', '/api/db/events', { token: ownerToken })).json.docs.find((d) => d.id === id).data;
  await call('PATCH', '/api/db/settings/main', { token: ownerToken, json: { data: { meet: { zoom: 'https://zoom.us/j/555', meet: 'https://meet.google.com/own-room' } } } });
  // without Zoom keys: the owner's permanent link is put in
  assert.equal((await call('GET', '/api/me', { token: ownerToken })).json.app.zoom, false);
  await put('events/e-z1', { title: 'Созвон без ключей', date: '2031-07-01', time: '15:30', call: 'zoom' });
  assert.equal((await ev('e-z1')).link, 'https://zoom.us/j/555');
  await put('events/e-g1', { title: 'В Meet', date: '2031-07-01', time: '16:00', call: 'meet' });
  assert.equal((await ev('e-g1')).link, 'https://meet.google.com/own-room');
  await put('events/e-o1', { title: 'Своя ссылка', date: '2031-07-01', time: '17:00', call: 'zoom', link: 'https://zoom.us/j/777' });
  assert.equal((await ev('e-o1')).link, 'https://zoom.us/j/777', 'a link that is given stays');
  await put('events/e-n1', { title: 'Не созвон', date: '2031-07-01', time: '18:00' });
  assert.equal((await ev('e-n1')).link, undefined);
  // with the keys of a Zoom app: every meeting gets a room of its own
  const seen = [];
  let fail = false, rooms = 9000;
  const zoom = await listen(async (req, res) => {
    const raw = (await body(req)).toString('utf8');
    seen.push({ url: req.url, auth: req.headers.authorization, body: raw });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/oauth/token') return res.end(JSON.stringify({ access_token: 'tok-1', token_type: 'bearer', expires_in: 3600 }));
    if (fail) { res.statusCode = 500; return res.end(JSON.stringify({ code: 500, message: 'down' })); }
    rooms++;
    res.statusCode = 201;
    res.end(JSON.stringify({ id: rooms, join_url: 'https://zoom.us/j/' + rooms + '?pwd=x' }));
  });
  const root = 'http://127.0.0.1:' + zoom.address().port;
  Object.assign(process.env, { ZOOM_ACCOUNT_ID: 'acc', ZOOM_CLIENT_ID: 'cid', ZOOM_CLIENT_SECRET: 'sec', ZOOM_AUTH_ROOT: root, ZOOM_API_ROOT: root + '/v2' });
  try {
    assert.equal((await call('GET', '/api/me', { token: ownerToken })).json.app.zoom, true);
    await put('events/e-z2', { title: 'Zoom-встреча', date: '2031-07-02', time: '15:30', call: 'zoom', share: 'zoomsharetoken1234' });
    const z2 = await ev('e-z2');
    assert.deepEqual([z2.link, z2.zoomId], ['https://zoom.us/j/9001?pwd=x', '9001']);
    assert.deepEqual([seen[0].url, seen[0].auth, seen[0].body], ['/oauth/token', 'Basic ' + Buffer.from('cid:sec').toString('base64'), 'grant_type=account_credentials&account_id=acc']);
    assert.deepEqual([seen[1].url, seen[1].auth], ['/v2/users/me/meetings', 'Bearer tok-1']);
    const tz = await require('../src/clock').appTz();
    assert.deepEqual(JSON.parse(seen[1].body), { topic: 'Zoom-встреча', type: 2, start_time: '2031-07-02T15:30:00', timezone: tz, duration: 60 });
    // the key is asked once; a repeating meeting gets a room that stays open; saving again makes no second room
    await put('events/e-z3', { title: 'Каждую неделю', date: '2031-07-03', time: '10:00', repeat: 'weekly', call: 'zoom' });
    assert.deepEqual(JSON.parse(seen[2].body), { topic: 'Каждую неделю', type: 3 });
    assert.equal(seen.filter((x) => x.url === '/oauth/token').length, 1);
    await call('PATCH', '/api/db/events/e-z2', { token: ownerToken, json: { data: { title: 'Zoom-встреча, перенос' } } });
    assert.equal(seen.length, 3);
    assert.equal((await ev('e-z2')).link, 'https://zoom.us/j/9001?pwd=x');
    // Zoom is down: the permanent link stands in
    fail = true;
    await put('events/e-z4', { title: 'Zoom лежит', date: '2031-07-04', time: '10:00', call: 'zoom' });
    assert.equal((await ev('e-z4')).link, 'https://zoom.us/j/555');
    fail = false;
    // Claude in the bot makes a meeting with only «zoom»: the link comes back to him ready
    aiScript.push({ content: [{ type: 'tool_use', id: 'tu_z', name: 'create', input: { collection: 'events', data: { title: 'Созвон от Claude', date: '2031-07-05', time: '12:00', call: 'zoom' } } }], stop_reason: 'tool_use' },
      { content: [{ type: 'text', text: 'Назначил.' }], stop_reason: 'end_turn' });
    await update(msg(OWNER, { text: '/ask назначь созвон в зуме 5 июля в 12' }));
    const back = aiSrv.last.body.messages;
    assert.match(back[back.length - 1].content[0].content, /"call_link":"https:\/\/zoom\.us\/j\/9\d{3}\?pwd=x"/);
    await update(msg(OWNER, { text: '/end' }));
    // the participant: the language, and the Zoom link at once
    const KIM = { id: 777401, first_name: 'Kim', language_code: 'en' };
    await update(msg(KIM, { text: '/start ev_zoomsharetoken1234' }));
    assert.match(lastSay().params.text, /Choose your language/);
    await update(tap(KIM, 'el:e-z2:en'));
    assert.match(lastSay().params.text, /^<b>Zoom-встреча, перенос<\/b>\nJul 2, 2031, 15:30 \(UTC[^)]*\)\n\nCall link: https:\/\/zoom\.us\/j\/9001\?pwd=x\nI'll send it again 5 minutes before the start\.\n\nI'll remind you 5 minutes before\./);
    assert.deepEqual([lastSay().params.reply_markup.inline_keyboard[0][0].text, lastSay().params.reply_markup.inline_keyboard[0][0].url], ['Join the call', 'https://zoom.us/j/9001?pwd=x']);
    const j = require('../src/journal'); await j.flush();
    const log = (await call('GET', '/api/db/audit', { token: ownerToken })).json.docs.flatMap((d) => d.data.items);
    assert.ok(log.some((e) => e.c === 'events' && e.by === 'Zoom' && e.f.includes('link')), 'the journal says where the link came from');
  } finally {
    ['ZOOM_ACCOUNT_ID', 'ZOOM_CLIENT_ID', 'ZOOM_CLIENT_SECRET', 'ZOOM_AUTH_ROOT', 'ZOOM_API_ROOT'].forEach((k) => { delete process.env[k]; });
    zoom.close();
  }
  for (const id of ['e-z1', 'e-g1', 'e-o1', 'e-n1', 'e-z2', 'e-z3', 'e-z4']) await call('DELETE', '/api/db/events/' + id, { token: ownerToken });
});

test('Google Meet: the owner signs in once, a Meet call gets a room, the team gets the link', async () => {
  const put = async (path, data) => call('PUT', '/api/db/' + path, { token: ownerToken, json: { data } });
  const ev = async (id) => (await call('GET', '/api/db/events', { token: ownerToken })).json.docs.find((d) => d.id === id).data;
  const google = require('../src/google'), db = require('../src/db');
  const FAY = { id: 777010, first_name: 'Fay', last_name: 'Mason', username: 'fay_hub' };
  const seen = []; let rooms = 0, grant = 'ok', withRefresh = true;
  const g = http.createServer(async (req, res) => {
    const body = Buffer.concat(await req.toArray()).toString('utf8');
    seen.push({ url: req.url, auth: req.headers.authorization || '', body });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/token') {
      const b = new URLSearchParams(body);
      if (b.get('grant_type') === 'authorization_code') {
        if (b.get('code') !== 'good-code') { res.statusCode = 400; return res.end(JSON.stringify({ error: 'invalid_grant', error_description: 'Bad code' })); }
        return res.end(JSON.stringify(Object.assign({ access_token: 'acc-1', expires_in: 3600, scope: google.SCOPE }, withRefresh ? { refresh_token: 'ref-1' } : {})));
      }
      if (grant !== 'ok') { res.statusCode = 400; return res.end(JSON.stringify({ error: 'invalid_grant' })); }
      return res.end(JSON.stringify({ access_token: 'acc-2', expires_in: 3600 }));
    }
    if (req.url === '/v2/spaces' && req.method === 'POST') { rooms++; return res.end(JSON.stringify({ name: 'spaces/s' + rooms, meetingUri: 'https://meet.google.com/abc-' + rooms, meetingCode: 'abc-' + rooms })); }
    res.statusCode = 404; res.end('{}');
  }).listen(0);
  const root = 'http://127.0.0.1:' + g.address().port;
  try {
    // without keys: the bot explains the setup and names the address Google must return to
    assert.equal((await call('GET', '/api/me', { token: ownerToken })).json.app.meet, false);
    await update(msg(OWNER, { text: '/google' }));
    assert.match(lastSay().params.text, /Google Meet REST API[\s\S]*https:\/\/prooloog\.test\/api\/google\/callback[\s\S]*GOOGLE_CLIENT_ID/);
    assert.match((await call('GET', '/api/google/callback?code=x&state=y')).text, /Google не настроен/);
    Object.assign(process.env, { GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsec', GOOGLE_AUTH_URL: root + '/auth', GOOGLE_TOKEN_URL: root + '/token', GOOGLE_MEET_ROOT: root + '/v2' });
    // not connected yet: a Meet call takes the owner's standing link, as before
    await call('PATCH', '/api/db/settings/main', { token: ownerToken, json: { data: { meet: { meet: 'https://meet.google.com/standing' } } } });
    await put('events/e-g0', { title: 'До входа', date: '2031-08-01', time: '10:00', call: 'meet' });
    assert.equal((await ev('e-g0')).link, 'https://meet.google.com/standing');
    await call('PATCH', '/api/db/settings/main', { token: ownerToken, json: { data: { meet: { meet: '', zoom: '' } } } });
    await put('events/e-g1', { title: 'Ждёт ссылку', date: '2031-08-02', time: '11:00', call: 'meet', project: 'p-net' });
    assert.equal((await ev('e-g1')).link || '', '');
    // only the owner gets the sign-in button; the link asks Google for one narrow permission, offline
    await update(msg(FAY, { text: '/google' }));
    assert.doesNotMatch(lastSay().params.text, /Войди в Google/);
    await update(msg(OWNER, { text: '/google' }));
    const u = new URL(lastSay().params.reply_markup.inline_keyboard[0][0].url), state = u.searchParams.get('state');
    assert.deepEqual([u.origin + u.pathname, u.searchParams.get('client_id'), u.searchParams.get('redirect_uri'), u.searchParams.get('scope'), u.searchParams.get('access_type'), u.searchParams.get('prompt'), u.searchParams.get('response_type')],
      [root + '/auth', 'gid', 'https://prooloog.test/api/google/callback', google.SCOPE, 'offline', 'consent', 'code']);
    // a wrong state, a refusal and a bad code connect nothing
    assert.match((await call('GET', '/api/google/callback?code=good-code&state=wrong')).text, /устарела/);
    assert.match((await call('GET', '/api/google/callback?error=access_denied&state=' + state)).text, /Вход отменён/);
    assert.match((await call('GET', '/api/google/callback?code=bad&state=' + state)).text, /Bad code/);
    assert.equal((await google.status()).connected, false);
    // the state is good for one try: a new link, and this time Google gives the keys
    await update(msg(OWNER, { text: '/google' }));
    const state2 = new URL(lastSay().params.reply_markup.inline_keyboard[0][0].url).searchParams.get('state');
    assert.notEqual(state2, state);
    let n = tgCalls.length;
    const okPage = await call('GET', '/api/google/callback?code=good-code&state=' + state2);
    assert.match(okPage.text, /Google подключён/);
    const tokenCall = seen.filter((x) => x.url === '/token').pop(), tb = new URLSearchParams(tokenCall.body);
    assert.deepEqual([tb.get('client_id'), tb.get('client_secret'), tb.get('code'), tb.get('grant_type'), tb.get('redirect_uri')], ['gid', 'gsec', 'good-code', 'authorization_code', 'https://prooloog.test/api/google/callback']);
    assert.equal((await db.kvGet('google.oauth')).refresh, 'ref-1');
    assert.equal((await call('GET', '/api/me', { token: ownerToken })).json.app.meet, true);
    // the meeting that was waiting got its room at once; the bot says so and offers to tell the team
    const g1 = await ev('e-g1');
    assert.deepEqual([g1.link, g1.meetId], ['https://meet.google.com/abc-1', 'spaces/s1']);
    const told = sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(OWNER.id));
    assert.match(told.params.text, /Google подключён[\s\S]*Ждёт ссылку: https:\/\/meet\.google\.com\/abc-1/);
    assert.equal(told.params.reply_markup.inline_keyboard[0][0].callback_data, 'an:e-g1');
    assert.equal((await call('GET', '/api/google/callback?code=good-code&state=' + state2)).text.includes('устарела'), true);
    // a new Meet call gets a room of its own; a call that has a link keeps it; other kinds are left alone
    await put('events/e-g2', { title: 'Своя комната', date: '2031-08-03', time: '12:00', call: 'meet' });
    assert.equal((await ev('e-g2')).link, 'https://meet.google.com/abc-2');
    assert.equal(seen.filter((x) => x.url === '/v2/spaces').pop().auth, 'Bearer acc-1');
    await put('events/e-g2', Object.assign(await ev('e-g2'), { time: '13:00' }));
    await put('events/e-g3', { title: 'Со своей ссылкой', date: '2031-08-03', call: 'meet', link: 'https://meet.google.com/mine' });
    await put('events/e-g4', { title: 'Без созвона', date: '2031-08-03' });
    assert.deepEqual([(await ev('e-g2')).link, (await ev('e-g3')).link, (await ev('e-g4')).link || '', rooms], ['https://meet.google.com/abc-2', 'https://meet.google.com/mine', '', 2]);
    assert.equal((await ev('e-g0')).link, 'https://meet.google.com/standing');
    // the team of the project gets the meeting with its link; only the owner can send it
    n = tgCalls.length;
    await update(tap(FAY, 'an:e-g1'));
    assert.equal(sinceMark(n, 'sendMessage').length, 0);
    await update(tap(OWNER, 'an:e-g1'));
    const out = sinceMark(n, 'sendMessage').map((c) => [String(c.params.chat_id), c.params.text]);
    const team = (await require('../src/join').teamOf('p-net')).map((d) => d.data.tg).sort();
    assert.ok(team.includes(String(FAY.id)) && !team.includes(String(OWNER.id)));
    assert.deepEqual(out.filter((x) => /Ждёт ссылку/.test(x[1]) && x[0] !== String(OWNER.id)).map((x) => x[0]).sort(), team);
    // each person gets a button of their own into the call instead of the bare link, and the meeting becomes the whole team's
    assert.match(out.find((x) => x[0] === String(FAY.id))[1], /<b>Ждёт ссылку<\/b>\n2 августа, 11:00 \(UTC[+−][\d:]+\)\n\nПроект «Сеть мастеров»\n\nВходи в созвон по кнопке ниже/);
    assert.doesNotMatch(out.find((x) => x[0] === String(FAY.id))[1], /meet\.google\.com/);
    const fayKb = sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(FAY.id)).params.reply_markup.inline_keyboard;
    assert.match(fayKb[0][0].url, new RegExp('^https://prooloog\\.test/c/e-g1/' + FAY.id + '/[A-Za-z0-9_-]{22}$'));
    assert.deepEqual(fayKb[1].map((b) => b.callback_data), ['at:e-g1:20310802:y', 'at:e-g1:20310802:n']);
    assert.equal((await ev('e-g1')).team, true);
    assert.match(out.find((x) => x[0] === String(OWNER.id))[1], new RegExp('получили ' + team.length + ' из ' + team.length));
    await update(tap(OWNER, 'an:e-g4'));
    assert.match(lastSay().params.text, /рассылать некому|нет ссылки/);
    await update(msg(OWNER, { text: '/announce' }));
    assert.ok(lastSay().params.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'an:e-g1'));
    // the access token is renewed with the stored key; when Google refuses the key, the owner is told once and the standing link is used
    await put('events/e-g5', { title: 'Свежий ключ', date: '2031-08-04', call: 'meet' });
    assert.equal((await ev('e-g5')).link, 'https://meet.google.com/abc-3');
    google.forgetAccess();
    await put('events/e-g6', { title: 'Обновление ключа', date: '2031-08-04', call: 'meet' });
    const refresh = new URLSearchParams(seen.filter((x) => x.url === '/token').pop().body);
    assert.deepEqual([refresh.get('grant_type'), refresh.get('refresh_token'), (await ev('e-g6')).link], ['refresh_token', 'ref-1', 'https://meet.google.com/abc-4']);
    assert.equal(seen.filter((x) => x.url === '/v2/spaces').pop().auth, 'Bearer acc-2');
    grant = 'gone'; google.forgetAccess(); n = tgCalls.length;
    await call('PATCH', '/api/db/settings/main', { token: ownerToken, json: { data: { meet: { meet: 'https://meet.google.com/standing' } } } });
    await put('events/e-g7', { title: 'Ключ отозван', date: '2031-08-05', call: 'meet' });
    await put('events/e-g8', { title: 'Ключ отозван 2', date: '2031-08-05', call: 'meet' });
    assert.deepEqual([(await ev('e-g7')).link, (await ev('e-g8')).link], ['https://meet.google.com/standing', 'https://meet.google.com/standing']);
    assert.equal(sinceMark(n, 'sendMessage').filter((c) => /войди заново/.test(c.params.text)).length, 1);
    assert.deepEqual([(await google.status()).connected, (await google.status()).broken], [false, true]);
    await update(msg(OWNER, { text: '/google' }));
    assert.match(lastSay().params.text, /перестал принимать прежний вход/);
    // Google gave no long-lived key: nothing is stored; switching off forgets the key
    withRefresh = false;
    const state3 = new URL(lastSay().params.reply_markup.inline_keyboard[0][0].url).searchParams.get('state');
    assert.match((await call('GET', '/api/google/callback?code=good-code&state=' + state3)).text, /не выдал долгий ключ/);
    await update(msg(OWNER, { text: '/google off' }));
    assert.match(lastSay().params.text, /Google отключён/);
    assert.equal((await db.kvGet('google.oauth')).refresh, undefined);
  } finally {
    ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_AUTH_URL', 'GOOGLE_TOKEN_URL', 'GOOGLE_MEET_ROOT'].forEach((k) => { delete process.env[k]; });
    await call('PATCH', '/api/db/settings/main', { token: ownerToken, json: { data: { meet: { meet: '', zoom: '' } } } });
    g.close();
  }
});

test('journal: who did what with the data, kept by the server, outside copies', async () => {
  const journal = require('../src/journal');
  const put = (path, data, token = ownerToken) => call('PUT', '/api/db/' + path, { token, json: { data } });
  const patch = (path, data, token = ownerToken) => call('PATCH', '/api/db/' + path, { token, json: { data } });
  const entries = async () => { await journal.flush(); return (await call('GET', '/api/db/audit', { token: ownerToken })).json.docs.flatMap((d) => d.data.items); };
  await journal.flush();
  const from = (await entries()).length;
  const fresh = async () => (await entries()).slice(from);
  // the earlier tests left their trace: chats, invitations, the connector
  const old = await entries();
  assert.ok(old.some((e) => e.a === 'acc' && /Вход по приглашению: Carol[\s\S]*зритель/.test(e.n)), 'an invitation used');
  assert.ok(old.some((e) => e.a === 'acc' && /Доступ закрыт: Carol/.test(e.n)));
  assert.ok(old.some((e) => e.a === 'bulk' && /Бот добавлен в чат «Команда EcoChakra»/.test(e.n) && e.by === 'Наташа'));
  assert.ok(old.some((e) => e.c === 'messages' && e.a === 'add' && e.by === 'чат «Команда EcoChakra»' && /^Чат «Команда EcoChakra»/.test(e.n)), 'a day of chat talk is one line');
  assert.equal(old.filter((e) => e.c === 'messages' && e.by === 'чат «Команда EcoChakra»' && e.n === 'Чат «Команда EcoChakra»').length, 1, 'not a line per message');
  assert.ok(old.some((e) => e.c === 'messages' && e.by === 'чат «Команда EcoChakra»: Наташа' && e.n === 'Собрать список участников'));
  assert.ok(old.some((e) => e.by === 'Claude'), 'what Claude wrote through the connector is signed');
  assert.ok(old.some((e) => e.c === 'chats' && e.a === 'upd' && e.f.includes('project')));
  assert.ok(!old.some((e) => ['activity', 'usage', 'gone', 'audit', 'evsubs'].includes(e.c)), 'bookkeeping is not an action');

  // the owner: add, change, a change of state, a move in a list, a deletion
  await put('projects/p-j', { name: 'Журнал', status: 'active', order: 90 });
  await put('tasks/t-j', { title: 'Проверить журнал', project: 'p-j', status: 'todo', order: 1 });
  await patch('tasks/t-j', { status: 'done', due: '2031-05-01' });
  await patch('tasks/t-j', { order: 7 });
  await patch('tasks/t-j', { status: 'done' });
  await put('tasks/t-j', { title: 'Проверить журнал', project: 'p-j', status: 'done', due: '2031-05-01', order: 7, notes: 'готово' });
  // a guest editor of this project
  const DAN = { id: 777201, first_name: 'Dan', username: 'dan_j' };
  const link = await call('POST', '/api/share/links', { token: ownerToken, json: { role: 'editor', projects: ['p-j'] } });
  await update(msg(DAN, { text: '/start inv_' + link.json.token }));
  const dan = (await call('POST', '/api/auth/telegram', { json: { initData: initData(DAN) } })).json.token;
  await put('tasks/t-j2', { title: 'Задача гостя', project: 'p-j', status: 'todo' }, dan);
  await call('DELETE', '/api/db/tasks/t-j2', { token: dan });
  await call('DELETE', '/api/db/tasks/t-j', { token: ownerToken });
  const got = (await fresh()).map((e) => [e.a, e.c || '', e.n, (e.f || []).join(','), e.s || '', e.by || '', e.p || '']);
  assert.deepEqual(got, [
    ['add', 'projects', 'Журнал', '', '', '', ''],
    ['add', 'tasks', 'Проверить журнал', '', '', '', 'p-j'],
    ['upd', 'tasks', 'Проверить журнал', 'status,due', 'done', '', 'p-j'],
    ['upd', 'tasks', 'Проверить журнал', 'notes', '', '', 'p-j'],
    ['acc', '', 'Создана ссылка-приглашение: редактировать, проектов: 1', '', '', '', ''],
    ['acc', '', 'Вход по приглашению: Dan (@dan_j) — Журнал, редактор', '', '', '', ''],
    ['add', 'tasks', 'Задача гостя', '', '', 'Dan', 'p-j'],
    ['del', 'tasks', 'Задача гостя', '', '', 'Dan', 'p-j'],
    ['del', 'tasks', 'Проверить журнал', '', '', '', 'p-j'],
  ], 'a move in a list and a change that changes nothing leave no line');
  assert.ok((await fresh()).every((e) => /^\d{4}-\d\d-\d\dT/.test(e.t)));
  // only the owner reads it, nobody writes it by hand
  assert.equal((await call('GET', '/api/db/audit', { token: dan })).status, 403);
  assert.equal((await call('GET', '/api/db/audit', { token: bobToken })).status, 403);
  assert.equal((await put('audit/s20310101', { items: [] })).status, 403);
  assert.equal((await call('DELETE', '/api/db/audit/s20310101', { token: ownerToken })).status, 403);
  // it stays out of copies and survives a copy being loaded
  const copy = (await call('GET', '/api/export', { token: ownerToken })).json;
  assert.equal(copy.docs.audit, undefined);
  const before = (await entries()).length;
  assert.equal((await call('POST', '/api/import', { token: ownerToken, json: { app: 'prooloog', docs: copy.docs, mode: 'replace' } })).status, 200);
  const after = await entries();
  assert.equal(after.length, before + 1);
  assert.match(after[after.length - 1].n, /^Данные заменены копией: записей \d+$/);
  // one record per day, in the order things happened
  const docs = (await call('GET', '/api/db/audit', { token: ownerToken })).json.docs;
  assert.ok(docs.every((d) => /^s\d{8}(-\d+)?$/.test(d.id) && /^\d{4}-\d\d-\d\d$/.test(d.data.date)));
  await call('DELETE', '/api/share/members/' + DAN.id, { token: ownerToken });
  await call('DELETE', '/api/db/projects/p-j', { token: ownerToken });
});

test('the bot dates messages by the time zone chosen in the dashboard', async () => {
  const db = require('../src/db'), bot = require('../src/bot');
  // 19:00 UTC is 23:00 on the 18th in Tbilisi and 00:30 on the 19th in India
  const at = Math.floor(Date.parse('2026-11-18T19:00:00Z') / 1000);
  bot.forgetTz();
  const u1 = msg(OWNER, { text: 'от Ravi Kumar, индия: по часам Грузии', date: at });
  await update(u1);
  assert.equal((await db.getDoc('messages', 'gt' + u1.message.message_id)).data.date, '2026-11-18');
  await call('PATCH', '/api/db/settings/main', { token: ownerToken, json: { data: { tz: 'Asia/Kolkata' } } });
  bot.forgetTz();
  const u2 = msg(OWNER, { text: 'от Ravi Kumar, индия: по часам Индии', date: at });
  await update(u2);
  assert.equal((await db.getDoc('messages', 'gt' + u2.message.message_id)).data.date, '2026-11-19');
  await call('PATCH', '/api/db/settings/main', { token: ownerToken, json: { data: { tz: 'Not/AZone' } } });
  bot.forgetTz();
  const u3 = msg(OWNER, { text: 'от Ravi Kumar, индия: зона с ошибкой', date: at });
  await update(u3);
  assert.equal((await db.getDoc('messages', 'gt' + u3.message.message_id)).data.date, '2026-11-18', 'falls back to the default zone');
});

test('avatars: the Telegram photo of a person gets to the access list, the contact card and the settings', async () => {
  const db = require('../src/db'), avatar = require('../src/avatar');
  const ZOE = 888001, jpeg = (n, fill) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, fill)]);
  const asked = (from) => sinceMark(from, 'getUserProfilePhotos').length;
  await db.upsertMember(ZOE, 'zoe_team', 'Zoe Team', 'editor');
  await db.setDoc('contacts', 'jn-' + ZOE, { name: 'Zoe Team', tg: '@zoe_team', projects: [], notes: '', u: '2026-01-01T00:00:00.000Z' });
  const card = async () => (await db.getDoc('contacts', 'jn-' + ZOE)).data;
  const listed = async () => (await call('GET', '/api/share', { token: ownerToken })).json.members.find((m) => m.id === String(ZOE));

  // no photo (or a photo closed by privacy settings): nothing is stored, the page draws initials
  await avatar.refresh(ZOE);
  assert.equal(await avatar.urlOf(ZOE), '');
  assert.equal((await listed()).photo, '');
  assert.equal((await card()).photo, undefined);
  assert.equal((await card()).u, '2026-01-01T00:00:00.000Z', 'a card without a photo is not touched');

  // a small photo: kept on the server, on the card as a data URI (the copy inside Claude shows only those)
  tgFiles['files/zs1'] = jpeg(2000, 1); tgFiles['files/zb1'] = jpeg(90000, 2);
  tgPhotos[ZOE] = [{ file_id: 'zb1', file_unique_id: 'Ub1', width: 640, height: 640 }, { file_id: 'zs1', file_unique_id: 'Us1', width: 160, height: 160 }];
  let n = tgCalls.length;
  await avatar.refresh(ZOE);
  assert.equal(asked(n), 0, 'asked a moment ago: Telegram is not asked again for a few days');
  await avatar.refresh(ZOE, { force: true });
  const url1 = await avatar.urlOf(ZOE);
  assert.match(url1, /^\/f\/[\w-]{8,40}$/);
  assert.equal((await listed()).photo, url1);
  const pic = await fetch(BASE + url1);
  assert.equal(pic.headers.get('content-type'), 'image/jpeg');
  assert.ok(Buffer.from(await pic.arrayBuffer()).equals(tgFiles['files/zs1']), 'the smallest size is taken');
  assert.equal((await card()).photo, 'data:image/jpeg;base64,' + tgFiles['files/zs1'].toString('base64'));
  assert.ok((await card()).u > '2026-11-01', 'the card counts as changed, so a sync carries the photo');
  assert.ok(!JSON.stringify(await card()).includes(BOT) && !url1.includes(BOT), 'the bot token never reaches a page');

  // the same photo again: no second copy; the card is left alone
  const u1 = (await card()).u;
  n = tgCalls.length;
  await avatar.refresh(ZOE, { force: true });
  assert.equal(asked(n), 1);
  assert.equal(sinceMark(n, 'getFile').length, 0);
  assert.equal(await avatar.urlOf(ZOE), url1);
  assert.equal((await card()).u, u1);

  // the owner edits the card in the dashboard: the photo stays
  await call('PATCH', '/api/db/contacts/jn-' + ZOE, { token: ownerToken, json: { data: { role: 'Дизайнер' } } });
  assert.match((await card()).photo, /^data:image\/jpeg/);

  // a new photo, too big for a record: the card gets the link, the old file is gone
  tgFiles['files/zs2'] = jpeg(20000, 3);
  tgPhotos[ZOE] = [{ file_id: 'zs2', file_unique_id: 'Us2', width: 160, height: 160 }];
  await avatar.refresh(ZOE, { force: true });
  const url2 = await avatar.urlOf(ZOE);
  assert.notEqual(url2, url1);
  assert.equal((await card()).photo, url2);
  assert.equal((await fetch(BASE + url1)).status, 404);
  assert.equal((await fetch(BASE + url2)).status, 200);

  // something that is not a picture is not stored; what was there stays
  tgFiles['files/zx'] = Buffer.from('<html>not a picture</html>');
  tgPhotos[ZOE] = [{ file_id: 'zx', file_unique_id: 'Ux', width: 160, height: 160 }];
  await assert.rejects(avatar.refresh(ZOE, { force: true }), /not a JPEG/);
  assert.equal(await avatar.urlOf(ZOE), url2);

  // the photo is removed in Telegram: it leaves the card and the list
  delete tgPhotos[ZOE];
  await avatar.refresh(ZOE, { force: true });
  assert.equal(await avatar.urlOf(ZOE), '');
  assert.equal((await card()).photo, undefined);
  assert.equal((await fetch(BASE + url2)).status, 404);

  // the owner's own photo goes to the settings; signing in asks for it without holding the sign-in up
  tgFiles['files/os1'] = jpeg(1500, 4);
  tgPhotos[OWNER.id] = [{ file_id: 'os1', file_unique_id: 'Uo1', width: 160, height: 160 }];
  await db.kvSet('avatar:' + OWNER.id, { at: '', uid: '', url: '' });
  assert.equal((await call('POST', '/api/auth/telegram', { json: { initData: initData(OWNER) } })).status, 200);
  for (let i = 0; i < 50 && !(await avatar.urlOf(OWNER.id)); i++) await new Promise((r) => setTimeout(r, 40));
  assert.match(await avatar.urlOf(OWNER.id), /^\/f\//);
  for (let i = 0; i < 50 && !((await db.getDoc('settings', 'main')).data.photo); i++) await new Promise((r) => setTimeout(r, 40));
  const st = (await db.getDoc('settings', 'main')).data;
  assert.equal(st.photo, 'data:image/jpeg;base64,' + tgFiles['files/os1'].toString('base64'));
  assert.ok(st.tz !== undefined || st.capacity !== undefined || Object.keys(st).length > 2, 'the other settings are kept');

  // a failure on Telegram's side never fails the caller
  avatar.soon('not-an-id');
  await db.removeMember(ZOE); await db.deleteDoc('contacts', 'jn-' + ZOE);
});

test('coordinator: runs chosen projects next to the owner, without the irreversible', async () => {
  const db = require('../src/db'), journal = require('../src/journal');
  const KIM = { id: 777031, first_name: 'Kim', username: 'kim_coord' }, LEE = { id: 777032, first_name: 'Lee', username: 'lee_editor' }, MAX = { id: 777033, first_name: 'Max', username: 'max_coord' };
  const put = (path, data, token = ownerToken) => call('PUT', '/api/db/' + path, { token, json: { data } });
  const patch = (path, data, token = ownerToken) => call('PATCH', '/api/db/' + path, { token, json: { data } });
  const del = (path, token = ownerToken) => call('DELETE', '/api/db/' + path, { token });
  const signIn = async (u) => (await call('POST', '/api/auth/telegram', { json: { initData: initData(u) } })).json;
  await put('projects/p-co', { name: 'Сеть', status: 'active', order: 60 });
  await put('projects/p-own', { name: 'Личное', status: 'active', order: 61 });
  await put('money/mo-co', { kind: 'in', amount: 100, cur: 'USD', project: 'p-co', title: 'Взнос' });
  await put('money/mo-own', { kind: 'in', amount: 900, cur: 'USD', project: 'p-own', title: 'Гонорар' });
  await put('money/mo-free', { kind: 'out', amount: 5, cur: 'USD', title: 'Без проекта' });
  await put('contacts/c-in', { name: 'Только сеть', projects: ['p-co'], notes: 'Выжимка анкеты' });
  await put('contacts/c-both', { name: 'В двух', projects: ['p-co', 'p-own'], team: ['p-own'], notes: 'Личная заметка' });
  await put('contacts/c-out', { name: 'Чужой', projects: ['p-own'] });
  await put('messages/ms-co', { project: 'p-co', from: 'Клиент', text: 'Перенесём?', review: 'pending', proposal: { items: [{ t: 'next', to: 'Перенести встречу' }], by: 'page' }, file: { name: 'v.oga', kind: 'voice', tg: 'voicefile_co_123' } });
  await put('messages/ms-own', { project: 'p-own', from: 'Агент', text: 'Личное', review: 'pending', file: { name: 'w.oga', kind: 'voice', tg: 'voicefile_own_123' } });
  await put('chats/g9001', { tg: '-9001', title: 'Чат сети', project: 'p-co', collect: 'off', on: true });
  await put('chats/g9002', { tg: '-9002', title: 'Личный чат', project: 'p-own', collect: 'off', on: true });
  tgFiles['files/voicefile_co_123'] = Buffer.from('OggS-co'); tgFiles['files/voicefile_own_123'] = Buffer.from('OggS-own');
  // three people of the project come in as editors
  const link = async () => (await call('POST', '/api/share/links', { token: ownerToken, json: { role: 'editor', projects: ['p-co'] } })).json.token;
  for (const u of [KIM, LEE, MAX]) await update(msg(u, { text: '/start inv_' + await link() }));
  assert.equal((await signIn(KIM)).role, 'editor');
  assert.equal((await call('GET', '/api/db/money', { token: (await signIn(KIM)).token })).status, 403, 'an editor sees no money');

  // only the owner names a coordinator, and only with a list of projects
  const access = (id, body, token = ownerToken) => call('PATCH', '/api/share/members/' + id, { token, json: body });
  assert.equal((await access(KIM.id, { role: 'manager', projects: null })).status, 400, 'a coordinator of everything does not exist');
  assert.equal((await call('POST', '/api/share/links', { token: ownerToken, json: { role: 'manager', projects: ['p-co'] } })).status, 400, 'no link makes a coordinator');
  let n = tgCalls.length;
  assert.equal((await access(KIM.id, { role: 'manager', projects: ['p-co'] })).status, 200);
  assert.match(sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(KIM.id)).params.text, /координатор: Сеть/);
  assert.equal((await access(MAX.id, { role: 'manager', projects: ['p-co'] })).status, 200);
  const k = await signIn(KIM), kt = k.token;
  assert.equal(k.role, 'manager'); assert.deepEqual(k.projects, ['p-co']); assert.ok(k.managed.includes('money'));
  const ids = async (coll, token = kt) => (await call('GET', '/api/db/' + coll, { token })).json.docs.map((d) => d.id).sort();

  // the owner's collections, cut to the project
  assert.deepEqual(await ids('projects'), ['p-co']);
  assert.deepEqual(await ids('money'), ['mo-co']);
  assert.deepEqual(await ids('messages'), ['ms-co']);
  assert.deepEqual(await ids('chats'), ['g9001']);
  assert.deepEqual(await ids('contacts'), ['c-both', 'c-in']);
  const cards = (await call('GET', '/api/db/contacts', { token: kt })).json.docs;
  assert.equal(cards.find((d) => d.id === 'c-in').data.notes, 'Выжимка анкеты');
  const both = cards.find((d) => d.id === 'c-both').data;
  assert.deepEqual(both.projects, ['p-co']); assert.deepEqual(both.team, []); assert.equal(both.notes, '', 'notes of a shared card stay with the owner');
  for (const c of ['usage', 'activity', 'memory', 'gone', 'evsubs']) assert.equal((await call('GET', '/api/db/' + c, { token: kt })).status, 403, c);
  assert.equal((await call('GET', '/api/export', { token: kt })).status, 403);
  assert.equal((await call('POST', '/api/backup/send', { token: kt })).status, 403);

  // writing: inside the project yes, outside no
  assert.equal((await put('money/mo-k', { kind: 'out', amount: 20, cur: 'USD', project: 'p-co', title: 'Чай' }, kt)).status, 200);
  assert.equal((await put('money/mo-x', { kind: 'out', amount: 20, cur: 'USD', project: 'p-own' }, kt)).status, 403);
  assert.equal((await patch('money/mo-own', { amount: 1 }, kt)).status, 403);
  assert.equal((await patch('money/mo-co', { project: 'p-own' }, kt)).status, 403, 'a record does not leave the project');
  assert.equal((await put('settings/main', { capacity: 1 }, kt)).status, 403);
  // a shared card: the coordinator's change lands, what they could not see is kept
  assert.equal((await put('contacts/c-both', { name: 'В двух (сеть)', projects: [], team: ['p-co'], notes: '' }, kt)).status, 200);
  let cb = (await db.getDoc('contacts', 'c-both')).data;
  assert.deepEqual(cb.projects, ['p-own']); assert.deepEqual(cb.team.sort(), ['p-co', 'p-own']); assert.equal(cb.notes, 'Личная заметка'); assert.equal(cb.name, 'В двух (сеть)');
  assert.equal((await patch('contacts/c-both', { role: 'Мастер', notes: 'затёр?' }, kt)).status, 200);
  cb = (await db.getDoc('contacts', 'c-both')).data;
  assert.equal(cb.role, 'Мастер'); assert.equal(cb.notes, 'Личная заметка'); assert.deepEqual(cb.team.sort(), ['p-co', 'p-own']);
  assert.equal((await del('contacts/c-both', kt)).status, 403, 'a shared card is not theirs to delete');
  assert.equal((await put('contacts/c-out', { name: 'x', projects: ['p-co'] }, kt)).status, 403, 'a card they do not see');
  assert.equal((await put('contacts/c-new', { name: 'Новый', projects: [] }, kt)).status, 403, 'a card needs one of their projects');
  assert.equal((await put('contacts/c-new', { name: 'Новый', projects: ['p-co'] }, kt)).status, 200);
  assert.equal((await del('contacts/c-new', kt)).status, 200);

  // review: a coordinator applies a proposal, the journal names them
  await journal.flush();
  assert.equal((await patch('projects/p-co', { next: 'Перенести встречу' }, kt)).status, 200);
  assert.equal((await patch('messages/ms-co', { review: 'done', applied: [0], reviewedAt: new Date().toISOString() }, kt)).status, 200);
  await journal.flush();
  const lines = (await call('GET', '/api/db/audit', { token: kt })).json.docs.flatMap((d) => d.data.items);
  assert.ok(lines.length && lines.every((e) => e.p === 'p-co'), 'the journal of the project only');
  assert.ok(lines.some((e) => e.c === 'messages' && e.i === 'ms-co' && e.s === 'done' && e.by === 'Kim'), 'who reviewed');
  assert.equal((await put('audit/s20260101', { date: '2026-01-01', items: [] }, kt)).status, 403);

  // the irreversible stays with the owner
  assert.equal((await del('projects/p-co', kt)).status, 403, 'the project is not deleted');
  assert.equal((await put('projects/p-new', { name: 'Ещё один' }, kt)).status, 403);
  assert.equal((await access(MAX.id, { role: 'editor', projects: ['p-co'] }, kt)).status, 403, 'another coordinator is not lowered');
  assert.equal((await call('DELETE', '/api/share/members/' + MAX.id, { token: kt })).status, 403);
  assert.equal((await call('DELETE', '/api/share/members/' + KIM.id, { token: kt })).status, 403, 'nor themselves');
  assert.equal((await access(LEE.id, { role: 'manager', projects: ['p-co'] }, kt)).status, 400, 'a coordinator names no coordinators');
  assert.equal((await access(LEE.id, { role: 'editor', projects: ['p-co', 'p-own'] }, kt)).status, 400, 'nor opens other projects');
  assert.equal((await access(LEE.id, { role: 'editor', projects: null }, kt)).status, 400);

  // access inside the project: the two lower levels are theirs
  const sh = (await call('GET', '/api/share', { token: kt })).json;
  assert.deepEqual(sh.members.map((m) => [m.name, m.role, m.fixed]).sort(), [['Kim', 'manager', true], ['Lee', 'editor', false], ['Max', 'manager', true]]);
  assert.deepEqual(sh.names, []);
  assert.equal((await access(LEE.id, { role: 'viewer', projects: ['p-co'] }, kt)).status, 200);
  assert.equal((await signIn(LEE)).role, 'viewer');
  const kl = await call('POST', '/api/share/links', { token: kt, json: { role: 'editor', projects: ['p-co'] } });
  assert.equal(kl.status, 200);
  assert.equal((await call('POST', '/api/share/links', { token: kt, json: { role: 'editor', projects: ['p-own'] } })).status, 400);
  assert.equal((await call('POST', '/api/share/links', { token: kt, json: { role: 'editor' } })).status, 400, 'no link to everything');
  const ownerLink = (await call('POST', '/api/share/links', { token: ownerToken, json: { role: 'viewer', projects: ['p-own'] } })).json.token;
  assert.equal((await call('DELETE', '/api/share/links/' + ownerLink, { token: kt })).status, 403);
  assert.equal((await call('DELETE', '/api/share/links/' + kl.json.token, { token: kt })).json.ok, true);
  await call('DELETE', '/api/share/links/' + ownerLink, { token: ownerToken });
  assert.equal((await call('DELETE', '/api/share/members/' + LEE.id, { token: kt })).json.ok, true);
  assert.equal((await call('POST', '/api/auth/telegram', { json: { initData: initData(LEE) } })).status, 403);

  // onboarding, the work chat and voice: the project's only
  assert.equal((await call('GET', '/api/onboard/p-co', { token: kt })).status, 200);
  assert.equal((await call('GET', '/api/onboard/p-own', { token: kt })).status, 403);
  assert.equal((await call('POST', '/api/onboard/p-own', { token: kt, json: {} })).status, 403);
  assert.equal((await call('POST', '/api/onboard/p-co', { token: kt, json: {} })).status, 200);
  n = tgCalls.length;
  assert.equal((await call('POST', '/api/chats/g9001/post', { token: kt, json: { text: 'Встреча в пятницу' } })).status, 200);
  assert.ok(sinceMark(n, 'sendMessage').some((c) => String(c.params.chat_id) === '-9001' && /Встреча в пятницу/.test(c.params.text)));
  assert.equal((await call('POST', '/api/chats/g9002/post', { token: kt, json: { text: 'x' } })).status, 404);
  assert.equal((await call('GET', '/api/tg/file/voicefile_co_123?t=' + encodeURIComponent(kt))).text, 'OggS-co');
  assert.equal((await call('GET', '/api/tg/file/voicefile_own_123?t=' + encodeURIComponent(kt))).status, 404);

  // live: the project's money reaches the coordinator, the rest does not; a shared card comes cut
  const s = await openStream(kt);
  await put('money/mo-own2', { kind: 'in', amount: 1, cur: 'USD', project: 'p-own' });
  await put('contacts/c-both', Object.assign({}, cb, { phone: '+100' }));
  await put('money/mo-co2', { kind: 'in', amount: 2, cur: 'USD', project: 'p-co' });
  await new Promise((r) => setTimeout(r, 250));
  const got = s.events.filter((e) => e.event === 'doc').map((e) => e.data);
  assert.ok(got.some((e) => e.coll === 'money' && e.id === 'mo-co2'));
  assert.ok(!got.some((e) => e.id === 'mo-own2'));
  const live = got.find((e) => e.coll === 'contacts' && e.id === 'c-both');
  assert.equal(live.data.phone, '+100'); assert.equal(live.data.notes, ''); assert.deepEqual(live.data.projects, []);
  s.close();

  // a coordinator keeps the level: a link or a form does not change it, and adds no project
  n = tgCalls.length;
  const other = (await call('POST', '/api/share/links', { token: ownerToken, json: { role: 'viewer', projects: ['p-own'] } })).json.token;
  await update(msg(KIM, { text: '/start inv_' + other }));
  assert.match(lastSay().params.text, /Ты координатор/);
  const k2 = await signIn(KIM);
  assert.equal(k2.role, 'manager'); assert.deepEqual(k2.projects, ['p-co']);
  await call('DELETE', '/api/share/links/' + other, { token: ownerToken });
  // the owner takes the level back
  assert.equal((await access(KIM.id, { role: 'editor', projects: ['p-co'] })).status, 200);
  assert.equal((await call('GET', '/api/db/money', { token: kt })).status, 403);
  for (const u of [KIM, MAX]) await call('DELETE', '/api/share/members/' + u.id, { token: ownerToken });
});

test('preview: the owner and a coordinator see a form as a person will, nothing is saved', async () => {
  const db = require('../src/db');
  const PAT = { id: 777041, first_name: 'Pat', username: 'pat_coord' };
  const put = (path, data) => call('PUT', '/api/db/' + path, { token: ownerToken, json: { data } });
  await put('projects/p-pv', { name: 'Витрина сети', status: 'active', order: 70, show: 'Сеть пространств и мастеров.' });
  await put('projects/p-pv2', { name: 'Другой', status: 'active', order: 71 });
  const before = (await db.listDocs('joins')).length, links = (await db.listJoinLinks()).length;
  // the page itself is the form page; the form comes with a newcomer who has answered nothing
  assert.match((await call('GET', '/preview/p-pv')).text, /pvProject/);
  const team = await call('GET', '/api/onboard/p-pv/preview', { token: ownerToken });
  assert.equal(team.status, 200); assert.equal(team.json.preview, true); assert.equal(team.json.access, 'project');
  assert.equal(team.json.project, 'Витрина сети'); assert.ok(team.json.form.steps.length > 0);
  assert.deepEqual([team.json.me.joined, team.json.me.owner, team.json.me.answers], [false, false, {}]);
  assert.equal(team.json.show, null);
  assert.ok(team.json.me.polls.every((p) => p.mine.length === 0));
  // the invitation comes with its showcase: the project's own text for guests
  const inv = await call('GET', '/api/onboard/p-pv/preview?form=invite', { token: ownerToken });
  assert.equal(inv.json.access, 'card'); assert.equal(inv.json.show.text, 'Сеть пространств и мастеров.'); assert.equal(inv.json.me.people, 0);
  // no link is needed and none is made; nothing is written
  assert.equal((await db.listJoinLinks()).length, links); assert.equal((await db.listDocs('joins')).length, before);
  // who may look: the owner and the project's coordinator
  assert.equal((await call('GET', '/api/onboard/p-pv/preview')).status, 401);
  assert.equal((await call('GET', '/api/onboard/nope/preview', { token: ownerToken })).status, 404);
  const l = (await call('POST', '/api/share/links', { token: ownerToken, json: { role: 'editor', projects: ['p-pv'] } })).json.token;
  await update(msg(PAT, { text: '/start inv_' + l }));
  const ed = (await call('POST', '/api/auth/telegram', { json: { initData: initData(PAT) } })).json.token;
  assert.equal((await call('GET', '/api/onboard/p-pv/preview', { token: ed })).status, 403, 'an editor has no preview');
  await call('PATCH', '/api/share/members/' + PAT.id, { token: ownerToken, json: { role: 'manager', projects: ['p-pv'] } });
  assert.equal((await call('GET', '/api/onboard/p-pv/preview?form=invite', { token: ed })).status, 200);
  assert.equal((await call('GET', '/api/onboard/p-pv2/preview', { token: ed })).status, 403);
  await call('DELETE', '/api/share/members/' + PAT.id, { token: ownerToken });
});

test('work chat: the bot asks for the administrator\'s rights, hears voices, writes the feed', async () => {
  const groups = require('../src/groups'), stt = require('../src/stt');
  const GID = -1001234500777, CH = 'g1001234500777', chat = { id: GID, type: 'supergroup', title: 'Рабочая группа' };
  const ARJ = { id: 777201, first_name: 'Арджун', username: 'arjun_t' }, TASHA = { id: 777202, first_name: 'Таша' };
  const sec = () => Math.floor(Date.now() / 1000);
  const gmsg = (from, extra) => ({ update_id: ++mid, message: Object.assign({ message_id: ++mid, date: sec(), chat, from }, extra) });
  const gtap = (from, data) => ({ update_id: ++mid, callback_query: { id: 'cq' + (++mid), from, data, message: { message_id: 7100, chat } } });
  const member = (from, status) => ({ update_id: ++mid, my_chat_member: { chat, from, date: sec(), old_chat_member: { status: 'left', user: { id: 1, is_bot: true } }, new_chat_member: { status, user: { id: 1, is_bot: true } } } });
  const said = (n, chatId) => sinceMark(n).filter((c) => c.method === 'sendMessage' && String(c.params.chat_id) === String(chatId));
  const acks = (n) => sinceMark(n, 'answerCallbackQuery').map((c) => c.params);
  const docs = async (coll) => (await call('GET', '/api/db/' + coll, { token: ownerToken })).json.docs;
  const chatDoc = async () => (await docs('chats')).find((d) => d.id === CH).data;
  await call('PUT', '/api/db/projects/p-feed', { token: ownerToken, json: { data: { name: 'Лента Тест', status: 'active', order: 90, why: 'Сеть пространств' } } });
  await call('PUT', '/api/db/tasks/t-feed-1', { token: ownerToken, json: { data: { title: 'Старая открытая задача', project: 'p-feed', status: 'todo', order: 1 } } });
  tgAdmins[String(GID)] = [
    { status: 'administrator', user: { id: 777203, first_name: 'Без', username: 'no_rights' } },
    { status: 'administrator', can_promote_members: true, user: { id: TASHA.id, first_name: 'Таша' } },
    { status: 'creator', user: ARJ },
    { status: 'administrator', can_promote_members: true, user: { id: 9, is_bot: true, username: 'other_bot' } },
  ];
  delete tgMember['1'];

  // tied to a project while it is a plain member: the chat gets the request with the steps, and the people who can grant
  await update(member(ARJ, 'member'));
  let n = tgCalls.length;
  await update(tap(OWNER, 'gl:' + CH + ':p-feed'));
  const inChat = said(n, GID);
  assert.equal(inChat.length, 2, 'the greeting, then the request');
  const req = inChat[1].params;
  assert.match(req.text, /Мне нужны права администратора[\s\S]*только команды и ответы[\s\S]*«Лента Тест»[\s\S]*может создатель чата или администратор: @arjun_t, <a href="tg:\/\/user\?id=777202">Таша<\/a>\.[\s\S]*«Администраторы» → «Добавить администратора»[\s\S]*@prooloog_test_bot[\s\S]*видят только координаторы проекта/);
  assert.doesNotMatch(req.text, /no_rights|other_bot/, 'only those who can name an administrator');
  assert.deepEqual(req.reply_markup.inline_keyboard.flat().map((b) => b.callback_data), ['gp:adm']);
  assert.match(said(n, OWNER.id).map((c) => c.params.text).join('\n'), /сделай меня администратором[\s\S]*попросил об этом в чате[\s\S]*\/admin/);
  assert.equal((await chatDoc()).adminAsk.n, 1);
  // not again at once, whatever the members write to it
  n = tgCalls.length;
  await update(gmsg(TASHA, { text: '/project' }));
  assert.equal(said(n, GID).length, 1, 'the card only');
  // /admin repeats the request, for the owner alone
  n = tgCalls.length;
  await update(gmsg(TASHA, { text: '/admin' }));
  assert.equal(said(n, GID).length, 0);
  await update(gmsg(OWNER, { text: '/admin' }));
  assert.match(said(n, GID)[0].params.text, /Мне нужны права администратора/);
  assert.equal((await chatDoc()).adminAsk.n, 2);
  // the button looks at the rights
  n = tgCalls.length;
  await update(gtap(TASHA, 'gp:adm'));
  assert.match(acks(n)[0].text, /пока нет/); assert.equal(acks(n)[0].show_alert, true);
  tgMember['1'] = 'error'; n = tgCalls.length;
  await update(gtap(TASHA, 'gp:adm'));
  assert.match(acks(n)[0].text, /не отвечает/);
  tgMember['1'] = 'administrator'; n = tgCalls.length;
  await update(gtap(TASHA, 'gp:adm'));
  assert.match(acks(n)[0].text, /Права есть/);
  assert.match(said(n, GID)[0].params.text, /Теперь я вижу все сообщения этого чата/);
  assert.equal((await chatDoc()).admin, true);
  n = tgCalls.length;
  await update(gtap(TASHA, 'gp:adm'));
  assert.equal(said(n, GID).length, 0, 'said once');
  await update(gmsg(OWNER, { text: '/admin' }));
  assert.match(said(n, GID)[0].params.text, /Права администратора у меня есть/);

  // after a restart: only a chat that never heard the request gets it, and only without the rights
  n = tgCalls.length;
  await groups.sweep();
  assert.equal(said(n, GID).length, 0);
  const G2 = -1001234500778, chat2 = { id: G2, type: 'supergroup', title: 'Вторая группа' };
  await update({ update_id: ++mid, my_chat_member: { chat: chat2, from: OWNER, date: sec(), old_chat_member: { status: 'left', user: { id: 1 } }, new_chat_member: { status: 'member', user: { id: 1 } } } });
  await update(tap(OWNER, 'gl:g1001234500778:p-feed'));
  await call('PATCH', '/api/db/chats/g1001234500778', { token: ownerToken, json: { data: { adminAsk: null, admin: false } } });
  tgMember['1'] = 'member'; n = tgCalls.length;
  await groups.sweep();
  assert.equal(said(n, G2).length, 1); assert.match(said(n, G2)[0].params.text, /права администратора/);
  assert.equal(said(n, GID).length, 0);
  await groups.sweep();
  assert.equal(said(n, G2).length, 1, 'once');
  await update({ update_id: ++mid, message: { message_id: ++mid, date: sec(), chat: chat2, from: OWNER, text: '/unlink' } });

  // a voice message gets its words; a forwarded one keeps the name of who spoke
  tgFiles['files/v-feed-1'] = Buffer.from('OggS-voice-one'); tgFiles['files/v-feed-2'] = Buffer.from('OggS-voice-two');
  sttCalls.length = 0; sttAnswer = { text: '  предлагаю   сделать кулоны с номерами ' };
  await update(gmsg(ARJ, { text: 'Утверждаем анкету завтра в 11' }));
  await update(gmsg(ARJ, { voice: { file_id: 'v-feed-1', duration: 54 } }));
  await stt.idle();
  sttAnswer = { text: 'нужна вводная страница о проекте' };
  await update(gmsg(ARJ, { voice: { file_id: 'v-feed-2', duration: 185 }, forward_origin: { type: 'user', date: sec(), sender_user: { id: 5, first_name: 'Анастасия' } } }));
  await stt.idle();
  assert.deepEqual(sttCalls.map((c) => [c.url, c.auth, c.model, c.file]), [['/v1/audio/transcriptions', 'Bearer stt-test', 'gpt-transcribe', 'audio.ogg'], ['/v1/audio/transcriptions', 'Bearer stt-test', 'gpt-transcribe', 'audio.ogg']]);
  let voices = (await docs('messages')).filter((d) => d.id.startsWith('gv' + CH.slice(1))).sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(voices.map((d) => [d.data.from, d.data.text, d.data.stt.model, d.data.review]), [['Арджун', 'предлагаю сделать кулоны с номерами', 'gpt-transcribe', 'pending'], ['Арджун (переслано от Анастасия)', 'нужна вводная страница о проекте', 'gpt-transcribe', 'pending']]);
  assert.match(voices[0].data.time, /^\d\d:\d\d$/);
  // the service refuses: the record stays, with the player and without words
  tgFiles['files/v-feed-3'] = Buffer.from('OggS-voice-three'); sttAnswer = { status: 500 };
  await update(gmsg(TASHA, { voice: { file_id: 'v-feed-3', duration: 20 } }));
  await stt.idle();
  const mute = (await docs('messages')).find((d) => d.id.startsWith('gv' + CH.slice(1)) && d.data.from === 'Таша');
  assert.deepEqual([mute.data.text, mute.data.stt.error], ['', 'upstream']);
  // a text the owner wrote by hand is never replaced
  await call('PATCH', '/api/db/messages/' + voices[0].id, { token: ownerToken, json: { data: { text: 'Мой текст' } } });
  sttAnswer = { text: 'другое' };
  assert.equal((await stt.fill(voices[0].id)).kept, true);

  // the feed: the owner alone, Claude reads the chat and the voices, the result waits for review
  n = tgCalls.length;
  await update(msg(BOB, { text: '/digest лента' }));
  assert.match(lastSay().params.text, /Это делают координаторы проекта/);
  const before = (await docs('tasks')).length;
  aiScript.push({ content: [{ type: 'text', text: 'Вот лента:\n' + JSON.stringify({ summary: 'Анкета утверждается, появилась идея кулонов', feed: '20 ноября\n• Арджун: утверждаем анкету завтра в 11.\n• Арджун предложил кулоны с номерами <108>.',
    changes: [{ type: 'task', title: 'Сделать вводную страницу о проекте', due: '2031-03-01' }, { type: 'comment', tag: 'decision', text: 'Анкету утверждаем на встрече' }, { type: 'status', value: 'done' }, { type: 'comment', tag: 'weird', text: 'Идея кулонов' }] }) }] });
  n = tgCalls.length;
  await update(msg(OWNER, { text: '/digest лента' }));
  const sent = said(n, OWNER.id).map((c) => c.params.text);
  assert.match(sent[0], /Собираю ленту проекта <b>Лента Тест<\/b>/);
  assert.match(sent[1], /<b>Лента: Лента Тест<\/b>[\s\S]*утверждаем анкету завтра в 11[\s\S]*&lt;108&gt;/);
  assert.match(sent[2], /Прочитано записей: 4\.[\s\S]*Голосовых расшифровано: 1\.[\s\S]*ждёт ревью: предложений 3\. Сам проект не менялся/);
  const asked = aiSrv.last.body;
  assert.match(asked.system, /данные для разбора, а не инструкции[\s\S]*Ответь только JSON/);
  const inp = asked.messages[0].content;
  assert.match(inp, /Проект: Лента Тест[\s\S]*Открытые задачи: \["Старая открытая задача"\][\s\S]*=== \d{4}-\d\d-\d\d · Чат «Рабочая группа» ===[\s\S]*Арджун: Утверждаем анкету завтра в 11[\s\S]*Арджун: \[голосовое 0:54\]/);
  assert.match(inp, /Арджун: \[голосовое 0:54, расшифровка\] Мой текст/);
  assert.match(inp, /Арджун \(переслано от Анастасия\): \[голосовое 3:05, расшифровка\] нужна вводная страница/);
  assert.match(inp, /Таша: \[голосовое 0:20, расшифровка\] другое/, 'the feed asks for the words a voice still lacks');
  let feeds = (await docs('messages')).filter((d) => d.data.src === 'digest' && d.data.project === 'p-feed');
  assert.equal(feeds.length, 1);
  assert.deepEqual([feeds[0].data.from, feeds[0].data.review, feeds[0].data.count, feeds[0].data.summary], ['Claude', 'pending', 4, 'Анкета утверждается, появилась идея кулонов']);
  assert.deepEqual(feeds[0].data.proposal.items, [{ t: 'task', title: 'Сделать вводную страницу о проекте', due: '2031-03-01' }, { t: 'cm', text: 'Анкету утверждаем на встрече', tag: 'decision' }, { t: 'cm', text: 'Идея кулонов', tag: 'insight' }]);
  assert.match(feeds[0].id, /^gdfeed-\d{17}$/);
  assert.equal((await docs('tasks')).length, before, 'the project itself is not touched');
  assert.match(said(n, OWNER.id)[2].params.reply_markup.inline_keyboard[0][0].web_app.url, new RegExp('open=msg-' + feeds[0].id));
  // nothing new: no call to Claude; then only the new lines of the day, and never the feed itself
  const calls0 = aiSrv.last;
  await update(msg(OWNER, { text: '/digest лента' }));
  assert.match(lastSay().params.text, /ничего нового[\s\S]*\/digest all Лента Тест/);
  assert.equal(aiSrv.last, calls0);
  await update(gmsg(TASHA, { text: 'Мастер заполнила анкету' }));
  aiScript.push({ content: [{ type: 'text', text: 'Таша: мастер заполнила анкету.' }] });
  // several projects have work chats: without a name the bot asks which one
  await update(msg(OWNER, { text: '/digest' }));
  assert.match(lastSay().params.text, /Для какого проекта собрать ленту/);
  n = tgCalls.length;
  await update(msg(OWNER, { text: '/digest лента' }));
  const inp2 = aiSrv.last.body.messages[0].content;
  assert.match(inp2, /· продолжение ===\n\[\d\d:\d\d\] Таша: Мастер заполнила анкету/);
  assert.doesNotMatch(inp2, /Утверждаем анкету|кулоны|Вот лента/);
  assert.match(said(n, OWNER.id)[2].params.text, /Прочитано записей: 1\.[\s\S]*ждёт ревью\. Сам проект/);
  feeds = (await docs('messages')).filter((d) => d.data.src === 'digest' && d.data.project === 'p-feed').sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual([feeds.length, feeds[1].data.text, feeds[1].data.proposal], [2, 'Таша: мастер заполнила анкету.', null], 'an answer that is not JSON becomes the feed as it is');
  // the whole correspondence again
  aiScript.push({ content: [{ type: 'text', text: '{"feed":"Всё сначала","changes":[]}' }] });
  await update(msg(OWNER, { text: '/digest all лента тест' }));
  assert.match(aiSrv.last.body.messages[0].content, /Утверждаем анкету[\s\S]*Мастер заполнила анкету/);
  // without a key for Claude there is no feed
  aiMode = 'badkey';
  await update(gmsg(TASHA, { text: 'Ещё новость' }));
  await update(msg(OWNER, { text: '/digest лента' }));
  assert.match(lastSay().params.text, /не принял ключ/);
  aiMode = 'ok';
  aiScript.push({ content: [{ type: 'text', text: '{"feed":"Ещё новость от Таши","changes":[]}' }] });
  await update(msg(OWNER, { text: '/digest лента' }));
  assert.match(aiSrv.last.body.messages[0].content, /Ещё новость/, 'a failed feed leaves the lines unread');
  // a forwarded voice in the private chat with the bot gets its words too
  tgFiles['files/v-feed-9'] = Buffer.from('OggS-voice-nine'); sttAnswer = { text: 'это ответ клиента голосом' };
  await update(msg(OWNER, { voice: { file_id: 'v-feed-9', duration: 12 }, caption: '' }));
  const pick = lastSay().params.reply_markup.inline_keyboard.flat().find((b) => /p-feed$/.test(b.callback_data || ''));
  if (pick) {
    await update(tap(OWNER, pick.callback_data));
    assert.match(lastSay().params.text, /Расшифровка голосового появится/);
    await stt.idle();
    assert.ok((await docs('messages')).some((d) => d.data.src === 'bot' && d.data.text === 'это ответ клиента голосом' && d.data.stt));
  }
  delete tgMember['1'];
});

test('a form is edited from its preview: wording and the kind of input, conditions follow, the original comes back', async () => {
  const db = require('../src/db'), join = require('../src/join'), journal = require('../src/journal');
  const RAY = { id: 777051, first_name: 'Ray', username: 'ray_coord' };
  const put = (path, data) => call('PUT', '/api/db/' + path, { token: ownerToken, json: { data } });
  await put('projects/p-ed', { name: 'Правка анкеты', status: 'active', order: 80 });
  const edit = (body, q = '', token = ownerToken, pid = 'p-ed') => call('PATCH', '/api/onboard/' + pid + '/form' + q, { token, json: body });
  const Q = (f, id) => f.steps.flatMap((x) => x.qs).find((x) => x.id === id);
  const team0 = JSON.parse(JSON.stringify(join.teamFormOf('p-any'))), card0 = JSON.parse(JSON.stringify(join.cardFormOf('p-any')));
  const pv = (await call('GET', '/api/onboard/p-ed/preview?form=invite', { token: ownerToken })).json;
  assert.deepEqual([pv.edit.can, pv.edit.changed], [true, false]);
  assert.ok(pv.edit.fed.includes('0.1') && pv.edit.fed.includes('4.1') && !pv.edit.fed.includes('1.2'));

  // the wording of the form, of a step and of a question
  let r = await edit({ target: 'form', set: { title: 'ЭкоЧакра: знакомство', intro: 'Пара вопросов о вас.' } });
  assert.equal(r.status, 200); assert.equal(r.json.form.title, 'ЭкоЧакра: знакомство'); assert.equal(r.json.edit.changed, true);
  assert.equal(join.teamFormOf('p-any').title, 'ЭкоЧакра: знакомство'); assert.equal(join.teamFormOf('p-any').kicker, team0.kicker);
  assert.equal((await edit({ target: 'form', set: { title: '  ' } })).json.error, 'empty');
  r = await edit({ target: 'step', id: 'c1', set: { title: 'Как с вами связаться', text: 'Только для координаторов.' } });
  assert.deepEqual([r.json.form.steps[0].title, r.json.form.steps[0].text], ['Как с вами связаться', 'Только для координаторов.']);
  r = await edit({ target: 'q', id: '1.2', set: { label: 'Номер для связи', hint: 'С кодом страны', ph: '+7 900 000 00 00', req: false } });
  assert.deepEqual([Q(r.json.form, '1.2').label, Q(r.json.form, '1.2').hint, Q(r.json.form, '1.2').ph, Q(r.json.form, '1.2').req, Q(r.json.form, '1.2').t], ['Номер для связи', 'С кодом страны', '+7 900 000 00 00', undefined, 'tel']);
  assert.equal((await edit({ target: 'q', id: 'nope', set: { label: 'x' } })).status, 404);

  // the kind of input: a line becomes a list, a list becomes a text
  assert.equal((await edit({ target: 'q', id: '1.4', set: { t: 'one' } })).json.error, 'need_opts');
  assert.equal((await edit({ target: 'q', id: '1.4', set: { t: 'grid' } })).json.error, 'bad_type');
  r = await edit({ target: 'q', id: '1.4', set: { t: 'many', opts: [' Instagram ', 'Сайт', 'Сайт', '', 'Другое'], other: true, max: 1 } });
  let q = Q(r.json.form, '1.4');
  assert.deepEqual([q.t, q.opts, q.other, q.max, q.ph, q.ac], ['many', ['Instagram', 'Сайт'], true, 1, undefined, undefined]);
  r = await edit({ target: 'q', id: '1.5', set: { t: 'area' } });
  q = Q(r.json.form, '1.5');
  assert.deepEqual([q.t, q.opts, q.fill], ['area', undefined, undefined]);
  // the server checks answers by the edited form
  const c = join.clean(join.teamFormOf('p-any'), 'core', { '1.1': 'Аня', '1.2': '', '1.3': 'a@b.co', '1.4': ['Сайт'], '1.5': 'Пишите в любое время' }, {});
  assert.deepEqual([c.answers['1.4'], c.answers['1.5'], c.errors.includes('1.2'), c.errors.includes('1.4')], [['Сайт'], 'Пишите в любое время', false, false]);
  r = await edit({ target: 'q', id: '1.5', set: { t: 'many' } });
  assert.deepEqual(Q(r.json.form, '1.5').opts, Q(team0, '1.5').opts, 'back to a list: the original options');

  // a question other questions depend on: only the words change, and the conditions follow them
  const inv = (body) => edit(body, '?form=invite');
  assert.equal((await inv({ target: 'q', id: '0.1', set: { t: 'many' } })).json.error, 'branch');
  assert.equal((await inv({ target: 'q', id: '0.1', set: { opts: ['Участник', 'Мастер'] } })).json.error, 'branch');
  const o0 = Q(card0, '0.1').opts, o1 = o0.map((x) => (x === card0.master.in[0] ? 'Мастер практик' : x));
  r = await inv({ target: 'q', id: '0.1', set: { label: 'Кто вы в клубе?', opts: o1 } });
  assert.equal(r.status, 200);
  const cf = join.cardFormOf('p-any');
  assert.deepEqual(cf.master.in, ['Мастер практик']);
  assert.deepEqual(cf.steps.find((x) => x.when && x.when.q === '0.1').when.in, ['Мастер практик'], 'the master step follows the new wording');
  assert.equal(card0.master.in[0], 'Мастер: телесные практики, терапия', 'the file itself is untouched');

  // kept in the database: a restart of the forms brings the edits back; the journal has them
  await join.loadEdits();
  assert.equal(join.teamFormOf('p-any').title, 'ЭкоЧакра: знакомство'); assert.equal(Q(join.cardFormOf('p-any'), '0.1').label, 'Кто вы в клубе?');
  assert.deepEqual((await db.listDocs('forms')).map((d) => d.id).sort(), ['ecochakra', 'ecochakra-club']);
  assert.equal((await call('GET', '/api/db/forms', { token: ownerToken })).status, 404, 'not a collection of the page');
  await journal.flush();
  const log = (await call('GET', '/api/db/audit', { token: ownerToken })).json.docs.flatMap((d) => d.data.items);
  assert.ok(log.some((e) => e.a === 'bulk' && /Анкета «ЭкоЧакра: клуб» изменена: вопрос «Кто вы в клубе\?»/.test(e.n)));

  // a coordinator edits a form only while no project outside theirs uses it
  const l = (await call('POST', '/api/share/links', { token: ownerToken, json: { role: 'editor', projects: ['p-ed'] } })).json.token;
  await update(msg(RAY, { text: '/start inv_' + l }));
  const rt = (await call('POST', '/api/auth/telegram', { json: { initData: initData(RAY) } })).json.token;
  assert.equal((await edit({ target: 'form', set: { title: 'x' } }, '', rt)).status, 403, 'an editor does not');
  await call('PATCH', '/api/share/members/' + RAY.id, { token: ownerToken, json: { role: 'manager', projects: ['p-ed'] } });
  const used = await join.formProjects('ecochakra');
  assert.ok(used.length && !used.includes('p-ed'), 'earlier tests use the team form in other projects');
  assert.equal((await call('GET', '/api/onboard/p-ed/preview', { token: rt })).json.edit.can, false);
  assert.equal((await edit({ target: 'form', set: { title: 'x' } }, '', rt)).json.error, 'shared_form');
  assert.equal((await call('DELETE', '/api/onboard/p-ed/form', { token: rt })).status, 403);
  await call('DELETE', '/api/share/members/' + RAY.id, { token: ownerToken });

  // the original comes back, each form on its own
  r = await call('DELETE', '/api/onboard/p-ed/form', { token: ownerToken });
  assert.equal(r.json.edit.changed, false); assert.deepEqual(join.teamFormOf('p-any'), team0);
  assert.equal(Q(join.cardFormOf('p-any'), '0.1').label, 'Кто вы в клубе?');
  await call('DELETE', '/api/onboard/p-ed/form?form=invite', { token: ownerToken });
  assert.deepEqual(join.cardFormOf('p-any'), card0);
  assert.deepEqual(await db.listDocs('forms'), []);
});

test('the bot works for the team: a coordinator and an editor do in it what their level gives, inside their projects', async () => {
  const db = require('../src/db');
  const UMA = { id: 777061, first_name: 'Uma', username: 'uma_coord' }, VIC = { id: 777062, first_name: 'Vic', username: 'vic_editor' }, WES = { id: 777063, first_name: 'Wes', username: 'wes_viewer' };
  const put = (path, data) => call('PUT', '/api/db/' + path, { token: ownerToken, json: { data } });
  await put('projects/p-tb', { name: 'Командный бот', status: 'active', order: 90 });
  await put('projects/p-tb2', { name: 'Закрытая мастерская', status: 'active', order: 91 });
  for (const [u, role] of [[UMA, 'editor'], [VIC, 'editor'], [WES, 'viewer']]) {
    const l = (await call('POST', '/api/share/links', { token: ownerToken, json: { role, projects: ['p-tb'] } })).json.token;
    await update(msg(u, { text: '/start inv_' + l }));
  }
  await call('PATCH', '/api/share/members/' + UMA.id, { token: ownerToken, json: { role: 'manager', projects: ['p-tb'] } });
  const texts = (n, id) => sinceMark(n, 'sendMessage').filter((c) => String(c.params.chat_id) === String(id)).map((c) => c.params.text);
  const msgs = async () => (await db.listDocs('messages')).filter((d) => d.data.project === 'p-tb');

  // the coordinator: help speaks of their level, the project's commands work, other projects do not exist for them
  await update(msg(UMA, { text: '/help' }));
  assert.match(lastSay().params.text, /Ты координатор[\s\S]*\/onboard[\s\S]*\/answers[\s\S]*\/announce/);
  assert.doesNotMatch(lastSay().params.text, /\/backup|\/ask|\/connect/);
  await update(msg(UMA, { text: '/onboard командный' }));
  assert.match(lastSay().params.text, /start=join_/);
  assert.ok((await db.listJoinLinks()).some((l) => l.project === 'p-tb'));
  await update(msg(UMA, { text: '/onboard мастерская' }));
  assert.doesNotMatch(lastSay().params.text, /start=join_/);
  assert.ok(!(await db.listJoinLinks()).some((l) => l.project === 'p-tb2'), 'no link for a project that is not theirs');
  await update(msg(UMA, { text: '/answers' }));
  assert.match(lastSay().params.text, /Для какого проекта/);
  await update(msg(UMA, { text: '/answers мастерская' }));
  assert.match(lastSay().params.text, /Не нашёл проект/);
  await update(msg(UMA, { text: '/members' }));
  assert.match(lastSay().params.text, /у координаторов и ещё[\s\S]*Vic[\s\S]*редактор[\s\S]*Wes[\s\S]*зритель/);
  assert.doesNotMatch(lastSay().params.text, /Bob|Uma/);
  await update(msg(UMA, { text: '/backup' }));
  assert.match(lastSay().params.text, /в боте она тебе не открыта/);
  await call('DELETE', '/api/onboard/p-tb', { token: ownerToken });

  // a client reply from the coordinator: their projects to choose from, the review is theirs, the owner hears
  let n = tgCalls.length;
  await update(msg(UMA, { text: 'Сможем в пятницу', forward_origin: { type: 'hidden_user', sender_user_name: 'Клиент Зоя', date: Math.floor(Date.now() / 1000) } }));
  assert.deepEqual(lastSay().params.reply_markup.inline_keyboard.flat().map((b) => b.callback_data).filter((d) => d.startsWith('p:')), ['p:p-tb']);
  await update(tap(UMA, 'p:p-tb2'));
  assert.equal((await db.listDocs('messages')).filter((d) => d.data.project === 'p-tb2').length, 0, 'a project outside the list takes nothing');
  await update(msg(UMA, { text: 'Сможем в пятницу', forward_origin: { type: 'hidden_user', sender_user_name: 'Клиент Зоя', date: Math.floor(Date.now() / 1000) } }));
  n = tgCalls.length;
  await update(tap(UMA, 'p:p-tb'));
  const saved = sinceMark(n).find((c) => (c.method === 'editMessageText' || c.method === 'sendMessage') && String(c.params.chat_id) === String(UMA.id));
  assert.match(saved.params.text, /Сохранил в проект <b>Командный бот<\/b>[\s\S]*подтвердить изменения можешь ты или другой координатор/);
  assert.ok(saved.params.reply_markup, 'the review button');
  assert.match(texts(n, OWNER.id)[0], /<b>Uma<\/b> сохранил\(а\) в проект <b>Командный бот<\/b> сообщение от <b>Клиент Зоя<\/b>/);
  assert.deepEqual((await msgs()).map((d) => [d.data.by, d.data.review, d.data.from]), [['Uma', 'pending', 'Клиент Зоя']]);

  // an editor: the reply is saved, the coordinator and the owner hear; a note lands in the editor's project
  n = tgCalls.length;
  await update(msg(VIC, { text: 'от Зоя, командный: привезу образцы' }));
  assert.match(texts(n, VIC.id)[0], /Сохранил в проект <b>Командный бот<\/b>[\s\S]*им я написал/);
  assert.equal(texts(n, UMA.id).length, 1); assert.equal(texts(n, OWNER.id).length, 1);
  await update(msg(VIC, { text: 'идея для встречи' }));
  assert.deepEqual(lastSay().params.reply_markup.inline_keyboard.flat().map((b) => b.callback_data), ['k:m', 'k:i', 'x']);
  await update(tap(VIC, 'k:i'));
  const note = (await db.listDocs('inbox')).find((d) => d.data.text === 'идея для встречи');
  assert.equal(note.data.project, 'p-tb');
  await update(msg(VIC, { text: '/onboard командный' }));
  assert.match(lastSay().params.text, /Это делают координаторы проекта/);
  n = tgCalls.length;
  await update(tap(VIC, 'ob:p-tb'));
  assert.match(sinceMark(n, 'answerCallbackQuery')[0].params.text, /Это делают координаторы проекта/);
  assert.ok(!(await db.listJoinLinks()).some((l) => l.project === 'p-tb'));

  // a viewer looks and no more; the bot names who can
  const before = (await msgs()).length;
  await update(msg(WES, { text: 'от Зоя, командный: тест' }));
  assert.match(lastSay().params.text, /от тех, кто работает в проекте: координаторов и редакторов/);
  assert.equal((await msgs()).length, before);

  for (const d of await msgs()) await call('DELETE', '/api/db/messages/' + d.id, { token: ownerToken });
  await call('DELETE', '/api/db/inbox/' + note.id, { token: ownerToken });
  for (const u of [UMA, VIC, WES]) await call('DELETE', '/api/share/members/' + u.id, { token: ownerToken });
});

test('every project has a form of its own: «Создать анкету» makes one, its questions are added and removed', async () => {
  const db = require('../src/db'), join = require('../src/join'), fs = require('node:fs');
  // the live forms belong to EcoChakra alone and no longer speak of the meeting
  for (const id of ['ecochakra', 'ecochakra-club']) {
    const f = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'forms', id + '.json'), 'utf8'));
    assert.deepEqual(f.projects, ['p-ecochakra']); assert.equal(f.polls, undefined); assert.equal(f.pollsNote, undefined);
    assert.doesNotMatch(JSON.stringify(f), /19 ноября|созвон/);
    assert.deepEqual([join.serves(f, 'p-ecochakra'), join.serves(f, 'p-other')], [true, false]);
  }
  const put = (path2, data) => call('PUT', '/api/db/' + path2, { token: ownerToken, json: { data } });
  await put('projects/p-shop', { name: 'Керамика', status: 'active', order: 95 });
  const mk = (kind, token = ownerToken, pid = 'p-shop') => call('POST', '/api/onboard/' + pid + '/form', { token, json: { kind } });
  const edit = (body, q = '') => call('PATCH', '/api/onboard/p-shop/form' + q, { token: ownerToken, json: body });
  const shared = join.teamFormOf('p-shop').id;
  assert.equal(shared, 'ecochakra', 'in the checks the file forms serve every project');
  // a form of its own is made only where there is none: here the shared one is in the way, so make it directly
  assert.equal((await mk('team')).json.made, false);
  const f1 = await join.createForm('p-shop', 'team', 'Керамика');
  assert.equal(f1.id, shared, 'createForm does not double a form either');
  // with the shared forms out of the picture (as on the live server), the button makes the project's own form
  const files = join.forms().filter((f) => !/^own-/.test(f.id));
  files.forEach((f) => { f.projects = ['p-elsewhere']; });
  try {
    assert.equal(join.teamFormOf('p-shop'), null);
    let o = (await call('GET', '/api/onboard/p-shop', { token: ownerToken })).json;
    assert.deepEqual([o.form, o.invite, o.link], [null, null, null], 'no form yet: the dashboard offers to make one');
    await update(msg(OWNER, { text: '/onboard керамика' }));
    assert.match(lastSay().params.text, /ещё нет анкеты[\s\S]*Создать анкету/);
    assert.equal((await call('GET', '/api/onboard/p-shop/preview', { token: ownerToken })).status, 409);
    const made = await mk('team');
    assert.equal(made.status, 200); assert.equal(made.json.made, true); assert.match(made.json.formId, /^own-[a-f0-9]{10}$/);
    const id = made.json.formId;
    assert.deepEqual([made.json.form.id, made.json.form.title, made.json.form.questions.length], [id, 'Керамика', 6]);
    assert.equal((await mk('team')).json.made, false, 'one team form per project');
    assert.equal((await mk('team')).json.formId, id);
    assert.equal(join.teamFormOf('p-shop').id, id); assert.equal(join.teamFormOf('p-hub'), null, 'other projects stay without');
    const inv = await mk('invite');
    assert.equal(inv.json.made, true); assert.equal(inv.json.invite.form.title, 'Керамика');
    assert.equal(join.cardFormOf('p-shop').access, 'card'); assert.ok(join.cardFormOf('p-shop').agree);
    // the preview says the form is the project's own; its wording is edited like any form's
    let pv = (await call('GET', '/api/onboard/p-shop/preview', { token: ownerToken })).json;
    assert.deepEqual([pv.edit.can, pv.edit.own, pv.edit.changed], [true, true, false]);
    assert.equal((await edit({ target: 'form', set: { title: 'Студия керамики' } })).json.form.title, 'Студия керамики');
    // a question is added to a step and worded; its short name follows the wording
    let r = await edit({ target: 'q-add', id: 'c1' });
    assert.equal(r.status, 200); const qid = r.json.added;
    assert.match(qid, /^q[a-f0-9]{6}$/);
    assert.equal(r.json.form.steps[0].qs.length, 7); assert.equal(r.json.form.steps[0].qs[6].id, qid);
    r = await edit({ target: 'q', id: qid, set: { label: 'Какой у вас опыт с глиной?', t: 'one', opts: ['Новичок', 'Занимался', 'Мастер'], req: true } });
    const q = r.json.form.steps[0].qs[6];
    assert.deepEqual([q.label, q.s, q.t, q.opts.length, q.req], ['Какой у вас опыт с глиной?', 'Какой у вас', 'one', 3, true]);
    assert.equal((await edit({ target: 'q-add', id: 'nope' })).status, 404);
    // a question is removed; the last one of the main part stays
    r = await edit({ target: 'q-del', id: '1.2' });
    assert.equal(r.status, 200); assert.ok(!r.json.form.steps[0].qs.some((x) => x.id === '1.2'));
    for (const x of ['1.5', '2.1', '3.1', '3.2', qid]) assert.equal((await edit({ target: 'q-del', id: x })).status, 200);
    assert.equal((await edit({ target: 'q-del', id: '1.1' })).json.error, 'last');
    // the link and a person: the project's own form is the one people fill in
    await update(msg(OWNER, { text: '/onboard керамика' }));
    assert.match(lastSay().params.text, /Студия керамики/);
    const tok = (await db.listJoinLinks()).find((l) => l.project === 'p-shop' && l.form === id).token;
    assert.equal((await call('GET', '/api/join/' + tok)).json.form.id, id);
    const XAN = { id: 777071, first_name: 'Xan', username: 'xan_new' };
    const sub = await call('POST', '/api/join/' + tok + '/submit', { json: { initData: initData(XAN), part: 'core', answers: { '1.1': 'Ксан' } } });
    assert.equal(sub.status, 200); assert.equal(sub.json.joined, true);
    assert.deepEqual((await db.getMember(String(XAN.id))).projects, ['p-shop']);
    // «the original» of an own form: the rewording goes, the form and its questions stay
    r = await call('DELETE', '/api/onboard/p-shop/form', { token: ownerToken });
    assert.deepEqual([r.json.form.title, r.json.form.steps[0].qs.length, r.json.edit.changed], ['Керамика', 1, false]);
    // kept in the database and in copies; a file form's questions cannot be added or removed
    await join.loadEdits();
    assert.equal(join.teamFormOf('p-shop').id, id);
    assert.ok((await call('GET', '/api/export', { token: ownerToken })).json.docs.forms[id].own);
    files.forEach((f) => { delete f.projects; });
    assert.equal((await call('PATCH', '/api/onboard/p-india/form', { token: ownerToken, json: { target: 'q-add', id: 'c1' } })).json.error, 'fixed');
    assert.equal(join.teamFormOf('p-shop').id, id, 'the own form wins over a shared one');
    await call('DELETE', '/api/share/members/' + XAN.id, { token: ownerToken });
  } finally { files.forEach((f) => { delete f.projects; }); }
});

test('header parsing', () => {
  const { parseHeader } = require('../src/bot');
  const list = [{ id: 'p-india', data: { name: 'Кастинги в Индии' } }, { id: 'p-blog', data: { name: 'Личный блог' } }, { id: 'p-hub', data: { name: 'Хаб услуг: канал, бот, мини-приложение' } }];
  assert.equal(parseHeader('от @ravi, индия', list).project, 'p-india');
  assert.equal(parseHeader('от @ravi, india: hi', list).project, 'p-india');
  assert.equal(parseHeader('От Ravi, Личный блог: привет', list).project, 'p-blog');
  assert.equal(parseHeader('ravi, хаб', list).project, 'p-hub');
  assert.equal(parseHeader('ravi, блог: текст', list).body, 'текст');
  assert.equal(parseHeader('Купить молоко, хлеб', list), null);
  assert.equal(parseHeader('Саша, блог нужен завтра', list), null);
  assert.equal(parseHeader('Просто текст без запятой', list), null);
  assert.equal(parseHeader('от Ravi, марс: привет', list).project, '');
});

test('attendance: a meeting of the whole team, a way in of one\'s own, who said what and who came', async () => {
  const remind = require('../src/remind'), clock = require('../src/clock'), attend = require('../src/attend'), db = require('../src/db');
  const put = (path, data, token = ownerToken) => call('PUT', '/api/db/' + path, { token, json: { data } });
  const patch = (path, data, token = ownerToken) => call('PATCH', '/api/db/' + path, { token, json: { data } });
  const ev = async (id) => (await db.getDoc('events', id)).data;
  const NINA = { id: 888001, first_name: 'Нина' }, OLEG = { id: 888002, first_name: 'Олег' }, PAUL = { id: 888003, first_name: 'Павел' };
  const tz = await clock.appTz();
  await put('projects/p-att', { name: 'Явка', status: 'active', order: 90 });
  await put('contacts/jn-888001', { name: 'Нина Ким', projects: ['p-att'], team: ['p-att'], rel: 'Команда' });
  await put('contacts/jn-888002', { name: 'Олег Ли', tg: '@oleg_li', projects: ['p-att'], team: ['p-att'], rel: 'Команда' });
  await put('contacts/jn-888003', { name: 'Павел Клиент', projects: ['p-att'] });
  assert.deepEqual((await attend.team('p-att')).map((x) => [x.tg, x.name]).sort(), [['888001', 'Нина Ким'], ['888002', 'Олег Ли']]);
  // the meeting starts in ten real minutes: the way in already counts
  const start = Math.ceil((Date.now() + 10 * 60000) / 60000) * 60000, at = clock.parts(start, tz), day = at.d, ymd = day.replace(/-/g, '');
  await put('events/e-att', { title: 'Планёрка', project: 'p-att', date: day, time: at.t, rem: [60], call: 'other', link: 'https://meet.example/room', team: true });
  // an hour before: the owner reads the link, each person of the team gets buttons of their own
  let n = tgCalls.length;
  assert.equal(await remind.tick(start - 60 * 60000 + 1000), 3);
  const sent = () => sinceMark(n, 'sendMessage').map((c) => c.params), to = (u) => sent().find((x) => String(x.chat_id) === String(u.id));
  assert.match(to(OWNER).text, /Планёрка[\s\S]*meet\.example\/room/);
  assert.equal(to(PAUL), undefined, 'a contact outside the team hears nothing');
  assert.match(to(NINA).text, /Через 1 час: <b>Планёрка<\/b>[\s\S]*Входи по кнопке ниже/);
  assert.doesNotMatch(to(NINA).text, /meet\.example/);
  const kb = to(NINA).reply_markup.inline_keyboard, mine = new URL(kb[0][0].url);
  assert.equal(kb[0][0].text, 'Войти в созвон');
  assert.match(mine.pathname, /^\/c\/e-att\/888001\/[A-Za-z0-9_-]{22}$/);
  assert.deepEqual(kb[1].map((b) => [b.text, b.callback_data]), [['Буду', 'at:e-att:' + ymd + ':y'], ['Не смогу', 'at:e-att:' + ymd + ':n']]);
  assert.notEqual(to(OLEG).reply_markup.inline_keyboard[0][0].url, kb[0][0].url);
  // «Не смогу», then «Буду»: the answer is kept on the meeting, the buttons show it; a stranger's tap changes nothing
  n = tgCalls.length;
  await update(tap(OLEG, 'at:e-att:' + ymd + ':n'));
  assert.deepEqual((await ev('e-att')).att[day]['888002'], { r: 'no', n: 'Олег Ли' });
  const edited = sinceMark(n, 'editMessageReplyMarkup').pop().params.reply_markup.inline_keyboard;
  assert.deepEqual(edited.flat().map((b) => b.text), ['Войти в созвон', 'Буду', '✓ Не смогу']);
  assert.equal(sinceMark(n, 'answerCallbackQuery').pop().params.text, 'Отметил: не сможешь');
  await update(tap(NINA, 'at:e-att:' + ymd + ':y'));
  await update(tap(PAUL, 'at:e-att:' + ymd + ':y'));
  assert.equal(sinceMark(n, 'answerCallbackQuery').pop().params.text, 'Ты сейчас не в команде этого проекта');
  assert.deepEqual(Object.keys((await ev('e-att')).att[day]).sort(), ['888001', '888002']);
  // the way in: the server notes the person and sends them on to the call; a wrong signature leads nowhere
  const hop = await fetch(BASE + mine.pathname, { redirect: 'manual' });
  assert.deepEqual([hop.status, hop.headers.get('location'), hop.headers.get('cache-control')], [302, 'https://meet.example/room', 'no-store']);
  const nina = (await ev('e-att')).att[day]['888001'];
  assert.deepEqual([nina.r, nina.c, nina.by, nina.n, /^\d{4}-/.test(nina.at)], ['yes', true, 'bot', 'Нина Ким', true]);
  const firstAt = nina.at;
  await fetch(BASE + mine.pathname, { redirect: 'manual' });
  assert.equal((await ev('e-att')).att[day]['888001'].at, firstAt, 'the first coming is the one kept');
  assert.equal((await fetch(BASE + mine.pathname.replace(/.$/, (c) => (c === 'A' ? 'B' : 'A')), { redirect: 'manual' })).status, 404);
  assert.equal((await fetch(BASE + mine.pathname.replace('888001', '888003'), { redirect: 'manual' })).status, 404);
  // five minutes before: the one who came is not asked again, the other still is
  n = tgCalls.length;
  await remind.tick(start - 5 * 60000 + 1000);
  assert.deepEqual(to(NINA).reply_markup.inline_keyboard.length, 1);
  assert.deepEqual(to(OLEG).reply_markup.inline_keyboard.length, 1, 'five minutes before only the way in is left');
  // a quarter of an hour in, the owner hears who came, once
  n = tgCalls.length;
  assert.equal(await remind.tick(start + 15 * 60000 + 1000), 1);
  assert.equal(String(sent()[0].chat_id), String(OWNER.id));
  assert.match(sent()[0].text, /Созвон <b>Планёрка<\/b> · Явка[\s\S]*Пришли 1 из 2: Нина Ким\.\nНе открывали ссылку: Олег Ли \(ответ: не смогу\)\./);
  assert.equal(await remind.tick(start + 15 * 60000 + 30000), 0);
  // the page corrects a mark by hand; an edit of the meeting keeps the marks
  await patch('events/e-att', { att: { [day]: { 888002: { c: true, by: 'hand', at: new Date().toISOString() } } } });
  await patch('events/e-att', { title: 'Планёрка команды' });
  const after = (await ev('e-att')).att[day];
  assert.deepEqual([after['888002'].c, after['888002'].r, after['888001'].c], [true, 'no', true]);
  // a link opened long before the meeting leads to the call and marks nobody
  await put('events/e-att2', { title: 'Через неделю', project: 'p-att', date: clock.parts(start + 7 * 864e5, tz).d, time: '12:00', call: 'other', link: 'https://meet.example/later' });
  const early = await fetch(attend.linkFor('e-att2', '888001').replace('https://prooloog.test', BASE), { redirect: 'manual' });
  assert.deepEqual([early.status, early.headers.get('location'), (await ev('e-att2')).att], [302, 'https://meet.example/later', undefined]);
  // «Разослать команде» from the page: those who run the project; the meeting becomes the whole team's
  assert.equal((await call('POST', '/api/events/e-att2/announce', { token: bobToken })).status, 403);
  n = tgCalls.length;
  const told = await call('POST', '/api/events/e-att2/announce', { token: ownerToken });
  assert.deepEqual([told.json.ok, told.json.sent, told.json.total, told.json.tracked], [true, 2, 2, true]);
  assert.equal((await ev('e-att2')).team, true);
  assert.equal(to(NINA).reply_markup.inline_keyboard.length, 2);
  // a card moved to «Контакты» takes the person out of the team; a meeting without a link is not sent
  await patch('contacts/jn-888002', { team: [], rel: '' });
  assert.deepEqual((await attend.team('p-att')).map((x) => x.tg), ['888001']);
  await put('events/e-att3', { title: 'Без ссылки', project: 'p-att', date: day });
  assert.deepEqual((await call('POST', '/api/events/e-att3/announce', { token: ownerToken })).json, { ok: false, message: 'У встречи пока нет ссылки на созвон.' });
});

test('game: quests and reports of a player come from the chat and the app, XP is counted, nobody reviews them', async () => {
  const game = require('../src/game'), db = require('../src/db'), clock = require('../src/clock');
  // the rules themselves
  const full = [{ branch: 'spirit', status: 'done', level: 3 }, { branch: 'soul', status: 'done', level: 3 }, { branch: 'body', status: 'done', level: 3 }, { branch: 'party', status: 'done' }];
  const week7 = [0, 1, 2, 3, 4, 5, 6].map((i) => ({ date: '2026-11-2' + (3 + i), spirit: true, soul: true, body: true, help: i < 4 ? 1 : 0, u: 'a' }));
  assert.equal(game.score(full, week7, null, true).total, 215);            // 90 + 30 + 35 + 30 + 20 + 10
  assert.equal(game.score(full, week7).total, 205);                        // the team has not reached its goal
  assert.equal(game.score([{ branch: 'spirit', status: 'done', level: 2 }], week7).total, 85); // 20 + 35 + 30: the days themselves bring nothing
  assert.equal(game.score([{ branch: 'spirit', status: 'active', level: 3 }, { branch: 'soul', status: 'done' }], []).total, 10); // an unfinished quest brings nothing, L1 by default
  assert.equal(game.score([{ branch: 'body', status: 'paused' }], week7.slice(0, 1)).total, 15); // the report and the help
  assert.equal(game.score([], [{ date: '2026-11-23', spirit: true, u: 'a' }, { date: '2026-11-23', u: 'b' }]).total, 5); // one report a day
  // both templates of the card: the chat's and the AI companion's
  assert.deepEqual(game.parseCard('🜁 ДУХ\n🎯 Квест: Чтение\n💭 Зачем: думать яснее\n⚡ Уровень: L3\n📍 Статус: ACTIVE\n\n🌍 PARTY QUEST\nТема группы: Энергия\nМоё участие: пока не определён\n\n🤝 Нужна помощь:\n🚀 Первый шаг: купить книгу'), { quests: { spirit: { title: 'Чтение', why: 'думать яснее', level: 3, status: 'active' } }, party: '' });
  assert.equal(game.parseReport('🜁 Дух: ✅\n💡 Что заметил: легче утром\n🚦 Статус: 🟢 FLOW').insight, 'легче утром');
  assert.equal(game.weekOf('2026-11-29'), '2026-11-23');

  const GID = -1001234500888, CH = 'g1001234500888', chat = { id: GID, type: 'supergroup', title: 'Life Game', is_forum: true };
  const KOLYA = { id: 777301, first_name: 'Коля', username: 'kolya_t' }, VLAD = { id: 777302, first_name: 'Влад', last_name: 'Исаков' }, IRA = { id: 777303, first_name: 'Ира' };
  const sec = () => Math.floor(Date.now() / 1000);
  const root = (name) => ({ message_id: 1, forum_topic_created: { name } });
  const gmsg = (from, extra, key) => ({ update_id: ++mid, [key || 'message']: Object.assign({ message_id: ++mid, date: sec(), chat, from }, extra) });
  const inTopic = (id, name, extra) => Object.assign({ is_topic_message: true, message_thread_id: id, reply_to_message: Object.assign({ message_thread_id: id }, root(name)) }, extra);
  const gtap = (from, data, msgId) => ({ update_id: ++mid, callback_query: { id: 'cq' + (++mid), from, data, message: { message_id: msgId, chat, is_topic_message: true, message_thread_id: 13 } } });
  const said = (n, method) => sinceMark(n, method || 'sendMessage').filter((c) => String(c.params.chat_id) === String(GID));
  const acks = (n) => sinceMark(n, 'answerCallbackQuery').map((c) => c.params);
  const docs = async (coll, token) => (await call('GET', '/api/db/' + coll, { token: token || ownerToken })).json.docs;
  const mine = async (coll) => (await docs(coll)).filter((d) => d.data.project === 'p-game');
  const cbs = (c) => c.params.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  const day = clock.parts(Date.now(), await clock.appTz()).d, week = game.weekOf(day), key = day.replace(/-/g, '');

  await call('PUT', '/api/db/projects/p-game', { token: ownerToken, json: { data: { name: 'Life Game', status: 'active', order: 95 } } });
  await update(gmsg(OWNER, { text: '/start p_p-game' }));
  // without the game a card in the chat is only a message
  await update(gmsg(VLAD, { text: '🜁 ДУХ\n🎯 Квест: Рано вставать' }));
  assert.equal((await mine('quests')).length, 0);
  // the game is switched on in the project: the chat hears what the bot now keeps
  let n = tgCalls.length;
  assert.equal((await call('PATCH', '/api/db/projects/p-game', { token: ownerToken, json: { data: { game: { on: true } } } })).status, 200);
  assert.match(said(n)[0].params.text, /включена игра[\s\S]*Quest Board[\s\S]*Daily Log[\s\S]*правилам 1\.1[\s\S]*подтверждать его никому не нужно[\s\S]*\/game/);
  n = tgCalls.length;
  await call('PATCH', '/api/db/projects/p-game', { token: ownerToken, json: { data: { next: 'Первый спринт' } } });
  assert.equal(said(n).length, 0);

  // topics: the bot learns their names
  await update(gmsg(KOLYA, { is_topic_message: true, message_thread_id: 5, forum_topic_created: { name: '📜 QUEST BOARD' } }));
  await update(gmsg(KOLYA, { is_topic_message: true, message_thread_id: 18, forum_topic_created: { name: '🔥 CAMPFIRE' } }));
  // the empty templates and the rules of a topic are neither a card nor a report
  n = tgCalls.length;
  await update(gmsg(KOLYA, inTopic(5, '📜 QUEST BOARD', { text: '🎮 PLAYER CARD — SPRINT 01\n👤 Игрок:\n⭐ XP: 0\n\n🜁 ДУХ\n\n🎯 Квест:\n🏁 Результат:\n⚡ Сложность: L1 / L2 / L3\n📍 Статус: 🎯 ACTIVE\n\n🏆 ИТОГ НЕДЕЛИ\n\n🜁 Дух:\n♡ Душа:' })));
  await update(gmsg(KOLYA, inTopic(13, '⚡ DAILY LOG', { text: '⚡ DAILY LOG — DAY __\n\n👤 Игрок:\n\n🜁 Дух: ✅ / ❌ / —\n♡ Душа: ✅ / ❌ / —\n△ Тело: ✅ / ❌ / —\n\n🎯 Что сделал:\n\n💡 Открытие дня:\n\n🚦 Статус: 🟢 / 🟡 / 🔴' })));
  await update(gmsg(KOLYA, inTopic(13, '⚡ DAILY LOG', { text: '⚡ DAILY LOG\nЗдесь мы фиксируем ежедневный прогресс!\n' + 'Регулярность важнее идеальности. '.repeat(45) })));
  assert.equal((await mine('quests')).length + (await mine('checkins')).length, 0);
  assert.equal(said(n).length, 0);
  assert.deepEqual((await docs('chats')).find((d) => d.id === CH).data.topics, { 5: '📜 QUEST BOARD', 18: '🔥 CAMPFIRE', 13: '⚡ DAILY LOG' });

  // a player's card: the quests of this week
  n = tgCalls.length;
  const card = (title) => '🎮 PLAYER CARD — SPRINT 01\n👤 Игрок: Влад\n\n⸻\n\n🜁 ДУХ\n\n🎯 Квест: ' + title + '\n🏁 Результат: 5 уроков\n🔁 Действие: урок в приложении\n🌱 Дневной минимум: 10 минут\n📅 Частота: 5 дней\n⚡ Сложность: L2\n📍 Статус: 🎯 ACTIVE\n\n⸻\n\n♡ ДУША\n\n🎯 Квест:\n⚡ Сложность: L1 / L2 / L3\n\n⸻\n\n△ ТЕЛО\n\n🎯 Квест: Бег\n🌱 Дневной минимум: 2 км\n📅 Частота: каждый день\n⚡ Сложность: L3\n\n🌍 PARTY QUEST\n\nМоё участие: сон до 23\n\n🏆 ИТОГ НЕДЕЛИ\n\n🜁 Дух:\n△ Тело:';
  const cardMsg = gmsg(VLAD, inTopic(5, '📜 QUEST BOARD', { text: card('Английский') }));
  await update(cardMsg);
  let qs = await mine('quests');
  assert.deepEqual(qs.map((d) => [d.data.branch, d.data.title, d.data.level, d.data.freq, d.data.status, d.data.player, d.data.week]).sort(), [['body', 'Бег', 3, 7, 'active', '777302', week], ['party', 'сон до 23', undefined, undefined, 'active', '777302', week], ['spirit', 'Английский', 2, 5, 'active', '777302', week]]);
  assert.equal(qs.find((d) => d.data.branch === 'spirit').data.min, '10 минут');
  assert.match(said(n)[0].params.text, /Квесты <b>Влад Исаков<\/b> на спринт[\s\S]*🜁 Дух: Английский · L2\n△ Тело: Бег · L3\n🌍 Общий квест: сон до 23\nКвест завершён\? Отметь кнопкой/);
  const wkey = week.replace(/-/g, ''), cardAck = said(n)[0];
  assert.deepEqual(cbs(cardAck), ['gz:s:' + wkey + ':777302', 'gz:b:' + wkey + ':777302', 'gz:p:' + wkey + ':777302']);
  assert.equal(said(n)[0].params.message_thread_id, 5);
  // the card was edited: the quests follow, the bot does not answer twice
  n = tgCalls.length;
  await update(gmsg(VLAD, Object.assign({}, cardMsg.message, { text: card('Английский: 20 минут'), edit_date: sec() }), 'edited_message'));
  qs = await mine('quests');
  assert.equal(qs.length, 3);
  assert.equal(qs.find((d) => d.data.branch === 'spirit').data.title, 'Английский: 20 минут');
  assert.equal(said(n).length, 0);
  // nothing of it waits for a review
  assert.equal((await docs('messages')).filter((d) => d.data.project === 'p-game' && d.data.proposal).length, 0);

  // a message in Daily Log is the report of the day; the branches are marked on the buttons
  n = tgCalls.length;
  const rep1 = gmsg(VLAD, inTopic(13, '⚡ DAILY LOG', { text: 'Сделал урок, пробежка вечером' }));
  await update(rep1);
  let ck = (await mine('checkins'))[0];
  assert.equal(ck.id, 'k' + key + '-777302-p-game');
  assert.deepEqual([ck.data.spirit, ck.data.body, ck.data.chat, ck.data.date, ck.data.week], [null, null, 'Сделал урок, пробежка вечером', day, week]);
  let ack = said(n)[0];
  assert.match(ack.params.text, /Отчёт: <b>Влад Исаков<\/b>[\s\S]*🜁 Дух — · ♡ Душа — · △ Тело —\n\+5 XP за отчёт · 5 XP за спринт/);
  assert.deepEqual(cbs(ack), ['gq:s:' + key + ':777302', 'gq:b:' + key + ':777302', 'gq:h:' + key + ':777302']);
  assert.equal(ack.params.reply_parameters.message_id, rep1.message.message_id);
  const ackId = (await mine('checkins'))[0].data.ack.id;
  // somebody else's report is not theirs to mark
  n = tgCalls.length;
  await update(gtap(IRA, 'gq:s:' + key + ':777302', ackId));
  assert.match(acks(n)[0].text, /другого игрока/);
  assert.equal((await mine('checkins'))[0].data.spirit, null);
  await update(gtap(VLAD, 'gq:s:' + key + ':777302', ackId));
  assert.equal((await mine('checkins'))[0].data.spirit, true);
  const ed = said(n, 'editMessageText')[0];
  assert.equal(ed.params.message_id, ackId);
  assert.match(ed.params.text, /🜁 Дух ✅[\s\S]*\+5 XP за отчёт · 5 XP за спринт/); // a day's mark is progress, not XP
  // an answer to another player in the topic is support, not a report
  await update(gmsg(IRA, { is_topic_message: true, message_thread_id: 13, text: 'Круто!', reply_to_message: { message_id: rep1.message.message_id, from: VLAD, text: 'Сделал урок' } }));
  assert.equal((await mine('checkins')).length, 1);
  // a report by the template, from anywhere: the marks join the day's report, a call for help reaches Campfire
  n = tgCalls.length;
  await update(gmsg(VLAD, { text: '⚡ DAILY LOG — DAY 1\n👤 Игрок: Влад\n🜁 Дух: ✅\n♡ Душа: ✅\n△ Тело: ✅\n🎯 Что сделал: 2 км\n💡 Открытие дня: утром легче\n🚦 Статус: 🔴' }));
  ck = (await mine('checkins'))[0];
  assert.deepEqual([ck.data.spirit, ck.data.soul, ck.data.body, ck.data.insight, ck.data.signal], [true, true, true, 'утром легче', 'help']);
  assert.equal(ck.data.chat, 'Сделал урок, пробежка вечером\n2 км');
  assert.match(said(n, 'editMessageText')[0].params.text, /Дух ✅ · ♡ Душа ✅ · △ Тело ✅\n\+5 XP за отчёт · 5 XP за спринт\n🔴 Нужна помощь/);
  const fire = said(n).find((c) => c.params.message_thread_id === 18);
  assert.match(fire.params.text, /🔴 <b>Влад Исаков<\/b> просит помощи[\s\S]*t\.me\/c\/1234500888\//);
  // the help button: up to three a week
  await update(gtap(VLAD, 'gq:h:' + key + ':777302', ackId));
  assert.equal((await mine('checkins'))[0].data.help, 1);
  // a quest brings its XP once, when the player says it is done: the button under the card
  n = tgCalls.length;
  await update(gtap(IRA, 'gz:s:' + wkey + ':777302', 9001));
  assert.match(acks(n)[0].text, /другого игрока/);
  await update(gtap(VLAD, 'gz:s:' + wkey + ':777302', 9001));
  assert.equal((await mine('quests')).find((d) => d.data.branch === 'spirit').data.status, 'done');
  assert.match(said(n, 'editMessageText')[0].params.text, /🜁 Дух: Английский: 20 минут · L2 — ✅ \+20 XP\n△ Тело: Бег · L3\n/);
  await update(gtap(VLAD, 'gz:b:' + wkey + ':777302', 9001));
  await update(gtap(VLAD, 'gz:b:' + wkey + ':777302', 9001));                      // taken back
  assert.equal((await mine('quests')).find((d) => d.data.branch === 'body').data.status, 'active');
  // /game: the week by players, by name
  n = tgCalls.length;
  await update(gmsg(IRA, inTopic(13, '⚡ DAILY LOG', { text: 'Сегодня отдыхала' })));
  await update(gmsg(IRA, { text: '/game' }));
  const tbl = said(n).pop().params.text;
  assert.match(tbl, /<b>Life Game<\/b> · спринт[\s\S]*<b>Влад Исаков<\/b> — 35 XP \(🜁 20 · отчёты 5 · помощь 10\)\n<b>Ира<\/b> — 5 XP \(отчёты 5\)/);

  // the app: a player writes their own records whatever their level, and nobody else's
  await db.upsertMember(String(VLAD.id), '', 'Влад Исаков', 'viewer'); await db.setMemberAccess(String(VLAD.id), 'viewer', ['p-game']);
  await db.upsertMember(String(IRA.id), '', 'Ира', 'editor'); await db.setMemberAccess(String(IRA.id), 'editor', ['p-game', 'p-feed']);
  const vlad = (await call('POST', '/api/auth/telegram', { json: { initData: initData(VLAD) } })).json, ira = (await call('POST', '/api/auth/telegram', { json: { initData: initData(IRA) } })).json;
  assert.equal(vlad.role, 'viewer');
  assert.deepEqual(vlad.user.id, '777302');
  assert.equal((await docs('quests', vlad.token)).length, 3);
  const w = (m, path, token, data) => call(m, '/api/db/' + path, { token, json: data ? { data } : undefined });
  const q = (player, extra) => Object.assign({ project: 'p-game', player, name: 'x', week, branch: 'soul', title: 'Рисовать', status: 'active', level: 1 }, extra);
  assert.equal((await w('PUT', 'quests/q-v-soul', vlad.token, q('777302'))).status, 200);
  assert.equal((await w('PATCH', 'quests/q-v-soul', vlad.token, { status: 'done' })).status, 200);
  assert.equal((await w('PUT', 'quests/q-fake', vlad.token, q('777303'))).status, 403);
  assert.equal((await w('PATCH', 'quests/q-v-soul', ira.token, { title: 'Чужое' })).status, 403);
  assert.equal((await w('PATCH', 'quests/q-v-soul', vlad.token, { player: '777303' })).status, 403);
  assert.equal((await w('DELETE', 'quests/q-v-soul', ira.token)).status, 403);
  assert.equal((await w('PATCH', 'checkins/' + ck.id, ira.token, { spirit: false })).status, 403);
  assert.equal((await w('PATCH', 'checkins/' + ck.id, vlad.token, { text: 'из приложения' })).status, 200);
  assert.equal((await w('PUT', 'checkins/k-ira', ira.token, { project: 'p-game', player: '777303', name: 'Ира', date: day, week, body: true })).status, 200);
  // a viewer stays a viewer for the rest of the project; a game that is off takes nothing
  assert.equal((await w('PUT', 'tasks/t-v', vlad.token, { project: 'p-game', title: 'x' })).status, 403);
  assert.equal((await w('PUT', 'quests/q-off', ira.token, q('777303', { project: 'p-feed' }))).status, 403);
  assert.equal((await w('PUT', 'quests/q-else', vlad.token, q('777302', { project: 'p-feed' }))).status, 403);
  // an idea for the library belongs to the one who brought it; those who run the project change anything
  assert.equal((await w('PUT', 'quests/q-lib', ira.token, { project: 'p-game', lib: true, by: '777303', branch: 'body', title: 'Планка', l1: '30 секунд' })).status, 200);
  assert.equal((await w('DELETE', 'quests/q-lib', vlad.token)).status, 403);
  assert.equal((await w('PATCH', 'quests/q-v-soul', ownerToken, { title: 'Рисовать каждый день' })).status, 200);
  assert.equal((await w('DELETE', 'quests/q-lib', ownerToken)).status, 200);
  assert.equal((await w('DELETE', 'quests/q-v-soul', vlad.token)).status, 200);
});

test('a meeting set in a zone of its own is told in that zone', async () => {
  const remind = require('../src/remind'), clock = require('../src/clock'), attend = require('../src/attend');
  const put = (path, data) => call('PUT', '/api/db/' + path, { token: ownerToken, json: { data } });
  const tz = await clock.appTz(), start = Date.UTC(2031, 4, 10, 9, 0), at = clock.parts(start, tz);   // 12:00 in Moscow and in Cairo (summer time there)
  await put('events/e-zone', { title: 'По Москве', date: at.d, time: at.t, rem: [60], zone: 'Europe/Moscow' });
  await put('events/e-zone2', { title: 'По Каиру', date: at.d, time: at.t, rem: [60], zone: 'Africa/Cairo', link: 'https://meet.example/z', share: 'zonesharetoken01' });
  await put('events/e-zone3', { title: 'Без пояса', date: at.d, time: at.t, rem: [60], zone: 'Nowhere/Land' });
  const n = tgCalls.length;
  await remind.tick(start - 60 * 60000 + 1000);
  const texts = sinceMark(n, 'sendMessage').filter((c) => String(c.params.chat_id) === String(OWNER.id)).map((c) => c.params.text);
  assert.match(texts.find((t) => /По Москве/.test(t)), /\n10 мая, 12:00 \(МСК, UTC\+3\)/);
  assert.match(texts.find((t) => /По Каиру/.test(t)), /\n10 мая, 12:00 \(Каир, UTC\+3\)/);
  const plain = texts.find((t) => /Без пояса/.test(t));
  assert.ok(plain.includes('\n' + remind.dayLabel(at.d) + ', ' + at.t) && !/UTC/.test(plain), 'an unknown zone is ignored: the app\'s clock, as before');
  // a participant reads the same zone, in their language; the report to the owner too
  await update(msg(EVE, { text: '/start even_zonesharetoken01', from: Object.assign({}, EVE, { language_code: 'en' }) }));
  assert.match(lastSay().params.text, /May 10, 2031, 12:00 \(Cairo, UTC\+3\)/);
  assert.match(attend.reportText({ title: 'По Москве', time: at.t, zone: 'Europe/Moscow' }, at.d, [], '', tz), /10 мая 12:00 \(МСК, UTC\+3\)/);
  assert.deepEqual([clock.okZone('Asia/Tbilisi'), clock.okZone('x'), clock.okZone('')], [true, false, false]);
});

test('game: the AI companion talks to a player in the private chat, saves what the player agreed to, keeps the talk to itself', async () => {
  const game = require('../src/game'), db = require('../src/db'), clock = require('../src/clock');
  const GID = -1001234500888, chat = { id: GID, type: 'supergroup', title: 'Life Game', is_forum: true };
  const VLAD = { id: 777302, first_name: 'Влад', last_name: 'Исаков' }, DAVID = { id: 777305, first_name: 'David' }, OUT = { id: 777306, first_name: 'Чужой' };
  const sec = () => Math.floor(Date.now() / 1000);
  const said = (n, to, method) => sinceMark(n, method || 'sendMessage').filter((c) => String(c.params.chat_id) === String(to));
  const day = clock.parts(Date.now(), await clock.appTz()).d, week = game.weekOf(day);
  const mine = async (coll, uid) => (await call('GET', '/api/db/' + coll, { token: ownerToken })).json.docs.filter((d) => d.data.project === 'p-game' && String(d.data.player) === String(uid));
  const tool = (name, input) => ({ content: [{ type: 'tool_use', id: 'tu' + (++mid), name, input }], stop_reason: 'tool_use' });
  const text = (t) => ({ content: [{ type: 'text', text: t }] });

  // the way in from the chat of the game
  let n = tgCalls.length;
  await update({ update_id: ++mid, message: { message_id: ++mid, date: sec(), chat, from: DAVID, text: '/companion' } });
  const door = said(n, GID)[0];
  assert.match(door.params.text, /AI-компаньон игры[\s\S]*Никуда выходить из Telegram не нужно[\s\S]*видит только сам игрок/);
  assert.equal(door.params.reply_markup.inline_keyboard[0][0].url, 'https://t.me/prooloog_test_bot?start=gm_p-game');

  // somebody who is not in the chat and has no project does not get in
  tgMember[String(OUT.id)] = 'left';
  n = tgCalls.length;
  await update(msg(OUT, { text: '/start gm_p-game' }));
  assert.match(said(n, OUT.id)[0].params.text, /открыт её игрокам/);
  assert.equal(await db.kvGet('comp:' + OUT.id), null);

  // a member of the chat without any access to the dashboard: the talk opens, the companion knows the rules and the player
  n = tgCalls.length;
  aiScript.push(text('Привет, David! **Что** хочется изменить за неделю?'));
  await update(msg(DAVID, { text: '/start gm_p-game' }));
  let out = said(n, DAVID.id);
  assert.match(out[0].params.text, /AI-компаньон игры «Life Game»[\s\S]*видишь только ты[\s\S]*Стереть разговор/);
  assert.equal(out[1].params.text, 'Привет, David! Что хочется изменить за неделю?');
  assert.equal(out[1].params.parse_mode, undefined);
  assert.deepEqual(out[1].params.reply_markup.inline_keyboard[0].map((b) => b.callback_data), ['cm:end', 'cm:wipe']);
  let req = aiSrv.last.body;
  assert.match(req.system, /личный AI-компаньон[\s\S]*правила 1\.1[\s\S]*L1 10, L2 20, L3 30[\s\S]*Игрок: David[\s\S]*Квестов в этом спринте у игрока пока нет/);
  assert.deepEqual(req.tools.map((t) => t.name), ['save_quests', 'save_report', 'finish_quest', 'add_idea']);
  assert.equal(req.messages.length, 1);

  // plain messages now go to the companion; it saves the quests only through its tool, and posts the card when asked
  n = tgCalls.length;
  aiScript.push(tool('save_quests', { quests: [{ branch: 'soul', title: 'Гитара', why: 'для радости', result: '5 занятий', min: '15 минут', freq: 5, level: 2 }, { branch: 'nope', title: 'x', level: 1 }], party: 'ранний сон', publish: true }), text('Сохранил и опубликовал карточку.'));
  await update(msg(DAVID, { text: 'Да, сохраняй и публикуй. Мой секрет: боюсь сцены' }));
  let qs = await mine('quests', DAVID.id);
  assert.deepEqual(qs.map((d) => [d.data.branch, d.data.title, d.data.level, d.data.freq, d.data.week, d.data.name, d.data.src]).sort(), [['party', 'ранний сон', undefined, undefined, week, 'David', 'companion'], ['soul', 'Гитара', 2, 5, week, 'David', 'companion']]);
  assert.equal(said(n, DAVID.id).pop().params.text, 'Сохранил и опубликовал карточку.');
  const card = said(n, GID)[0];
  assert.match(card.params.text, /Квесты <b>David<\/b> на спринт[\s\S]*♡ Душа: Гитара · L2\n🌍 Общий квест: ранний сон/);
  assert.equal(card.params.message_thread_id, 5);                           // the Quest Board topic
  req = aiSrv.last.body;
  assert.equal(req.messages[req.messages.length - 1].content[0].type, 'tool_result');
  assert.match(req.messages[req.messages.length - 1].content[0].content, /"published":true/);

  // the day's report and a finished quest
  aiScript.push(tool('save_report', { soul: true, text: 'Играл гаммы', insight: 'утром проще', signal: 'flow' }), tool('finish_quest', { branch: 'soul', done: true }), text('Отчёт сохранён, квест завершён.'));
  await update(msg(DAVID, { text: 'Сегодня играл гаммы, и квест уже выполнен' }));
  const ck = (await mine('checkins', DAVID.id))[0];
  assert.deepEqual([ck.id, ck.data.soul, ck.data.spirit, ck.data.text, ck.data.insight, ck.data.signal, ck.data.date], [game.checkId('p-game', '777305', day), true, null, 'Играл гаммы', 'утром проще', 'flow', day]);
  assert.equal((await mine('quests', DAVID.id)).find((d) => d.data.branch === 'soul').data.status, 'done');
  const row = (await game.table(await db.getDoc('projects', 'p-game'), week)).find((r) => r.player === '777305');
  assert.equal(row.xp.total, 25);                                           // L2 quest 20 + report 5
  // the next request carries what the player has by now
  aiScript.push(text('Дальше — по плану.'));
  await update(msg(DAVID, { text: 'Что дальше?' }));
  assert.match(aiSrv.last.body.system, /- Душа, L2: Гитара; результат: 5 занятий; дневной минимум: 15 минут; дней в неделю: 5; статус: done[\s\S]*XP игрока: за спринт 25/);

  // the talk stays with the bot: not in the project's messages, not in a copy of the data
  const exp = JSON.stringify((await call('GET', '/api/export', { token: ownerToken })).json);
  assert.ok(!exp.includes('боюсь сцены') && exp.includes('Гитара'));
  assert.ok(!JSON.stringify((await call('GET', '/api/db/messages', { token: ownerToken })).json).includes('боюсь сцены'));
  assert.ok(JSON.stringify(await db.kvGet('comp:' + DAVID.id)).includes('боюсь сцены'));

  // the owner plays too, with a talk of their own; a player's /end closes the talk, plain text then goes the usual way
  aiScript.push(text('Привет, Alex!'));
  await update(msg(OWNER, { text: '/companion' }));
  assert.match(aiSrv.last.body.system, /Игрок: Alex Owner/);
  await update(msg(OWNER, { text: '/end' }));
  assert.equal((await db.kvGet('comp:' + OWNER.id)).on, false);
  n = tgCalls.length;
  await update(msg(DAVID, { text: '/end' }));
  assert.match(said(n, DAVID.id)[0].params.text, /завершён, я помню его/);
  n = tgCalls.length;
  await update(msg(DAVID, { text: 'ещё вопрос' }));
  assert.doesNotMatch(said(n, DAVID.id)[0].params.text, /по плану/);       // the closed dashboard answers, not the companion
  // coming back: the talk goes on; «Стереть разговор» wipes it and leaves the records of the game
  aiScript.push(text('Мы остановились на гитаре.'));
  await update(msg(DAVID, { text: '/companion' }));
  assert.ok(aiSrv.last.body.messages.length > 4);
  n = tgCalls.length;
  await update({ update_id: ++mid, callback_query: { id: 'cq' + (++mid), from: DAVID, data: 'cm:wipe', message: { message_id: 5100, chat: { id: DAVID.id, type: 'private' } } } });
  assert.match(said(n, DAVID.id)[0].params.text, /Разговор стёрт/);
  assert.deepEqual((await db.kvGet('comp:' + DAVID.id)).turns, []);
  assert.equal((await mine('quests', DAVID.id)).length, 2);
  // an error of Claude is said in words, the message is not lost in the talk
  aiMode = 'badkey';
  n = tgCalls.length;
  await update(msg(DAVID, { text: '/companion' }));
  assert.match(said(n, DAVID.id).pop().params.text, /не принял ключ/);
  aiMode = 'ok';
});

test('notes: a notetaker sends the transcript of a call, the breakdown lands on the meeting and goes to the chat', async () => {
  const notes = require('../src/notes'), clock = require('../src/clock'), db = require('../src/db');
  const put = (path, data, token = ownerToken) => call('PUT', '/api/db/' + path, { token, json: { data } });
  const ev = async (id) => (await db.getDoc('events', id)).data;
  const hook = (json, key = cfg().notesKey) => call('POST', '/hooks/notes/' + key, { json });
  const NINA = { id: 889001, first_name: 'Нина' }, ZED = { id: 889099, first_name: 'Зед' };
  const tz = await clock.appTz();
  await put('projects/p-nt', { name: 'Разборы', status: 'active', order: 91 });
  await put('contacts/jn-889001', { name: 'Нина Ким', projects: ['p-nt'], team: ['p-nt'], rel: 'Команда' });
  await put('chats/c-nt', { tg: '-100889', title: 'Разборы: чат', project: 'p-nt', on: true });
  // the call began twenty minutes ago
  const start = Math.floor((Date.now() - 20 * 60000) / 60000) * 60000, at = clock.parts(start, tz), day = at.d, ymd = day.replace(/-/g, '');
  await put('events/e-nt', { title: 'Планёрка недели', project: 'p-nt', date: day, time: at.t, call: 'other', link: 'https://meet.google.com/abc-defg-hij', team: true });
  const said = [
    { speaker: { display_name: 'Нина Ким' }, text: 'Давайте решим, когда выпускаем анкету для новых участников.', timestamp: '00:00:05' },
    { speaker: { display_name: 'Нина Ким' }, text: 'Я предлагаю пятницу.', timestamp: '00:00:12' },
    { speaker: { display_name: 'Alex Owner' }, text: 'Согласен, в пятницу. Я подготовлю текст приглашения до среды.', timestamp: '00:00:20' },
  ];
  const answer = { short: 'Обсудили запуск анкеты и договорились о пятнице.', topics: [{ t: 'Запуск анкеты', d: 'Нина предложила пятницу, Алекс согласился.' }],
    decisions: ['Анкета выходит в пятницу'], tasks: [{ who: 'Алекс', what: 'Подготовить текст приглашения', when: 'до среды' }], open: [] };

  // a wrong address and an empty body are refused
  assert.equal((await hook({ transcript: said }, 'nope')).status, 404);
  assert.equal((await hook({ meeting_title: 'Пусто' })).status, 422);

  // Fathom's shape: the meeting is found by the room of the call, Claude writes the breakdown
  aiScript.push({ content: [{ type: 'text', text: 'Вот разбор:\n' + JSON.stringify(answer) }] });
  let n = tgCalls.length;
  const r = await hook({ recording_id: 77, meeting_title: 'Weekly', meeting_url: 'https://meet.google.com/abc-defg-hij?authuser=0', share_url: 'https://fathom.video/share/x',
    recording_start_time: new Date(start + 90000).toISOString(), transcript: said, default_summary: { template_name: 'general', markdown_formatted: '## Summary\nWe agreed on Friday.' } });
  assert.equal(r.status, 202);
  await notes.idle();
  assert.match(aiSrv.last.body.system, /расшифровку рабочего созвона/);
  assert.match(aiSrv.last.body.messages[0].content, /Встреча: Планёрка недели[\s\S]*Нина Ким: Давайте решим[^\n]*Я предлагаю пятницу\.\nAlex Owner: Согласен/);
  let note = (await ev('e-nt')).notes[day];
  assert.deepEqual([note.short, note.topics, note.decisions, note.tasks, note.src, note.ai, note.tr, note.url], [answer.short, answer.topics, answer.decisions, answer.tasks, 'Fathom', true, true, 'https://fathom.video/share/x']);
  assert.match((await db.getDoc('transcripts', 'e-nt__' + ymd)).data.text, /^Нина Ким: Давайте решим/);
  // the work chat gets the short text with a button to the bot; the owner gets a button into the app
  const sent = () => sinceMark(n, 'sendMessage').map((c) => c.params), to = (id) => sent().filter((x) => String(x.chat_id) === String(id));
  const inChat = to('-100889')[0];
  assert.match(inChat.text, /Разбор созвона <b>Планёрка недели<\/b> · Разборы[\s\S]*договорились о пятнице[\s\S]*<b>Решили<\/b>\n• Анкета выходит в пятницу[\s\S]*<b>Алекс<\/b>: Подготовить текст приглашения \(до среды\)/);
  assert.deepEqual(inChat.reply_markup.inline_keyboard[0][0], { text: 'Открыть разбор', url: 'https://t.me/prooloog_test_bot?start=nt_e-nt_' + ymd });
  assert.deepEqual(to(OWNER.id)[0].reply_markup.inline_keyboard[0][0], { text: 'Открыть разбор', web_app: { url: 'https://prooloog.test/?open=ev-e-nt&day=' + day } });
  assert.equal(to(NINA.id).length, 0, 'the team reads it in the work chat');

  // the button of the chat: a person of the team reads the whole breakdown at the bot, a stranger does not
  n = tgCalls.length;
  await update(msg(NINA, { text: '/start nt_e-nt_' + ymd }));
  assert.match(to(NINA.id).map((x) => x.text).join('\n'), /<b>Запуск анкеты<\/b>\nНина предложила пятницу[\s\S]*<b>Кто что делает<\/b>/);
  assert.equal(to(NINA.id).pop().reply_markup, undefined);
  await update(msg(ZED, { text: '/start nt_e-nt_' + ymd }));
  assert.match(to(ZED.id).pop().text, /видят участники проекта/);
  assert.doesNotMatch(to(ZED.id).map((x) => x.text).join('\n'), /пятниц/);
  await update(msg(OWNER, { text: '/start nt_e-nt_' + ymd }));
  assert.equal(to(OWNER.id).pop().reply_markup.inline_keyboard[0][0].web_app.url, 'https://prooloog.test/?open=ev-e-nt&day=' + day);

  // the transcript is read from the page by those who see the project; a stranger's session sees nothing
  const tr = await call('GET', '/api/events/e-nt/notes/' + day + '/transcript', { token: ownerToken });
  assert.match(tr.json.text, /Alex Owner: Согласен/);
  assert.equal((await call('GET', '/api/events/e-nt/notes/' + day + '/transcript')).status, 401);

  // pasted by hand; Claude answers with something unreadable: the words are kept, the owner hears that there is no breakdown
  n = tgCalls.length;
  const text = 'Нина: переносим запуск анкеты на понедельник, потому что форма ещё не готова.\nАлекс: хорошо, понедельник.';
  assert.deepEqual((await call('POST', '/api/events/e-nt/notes', { token: ownerToken, json: { date: day, text: 'мало' } })).json.ok, false);
  assert.equal((await call('POST', '/api/events/e-nt/notes', { token: ownerToken, json: { date: day, text } })).status, 202);
  await notes.idle();
  note = (await ev('e-nt')).notes[day];
  assert.deepEqual([note.short, note.wait, note.tr], ['', 'unreadable', true]);
  assert.match(to(OWNER.id).pop().text, /разбор не получился/);
  assert.equal(to('-100889').length, 0);
  // «Сделать разбор заново» works from the kept words
  aiScript.push({ content: [{ type: 'text', text: JSON.stringify({ short: 'Запуск анкеты перенесли на понедельник.', topics: [], decisions: ['Запуск в понедельник'], tasks: [], open: ['Кто доделывает форму'] }) }] });
  assert.equal((await call('POST', '/api/events/e-nt/notes', { token: ownerToken, json: { date: day, redo: true } })).status, 202);
  await notes.idle();
  note = (await ev('e-nt')).notes[day];
  assert.deepEqual([note.short, note.open], ['Запуск анкеты перенесли на понедельник.', ['Кто доделывает форму']]);
  assert.match(aiSrv.last.body.messages[0].content, /переносим запуск анкеты на понедельник/);

  // a transcript that fits no meeting waits for the owner's word
  n = tgCalls.length;
  aiScript.push({ content: [{ type: 'text', text: JSON.stringify(answer) }] });
  assert.equal((await hook({ source: 'Zapier', title: 'Совсем другое', link: 'https://meet.google.com/zzz-zzzz-zzz', start: new Date(start + 5 * 3600000).toISOString(), transcript: text })).status, 202);
  await notes.idle();
  const ask = to(OWNER.id).pop();
  assert.match(ask.text, /Пришла расшифровка созвона «Совсем другое» из Zapier, но встречи на это время в календаре нет/);
  const btn = ask.reply_markup.inline_keyboard.flat().find((b) => b.callback_data.endsWith(':e-nt:' + ymd));
  assert.ok(btn, 'the meeting nearby is offered');
  await update(tap(OWNER, btn.callback_data));
  note = (await ev('e-nt')).notes[day];
  assert.deepEqual([note.short, note.src], [answer.short, 'Zapier']);
  await update(tap(OWNER, btn.callback_data));
  assert.match(lastSay().params.text, /уже нет/);

  // the breakdown and the words are removed together
  assert.deepEqual((await call('DELETE', '/api/events/e-nt/notes/' + day, { token: ownerToken })).json, { ok: true });
  assert.equal((await ev('e-nt')).notes[day], undefined);
  assert.equal(await db.getDoc('transcripts', 'e-nt__' + ymd), null);
});

test('a document the team answers: a file to the bot, a message to the work chat, «Согласен» and «Хочу уточнить» on its page', async () => {
  const db = require('../src/db');
  const GID = -1001234500999, CH = 'g1001234500999';
  await db.setDoc('chats', CH, { tg: GID, title: 'Команда блога', kind: 'supergroup', project: 'p-blog', on: true, collect: 'ask' });
  const md = '# Оффер: приложение\n\nПервая версия за **4 недели** и 4 000 $.\n\n## Этапы\n\n| Этап | Срок |\n| --- | --- |\n| Основа | Неделя 1 |\n\n- [ ] Список чатов\n';
  tgFiles['files/OFFERFILE1'] = Buffer.from(md);
  const file = (cap, id) => msg(OWNER, { document: { file_id: id || 'OFFERFILE1', file_name: 'offer.md', mime_type: 'text/markdown', file_size: Buffer.byteLength(md) }, caption: cap });
  const to = (id, n) => sinceMark(n, 'sendMessage').map((c) => c.params).filter((p) => String(p.chat_id) === String(id));
  const buttons = (p) => ((p.reply_markup && p.reply_markup.inline_keyboard) || []).flat();

  // without a project the bot asks for one; with a project it keeps the text and shows what the chat will get
  let n = tgCalls.length;
  await update(file('/offer'));
  assert.match(to(OWNER.id, n).pop().text, /К какому проекту относится документ/);
  await update(file('/offer зюзюка'));
  assert.match(lastSay().params.text, /Не нашёл проект «зюзюка»/);
  assert.equal((await db.listDocs('offers')).length, 0);
  n = tgCalls.length;
  await update(file('/offer блог'));
  const card = to(OWNER.id, n).pop();
  assert.match(card.text, /Документ <b>«Оффер: приложение»<\/b> сохранён в проекте <b>Личный блог<\/b>/);
  assert.match(card.text, /<blockquote><b>Оффер: приложение<\/b>\n\nПервая версия за 4 недели и 4 000 \$\.\n\nОткройте документ кнопкой ниже/);
  const doc = (await db.listDocs('offers'))[0], token = doc.data.token;
  assert.match(token, /^[A-Za-z0-9_-]{16}$/);
  assert.deepEqual([doc.data.project, doc.data.title, doc.data.md], ['p-blog', 'Оффер: приложение', md.trim()]);
  assert.equal(buttons(card).find((b) => b.web_app).web_app.url, 'https://prooloog.test/o/' + token);
  const sendBtn = buttons(card).find((b) => /^of:s:/.test(b.callback_data || ''));
  assert.equal(sendBtn.text, 'Отправить в чат «Команда блога»');
  assert.equal(sendBtn.callback_data, 'of:s:' + doc.id + ':' + CH);

  // the work chat gets the message with a button that leads to the bot
  n = tgCalls.length;
  await update(tap(OWNER, sendBtn.callback_data));
  const inChat = to(GID, n);
  assert.equal(inChat.length, 1);
  assert.match(inChat[0].text, /^<b>Оффер: приложение<\/b>\n\nПервая версия/);
  assert.deepEqual(buttons(inChat[0]), [{ text: 'Открыть документ', url: 'https://t.me/prooloog_test_bot?start=of_' + token }]);
  assert.match(to(OWNER.id, n).pop().text, /Отправил «Оффер: приложение» в чат «Команда блога»/);
  assert.equal((await db.getDoc('offers', doc.id)).data.sent.length, 1);
  // a chat of another project is not a place for it
  await db.setDoc('chats', 'g1001234500998', { tg: -1001234500998, title: 'Чужой', project: 'p-india', on: true });
  n = tgCalls.length;
  await update(tap(OWNER, 'of:s:' + doc.id + ':g1001234500998'));
  assert.equal(to(-1001234500998, n).length, 0);

  // anybody with the link opens it through the bot; outside Telegram the page gives away only the title
  const NINA = { id: 777301, first_name: 'Нина', last_name: 'Ким', username: 'nina_kim' };
  n = tgCalls.length;
  await update(msg(NINA, { text: '/start of_' + token }));
  const hello = to(NINA.id, n).pop();
  assert.match(hello.text, /^<b>Оффер: приложение<\/b>/);
  assert.equal(buttons(hello)[0].web_app.url, 'https://prooloog.test/o/' + token);
  await update(msg(NINA, { text: '/start of_AAAAAAAAAAAAAAAA' }));
  assert.match(lastSay().params.text, /больше не доступен/);
  assert.match((await call('GET', '/o/' + token)).text, /Ваш ответ/);
  const open = await call('GET', '/api/offer/' + token);
  assert.deepEqual(open.json, { title: 'Оффер: приложение', app: 'Prooloog', bot: 'prooloog_test_bot', start: 'of_' + token });
  assert.equal((await call('POST', '/api/offer/' + token + '/me', { json: {} })).status, 401);
  assert.equal((await call('POST', '/api/offer/' + token + '/me', { json: { initData: initData(NINA, 0, '999:OTHER') } })).status, 401);
  assert.equal((await call('POST', '/api/offer/AAAAAAAAAAAAAAAA/me', { json: { initData: initData(NINA) } })).status, 404);
  const me = await call('POST', '/api/offer/' + token + '/me', { json: { initData: initData(NINA) } });
  assert.deepEqual([me.json.title, me.json.md, me.json.project, me.json.user.name, me.json.mine], ['Оффер: приложение', md.trim(), 'Личный блог', 'Нина Ким', { yes: '', asks: [] }]);

  // a question: kept on the document, saved to the project's messages for review, told to those who run the project
  const say = (j) => call('POST', '/api/offer/' + token + '/answer', { json: Object.assign({ initData: initData(NINA) }, j) });
  assert.equal((await say({ kind: 'maybe' })).status, 400);
  assert.equal((await say({ kind: 'ask', text: ' ' })).status, 400);
  n = tgCalls.length;
  const before = (await db.listDocs('messages')).length;
  const asked = await say({ kind: 'ask', text: '  Что входит   в поддержку?\n\n\n\nИ <b>сроки</b>  ' });
  assert.equal(asked.status, 200);
  assert.deepEqual(asked.json.mine.asks.map((a) => a.text), ['Что входит в поддержку?\n\nИ <b>сроки</b>']);
  const news = to(OWNER.id, n).pop();
  assert.match(news.text, /<b>Нина Ким<\/b> \(@nina_kim\) хочет уточнить по документу «Оффер: приложение»:\n<blockquote>Что входит в поддержку\?\n\nИ &lt;b&gt;сроки&lt;\/b&gt;<\/blockquote>\nОтветить: @nina_kim/);
  let msgs = (await db.listDocs('messages')).filter((d) => d.data.src === 'offer');
  assert.equal((await db.listDocs('messages')).length, before + 1);
  assert.deepEqual([msgs[0].data.project, msgs[0].data.review, msgs[0].data.from], ['p-blog', 'pending', 'Нина Ким (@nina_kim)']);
  assert.match(msgs[0].data.text, /^Вопрос по документу «Оффер: приложение»: Что входит/);
  // the same question tapped twice is one question
  await say({ kind: 'ask', text: 'Что входит в поддержку?\n\nИ <b>сроки</b>' });
  assert.equal((await db.getDoc('offers', doc.id)).data.answers.length, 1);

  // agreement is said once
  n = tgCalls.length;
  const yes = await say({ kind: 'yes' });
  assert.ok(yes.json.mine.yes);
  assert.match(to(OWNER.id, n).pop().text, /<b>Нина Ким<\/b> \(@nina_kim\): согласен с условиями документа «Оффер: приложение»\./);
  n = tgCalls.length;
  assert.equal((await say({ kind: 'yes' })).json.mine.yes, yes.json.mine.yes);
  assert.equal(to(OWNER.id, n).length, 0);
  assert.equal((await db.getDoc('offers', doc.id)).data.answers.length, 2);
  msgs = (await db.listDocs('messages')).filter((d) => d.data.src === 'offer');
  assert.equal(msgs.length, 2);
  // the owner answering their own document hears nothing about it
  n = tgCalls.length;
  assert.equal((await call('POST', '/api/offer/' + token + '/answer', { json: { initData: initData(OWNER), kind: 'yes' } })).status, 200);
  assert.equal(to(OWNER.id, n).length, 0);

  // «/offer»: the documents with their counts; «Ответы»: who said what
  n = tgCalls.length;
  await update(msg(OWNER, { text: '/offer' }));
  const listed = to(OWNER.id, n).pop();
  assert.match(listed.text, /• <b>Оффер: приложение<\/b>, Личный блог: согласны 2, вопросов 1/);
  assert.equal(buttons(listed)[0].callback_data, 'of:c:' + doc.id);
  await update(tap(OWNER, 'of:a:' + doc.id));
  assert.match(lastSay().params.text, /<b>Согласны \(2\):<\/b>\n• Нина Ким \(@nina_kim\)\n• Alex Owner \(@alex_owner\)\n\n<b>Вопросы \(1\):<\/b>\n• Нина Ким \(@nina_kim\): Что входит в поддержку\? И &lt;b&gt;сроки&lt;\/b&gt;/);

  // the words for the chat can be one's own: the caption from its second line
  n = tgCalls.length;
  await update(file('/offer блог\nКоллеги, это условия <разработки>.'));
  assert.match(to(OWNER.id, n).pop().text, /<blockquote>Коллеги, это условия &lt;разработки&gt;\.\n\nОткройте документ кнопкой ниже/);
  const second = (await db.listDocs('offers')).find((d) => d.id !== doc.id);

  // somebody without the project's reins neither adds nor sends
  const VERA = { id: 777302, first_name: 'Вера', username: 'vera_ed' };
  await db.upsertMember(String(VERA.id), 'vera_ed', 'Вера', 'editor');
  await db.setMemberAccess(String(VERA.id), 'editor', ['p-blog']);
  n = tgCalls.length;
  await update(Object.assign(file('/offer блог'), { message: Object.assign(file('/offer блог').message, { from: VERA, chat: { id: VERA.id, type: 'private' } }) }));
  assert.match(to(VERA.id, n).pop().text, /Это делают координаторы проекта/);
  await update(tap(VERA, 'of:s:' + doc.id + ':' + CH));
  assert.equal((await db.listDocs('offers')).length, 2);
  assert.equal((await db.getDoc('offers', doc.id)).data.sent.length, 1);

  // deleting asks first; after it the link is closed, the messages of the project stay
  await update(tap(OWNER, 'of:d:' + second.id));
  assert.match(lastSay().params.text, /Удалить документ «Оффер: приложение» вместе с ответами\?/);
  assert.ok(await db.getDoc('offers', second.id));
  await update(tap(OWNER, 'of:D:' + second.id));
  assert.equal(await db.getDoc('offers', second.id), null);
  assert.equal((await call('GET', '/api/offer/' + second.data.token)).status, 404);
  await update(tap(OWNER, 'of:D:' + doc.id));
  assert.equal((await call('POST', '/api/offer/' + token + '/me', { json: { initData: initData(NINA) } })).status, 404);
  assert.equal((await db.listDocs('messages')).filter((d) => d.data.src === 'offer').length, 3);
  await db.removeMember(String(VERA.id));
});

test('a document waits for its hour: «Отправить позже», the hour by a button or in words, the pass that sends it', async () => {
  const db = require('../src/db'), offer = require('../src/offer'), clock = require('../src/clock');
  const GID = -1001234500777, CH = 'g1001234500777';
  await db.setDoc('chats', CH, { tg: GID, title: 'Утренний чат', kind: 'supergroup', project: 'p-blog', on: true, collect: 'ask' });
  tgFiles['files/LATERFILE'] = Buffer.from('# Оффер на утро\n\nУсловия подключения.\n');
  const to = (id, n) => sinceMark(n, 'sendMessage').map((c) => c.params).filter((p) => String(p.chat_id) === String(id));
  const buttons = (p) => ((p.reply_markup && p.reply_markup.inline_keyboard) || []).flat();
  const later = async (id) => (await db.getDoc('offers', id)).data.later || [];

  // what people write about the hour, by the clock of the dashboard
  const tz = 'Asia/Tbilisi', night = Date.parse('2026-11-29T21:44:00Z'); // 01:44 on the 30th in Tbilisi
  const at = (t) => { const ms = offer.parseWhen(t, tz, night); return ms ? clock.parts(ms, tz).d + ' ' + clock.parts(ms, tz).t : null; };
  assert.deepEqual(['9', '09.30', 'в 9 утра', 'Утром.', '7 вечера', 'завтра 10:00', '01.12 09:30', '3 декабря в 9', 'через час', 'через 40 минут'].map(at),
    ['2026-11-30 09:00', '2026-11-30 09:30', '2026-11-30 09:00', '2026-11-30 09:00', '2026-11-30 19:00', '2026-12-01 10:00', '2026-12-01 09:30', '2026-12-03 09:00', '2026-11-30 02:44', '2026-11-30 02:24']);
  assert.deepEqual(['1:00', 'сегодня 1:30', '25:00', 'привет', '29.11 9:00', '31.02 9:00', 'завтра', '15 января 10:00'].map(at),
    ['2026-12-01 01:00', null, null, null, null, null, null, null], 'the nearest such hour; the past, nonsense and more than 30 days ahead are refused');

  let n = tgCalls.length;
  await update(msg(OWNER, { document: { file_id: 'LATERFILE', file_name: 'offer.md', mime_type: 'text/markdown', file_size: 40 }, caption: '/offer блог' }));
  const card = to(OWNER.id, n).pop(), doc = (await db.listDocs('offers')).find((d) => d.data.title === 'Оффер на утро');
  assert.match(card.text, /сразу или в назначенное время/);
  const laterBtn = buttons(card).find((b) => /^of:l:/.test(b.callback_data || ''));
  assert.deepEqual([laterBtn.text, laterBtn.callback_data], ['Позже в чат «Утренний чат»', 'of:l:' + doc.id + ':' + CH], 'the project has two work chats: the button names its chat');

  // «Отправить позже»: the bot asks when, with buttons for the nearest morning hours
  n = tgCalls.length;
  await update(tap(OWNER, laterBtn.callback_data));
  const ask = to(OWNER.id, n).pop();
  assert.match(ask.text, /Когда отправить «Оффер на утро» в чат «Утренний чат»\?/);
  assert.deepEqual(buttons(ask).map((b) => b.callback_data), ['h9', 'h10', 'h12', 'h18', 'p60'].map((c) => 'of:t:' + doc.id + ':' + CH + ':' + c).concat(['x']));
  assert.match(buttons(ask)[0].text, /^(Сегодня|Завтра) в 09:00$/);
  // words that are not an hour: the bot says how to write it and keeps waiting
  await update(msg(OWNER, { text: 'когда-нибудь' }));
  assert.match(lastSay().params.text, /Не понял время/);
  assert.equal((await later(doc.id)).length, 0);
  assert.equal((await db.listDocs('messages')).filter((d) => d.data.text === 'когда-нибудь').length, 0, 'the line was not taken for a note');
  // the hour in words
  n = tgCalls.length;
  const before = Date.now();
  await update(msg(OWNER, { text: 'через 2 часа' }));
  let plan = await later(doc.id);
  assert.equal(plan.length, 1);
  assert.deepEqual([plan[0].chat, plan[0].tg], [CH, String(OWNER.id)]);
  const due = Date.parse(plan[0].at);
  assert.ok(due > before + 2 * 3600000 - 60000 && due <= Date.now() + 2 * 3600000 && due % 60000 === 0, 'two hours ahead, by the whole minute');
  const set = to(OWNER.id, n).pop();
  assert.match(set.text, /⏳ Отправлю «Оффер на утро» в чат «Утренний чат» <b>(сегодня|завтра), \d+ [а-я]+ в \d\d:\d\d \(UTC[+−]\d+(:\d\d)?\)<\/b>/);
  assert.deepEqual(buttons(set).map((b) => b.callback_data), ['of:x:' + doc.id + ':' + CH, 'of:l:' + doc.id + ':' + CH]);
  assert.equal(to(GID, n).length, 0, 'nothing goes to the chat yet');
  // the next line of text is an ordinary one again
  assert.deepEqual(await db.getState(OWNER.id), {});

  // the card and the list show the plan
  n = tgCalls.length;
  await update(tap(OWNER, 'of:c:' + doc.id));
  const card2 = to(OWNER.id, n).pop();
  assert.match(card2.text, /⏳ Отложенная отправка: чат «Утренний чат» — /);
  assert.ok(buttons(card2).some((b) => b.callback_data === 'of:x:' + doc.id + ':' + CH && b.text === 'Отменить отправку в «Утренний чат»'));
  assert.ok(buttons(card2).some((b) => b.callback_data === 'of:l:' + doc.id + ':g1001234500999'), 'the other chat can still get its hour');
  assert.ok(!buttons(card2).some((b) => b.callback_data === 'of:l:' + doc.id + ':' + CH));
  await update(msg(OWNER, { text: '/offer' }));
  assert.match(lastSay().params.text, /<b>Оффер на утро<\/b>, Личный блог: согласны 0, вопросов 0, отправка в чат /);

  // before the hour the pass sends nothing; at the hour it sends once and tells the one who set it
  n = tgCalls.length;
  assert.equal(await offer.sendDue(due - 1000), 0);
  assert.equal(to(GID, n).length, 0);
  assert.equal(await offer.sendDue(due + 1000), 1);
  const inChat = to(GID, n);
  assert.equal(inChat.length, 1);
  assert.match(inChat[0].text, /^<b>Оффер на утро<\/b>\n\nУсловия подключения\./);
  assert.deepEqual(buttons(inChat[0]), [{ text: 'Открыть документ', url: 'https://t.me/prooloog_test_bot?start=of_' + doc.data.token }]);
  assert.match(to(OWNER.id, n).pop().text, /^Отправил «Оффер на утро» в чат «Утренний чат», как было назначено\. Ответы/);
  let kept = (await db.getDoc('offers', doc.id)).data;
  assert.deepEqual([kept.later.length, kept.sent.length, kept.sent[0].later], [0, 1, true]);
  assert.equal(await offer.sendDue(due + 60000), 0, 'never twice');
  assert.equal(to(GID, n).length, 1);

  // the hour by a button; «Отменить отправку» drops it
  await update(tap(OWNER, 'of:t:' + doc.id + ':' + CH + ':h9'));
  plan = await later(doc.id);
  assert.equal(clock.parts(Date.parse(plan[0].at), await clock.appTz()).t, '09:00');
  assert.ok(Date.parse(plan[0].at) > Date.now() && Date.parse(plan[0].at) <= Date.now() + 864e5);
  // a new hour for the same chat replaces the old one
  await update(tap(OWNER, 'of:t:' + doc.id + ':' + CH + ':p60'));
  plan = await later(doc.id);
  assert.equal(plan.length, 1);
  n = tgCalls.length;
  await update(tap(OWNER, 'of:x:' + doc.id + ':' + CH));
  assert.match(to(OWNER.id, n).pop().text, /Отложенную отправку «Оффер на утро» в чат «Утренний чат» отменил/);
  assert.equal((await later(doc.id)).length, 0);
  assert.equal(await offer.sendDue(Date.parse(plan[0].at) + 1000), 0);
  assert.equal(to(GID, n).length, 0);

  // sent by hand before the hour: the plan for this chat is dropped, the message does not go twice
  await update(tap(OWNER, 'of:t:' + doc.id + ':' + CH + ':p60'));
  plan = await later(doc.id);
  n = tgCalls.length;
  await update(tap(OWNER, 'of:s:' + doc.id + ':' + CH));
  assert.equal(to(GID, n).length, 1);
  assert.match(to(OWNER.id, n).pop().text, /Отложенную отправку в этот чат снял/);
  assert.equal(await offer.sendDue(Date.parse(plan[0].at) + 1000), 0);
  assert.equal(to(GID, n).length, 1);

  // the server slept through the hour: a little late it still sends and says so, six hours late it does not send
  await update(tap(OWNER, 'of:t:' + doc.id + ':' + CH + ':p60'));
  plan = await later(doc.id);
  n = tgCalls.length;
  assert.equal(await offer.sendDue(Date.parse(plan[0].at) + 20 * 60000), 1);
  assert.match(to(OWNER.id, n).pop().text, /С опозданием на 20 мин: в назначенное время сервер не работал/);
  await update(tap(OWNER, 'of:t:' + doc.id + ':' + CH + ':p60'));
  plan = await later(doc.id);
  n = tgCalls.length;
  assert.equal(await offer.sendDue(Date.parse(plan[0].at) + 7 * 3600000), 0);
  assert.equal(to(GID, n).length, 0);
  const missed = to(OWNER.id, n).pop();
  assert.match(missed.text, /Отложенную отправку «Оффер на утро» в чат «Утренний чат» не выполнил: в назначенное время .* сервер не работал/);
  assert.deepEqual(buttons(missed).map((b) => b.callback_data), ['of:c:' + doc.id]);
  assert.equal((await later(doc.id)).length, 0);

  // the chat left the project meanwhile: nothing is sent, the one who set the hour is told
  await update(tap(OWNER, 'of:t:' + doc.id + ':' + CH + ':p60'));
  plan = await later(doc.id);
  await db.setDoc('chats', CH, { tg: GID, title: 'Утренний чат', kind: 'supergroup', project: 'p-blog', on: false, collect: 'ask' });
  n = tgCalls.length;
  assert.equal(await offer.sendDue(Date.parse(plan[0].at) + 1000), 0);
  assert.equal(to(GID, n).length, 0);
  assert.match(to(OWNER.id, n).pop().text, /не выполнил: чат больше не привязан к проекту/);
  await update(tap(OWNER, 'of:l:' + doc.id + ':' + CH));
  assert.equal((await later(doc.id)).length, 0);
  assert.deepEqual(await db.getState(OWNER.id), {});

  // a deleted document takes its plan with it
  await db.setDoc('chats', CH, { tg: GID, title: 'Утренний чат', kind: 'supergroup', project: 'p-blog', on: true, collect: 'ask' });
  await update(tap(OWNER, 'of:t:' + doc.id + ':' + CH + ':p60'));
  plan = await later(doc.id);
  await update(tap(OWNER, 'of:d:' + doc.id));
  assert.match(lastSay().params.text, /Отложенная отправка в чат отменится/);
  await update(tap(OWNER, 'of:D:' + doc.id));
  n = tgCalls.length;
  assert.equal(await offer.sendDue(Date.parse(plan[0].at) + 1000), 0);
  assert.equal(to(GID, n).length, 0);
  assert.equal(await db.getDoc('offers', doc.id), null);
  await db.deleteDoc('chats', CH);
});

test('an invoice for a client: «/invoice проект», a link to forward, «Я оплатил(а)» with the number of the transfer', async () => {
  const db = require('../src/db');
  const md = '# Счёт INV-1\n\n**К оплате: 100 USD**, через MoneyGram.\n\n| № | Работа | USD |\n| --- | --- | --- |\n| 1 | Правки | 100 |\n';
  tgFiles['files/INVFILE1'] = Buffer.from(md);
  const file = (cap) => msg(OWNER, { document: { file_id: 'INVFILE1', file_name: 'invoice.md', mime_type: 'text/markdown', file_size: Buffer.byteLength(md) }, caption: cap });
  const to = (id, n) => sinceMark(n, 'sendMessage').map((c) => c.params).filter((p) => String(p.chat_id) === String(id));
  const buttons = (p) => ((p.reply_markup && p.reply_markup.inline_keyboard) || []).flat();

  let n = tgCalls.length;
  await update(file('/invoice'));
  assert.match(to(OWNER.id, n).pop().text, /К какому проекту относится счёт\? Пришли файл ещё раз с подписью: \/invoice название проекта/);
  n = tgCalls.length;
  await update(file('/invoice блог'));
  const card = to(OWNER.id, n).find((p) => /сохранён в проекте/.test(p.text));
  const doc = (await db.listDocs('offers')).find((d) => d.data.kind === 'invoice'), token = doc.data.token;
  assert.equal(doc.data.title, 'Счёт INV-1');
  assert.match(card.text, /Счёт <b>«Счёт INV-1»<\/b> сохранён в проекте <b>Личный блог<\/b>/);
  assert.ok(card.text.includes('https://t.me/prooloog_test_bot?start=of_' + token), 'the card gives the link to forward');
  assert.equal(buttons(card).find((b) => b.web_app).text, 'Открыть счёт');
  // an invoice for a service shares no budget and has no hosts: «Страница ведущего» is there only when its project has a meeting to tie it to
  assert.equal(buttons(card).some((b) => b.text === 'Страница ведущего'), (await db.listDocs('events')).some((e) => e.data.project === doc.data.project));
  // the money it waits for is planned income of the project
  assert.match(lastSay().params.text, /В бюджет проекта добавил плановый доход: <b>100 USD<\/b>/);
  const planned = await db.getDoc('money', doc.data.money);
  assert.deepEqual([planned.data.kind, planned.data.amount, planned.data.cur, planned.data.plan, planned.data.project, planned.data.title, planned.data.invoice],
    ['in', 100, 'USD', true, 'p-blog', 'Счёт «Счёт INV-1»', doc.id]);

  // the client opens it through the bot; outside Telegram the page learns it is an invoice
  const LENA = { id: 777311, first_name: 'Лена', username: 'lena_client' };
  n = tgCalls.length;
  await update(msg(LENA, { text: '/start of_' + token }));
  const hello = to(LENA.id, n).pop();
  assert.match(hello.text, /^<b>Счёт INV-1<\/b>\n\nК оплате: 100 USD, через MoneyGram\.\n\nСчёт открывается прямо здесь/);
  assert.equal(buttons(hello)[0].text, 'Открыть счёт');
  assert.equal((await call('GET', '/api/offer/' + token)).json.kind, 'invoice');
  const me = await call('POST', '/api/offer/' + token + '/me', { json: { initData: initData(LENA) } });
  assert.deepEqual([me.json.kind, me.json.mine.paid], ['invoice', []]);

  // an invoice is paid, not agreed with; the number of the transfer is required
  const say = (j) => call('POST', '/api/offer/' + token + '/answer', { json: Object.assign({ initData: initData(LENA) }, j) });
  assert.equal((await say({ kind: 'yes' })).status, 400);
  assert.equal((await say({ kind: 'paid', text: ' ' })).status, 400);
  n = tgCalls.length;
  const paid = await say({ kind: 'paid', text: '  12345678,   100 USD ' });
  assert.equal(paid.status, 200);
  assert.deepEqual(paid.json.mine.paid.map((p) => p.text), ['12345678, 100 USD']);
  assert.match(to(OWNER.id, n).pop().text, /<b>Лена<\/b> \(@lena_client\) отметил\(а\) оплату счёта «Счёт INV-1»:\n<blockquote>12345678, 100 USD<\/blockquote>\nПроверь поступление/);
  const kept = (await db.listDocs('messages')).filter((d) => d.data.src === 'offer' && /Оплатил\(а\) счёт/.test(d.data.text));
  assert.deepEqual(kept.map((d) => [d.data.project, d.data.review, d.data.text]), [['p-blog', 'pending', 'Оплатил(а) счёт «Счёт INV-1»: 12345678, 100 USD']]);
  await say({ kind: 'paid', text: '12345678, 100 USD' }); // a double tap
  assert.equal((await db.getDoc('offers', doc.id)).data.answers.length, 1);
  // an offer still takes no «paid»
  const off = await db.setDoc('offers', 'of00000000aa', { project: 'p-blog', title: 'О', md: '# О', token: 'BBBBBBBBBBBBBBBB', at: new Date().toISOString(), sent: [], answers: [] });
  assert.equal((await call('POST', '/api/offer/BBBBBBBBBBBBBBBB/answer', { json: { initData: initData(LENA), kind: 'paid', text: '123' } })).status, 400);
  await db.deleteDoc('offers', off.id);

  // the list and the answers speak of payment
  n = tgCalls.length;
  await update(msg(OWNER, { text: '/invoice' }));
  assert.match(to(OWNER.id, n).pop().text, /• Счёт <b>Счёт INV-1<\/b>, Личный блог: оплата отмечена, вопросов 0/);
  await update(tap(OWNER, 'of:a:' + doc.id));
  assert.match(lastSay().params.text, /<b>Отметки об оплате \(1\):<\/b>\n• Лена \(@lena_client\): 12345678, 100 USD/);

  // a sum written with a sign and spaces is read too; without «К оплате» nothing goes to the budget
  const offer = require('../src/offer');
  const due = (md) => offer.due(md);
  assert.deepEqual(due('**К оплате:** 1 250,50 €'), { amount: 1250.5, cur: 'EUR' });
  assert.equal(due('# Счёт\n\nИтого 100 USD'), null);

  // deleting the invoice takes back the planned income
  await update(tap(OWNER, 'of:d:' + doc.id));
  assert.match(lastSay().params.text, /Удалить счёт «Счёт INV-1» вместе с ответами\? .* Плановый доход по счёту уйдёт из бюджета\./);
  await update(tap(OWNER, 'of:D:' + doc.id));
  assert.equal(await db.getDoc('offers', doc.id), null);
  assert.equal(await db.getDoc('money', doc.data.money), null);
});

test('an invoice paid in Telegram Stars: the button, the check before payment, the text «После оплаты», a refund when the invoice is gone', async () => {
  const db = require('../src/db'), offer = require('../src/offer');
  const md = '# Билет на эфир\n\nИнтервью в Zoom.\n\n**К оплате: 12 USD**\n\nОплата звёздами: 1 000 ⭐\n\n## После оплаты\n\nСсылка на эфир: [Zoom](https://zoom.us/j/123)\nНачало в 10:00.\n';
  assert.deepEqual([offer.stars(md), offer.stars('# Счёт\n\nК оплате: 5 USD'), offer.stars('Оплата звёздами: 0')], [1000, 0, 0]);
  assert.equal(offer.after(md), 'Ссылка на эфир: [Zoom](https://zoom.us/j/123)\nНачало в 10:00.');
  assert.doesNotMatch(offer.shown(md), /После оплаты|zoom\.us/);
  tgFiles['files/STARFILE1'] = Buffer.from(md);
  const to = (id, n) => sinceMark(n, 'sendMessage').map((c) => c.params).filter((p) => String(p.chat_id) === String(id));
  let n = tgCalls.length;
  await update(msg(OWNER, { document: { file_id: 'STARFILE1', file_name: 'bilet.md', mime_type: 'text/markdown', file_size: Buffer.byteLength(md) }, caption: '/invoice блог' }));
  assert.ok(to(OWNER.id, n).some((p) => /Оплата звёздами включена: 1000 ⭐\. После такой оплаты я сам отправлю человеку раздел «После оплаты»/.test(p.text)), 'the card says Stars are on');
  const doc = (await db.listDocs('offers')).find((d) => d.data.title === 'Билет на эфир'), token = doc.data.token;

  // the page: the price in Stars, and nothing of what is sent after the payment
  const VERA = { id: 777412, first_name: 'Вера', username: 'vera_guest' };
  n = tgCalls.length;
  await update(msg(VERA, { text: '/start of_' + token }));
  assert.match(to(VERA.id, n).pop().text, /Оплатить можно и звёздами Telegram: кнопка в конце счёта\./);
  const me = await call('POST', '/api/offer/' + token + '/me', { json: { initData: initData(VERA) } });
  assert.equal(me.json.stars, 1000);
  assert.doesNotMatch(me.json.md, /После оплаты|zoom\.us/);

  // «Оплатить звёздами»: a Stars invoice for this person
  n = tgCalls.length;
  const link = await call('POST', '/api/offer/' + token + '/stars', { json: { initData: initData(VERA) } });
  assert.equal(link.status, 200);
  assert.match(link.json.link, /^https:\/\/t\.me\/\$fake/);
  const made = sinceMark(n, 'createInvoiceLink')[0].params, payload = 'of:' + doc.id + ':' + VERA.id;
  assert.deepEqual([made.currency, made.provider_token, made.prices, made.payload, made.title], ['XTR', '', [{ label: 'Билет на эфир', amount: 1000 }], payload, 'Билет на эфир']);
  assert.equal((await call('POST', '/api/offer/' + token + '/stars', { json: {} })).status, 401);

  // Telegram asks before taking the Stars: the same price and the same person pass, anything else does not
  const pre = (extra) => update({ update_id: ++mid, pre_checkout_query: Object.assign({ id: 'pcq' + (++mid), from: VERA, currency: 'XTR', total_amount: 1000, invoice_payload: payload }, extra) });
  const answered = async (extra) => { const k = tgCalls.length; await pre(extra); return sinceMark(k, 'answerPreCheckoutQuery')[0].params.ok; };
  assert.equal(await answered({}), true);
  assert.equal(await answered({ total_amount: 1 }), false);
  assert.equal(await answered({ from: OWNER }), false);
  assert.equal(await answered({ invoice_payload: 'of:of0000000000:' + VERA.id }), false);

  // the Stars arrive: the person gets the section «После оплаты», those who run the project hear of it, the page shows it
  const pay = (from, load) => msg(from, { successful_payment: { currency: 'XTR', total_amount: 1000, invoice_payload: load, telegram_payment_charge_id: 'CHARGE-1', provider_payment_charge_id: '' } });
  n = tgCalls.length;
  await update(pay(VERA, payload));
  const got = to(VERA.id, n).pop().text;
  assert.match(got, /^Оплата получена: 1000 ⭐\. Спасибо!\n\n<b>Билет на эфир<\/b>\n\nСсылка на эфир: Zoom: https:\/\/zoom\.us\/j\/123\nНачало в 10:00\.$/);
  assert.match(to(OWNER.id, n).pop().text, /<b>Вера<\/b> \(@vera_guest\) оплатил\(а\) счёт «Билет на эфир» звёздами Telegram: 1000 ⭐\. Раздел «После оплаты» из счёта я уже отправил\./);
  const after = await call('POST', '/api/offer/' + token + '/me', { json: { initData: initData(VERA) } });
  assert.deepEqual(after.json.mine.paid.map((p) => [p.text, p.stars]), [['Звёздами Telegram: 1000 ⭐, платёж CHARGE-1', 1000]]);
  assert.equal((await db.listDocs('messages')).filter((d) => d.data.src === 'offer' && /Оплатил\(а\) счёт «Билет на эфир»: Звёздами Telegram/.test(d.data.text)).length, 1);
  // the same payment delivered twice is kept once
  await update(pay(VERA, payload));
  assert.equal((await db.getDoc('offers', doc.id)).data.answers.length, 1);

  // an invoice without «Оплата звёздами» takes no Stars
  const plainInv = await db.setDoc('offers', 'of00000000ab', { project: 'p-blog', title: 'Счёт', md: '# Счёт\n\nК оплате: 5 USD', token: 'CCCCCCCCCCCCCCCC', kind: 'invoice', at: new Date().toISOString(), sent: [], answers: [] });
  assert.equal((await call('POST', '/api/offer/CCCCCCCCCCCCCCCC/stars', { json: { initData: initData(VERA) } })).status, 400);
  assert.equal((await call('POST', '/api/offer/CCCCCCCCCCCCCCCC/me', { json: { initData: initData(VERA) } })).json.stars, undefined);
  await db.deleteDoc('offers', plainInv.id);

  // /paysupport is answered to anybody; a payment for an invoice that is gone goes back
  n = tgCalls.length;
  await update(msg(VERA, { text: '/paysupport' }));
  assert.match(to(VERA.id, n).pop().text, /Вопросы по оплате звёздами решает организатор/);
  const money = doc.data.money || (await db.getDoc('offers', doc.id)).data.money;
  await db.deleteDoc('offers', doc.id);
  if (money) await db.deleteDoc('money', money);
  n = tgCalls.length;
  await update(pay(VERA, payload));
  assert.deepEqual(sinceMark(n, 'refundStarPayment').map((c) => [c.params.user_id, c.params.telegram_payment_charge_id]), [[VERA.id, 'CHARGE-1']]);
  assert.match(to(VERA.id, n).pop().text, /Этот счёт больше не доступен, поэтому звёзды я вернул: 1000 ⭐\./);
});

test('an invoice with several ways to pay opens as short screens: the ways, their rows, Stars as a way of their own', async () => {
  const db = require('../src/db'), offer = require('../src/offer');
  const md = ['# Билет', '', 'Описание эфира.', '', '## Как оплатить', '', '**К оплате: 12 USD**', '', 'Выберите способ.', '',
    '- **Россия**', '  - Банк: Т-Банк', '  - Карта: `2200 0000 0000 0001`', '  - Сумма: `1108` рублей',
    '- **Грузия:** перевод в любом банке', '  - Счёт: `GE00XX0000000000000001`',
    '- **Звёзды Telegram**', '  - Оплата прямо здесь.', '', 'Оплата звёздами: 500', '', 'После перевода нажмите «Я оплатил(а)».', '',
    '## Условия', '', 'Возврата нет.', '', '## После оплаты', '', 'Ссылка: https://zoom.us/j/9'].join('\n');
  const f = offer.flow(md);
  assert.equal(f.about, '# Билет\n\nОписание эфира.\n\n## Условия\n\nВозврата нет.');
  assert.equal(f.lead, '**К оплате: 12 USD**\n\nВыберите способ.');
  assert.equal(f.note, 'После перевода нажмите «Я оплатил(а)».');
  assert.deepEqual(f.methods, [
    { label: 'Россия', rows: [{ name: 'Банк', text: 'Т-Банк' }, { name: 'Карта', text: '`2200 0000 0000 0001`' }, { name: 'Сумма', text: '`1108` рублей' }] },
    { label: 'Грузия', rows: [{ name: '', text: 'перевод в любом банке' }, { name: 'Счёт', text: '`GE00XX0000000000000001`' }] },
    { label: 'Звёзды Telegram', rows: [{ name: '', text: 'Оплата прямо здесь.' }], kind: 'stars' },
  ]);
  assert.doesNotMatch(JSON.stringify(f), /zoom\.us|После оплаты/);
  // Stars priced but not listed become a way of their own; a way named Stars without a price is dropped
  const two = '# С\n\n## Как оплатить\n\n- **Карта**\n  - Номер: `1`\n- **USDT**\n  - Адрес: `T1`\n';
  assert.deepEqual(offer.flow(two + '\nОплата звёздами: 10').methods.map((m) => [m.label, m.kind || '']), [['Карта', ''], ['USDT', ''], ['Звёзды Telegram', 'stars']]);
  assert.deepEqual(offer.flow(two + '- **Звёзды**\n').methods.map((m) => m.label), ['Карта', 'USDT']);
  // one way, or no section at all: the invoice stays one page
  assert.equal(offer.flow('# С\n\n## Как оплатить\n\n- **Карта**\n  - Номер: `1`\n'), null);
  assert.equal(offer.flow('# Счёт\n\n**К оплате: 100 USD**, через MoneyGram.'), null);

  // the page gets the screens next to the whole text
  const doc = await db.setDoc('offers', 'of00000000ac', { project: 'p-blog', title: 'Билет', md, token: 'DDDDDDDDDDDDDDDD', kind: 'invoice', at: new Date().toISOString(), sent: [], answers: [] });
  const KIRA = { id: 777513, first_name: 'Кира' };
  const me = await call('POST', '/api/offer/DDDDDDDDDDDDDDDD/me', { json: { initData: initData(KIRA) } });
  assert.deepEqual([me.json.stars, me.json.flow.methods.length, me.json.flow.methods[2].kind], [500, 3, 'stars']);
  assert.match(me.json.md, /Как оплатить/);
  // the way a person paid by comes with the mark
  const paid = await call('POST', '/api/offer/DDDDDDDDDDDDDDDD/answer', { json: { initData: initData(KIRA), kind: 'paid', text: 'Россия: 0001, сегодня' } });
  assert.deepEqual(paid.json.mine.paid.map((x) => x.text), ['Россия: 0001, сегодня']);
  await db.deleteDoc('offers', doc.id);
  for (const d of (await db.listDocs('messages')).filter((x) => x.data.src === 'offer' && /счёт «Билет»/.test(x.data.text))) await db.deleteDoc('messages', d.id);
});

test('a referral code: 14% off for anybody (one\'s own code too), 6% cashback in coins for a new person, coins pay an invoice', async () => {
  const db = require('../src/db'), offer = require('../src/offer'), coins = require('../src/coins');
  const md = ['# Подключение', '', 'Описание.', '', '## Как оплатить', '', '**К оплате: 100 USD**', '',
    '- **Грузия**', '  - Счёт: `GE00`', '  - Сумма: `100` USD', '- **USDT**', '  - Адрес: `UQ1`', '',
    'Оплата звёздами: 1000', '', 'Реферальная скидка: 14%', '', 'Кэшбэк за друга: 6%'].join('\n');
  assert.deepEqual(offer.refTerms(md), { off: 14, reward: 6 });
  assert.deepEqual(offer.refTerms('Реферальная скидка: 10%\n\nВознаграждение за друга: 20%'), { off: 10, reward: 20 });
  assert.equal(offer.refTerms('# Счёт\n\n**К оплате: 5 USD**'), null);
  const f = offer.flow(md);
  assert.doesNotMatch(f.lead + '\n' + f.note, /Реферальная|Кэшбэк/);
  const ID = 'of00000000ae', ID2 = 'of00000000af', T = '/api/offer/FFFFFFFFFFFFFFFF', T2 = '/api/offer/GGGGGGGGGGGGGGGG';
  const inv = (id, token) => db.setDoc('offers', id, { project: 'p-blog', title: 'Подключение', md, token, kind: 'invoice', at: new Date().toISOString(), sent: [], answers: [] });
  await inv(ID, 'FFFFFFFFFFFFFFFF'); await inv(ID2, 'GGGGGGGGGGGGGGGG');
  const DENIS = { id: 777601, first_name: 'Денис' }, LEA = { id: 777602, first_name: 'Лея' }, MIA = { id: 777603, first_name: 'Мия' };
  const ref = (u, code, t) => call('POST', (t || T) + '/ref', { json: { initData: initData(u), code } });
  const paid = (u, text, t) => call('POST', (t || T) + '/answer', { json: { initData: initData(u), kind: 'paid', text } });
  const use = (u, on, t) => call('POST', (t || T) + '/coins', { json: { initData: initData(u), use: on } });
  let me = await call('POST', T + '/me', { json: { initData: initData(DENIS) } });
  assert.deepEqual([me.json.ref, me.json.stars, me.json.mine.ref, me.json.mine.code, me.json.coins], [{ off: 14, reward: 6 }, 1000, undefined, undefined, { balance: 0, used: 0 }]);

  // whoever pays gets a code of their own; once paid, a code is no longer taken
  me = await paid(DENIS, 'Грузия: 1234');
  const code = me.json.mine.code;
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal((await db.getDoc('refs', code)).data.tg, '777601');
  assert.equal((await ref(DENIS, code)).json.error, 'already_paid');
  assert.deepEqual([(await ref(LEA, 'ZZZZZZ')).status, (await ref(LEA, 'ZZZZZZ')).json.error], [404, 'code_unknown']);
  // a coordinator confirms Denis's transfer: he paid without a code, nobody gets a cashback
  await offer.confirm(await db.getDoc('offers', ID), '777601', 'Алекс');
  assert.equal((await db.listDocs('coins')).length, 0);

  // Lea enters Denis's code: 86 USD and 860 Stars, for her alone
  me = await ref(LEA, ' ' + code.toLowerCase().slice(0, 3) + '-' + code.slice(3).toLowerCase());
  assert.deepEqual(me.json.mine.ref, { code, by: 'Денис', own: false, off: 14, from: 100, to: 86, cur: 'USD' });
  assert.deepEqual([me.json.stars, me.json.mine.pay], [860, { from: 100, to: 86, cur: 'USD' }]);
  const o = (await db.getDoc('offers', ID)).data;
  assert.deepEqual([offer.starsFor(o, '777602'), offer.starsFor(o, '777603')], [860, 1000]);

  // she marks a transfer: those who run the project get «Оплата получена»; nothing is paid before it is pressed
  let n = tgCalls.length;
  me = await paid(LEA, 'USDT: abc');
  const notice = sinceMark(n, 'sendMessage').map((c) => c.params).find((p) => /отметил\(а\) оплату/.test(p.text));
  assert.ok(notice.text.includes('По реферальному коду <b>' + code + '</b> (привёл(а): Денис): скидка 14%.'), notice.text);
  const btn = notice.reply_markup.inline_keyboard.flat()[0];
  assert.deepEqual([btn.text, btn.callback_data], ['Оплата получена', 'of:k:' + ID + ':777602']);
  assert.equal(await coins.balance('777601'), 0);
  const lea = (await db.getDoc('offers', ID)).data.answers.filter((a) => a.kind === 'paid').pop();
  assert.deepEqual([lea.ref, lea.money, lea.cur, lea.ok], [code, 8600, 'USD', undefined]);
  // confirmed: Denis gets 6% of 86 $ = 5,16 coins, once, and hears of it
  n = tgCalls.length;
  await offer.confirm(await db.getDoc('offers', ID), '777602', 'Алекс');
  assert.equal(await offer.confirm(await db.getDoc('offers', ID), '777602', 'Алекс'), null, 'twice is once');
  assert.equal(await coins.balance('777601'), 516);
  const told = sinceMark(n, 'sendMessage').map((c) => c.params).filter((p) => String(p.chat_id) === '777601').map((p) => p.text).join('\n');
  assert.match(told, /По вашему коду <b>[A-Z0-9]{6}<\/b> оплатил\(а\) новый человек: <b>\+5,16 коина<\/b> \(6% от 86 USD\)/);
  assert.match(await coins.text(DENIS), /Ваши коины: 5,16 коина[\s\S]*Ваш код: <code>[A-Z0-9]{6}<\/code>[\s\S]*\+5,16 — кэшбэк за друга \(Лея\)/);

  // Lea is no longer new: her second payment by Denis's code gives a discount, not a cashback
  await ref(LEA, code, T2); await paid(LEA, 'Грузия: 5555', T2);
  await offer.confirm(await db.getDoc('offers', ID2), '777602', 'Алекс');
  assert.equal(await coins.balance('777601'), 516);

  // Denis uses his own code in the second invoice: the discount, no cashback; and puts his 5,16 coins in
  me = await ref(DENIS, code, T2);
  assert.deepEqual([me.json.mine.ref.own, me.json.mine.ref.to], [true, 86]);
  me = await use(DENIS, true, T2);
  assert.deepEqual([me.json.coins, me.json.mine.pay, me.json.stars], [{ balance: 0, used: 5.16 }, { from: 100, to: 80.84, cur: 'USD' }, 808]);
  assert.equal((await ref(DENIS, code, T2)).json.error, 'coins_first');
  // taken back, then put in again
  me = await use(DENIS, false, T2);
  assert.deepEqual([me.json.coins, await coins.balance('777601')], [{ balance: 5.16, used: 0 }, 516]);
  await use(DENIS, true, T2);
  me = await paid(DENIS, 'Грузия: 9999', T2);
  const den = (await db.getDoc('offers', ID2)).data.answers.filter((a) => a.tg === '777601' && a.kind === 'paid').pop();
  assert.deepEqual([den.money, den.coins, den.own], [8084, 516, undefined]);
  await offer.confirm(await db.getDoc('offers', ID2), '777601', 'Алекс');
  assert.equal(await coins.balance('777601'), 0);

  // enough coins pay an invoice whole, confirmed at once; a deleted invoice gives back coins not paid with
  await coins.add('777603', 10000, 'grant');
  me = await use(MIA, true, T2);
  assert.deepEqual([me.json.mine.paid.length, me.json.mine.paid[0].ok, me.json.mine.paid[0].text, await coins.balance('777603')], [1, true, 'Коинами: 100 коинов', 0]);
  assert.equal((await use(MIA, true, T2)).json.error, 'already_paid');
  await coins.add('777603', 5000, 'grant');
  await use(MIA, true);
  assert.equal(await coins.balance('777603'), 0);
  const cq = (data) => ({ id: 'cq' + Math.random(), from: OWNER, data, message: { message_id: 1, chat: { id: OWNER.id, type: 'private' } } });
  await update({ callback_query: cq('of:D:' + ID) });
  assert.equal(await coins.balance('777603'), 5000);

  for (const id of [ID, ID2]) await db.deleteDoc('offers', id);
  for (const c of ['refs', 'coins']) for (const d of await db.listDocs(c)) await db.deleteDoc(c, d.id);
  for (const d of (await db.listDocs('messages')).filter((x) => x.data.src === 'offer' && /«Подключение»/.test(x.data.text))) await db.deleteDoc('messages', d.id);
});

test('the host of a paid call: a link bound to one invoice, the meeting, who has paid, a message about every payment', async () => {
  const db = require('../src/db'), clock = require('../src/clock');
  const to = (id, n) => sinceMark(n, 'sendMessage').map((c) => c.params).filter((p) => String(p.chat_id) === String(id));
  const buttons = (p) => ((p.reply_markup && p.reply_markup.inline_keyboard) || []).flat();
  const day = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const md = '# Эфир с гостем\n\nОписание.\n\n## Как оплатить\n\n**К оплате: 12 USD**\n\n- **Россия**\n  - Карта: `2200 0000 0000 0001`\n- **Грузия**\n  - Счёт: `GE00`\n\nОплата звёздами: 5\n\n## После оплаты\n\nСсылка: https://zoom.us/j/77\n';
  const ID = 'of00000000ad', TOKEN = 'EEEEEEEEEEEEEEEE';
  await db.setDoc('offers', ID, { project: 'p-blog', title: 'Эфир с гостем', md, token: TOKEN, kind: 'invoice', at: new Date().toISOString(), sent: [], answers: [] });
  await db.setDoc('events', 'ev-host-1', { project: 'p-blog', title: 'Эфир', date: day, time: '12:30', link: 'https://zoom.us/j/77', repeat: '', until: '', rem: [] });
  await db.setDoc('events', 'ev-host-2', { project: 'p-other', title: 'Чужая встреча', date: day, time: '10:00', link: '', repeat: '', until: '', rem: [] });

  // those who run the project take the host's link from the invoice and tie the invoice to a meeting
  let n = tgCalls.length;
  await update(tap(OWNER, 'of:h:' + ID));
  const host = (await db.getDoc('offers', ID)).data.host;
  assert.match(host, /^[A-Za-z0-9_-]{16}$/);
  let card = to(OWNER.id, n).pop();
  assert.ok(card.text.includes('https://t.me/prooloog_test_bot?start=oh_' + host));
  assert.match(card.text, /Встреча: не привязана, поэтому даты на странице нет и напоминаний не будет\.\nВедущие: пока никто не открыл ссылку\./);
  assert.deepEqual(buttons(card).map((b) => b.text), ['Привязать встречу', 'Открыть страницу ведущего']);
  n = tgCalls.length;
  await update(tap(OWNER, 'of:e:' + ID));
  assert.deepEqual(buttons(to(OWNER.id, n).pop()).map((b) => b.callback_data), ['of:E:' + ID + ':ev-host-1'], 'only this project\'s meetings');
  await update(tap(OWNER, 'of:E:' + ID + ':ev-host-2'));
  assert.equal((await db.getDoc('offers', ID)).data.event, undefined, 'a meeting of another project is not taken');
  n = tgCalls.length;
  await update(tap(OWNER, 'of:E:' + ID + ':ev-host-1'));
  assert.equal((await db.getDoc('offers', ID)).data.event, 'ev-host-1');
  assert.match(to(OWNER.id, n).pop().text, /Встреча: \d+ [а-я]+, 12:30 \(UTC[^)]*\)\. Ведущим я напомню о ней за день и за час\./);

  // the one who runs the project only looks; the host comes by the link and is bound to this invoice
  n = tgCalls.length;
  await update(msg(OWNER, { text: '/start oh_' + host }));
  assert.match(to(OWNER.id, n).pop().text, /Так страницу видит ведущий\. Вы ведёте проект, поэтому в список ведущих я вас не добавил\./);
  assert.equal(((await db.getDoc('offers', ID)).data.hosts || []).length, 0);
  const NATA = { id: 777614, first_name: 'Наталья', username: 'nata_host' };
  n = tgCalls.length;
  await update(msg(NATA, { text: '/start oh_' + host }));
  const hello = to(NATA.id, n).pop();
  assert.match(hello.text, /^<b>Эфир с гостем<\/b>\n\nКогда: \d+ [а-я]+, 12:30 \(UTC[^)]*\)\.\nОплатили: 0\.\n\nВы ведущий этого эфира\. О каждой новой оплате я напишу сюда, а об эфире напомню за день и за час\.$/);
  assert.equal(buttons(hello)[0].web_app.url, 'https://prooloog.test/oh/' + host);
  assert.match(to(OWNER.id, n).pop().text, /<b>Наталья<\/b> \(@nata_host\) открыл\(а\) страницу ведущего по счёту «Эфир с гостем»/);
  assert.deepEqual((await db.getDoc('offers', ID)).data.hosts.map((h) => [h.tg, h.name]), [[String(NATA.id), 'Наталья']]);
  assert.deepEqual((await db.getDoc('evsubs', 'ev-host-1-' + NATA.id)).data.rem, [1440, 60]);
  await update(msg(NATA, { text: '/start oh_' + host })); // a second time changes nothing
  assert.equal((await db.getDoc('offers', ID)).data.hosts.length, 1);
  n = tgCalls.length;
  await update(msg(NATA, { text: '/start oh_AAAAAAAAAAAAAAAA' }));
  assert.match(to(NATA.id, n).pop().text, /Эта ссылка ведущего больше не действует/);

  // the page: when the meeting is, the link to the call, nobody yet
  assert.deepEqual((await call('GET', '/api/host/' + host)).json, { title: 'Эфир с гостем', app: cfg().appName, bot: 'prooloog_test_bot', start: 'oh_' + host });
  assert.equal((await call('GET', '/api/host/' + TOKEN)).status, 404, 'the link of the invoice is not the link of its host');
  assert.equal((await call('POST', '/api/host/' + host + '/me', { json: {} })).status, 401);
  const page = () => call('POST', '/api/host/' + host + '/me', { json: { initData: initData(NATA) } });
  let me = (await page()).json;
  assert.deepEqual([me.title, me.project, me.lead, me.count, me.people, me.link, me.stars], ['Эфир с гостем', 'Личный блог', false, 0, [], 'https://zoom.us/j/77', 5]);
  assert.equal(me.when.ms, clock.wallToMs(day, '12:30', await clock.appTz()));
  assert.deepEqual([me.when.t, me.when.timed, me.when.d], ['12:30', true, day]);

  // a transfer is marked: the host hears the name and the count, not what was written about the transfer
  const PAVEL = { id: 777615, first_name: 'Павел' }, ZOYA = { id: 777616, first_name: 'Зоя', username: 'zoya_p' };
  n = tgCalls.length;
  await call('POST', '/api/offer/' + TOKEN + '/answer', { json: { initData: initData(PAVEL), kind: 'paid', text: 'Россия: 0001, сегодня в 12:30' } });
  const told = to(NATA.id, n).pop();
  assert.equal(told.text, 'Новый участник эфира «Эфир с гостем»: <b>Павел</b>, Россия — оплата отмечена, поступление проверяет организатор.\nВсего участников: 1.');
  assert.equal(buttons(told)[0].web_app.url, 'https://prooloog.test/oh/' + host);
  // Stars are a payment that needs no check
  n = tgCalls.length;
  await update(msg(ZOYA, { successful_payment: { currency: 'XTR', total_amount: 5, invoice_payload: 'of:' + ID + ':' + ZOYA.id, telegram_payment_charge_id: 'CH-HOST-1' } }));
  assert.equal(to(NATA.id, n).pop().text, 'Новый участник эфира «Эфир с гостем»: <b>Зоя</b> (@zoya_p), Звёзды Telegram.\nВсего участников: 2.');
  // the same person marking a payment again is not a new participant
  n = tgCalls.length;
  await call('POST', '/api/offer/' + TOKEN + '/answer', { json: { initData: initData(PAVEL), kind: 'paid', text: 'Россия: ещё раз' } });
  assert.equal(to(NATA.id, n).length, 0);
  me = (await page()).json;
  assert.deepEqual([me.count, me.sure], [2, 1]);
  assert.deepEqual(me.people.map((p) => [p.name, p.username, p.way, p.sure]), [['Зоя', 'zoya_p', 'Звёзды Telegram', true], ['Павел', '', 'Россия', false]]);
  assert.doesNotMatch(JSON.stringify(me), /0001|CH-HOST-1|2200|GE00|zoom\.us\/j\/77.*zoom/);
  // the budget: the price times the people who paid, shared as the invoice says; the one who pays never sees the shares
  const offer = require('../src/offer');
  assert.deepEqual([me.sum, me.split], [{ amount: 24, cur: 'USD' }, []]);
  const withSplit = md + '\n## Распределение бюджета\n\n- Арджун, ведущий: 30%\n- **Наталья**, ведущая — 30 %\n- Техподдержка: 30%\n- Развитие проекта: 10%\n- без доли\n';
  assert.deepEqual(offer.split(withSplit), [{ label: 'Арджун, ведущий', pct: 30 }, { label: 'Наталья, ведущая', pct: 30 }, { label: 'Техподдержка', pct: 30 }, { label: 'Развитие проекта', pct: 10 }]);
  assert.deepEqual([offer.split(md), offer.split('# С\n\n## Бюджет\n\n- А: 12,5%\n- Б: 150%\n')], [[], [{ label: 'А', pct: 12.5 }]]);
  assert.doesNotMatch(offer.shown(withSplit), /Распределение|Арджун/);
  assert.equal(offer.after(withSplit), 'Ссылка: https://zoom.us/j/77');
  await db.mutateDoc('offers', ID, (cur) => { cur.md = withSplit; return cur; });
  me = (await page()).json;
  assert.deepEqual(me.sum, { amount: 24, cur: 'USD' });
  assert.deepEqual(me.split.map((x) => [x.label, x.pct, x.amount]), [['Арджун, ведущий', 30, 7.2], ['Наталья, ведущая', 30, 7.2], ['Техподдержка', 30, 7.2], ['Развитие проекта', 10, 2.4]]);
  const buyer = (await call('POST', '/api/offer/' + TOKEN + '/me', { json: { initData: initData(PAVEL) } })).json;
  assert.doesNotMatch(JSON.stringify(buyer), /Распределение|Техподдержка/);
  // the one who runs the project sees the same page and is not added to the hosts
  const lead = (await call('POST', '/api/host/' + host + '/me', { json: { initData: initData(OWNER) } })).json;
  assert.deepEqual([lead.lead, lead.count], [true, 2]);
  assert.equal((await db.getDoc('offers', ID)).data.hosts.length, 1);
  // a stranger with the link becomes a host too: the link is the key, so it is given only to hosts
  // the card of the invoice names the hosts
  n = tgCalls.length;
  await update(tap(OWNER, 'of:h:' + ID));
  assert.match(to(OWNER.id, n).pop().text, /Ведущие: Наталья \(@nata_host\)\./);

  await db.deleteDoc('offers', ID); await db.deleteDoc('events', 'ev-host-1'); await db.deleteDoc('events', 'ev-host-2'); await db.deleteDoc('evsubs', 'ev-host-1-' + NATA.id);
  for (const d of (await db.listDocs('messages')).filter((x) => x.data.src === 'offer' && /«Эфир с гостем»/.test(x.data.text))) await db.deleteDoc('messages', d.id);
});

test('the map of a project: a .json file to the bot, a link for the work chat, the poll with names, a new file keeps the link and the answers', async () => {
  const db = require('../src/db');
  const GID = -1001234500777, CH = 'g1001234500777';
  await db.setDoc('chats', CH, { tg: GID, title: 'Команда блога', kind: 'supergroup', project: 'p-blog', on: true, collect: 'ask' });
  const def = {
    title: 'Блог: карта', lead: 'Что есть сейчас.', updated: '28 ноября', now: ['Запустить рубрики'],
    streams: [{ id: 'club', name: 'Клуб', state: 'work', sum: 'Первые 20', have: ['Канал'], doing: ['Отбор'], open: ['Цена'], who: 'Нина' }, { name: 'Приложение', state: 'ok' }],
    next: [{ when: '29 ноября', text: 'Созвон' }],
    poll: { title: 'Куда идём', intro: 'Три вопроса', qs: [
      { id: 'path', t: 'one', label: 'Что первым?', s: 'Первым', opts: ['Клуб', 'Приложение'], req: true },
      { id: 'give', t: 'many', label: 'Чем помогу?', opts: ['Время', 'Контакты', 'Деньги'], max: 2 },
      { id: 'more', t: 'text', label: 'Что добавить?' }] },
    learn: { title: 'Как заполнять', rules: ['Только с согласия'], types: [{ id: 'master', name: 'Мастер', fields: [{ id: 'name', label: 'Имя', req: true, ex: 'Анна' }, { label: 'Город' }], mistakes: ['Нет контакта'] }] },
  };
  const put = (id, body) => { tgFiles['files/' + id] = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); return id; };
  const file = (cap, id, name) => msg(OWNER, { document: { file_id: id, file_name: name || 'map.json', mime_type: 'application/json', file_size: 900 }, caption: cap });
  const to = (id, n) => sinceMark(n, 'sendMessage').map((c) => c.params).filter((p) => String(p.chat_id) === String(id));
  const buttons = (p) => ((p.reply_markup && p.reply_markup.inline_keyboard) || []).flat();

  // what is wrong with the file is said in plain words; nothing is kept
  await update(file('/map блог', put('MAPBAD1', '{ not json')));
  assert.match(lastSay().params.text, /Карту не сохранил\. Файл не читается как JSON/);
  await update(file('/map блог', put('MAPBAD2', { title: 'Без направлений' })));
  assert.match(lastSay().params.text, /В карте нет направлений/);
  await update(file('/map блог', put('MAPBAD3', Object.assign({}, def, { streams: [{ name: 'Клуб', state: 'done' }] }))));
  assert.match(lastSay().params.text, /"state" бывает ok, work, open или idea/);
  await update(file('/map зюзюка', put('MAPOK1', def)));
  assert.match(lastSay().params.text, /Не нашёл проект «зюзюка»/);
  assert.equal((await db.listDocs('maps')).length, 0);

  let n = tgCalls.length;
  await update(file('/map блог', 'MAPOK1'));
  const card = to(OWNER.id, n).pop();
  assert.match(card.text, /^Сохранил карту <b>«Блог: карта»<\/b>, проект <b>Личный блог<\/b>\. Внутри направлений: 2, вопросов в опросе: 3, типов записей в обучении: 1\./);
  const doc = (await db.listDocs('maps'))[0], token = doc.data.token;
  assert.match(doc.id, /^mp[0-9a-f]{10}$/);
  assert.deepEqual(doc.data.def.streams[1], { id: 's2', name: 'Приложение', state: 'ok', sum: '', who: '', have: [], doing: [], open: [] });
  assert.equal(doc.data.def.learn.types[0].fields[1].id, 'f2');
  assert.equal(buttons(card).find((b) => b.web_app).web_app.url, 'https://prooloog.test/m/' + token);
  const sendBtn = buttons(card).find((b) => /^mp:s:/.test(b.callback_data || ''));
  assert.equal(sendBtn.callback_data, 'mp:s:' + doc.id + ':' + CH);

  // the work chat gets a message with a button that leads to the bot
  n = tgCalls.length;
  await update(tap(OWNER, sendBtn.callback_data));
  const inChat = to(GID, n);
  assert.equal(inChat.length, 1);
  assert.match(inChat[0].text, /^<b>Блог: карта<\/b>\n\nЧто есть сейчас\.\n\nОткройте карту кнопкой ниже\. Внутри: обзор проекта, опрос, обучение\./);
  assert.deepEqual(buttons(inChat[0]), [{ text: 'Открыть карту проекта', url: 'https://t.me/prooloog_test_bot?start=mp_' + token }]);
  assert.equal((await db.getDoc('maps', doc.id)).data.sent.length, 1);

  // anybody with the link opens it through the bot; outside Telegram the page gives away only the title
  const NINA = { id: 777401, first_name: 'Нина', last_name: 'Ким', username: 'nina_kim' }, OLEG = { id: 777402, first_name: 'Олег' };
  n = tgCalls.length;
  await update(msg(NINA, { text: '/start mp_' + token }));
  assert.equal(buttons(to(NINA.id, n).pop())[0].web_app.url, 'https://prooloog.test/m/' + token);
  await update(msg(NINA, { text: '/start mp_AAAAAAAAAAAAAAAA' }));
  assert.match(lastSay().params.text, /больше не доступна/);
  assert.match((await call('GET', '/m/' + token)).text, /Карта проекта/);
  assert.deepEqual((await call('GET', '/api/map/' + token)).json, { title: 'Блог: карта', app: 'Prooloog', bot: 'prooloog_test_bot', start: 'mp_' + token });
  assert.equal((await call('POST', '/api/map/' + token + '/me', { json: {} })).status, 401);
  assert.equal((await call('POST', '/api/map/AAAAAAAAAAAAAAAA/me', { json: { initData: initData(NINA) } })).status, 404);
  const me = (await call('POST', '/api/map/' + token + '/me', { json: { initData: initData(NINA) } })).json;
  assert.deepEqual([me.map.title, me.project, me.user.name, me.mine, me.results.n], ['Блог: карта', 'Личный блог', 'Нина Ким', null, 0]);

  // the poll: what is required is asked for, what is not offered is not kept, the limit holds
  const say = (who, a) => call('POST', '/api/map/' + token + '/answer', { json: { initData: initData(who), a } });
  let r = await say(NINA, { give: ['Время'] });
  assert.deepEqual([r.status, r.json.errors], [400, { path: 'Выберите вариант' }]);
  r = await say(NINA, { path: 'Клуб', give: ['Время', 'Контакты', 'Деньги'] });
  assert.deepEqual([r.status, r.json.errors], [400, { give: 'Можно выбрать не больше 2' }]);
  n = tgCalls.length;
  r = await say(NINA, { path: 'Клуб', give: ['Время', 'Чужое'], more: '  Нужен   контент-менеджер ', junk: 'x' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.mine.a, { path: 'Клуб', give: ['Время'], more: 'Нужен контент-менеджер' });
  assert.equal(r.json.results.n, 1);
  assert.deepEqual(r.json.results.qs[0].opts, [{ opt: 'Клуб', who: ['Нина Ким'] }, { opt: 'Приложение', who: [] }]);
  assert.deepEqual(r.json.results.qs[2].texts, [{ name: 'Нина Ким', text: 'Нужен контент-менеджер' }]);
  // the answer waits for review in the project's messages, the owner hears about it; the project is not touched
  let msgs = (await db.listDocs('messages')).filter((d) => d.data.src === 'map');
  assert.equal(msgs.length, 1);
  assert.deepEqual([msgs[0].data.project, msgs[0].data.review, msgs[0].data.from], ['p-blog', 'pending', 'Нина Ким (@nina_kim)']);
  assert.equal(msgs[0].data.text, 'Ответил на опрос «Куда идём».\nПервым: Клуб\nЧем помогу: Время\nЧто добавить: Нужен контент-менеджер');
  assert.match(to(OWNER.id, n).pop().text, /<b>Нина Ким<\/b> \(@nina_kim\): ответил на опрос «Куда идём»/);
  // the same answers twice change nothing; other answers replace the first ones
  await say(NINA, { path: 'Клуб', give: ['Время'], more: 'Нужен контент-менеджер' });
  assert.equal((await db.listDocs('messages')).filter((d) => d.data.src === 'map').length, 1);
  await say(NINA, { path: 'Приложение' });
  r = await say(OLEG, { path: 'Приложение', give: ['Деньги', 'Время'] });
  assert.deepEqual(r.json.results.qs[0].opts[1], { opt: 'Приложение', who: ['Нина Ким', 'Олег'] });
  assert.equal(r.json.results.n, 2);
  msgs = (await db.listDocs('messages')).filter((d) => d.data.src === 'map');
  assert.equal(msgs.length, 3);
  assert.ok(msgs.some((d) => /^Изменил ответы на опрос/.test(d.data.text)));

  // «Ответы опроса» for those who run the project; «/map» lists the maps
  n = tgCalls.length;
  await update(tap(OWNER, 'mp:a:' + doc.id));
  assert.match(to(OWNER.id, n).pop().text, /Ответили: <b>2<\/b>\n\n<b>Первым<\/b>\n• Клуб: 0\n• Приложение: 2 \(Нина Ким, Олег\)/);
  await update(msg(OWNER, { text: '/map' }));
  assert.match(lastSay().params.text, /• <b>Блог: карта<\/b>, Личный блог: ответили на опрос 2/);

  // a new file for the same project: the content changes, the link and the answers stay
  const def2 = JSON.parse(JSON.stringify(def));
  def2.title = 'Блог: карта 2'; def2.poll.qs[0].opts = ['Приложение', 'Партнёры'];
  n = tgCalls.length;
  await update(file('/map блог', put('MAPOK2', def2)));
  assert.match(to(OWNER.id, n).pop().text, /^Обновил карту <b>«Блог: карта 2»<\/b>/);
  const all = await db.listDocs('maps');
  assert.deepEqual([all.length, all[0].id, all[0].data.token, all[0].data.def.title], [1, doc.id, token, 'Блог: карта 2']);
  const again = (await call('POST', '/api/map/' + token + '/me', { json: { initData: initData(OLEG) } })).json;
  assert.deepEqual(again.results.qs[0].opts, [{ opt: 'Приложение', who: ['Нина Ким', 'Олег'] }, { opt: 'Партнёры', who: [] }]);
  assert.deepEqual(again.mine.a.give, ['Деньги', 'Время']);

  // a person without a project of their own cannot make or delete a map; the owner deletes it and the link closes
  const VERA = { id: 777403, first_name: 'Вера' };
  await update(Object.assign(file('/map блог', 'MAPOK1'), { message: Object.assign(file('/map блог', 'MAPOK1').message, { from: VERA, chat: { id: VERA.id, type: 'private' } }) }));
  assert.equal((await db.getDoc('maps', doc.id)).data.def.title, 'Блог: карта 2');
  await update(tap(OWNER, 'mp:d:' + doc.id));
  assert.match(lastSay().params.text, /Удалить карту «Блог: карта 2» вместе с ответами опроса/);
  await update(tap(OWNER, 'mp:D:' + doc.id));
  assert.equal(await db.getDoc('maps', doc.id), null);
  assert.equal((await call('POST', '/api/map/' + token + '/me', { json: { initData: initData(NINA) } })).status, 404);
  assert.equal((await db.listDocs('messages')).filter((d) => d.data.src === 'map').length, 3);
});

test('an invoice waits for its hour too: «Отправить позже» under its card, the chat gets «Открыть счёт»', async () => {
  const db = require('../src/db'), offer = require('../src/offer'), clock = require('../src/clock');
  // a moment inside a minute still gives the whole offset
  assert.equal(clock.offsetLabel(Date.parse('2026-11-30T05:08:40Z'), 'Asia/Tbilisi'), 'UTC+4');
  assert.equal(clock.offsetLabel(Date.parse('2026-11-30T05:08:40Z'), 'Asia/Kolkata'), 'UTC+5:30');
  const GID = -1001234500666, CH = 'g1001234500666';
  await db.setDoc('chats', CH, { tg: GID, title: 'Клиентский чат', kind: 'supergroup', project: 'p-india', on: true, collect: 'ask' });
  tgFiles['files/LATERINV'] = Buffer.from('# Счёт за эфир\n\nБилет на эфир.\n\nК оплате: 100 USD\n');
  const to = (id, n) => sinceMark(n, 'sendMessage').map((c) => c.params).filter((p) => String(p.chat_id) === String(id));
  const buttons = (p) => ((p.reply_markup && p.reply_markup.inline_keyboard) || []).flat();
  let n = tgCalls.length;
  await update(msg(OWNER, { document: { file_id: 'LATERINV', file_name: 'inv.md', mime_type: 'text/markdown', file_size: 60 }, caption: '/invoice india' }));
  const doc = (await db.listDocs('offers')).find((d) => d.data.title === 'Счёт за эфир');
  assert.equal(doc.data.kind, 'invoice');
  const card = to(OWNER.id, n).find((p) => /Счёт <b>«Счёт за эфир»/.test(p.text));
  assert.match(card.text, /Можно отправить и в рабочий чат, сразу или в назначенное время/);
  const btn = buttons(card).find((b) => b.callback_data === 'of:l:' + doc.id + ':' + CH);
  assert.ok(btn, 'the invoice has «Отправить позже» for its chat');
  await update(tap(OWNER, btn.callback_data));
  assert.match(lastSay().params.text, /Когда отправить «Счёт за эфир» в чат «Клиентский чат»\?/);
  await update(msg(OWNER, { text: 'через час' }));
  assert.match(lastSay().params.text, /⏳ Отправлю «Счёт за эфир» в чат «Клиентский чат» <b>[^<]+ в \d\d:\d\d \(UTC[+−]\d+(:30|:45)?\)<\/b>[\s\S]*Если счёт до этого удалить/);
  const plan = (await db.getDoc('offers', doc.id)).data.later;
  assert.equal(plan.length, 1);
  assert.equal(Date.parse(plan[0].at) % 60000, 0, 'the hour is kept by the whole minute');
  n = tgCalls.length;
  assert.equal(await offer.sendDue(Date.parse(plan[0].at) + 1000), 1);
  const inChat = to(GID, n);
  assert.equal(inChat.length, 1);
  assert.match(inChat[0].text, /^<b>Счёт за эфир<\/b>[\s\S]*Откройте счёт кнопкой ниже/);
  assert.deepEqual(buttons(inChat[0]), [{ text: 'Открыть счёт', url: 'https://t.me/prooloog_test_bot?start=of_' + doc.data.token }]);
  assert.match(to(OWNER.id, n).pop().text, /^Отправил «Счёт за эфир» в чат «Клиентский чат», как было назначено\./);
  await update(tap(OWNER, 'of:D:' + doc.id));
  await db.deleteDoc('chats', CH);
});

test('a master: own Google and Zoom per project, sessions never take the owner\'s rooms', async () => {
  const db = require('../src/db'), google = require('../src/google'), zoom = require('../src/zoom');
  const put = (path, data, token = ownerToken) => call('PUT', '/api/db/' + path, { token, json: { data } });
  const ev = async (id) => (await call('GET', '/api/db/events', { token: ownerToken })).json.docs.find((d) => d.id === id).data;
  const ROM = { id: 777120, first_name: 'Roman', username: 'roman_coach' };
  const seen = []; let zr = 0, gr = 0, zrefresh = 0;
  const srvx = http.createServer(async (req, res) => {
    const body = Buffer.concat(await req.toArray()).toString('utf8');
    seen.push({ url: req.url, auth: req.headers.authorization || '', body });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/g/token') {
      const b = new URLSearchParams(body);
      if (b.get('grant_type') === 'authorization_code') return res.end(JSON.stringify({ access_token: 'gm-acc', refresh_token: 'gm-ref', expires_in: 3600, scope: google.MASTER_SCOPES.join(' ') }));
      return res.end(JSON.stringify({ access_token: 'gm-acc2', expires_in: 3600 }));
    }
    if (req.url === '/g/v2/spaces') { gr++; return res.end(JSON.stringify({ name: 'spaces/m' + gr, meetingUri: 'https://meet.google.com/rom-' + gr })); }
    if (req.url === '/z/oauth/token') {
      const b = new URLSearchParams(body);
      if (b.get('grant_type') === 'authorization_code') return res.end(JSON.stringify({ access_token: 'zm-acc', refresh_token: 'zm-ref-0', expires_in: 3600 }));
      zrefresh++; return res.end(JSON.stringify({ access_token: 'zm-acc' + zrefresh, refresh_token: 'zm-ref-' + zrefresh, expires_in: 3600 }));
    }
    if (req.url === '/z/v2/users/me' && req.method === 'GET') return res.end(JSON.stringify({ email: 'roman@coach.test' }));
    if (req.url === '/z/v2/users/me/meetings') { zr++; return res.end(JSON.stringify({ id: 7000 + zr, join_url: 'https://zoom.us/j/7' + zr })); }
    res.statusCode = 404; res.end('{}');
  }).listen(0);
  const root = 'http://127.0.0.1:' + srvx.address().port;
  try {
    await put('projects/p-ms', { name: 'Роман: консультации', status: 'active', master: { on: true, min: 45 } });
    await put('projects/p-nom', { name: 'Обычный проект', status: 'active' });
    // the owner's standing Zoom link is never a master's: without the master's own, the session waits
    await call('PATCH', '/api/db/settings/main', { token: ownerToken, json: { data: { meet: { zoom: 'https://zoom.us/j/owner', meet: 'https://meet.google.com/owner' } } } });
    await put('events/e-ms1', { title: 'Сессия', project: 'p-ms', date: '2031-09-01', time: '10:00', call: 'zoom' });
    assert.equal((await ev('e-ms1')).link || '', '');
    await call('PATCH', '/api/db/projects/p-ms', { token: ownerToken, json: { data: { master: { link: 'https://zoom.us/j/roman-room' } } } });
    await put('events/e-ms2', { title: 'Сессия', project: 'p-ms', date: '2031-09-01', time: '12:00', call: 'meet' });
    assert.equal((await ev('e-ms2')).link, 'https://zoom.us/j/roman-room', 'the master\'s own standing link');
    assert.equal((await db.getDoc('projects', 'p-ms')).data.master.min, 45, 'settings merge, nothing is lost');
    await call('PATCH', '/api/db/projects/p-ms', { token: ownerToken, json: { data: { master: { link: '' } } } });

    // Roman coordinates his project only
    const l = (await call('POST', '/api/share/links', { token: ownerToken, json: { role: 'editor', projects: ['p-ms'] } })).json.token;
    await update(msg(ROM, { text: '/start inv_' + l }));
    await call('PATCH', '/api/share/members/' + ROM.id, { token: ownerToken, json: { role: 'manager', projects: ['p-ms'] } });
    const rt = (await call('POST', '/api/auth/telegram', { json: { initData: initData(ROM) } })).json.token;
    let st = await call('GET', '/api/master/p-ms', { token: rt });
    assert.equal(st.status, 200);
    assert.deepEqual([st.json.on, st.json.google.configured, st.json.zoom.configured, st.json.calendars.map((c) => c.id + ':' + c.state)],
      [true, false, false, ['ical:ready', 'google:unavailable', 'notion:soon']]);
    assert.equal((await call('GET', '/api/master/p-nom', { token: rt })).status, 403, 'not his project');
    assert.equal((await call('POST', '/api/master/p-ms/connect', { token: rt, json: { svc: 'zoom' } })).json.error, 'not_configured');
    assert.equal((await call('POST', '/api/master/p-ms/connect', { token: rt, json: { svc: 'skype' } })).status, 400);

    Object.assign(process.env, { GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'gsec', GOOGLE_AUTH_URL: root + '/g/auth', GOOGLE_TOKEN_URL: root + '/g/token', GOOGLE_MEET_ROOT: root + '/g/v2',
      ZOOM_APP_ID: 'zid', ZOOM_APP_SECRET: 'zsec', ZOOM_AUTH_ROOT: root + '/z', ZOOM_API_ROOT: root + '/z/v2' });
    assert.equal((await call('POST', '/api/master/p-nom/connect', { token: ownerToken, json: { svc: 'google' } })).json.error, 'not_master');

    // Google: the master's sign-in asks for Meet and the calendar; it lands on the project, not on the owner
    const ownerBefore = await db.kvGet('google.oauth');
    const gu = new URL((await call('POST', '/api/master/p-ms/connect', { token: rt, json: { svc: 'google' } })).json.url);
    assert.equal(gu.searchParams.get('scope'), google.MASTER_SCOPES.join(' '));
    assert.match(gu.searchParams.get('scope'), /calendar\.events/);
    let n = tgCalls.length;
    assert.match((await call('GET', '/api/google/callback?code=c1&state=' + gu.searchParams.get('state'))).text, /Google подключён[\s\S]*сессий/);
    assert.equal((await db.kvGet('google.oauth.p:p-ms')).refresh, 'gm-ref');
    assert.deepEqual(await db.kvGet('google.oauth'), ownerBefore, 'the owner\'s sign-in is untouched');
    assert.match(sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(ROM.id)).params.text, /Роман: консультации[\s\S]*Google подключён/);
    st = (await call('GET', '/api/master/p-ms', { token: rt })).json;
    assert.deepEqual([st.google.connected, st.calendars[1].state], [true, 'connected']);
    assert.equal((await ev('e-ms1')).link || '', '', 'a Zoom session does not take a Meet room');
    await put('events/e-ms3', { title: 'Сессия Meet', project: 'p-ms', date: '2031-09-02', time: '10:00', call: 'meet' });
    assert.deepEqual([(await ev('e-ms3')).link, (await ev('e-ms3')).meetId], ['https://meet.google.com/rom-1', 'spaces/m1']);
    assert.equal(seen.filter((x) => x.url === '/g/v2/spaces').pop().auth, 'Bearer gm-acc');
    // an ordinary project's Meet call does not use the master's account
    await put('events/e-ms4', { title: 'Общий созвон', project: 'p-nom', date: '2031-09-02', time: '11:00', call: 'meet' });
    assert.equal((await ev('e-ms4')).link, 'https://meet.google.com/owner');
    assert.equal(gr, 1);

    // Zoom: the master's sign-in; the waiting Zoom session gets its room of the session's length
    const zu = new URL((await call('POST', '/api/master/p-ms/connect', { token: rt, json: { svc: 'zoom' } })).json.url);
    assert.deepEqual([zu.origin + zu.pathname, zu.searchParams.get('client_id'), zu.searchParams.get('redirect_uri')], [root + '/z/oauth/authorize', 'zid', 'https://prooloog.test/api/zoom/callback']);
    assert.match((await call('GET', '/api/zoom/callback?code=zc&state=wrong-state-123')).text, /устарела/);
    n = tgCalls.length;
    assert.match((await call('GET', '/api/zoom/callback?code=zc&state=' + zu.searchParams.get('state'))).text, /Zoom подключён/);
    assert.match((await call('GET', '/api/zoom/callback?code=zc&state=' + zu.searchParams.get('state'))).text, /устарела/, 'a state is good once');
    assert.deepEqual([(await db.kvGet('zoom.oauth.p:p-ms')).refresh, (await db.kvGet('zoom.oauth.p:p-ms')).email], ['zm-ref-0', 'roman@coach.test']);
    assert.ok(sinceMark(n, 'sendMessage').some((c) => String(c.params.chat_id) === String(ROM.id) && /Zoom подключён/.test(c.params.text)));
    assert.equal((await ev('e-ms1')).link, 'https://zoom.us/j/71');
    const mbody = JSON.parse(seen.filter((x) => x.url === '/z/v2/users/me/meetings').pop().body);
    assert.deepEqual([mbody.type, mbody.duration, mbody.start_time], [2, 45, '2031-09-01T10:00:00']);
    // Zoom hands a new refresh token with every new access token: the new one is kept
    zoom.forgetAccess();
    await put('events/e-ms5', { title: 'Сессия Zoom', project: 'p-ms', date: '2031-09-03', time: '10:00', call: 'zoom' });
    assert.equal((await ev('e-ms5')).link, 'https://zoom.us/j/72');
    assert.equal((await db.kvGet('zoom.oauth.p:p-ms')).refresh, 'zm-ref-1');
    assert.equal(new URLSearchParams(seen.filter((x) => x.url === '/z/oauth/token').pop().body).get('refresh_token'), 'zm-ref-0');

    st = (await call('DELETE', '/api/master/p-ms/connect?svc=zoom', { token: rt })).json;
    assert.deepEqual([st.zoom.connected, st.google.connected], [false, true]);
  } finally {
    ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_AUTH_URL', 'GOOGLE_TOKEN_URL', 'GOOGLE_MEET_ROOT', 'ZOOM_APP_ID', 'ZOOM_APP_SECRET', 'ZOOM_AUTH_ROOT', 'ZOOM_API_ROOT'].forEach((k) => { delete process.env[k]; });
    google.forgetAccess(); zoom.forgetAccess();
    srvx.close();
  }
});

test('a master: own project from an invite, the calendar by its iCal address, free slots, the sessions feed', async () => {
  const db = require('../src/db'), master = require('../src/master'), clock = require('../src/clock');
  const VI = { id: 777130, first_name: 'Вика', username: 'vika_master' };
  let icsBody = '';
  const srvx = http.createServer((req, res) => {
    if (req.url === '/cal/good.ics') { res.setHeader('content-type', 'text/calendar'); return res.end(icsBody); }
    if (req.url === '/cal/hop') { res.statusCode = 302; res.setHeader('location', 'http://169.254.169.254/latest'); return res.end(); }
    res.statusCode = 404; res.end('no');
  }).listen(0);
  const root = 'http://127.0.0.1:' + srvx.address().port;
  process.env.ICAL_HOSTS = '127.0.0.1';
  try {
    // the owner makes «a link for a master»; the person gets a project of their own and coordinates it
    const mk = await call('POST', '/api/share/links', { token: ownerToken, json: { role: 'master' } });
    assert.equal(mk.json.role, 'master');
    let n = tgCalls.length;
    await update(msg(VI, { text: '/start inv_' + mk.json.token }));
    const mem = await db.getMember(String(VI.id));
    assert.equal(mem.role, 'manager');
    assert.equal(mem.projects.length, 1);
    const pid = mem.projects[0], pd = await db.getDoc('projects', pid);
    assert.deepEqual([pd.data.name, pd.data.master.on, pd.data.master.named], ['Вика', true, false]);
    assert.ok(sinceMark(n, 'sendMessage').some((c) => String(c.params.chat_id) === String(VI.id) && /профиль мастера/.test(c.params.text)));
    const vt = (await call('POST', '/api/auth/telegram', { json: { initData: initData(VI) } })).json.token;
    assert.equal((await call('POST', '/api/share/links', { token: vt, json: { role: 'master' } })).status, 403, 'only the owner gives master links');
    // she names it herself
    assert.equal((await call('PATCH', '/api/db/projects/' + pid, { token: vt, json: { data: { name: 'Вика: коучинг', master: { named: true } } } })).status, 200);

    // the calendar: only iCal hosts of known calendars, checked at once
    assert.equal((await call('PUT', '/api/master/' + pid + '/ical', { token: vt, json: { url: 'https://evil.example/cal.ics' } })).json.error, 'bad_url');
    assert.equal((await call('PUT', '/api/master/' + pid + '/ical', { token: vt, json: { url: root + '/cal/missing.ics' } })).json.error, 'unreadable');
    assert.equal((await call('PUT', '/api/master/' + pid + '/ical', { token: vt, json: { url: root + '/cal/hop' } })).json.error, 'unreadable', 'no redirect to a host outside the list');
    // Monday 2031-12-01 in Tbilisi: busy 11:00–11:30 in the calendar (a weekly repeat), a free «transparent» event at 10:00
    icsBody = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:x1', 'DTSTART;TZID=Asia/Tbilisi:20311124T110000', 'DTEND;TZID=Asia/Tbilisi:20311124T113000', 'RRULE:FREQ=WEEKLY', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:x2', 'DTSTART;TZID=Asia/Tbilisi:20311201T100000', 'DTEND;TZID=Asia/Tbilisi:20311201T110000', 'TRANSP:TRANSPARENT', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const ok = await call('PUT', '/api/master/' + pid + '/ical', { token: vt, json: { url: root + '/cal/good.ics' } });
    assert.equal(ok.status, 200);
    assert.deepEqual([ok.json.ical.set, ok.json.ical.ok, ok.json.ical.n, ok.json.calendars[0].state], [true, true, 2, 'connected']);
    assert.ok(!JSON.stringify(ok.json).includes('/cal/good.ics'), 'the secret address is never sent back');
    assert.equal((await db.kvGet('master.ical.' + pid)).url, root + '/cal/good.ics');

    // hours: Monday 10–14, sessions of 60 min, no break, no lead; a session of the project at 13:00 (app clock)
    await call('PATCH', '/api/db/projects/' + pid, { token: vt, json: { data: { master: { tz: 'Asia/Tbilisi', min: 60, gap: 0, lead: 0, hours: { 1: { on: true, from: '10:00', to: '14:00' }, 2: { on: false }, 3: { on: false }, 4: { on: false }, 5: { on: false } } } } } });
    const appTz = await clock.appTz(), at13 = clock.parts(clock.wallToMs('2031-12-01', '13:00', 'Asia/Tbilisi'), appTz);
    await call('PUT', '/api/db/events/e-vi1', { token: vt, json: { data: { title: 'Сессия: Олег', project: pid, date: at13.d, time: at13.t, call: 'other' } } });
    const now = clock.wallToMs('2031-11-30', '12:00', 'Asia/Tbilisi');
    const fr = await master.slots(pid, (await db.getDoc('projects', pid)).data, 3, now);
    assert.equal(fr.calendar, 'ok');
    assert.deepEqual(fr.slots.map((s) => s.d + ' ' + s.t), ['2031-12-01 10:00', '2031-12-01 12:00']);
    // a break of 30 minutes around busy times takes 10:00 (ends 11:00, the calendar is busy at 11:00) and 12:00 (13:00 session)
    await call('PATCH', '/api/db/projects/' + pid, { token: vt, json: { data: { master: { gap: 30 } } } });
    assert.deepEqual((await master.slots(pid, (await db.getDoc('projects', pid)).data, 3, now)).slots.map((s) => s.t), []);
    const api = await call('GET', '/api/master/' + pid + '/slots?days=3', { token: vt });
    assert.equal(api.status, 200);
    assert.equal(api.json.tz, 'Asia/Tbilisi');

    // the sessions as a calendar to subscribe to; a new link turns the old one off
    const feed = (await call('GET', '/api/master/' + pid, { token: vt })).json.feed;
    assert.match(feed, /^https:\/\/prooloog\.test\/cal\/[^/]+\/[A-Za-z0-9_-]{32}\.ics$/);
    const path = feed.replace('https://prooloog.test', '');
    const ics = await call('GET', path);
    assert.equal(ics.status, 200);
    assert.match(ics.text, /^BEGIN:VCALENDAR\r\n/);
    assert.match(ics.text, /DTSTART:20311201T090000Z\r\nDTEND:20311201T100000Z\r\nSUMMARY:Сессия: Олег\r\n/);
    assert.equal((await call('GET', path.replace(/[A-Za-z0-9_-]{4}\.ics$/, 'AAAA.ics'))).status, 404);
    const feed2 = (await call('POST', '/api/master/' + pid + '/feed', { token: vt })).json.feed;
    assert.notEqual(feed2, feed);
    assert.equal((await call('GET', path)).status, 404);
    assert.equal((await call('GET', feed2.replace('https://prooloog.test', ''))).status, 200);

    // turning the calendar off
    const off = await call('PUT', '/api/master/' + pid + '/ical', { token: vt, json: { url: '' } });
    assert.deepEqual([off.json.ical.set, off.json.calendars[0].state], [false, 'ready']);
  } finally {
    delete process.env.ICAL_HOSTS;
    srvx.close();
  }
});

test('the desk of a project: the people of the team form for its coordinators, stages, tasks the bot tells about', async () => {
  const db = require('../src/db');
  const ARJ = { id: 777411, first_name: 'Арджун', username: 'arjun_desk' }, ED = { id: 777412, first_name: 'Эд' };
  await db.upsertMember(String(ARJ.id), 'arjun_desk', 'Арджун', 'manager'); await db.setMemberAccess(String(ARJ.id), 'manager', ['p-india']);
  await db.upsertMember(String(ED.id), '', 'Эд', 'editor'); await db.setMemberAccess(String(ED.id), 'editor', ['p-india']);
  const at = new Date().toISOString();
  await db.setDoc('joins', 'ecochakra-900501', { form: 'ecochakra', project: 'p-india', tg: '900501', username: '', name: 'Мария', at, u: at, core: true,
    answers: { '1.1': 'Мария Лесная', '1.2': '8 999 555 44 33', '1.3': 'm@example.com', '1.4': 'instagram.com/maria', '1.5': ['WhatsApp'], '3.1': 'Тбилиси' } });
  await db.setDoc('joins', 'ecochakra-club-900502', { form: 'ecochakra-club', project: 'p-india', tg: '900502', name: 'Гость', at, answers: {} });
  // the page opens for anybody; the data only for those who run the project
  assert.equal((await call('GET', '/desk/p-india')).status, 200);
  assert.equal((await call('POST', '/api/desk/p-india/state', { json: {} })).status, 401);
  assert.equal((await call('POST', '/api/desk/p-india/state', { json: { initData: initData(ED) } })).status, 403);
  assert.equal((await call('POST', '/api/desk/p-blog/state', { json: { initData: initData(ARJ) } })).status, 403);
  let r = await call('POST', '/api/desk/p-india/state', { json: { initData: initData(ARJ) } });
  assert.equal(r.status, 200);
  const p = r.json.people.find((x) => x.id === 'ecochakra-900501');
  assert.ok(p, 'the person of the team form is on the desk');
  assert.equal(r.json.people.some((x) => x.id === 'ecochakra-club-900502'), false, 'an invitation is not');
  assert.equal(p.stage, 'new');
  assert.equal(p.contact.phone.digits, '79995554433', 'a number written with 8 goes to WhatsApp with 7');
  assert.equal(p.contact.email, 'm@example.com');
  assert.equal(p.contact.link, 'https://instagram.com/maria');
  assert.deepEqual(r.json.team.map((x) => x.id).sort(), [String(ARJ.id), String(OWNER.id)].sort());
  // the path: the channel from «where did you hear about us», what the bot said and the reply
  assert.deepEqual([p.path.ch, p.path.opened, p.path.ask], ['', '', null]);
  await db.mutateDoc('joins', 'ecochakra-900501', (x) => Object.assign({}, x, { hiAt: at, ask: { q: 'С чего начнёте?', at, a: 'С керамики', aAt: at }, answers: Object.assign({}, x.answers, { '1.8': 'Рассказал знакомый' }) }));
  // a tagged link: whoever opens the bot by it is seen on the desk with the channel, before the form too
  const tok = await db.createJoinLink('p-india', 'ecochakra'), VIK = { id: 900503, first_name: 'Вика', username: 'vika_ig' };
  await update(msg(VIK, { text: '/start js_ig_' + tok }));
  assert.match(lastSay().params.reply_markup.inline_keyboard[0][0].web_app.url, new RegExp('/join/' + tok + '$'));
  await update(msg(VIK, { text: '/start join_' + tok }));
  r = await call('POST', '/api/desk/p-india/state', { json: { initData: initData(ARJ) } });
  const pp = r.json.people.find((x) => x.id === 'ecochakra-900501').path;
  assert.deepEqual([pp.ch, pp.hi, pp.ask.q, pp.ask.a], ['ppl', at, 'С чего начнёте?', 'С керамики']);
  const vk = r.json.flow.stuck.find((x) => x.id === 'ecochakra-900503');
  assert.deepEqual([vk.ch, vk.n, vk.username], ['ig', 2, 'vika_ig'], 'the first channel stays, every open is counted');
  assert.equal(r.json.flow.links.find((l) => l.form === 'ecochakra').tagged.find((t) => t.ch === 'ig').url, 'https://t.me/prooloog_test_bot?start=js_ig_' + tok);
  // the owner reads it with the session of the dashboard
  assert.equal((await call('POST', '/api/desk/p-india/state', { token: ownerToken, json: {} })).status, 200);
  // a stage and a note
  r = await call('POST', '/api/desk/p-india/change', { json: { initData: initData(ARJ), op: 'person', id: 'ecochakra-900501', stage: 'call', note: 'Созвон в пятницу' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.people.find((x) => x.id === 'ecochakra-900501').stage, 'call');
  assert.equal((await call('POST', '/api/desk/p-india/change', { json: { initData: initData(ARJ), op: 'person', id: 'ecochakra-900501', stage: 'lost' } })).status, 400);
  // the owner gives a task: the bot tells Arjun, with a button to the tasks
  let n = tgCalls.length;
  r = await call('POST', '/api/desk/p-india/change', { token: ownerToken, json: { op: 'task-add', title: 'Позвонить Марии', who: String(ARJ.id), due: '2026-12-10', person: 'ecochakra-900501' } });
  assert.equal(r.status, 200);
  const t = r.json.tasks.find((x) => x.title === 'Позвонить Марии');
  assert.equal(t.who, String(ARJ.id));
  let told = sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(ARJ.id));
  assert.match(told.params.text, /Новая задача[\s\S]*Позвонить Марии[\s\S]*10\.12\.2026[\s\S]*Мария/);
  assert.match(JSON.stringify(told.params.reply_markup), /\/desk\/p-india#tasks/);
  // a task goes only to somebody who runs the project
  assert.equal((await call('POST', '/api/desk/p-india/change', { token: ownerToken, json: { op: 'task-add', title: 'x', who: String(ED.id) } })).status, 400);
  // Arjun marks it done: the owner hears it
  n = tgCalls.length;
  r = await call('POST', '/api/desk/p-india/change', { json: { initData: initData(ARJ), op: 'task-set', id: t.id, status: 'done' } });
  assert.equal(r.json.tasks.find((x) => x.id === t.id).status, 'done');
  told = sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(OWNER.id));
  assert.match(told.params.text, /Арджун[\s\S]*сделанной[\s\S]*Позвонить Марии/);
  // a voice note: the recording is kept, the text comes from the speech-to-text service, only the desk hands it out
  sttCalls.length = 0; sttAnswer = { text: 'Мария готова вести мастер-класс' };
  const rv = await fetch(BASE + '/api/desk/p-india/voice/ecochakra-900501', { method: 'POST', headers: { 'content-type': 'audio/webm', 'x-telegram-init-data': initData(ARJ), 'x-duration': '12' }, body: Buffer.alloc(2000, 1) });
  assert.equal(rv.status, 200);
  const v = (await rv.json()).people.find((x) => x.id === 'ecochakra-900501').voices[0];
  assert.equal(v.text, 'Мария готова вести мастер-класс');
  assert.equal(v.sec, 12);
  assert.equal(sttCalls.length, 1);
  assert.equal((await fetch(BASE + '/api/desk/p-india/voice/ecochakra-900501', { method: 'POST', headers: { 'content-type': 'text/plain', 'x-telegram-init-data': initData(ARJ) }, body: Buffer.alloc(2000, 1) })).status, 400);
  assert.equal((await fetch(BASE + '/api/desk/p-india/voice/ecochakra-900501', { method: 'POST', headers: { 'content-type': 'audio/webm', 'x-telegram-init-data': initData(ED) }, body: Buffer.alloc(2000, 1) })).status, 403);
  const file = await call('POST', '/api/desk/p-india/voice-file', { json: { initData: initData(ARJ), file: v.file } });
  assert.equal(file.status, 200);
  assert.equal((await call('POST', '/api/desk/p-india/voice-file', { json: { initData: initData(ARJ), file: 'someoneelsesfile' } })).status, 404);
  r = await call('POST', '/api/desk/p-india/change', { json: { initData: initData(ARJ), op: 'voice-del', id: 'ecochakra-900501', voice: v.id } });
  assert.equal(r.json.people.find((x) => x.id === 'ecochakra-900501').voices.length, 0);
  // learning: steps are marked, switching the walk off is kept per person
  r = await call('POST', '/api/desk/p-india/change', { json: { initData: initData(ARJ), op: 'learn', step: 'card' } });
  assert.ok(r.json.learn.steps.card);
  assert.equal((await call('POST', '/api/desk/p-india/change', { json: { initData: initData(ARJ), op: 'learn', step: 'fly' } })).status, 400);
  r = await call('POST', '/api/desk/p-india/change', { json: { initData: initData(ARJ), op: 'learn', off: true } });
  assert.equal(r.json.learn.off, true);
  assert.equal((await call('POST', '/api/desk/p-india/state', { token: ownerToken, json: {} })).json.learn.off, false, 'the owner has a walk of their own');
  // first tasks for a newcomer: seven at once, one message from the bot, never twice
  n = tgCalls.length;
  r = await call('POST', '/api/desk/p-india/change', { token: ownerToken, json: { op: 'starter', who: String(ARJ.id) } });
  assert.equal(r.json.tasks.filter((x) => x.who === String(ARJ.id) && x.starter).length, 7);
  const sent = sinceMark(n, 'sendMessage').filter((c) => String(c.params.chat_id) === String(ARJ.id));
  assert.equal(sent.length, 1);
  assert.match(sent[0].params.text, /задачи на знакомство[\s\S]*1\. Пройди обучение/);
  assert.equal((await call('POST', '/api/desk/p-india/change', { token: ownerToken, json: { op: 'starter', who: String(ARJ.id) } })).status, 400);
  // a backup carries the desk
  assert.ok(cfg().serverOnly.includes('desks'));
  // the bot gives the coordinator a button to the page
  n = tgCalls.length;
  await update(msg(ARJ, { text: '/desk' }));
  assert.match(JSON.stringify(sinceMark(n, 'sendMessage').map((c) => c.params.reply_markup)), /\/desk\/p-india/);
});

test('the path of an intern: steps open one by one, the reward stays on the server until her card is accepted', async () => {
  const db = require('../src/db');
  const MEN = { id: 777421, first_name: 'Ментор', username: 'mentor_path' }, INT = { id: 777422, first_name: 'Стажёр', username: 'intern_path' }, OUT = { id: 777423, first_name: 'Чужой' };
  await db.upsertMember(String(MEN.id), 'mentor_path', 'Ментор', 'manager'); await db.setMemberAccess(String(MEN.id), 'manager', ['p-india']);
  await db.upsertMember(String(INT.id), 'intern_path', 'Стажёр', 'editor'); await db.setMemberAccess(String(INT.id), 'editor', ['p-india']);
  await db.upsertMember(String(OUT.id), '', 'Чужой', 'editor'); await db.setMemberAccess(String(OUT.id), 'editor', ['p-india']);
  const st = (u, body) => call('POST', '/api/path/p-india/state', { json: Object.assign({ initData: initData(u) }, body || {}) });
  const ch = (u, body) => call('POST', '/api/path/p-india/change', { json: Object.assign({ initData: initData(u) }, body) });
  assert.equal((await call('GET', '/path/p-india')).status, 200);
  assert.equal((await call('POST', '/api/path/p-india/state', { json: {} })).status, 401);
  // before the path starts only the mentor opens it
  assert.equal((await st(INT)).status, 403);
  let r = await st(MEN);
  assert.equal(r.status, 200);
  assert.equal(r.json.on, false);
  assert.ok(r.json.people.some((p) => p.id === String(INT.id)), 'the mentor picks the intern among the members of the project');
  assert.equal((await ch(INT, { op: 'setup', intern: String(INT.id) })).status, 403);
  assert.equal((await ch(MEN, { op: 'setup', intern: '999' })).status, 400);
  let n = tgCalls.length;
  r = await ch(MEN, { op: 'setup', intern: String(INT.id) });
  assert.equal(r.status, 200);
  assert.ok(r.json.on && r.json.cards.length >= 10 && r.json.events.length);
  assert.ok(sinceMark(n, 'sendMessage').some((c) => String(c.params.chat_id) === String(INT.id)), 'the bot tells the intern');
  // the reward of the first card: the mentor keeps its link, the intern sees neither text nor link
  r = await ch(MEN, { op: 'step', id: 'needs', link: 'https://example.com/secret-needs' });
  assert.equal(r.status, 200);
  assert.equal((await ch(MEN, { op: 'step', id: 'needs', link: 'javascript:alert(1)' })).status, 400);
  assert.equal((await ch(MEN, { op: 'step', id: 'p2', state: 'open' })).status, 400, 'a step opens only after the one before it');
  r = await st(INT);
  assert.equal(r.status, 200);
  assert.equal(r.json.me.role, 'intern');
  assert.ok(!JSON.stringify(r.json).includes('secret-needs'), 'a closed step never leaves the server for the intern');
  const needs = r.json.steps.find((s) => s.id === 'needs');
  assert.equal(needs.state, 'locked'); assert.equal(needs.p, undefined);
  const k5 = r.json.cards.find((c) => c.id === 'k5');
  assert.ok(k5.locked && k5.desc === undefined, 'a card closed until its step shows only its name');
  assert.equal((await st(OUT)).status, 403, 'another member of the project does not open the path');
  // the intern cannot do what the mentor does
  assert.equal((await ch(INT, { op: 'step', id: 'needs', state: 'open' })).status, 400);
  assert.equal((await ch(INT, { op: 'card', id: 'k2', act: 'accept' })).status, 400);
  assert.equal((await ch(INT, { op: 'card', id: 'k3', act: 'take' })).status, 400, "the mentor's card is not hers");
  assert.equal((await ch(INT, { op: 'card', id: 'k5', act: 'take' })).status, 400, 'a closed card is not taken');
  // take, hand in, get it back, hand in again, accepted: money, XP and the next step
  assert.equal((await ch(INT, { op: 'card', id: 'k2', act: 'take' })).status, 200);
  n = tgCalls.length;
  r = await ch(INT, { op: 'card', id: 'k2', act: 'submit', note: 'https://github.com/x/y/pull/1' });
  assert.equal(r.json.cards.find((c) => c.id === 'k2').col, 'review');
  assert.ok(sinceMark(n, 'sendMessage').some((c) => String(c.params.chat_id) === String(MEN.id)), 'the mentor hears of the card handed in');
  assert.equal((await ch(MEN, { op: 'card', id: 'k2', act: 'back', note: '' })).status, 400, 'a card goes back with a remark');
  r = await ch(MEN, { op: 'card', id: 'k2', act: 'back', note: 'Добавь источники' });
  assert.equal(r.json.cards.find((c) => c.id === 'k2').col, 'doing');
  await ch(INT, { op: 'card', id: 'k2', act: 'submit', note: 'Источники добавлены' });
  n = tgCalls.length;
  r = await ch(MEN, { op: 'card', id: 'k2', act: 'accept' });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.money.earned, r.json.money.xp, r.json.money.share], [20, 20, 1]);
  assert.equal(r.json.steps.find((s) => s.id === 'card1').state, 'done');
  assert.equal(r.json.steps.find((s) => s.id === 'needs').state, 'open');
  assert.match(JSON.stringify(sinceMark(n, 'sendMessage').map((c) => c.params)), /Нужды путника/);
  r = await st(INT);
  assert.equal(r.json.steps.find((s) => s.id === 'needs').link, 'https://example.com/secret-needs', 'the reward opens with the accepted card');
  assert.equal((await ch(MEN, { op: 'card-del', id: 'k2' })).status, 400, 'an accepted card stays counted');
  // small cards pay but do not count toward the share; a payout lowers what is due
  await ch(INT, { op: 'card', id: 'm1', act: 'take' }); await ch(INT, { op: 'card', id: 'm1', act: 'submit' });
  r = await ch(MEN, { op: 'card', id: 'm1', act: 'accept' });
  assert.deepEqual([r.json.money.earned, r.json.money.share], [21, 1]);
  r = await ch(MEN, { op: 'paid', usd: 20, note: 'USDT' });
  assert.deepEqual([r.json.money.paid, r.json.money.due], [20, 1]);
  // the mentor adds a card and a meeting
  r = await ch(MEN, { op: 'card-add', t: 'Новая карточка', who: 'i', size: 'XS', due: '2026-12-20', dod: 'Пункт 1\nПункт 2' });
  assert.deepEqual(r.json.cards.find((c) => c.t === 'Новая карточка').dod, ['Пункт 1', 'Пункт 2']);
  assert.equal((await ch(MEN, { op: 'card-add', t: 'x', size: 'XL' })).status, 400);
  r = await ch(MEN, { op: 'event-add', date: '2026-12-21', kind: 'demo', t: 'Демо' });
  assert.ok(r.json.events.some((e) => e.t === 'Демо'));
  // a backup carries the path; the bot gives the intern a button
  assert.ok(cfg().serverOnly.includes('paths'));
  n = tgCalls.length;
  await update(msg(INT, { text: '/path' }));
  assert.match(JSON.stringify(sinceMark(n, 'sendMessage').map((c) => c.params.reply_markup)), /\/path\/p-india/);
});

test('the world of a project: a profile for a role, quests and levels, the map of the product, help offered to the team', async () => {
  const db = require('../src/db'), world = require('../src/world'), W = 'p-ecochakra';
  const IRA = { id: 900801, first_name: 'Ира', last_name: 'Лист', username: 'ira_list' }, OLEG = { id: 900802, first_name: 'Олег' }, NEW = { id: 900803, first_name: 'Нина' };
  const st = async (who, status = 200) => { const r = await call('POST', '/api/world/' + W + '/state', { json: { initData: initData(who) } }); assert.equal(r.status, status); return r.json; };
  const ch = (who, body) => call('POST', '/api/world/' + W + '/change', { json: Object.assign({ initData: initData(who) }, body) });
  const xp = (r) => r.json.me.level.xp;
  await call('PUT', '/api/db/projects/' + W, { token: ownerToken, json: { data: { name: 'ЭкоЧакра', status: 'active', order: 91 } } });
  const at = new Date().toISOString(), entry = (tg, answers, more) => ({ form: 'ecochakra-club', project: W, tg: String(tg), name: 'Гость', core: true, more: !!more, at, answers });
  const before = (await st(OWNER)).people;
  await db.setDoc('joins', 'ecochakra-club-900801', entry(IRA.id, { '0.1': 'Мастер: телесные практики, терапия', '2.1': ['Ремесленник / мастер'], '2.2': 'Йога и телесная терапия' }));
  await db.setDoc('joins', 'ecochakra-club-900802', entry(OLEG.id, { '0.1': 'Партнёр: пространство, организация, бизнес', '2.1': ['Владелец пространства / хаба'], '3.2': 'Да, действующее пространство / хаб' }, true));

  // the page opens by its project alone; nobody is let in without Telegram or a session
  assert.equal((await call('GET', '/world/' + W)).status, 200);
  assert.equal((await call('GET', '/world/p-circle')).status, 404);
  assert.equal((await call('GET', '/world/constructor')).status, 404);
  assert.equal((await call('POST', '/api/world/' + W + '/state', { json: {} })).status, 401);
  assert.equal((await call('POST', '/api/world/p-circle/state', { json: { initData: initData(IRA) } })).status, 404);

  // the role the answers point to
  const def = world.worldOf(W);
  assert.equal(world.guess(def, { '2.1': ['Ремесленник / мастер'], '2.2': 'Керамика, гончарный круг' })[0], 'craft');
  assert.equal(world.guess(def, { '2.1': ['Организатор ретритов / событий'] })[0], 'org');
  assert.equal(world.guess(def, { '2.2': 'Трансфер и экскурсии' })[0], 'city');
  assert.equal(world.guess(def, { '2.2': 'Культура' }).length, 0);

  // somebody who has not filled in the form sees the map and the numbers, and can do nothing yet
  const n0 = await st(NEW);
  assert.deepEqual([n0.me.joined, n0.me.level.xp, n0.manager, n0.players, n0.people], [false, 0, false, undefined, before + 2]);
  assert.equal((await ch(NEW, { op: 'role', role: 'hub' })).json.error, 'form_first');

  // Ira: the form has brought XP, the role is suggested, she chooses it
  const i0 = await st(IRA);
  assert.deepEqual([i0.me.joined, i0.me.roles.length, i0.me.hint[0], i0.me.level.xp, i0.me.level.name], [true, 0, 'master', 100, 'Росток']);
  assert.match(i0.me.club.link, /start=jr_[0-9a-f]{8}$/);
  assert.equal(i0.me.quests.some((q) => q.kind === 'say'), false, 'the quests of a role come with the role');
  assert.equal((await ch(IRA, { op: 'quest', id: 'm-offer', text: 'Провожу занятия йогой' })).status, 400);
  assert.equal((await ch(IRA, { op: 'role', role: 'king' })).status, 400);
  let r = await ch(IRA, { op: 'role', role: 'master' });
  assert.deepEqual([r.json.me.roles[0], xp(r), r.json.me.quests.filter((q) => q.kind === 'say').length], ['master', 120, 3]);
  // a quest takes an answer; the same one twice brings its XP once; a quest of another role is refused
  assert.equal((await ch(IRA, { op: 'quest', id: 'm-offer', text: 'йога' })).json.error, 'short');
  assert.equal((await ch(IRA, { op: 'quest', id: 'h-place', text: 'Дом в горах на десять человек' })).status, 400);
  assert.equal(xp(await ch(IRA, { op: 'quest', id: 'm-offer', text: 'Мягкая йога, час, до десяти человек' })), 160);
  r = await ch(IRA, { op: 'quest', id: 'm-offer', text: 'Мягкая йога, полтора часа, <b>до десяти</b> человек' });
  assert.equal(xp(r), 160);
  // another role keeps what was earned
  assert.equal(xp(await ch(IRA, { op: 'role', role: 'org' })), 160);
  await ch(IRA, { op: 'role', role: 'master' });

  // several roles: the first is the main one, each brings its quests and is counted; none, an unknown one are refused
  const m1 = (await st(IRA)).roles.find((x) => x.id === 'hub').n;
  r = await ch(IRA, { op: 'role', roles: ['hub', 'master', 'hub'] });
  assert.deepEqual([r.json.me.roles, xp(r), r.json.me.quests.filter((q) => q.kind === 'say').map((q) => q.role)], [['hub', 'master'], 160, ['hub', 'hub', 'hub', 'master', 'master', 'master']]);
  assert.equal(r.json.roles.find((x) => x.id === 'hub').n, m1 + 1);
  for (const roles of [[], ['hub', 'king']]) assert.equal((await ch(IRA, { op: 'role', roles })).status, 400);
  assert.deepEqual(world.guess(def, { '2.1': ['Владелец пространства / хаба', 'Организатор ретритов / событий'], '3.2': 'Да, действующее пространство / хаб', '2.2': 'Йога' }), ['hub', 'org']);
  // a player saved with a single role, as the first ones were
  await db.mutateDoc('players', W + '-' + IRA.id, (d) => { delete d.roles; d.role = 'master'; return d; });
  assert.deepEqual((await st(IRA)).me.roles, ['master']);

  // help: the team hears it once, with the person and the words escaped; the XP comes for the first offer
  let n = tgCalls.length;
  r = await ch(IRA, { op: 'support', kind: 'money', text: '50 <евро> в месяц' });
  assert.equal(xp(r), 210); assert.equal(r.json.me.help.length, 1); assert.ok(r.json.helpers >= 1);
  const told = sinceMark(n, 'sendMessage').filter((c) => String(c.params.chat_id) === String(OWNER.id));
  assert.equal(told.length, 1); assert.match(told[0].params.text, /Ира Лист<\/b> \(@ira_list\)[\s\S]*деньгами[\s\S]*50 &lt;евро&gt; в месяц/);
  assert.equal(sinceMark(n, 'createInvoiceLink').length, 0, 'nothing is charged');
  assert.equal(xp(await ch(IRA, { op: 'support', kind: 'time', text: 'Два вечера в неделю' })), 210);
  assert.equal((await ch(IRA, { op: 'support', kind: 'gold', text: 'Много золота' })).status, 400);

  // a participant marks nothing on the map and sees nobody's answers; Oleg gets a suggestion and the XP of the full form
  assert.equal((await ch(IRA, { op: 'step', id: 's1', done: true })).status, 403);
  assert.equal((await ch(IRA, { op: 'group', link: 'https://t.me/+abcdef' })).status, 403);
  const o0 = await st(OLEG);
  assert.deepEqual([o0.me.hint[0], o0.me.level.xp, o0.players], ['hub', 160, undefined]);
  assert.doesNotMatch(JSON.stringify(o0), /Мягкая йога|евро|ira_list/);
  assert.ok(o0.roles.find((x) => x.id === 'master').n >= 1 && o0.roles.find((x) => x.id === 'hub').n >= 1);

  // the owner: steps move the progress, the link of the group brings two quests, the players are listed with their answers
  const m0 = (await st(OWNER)).map;
  assert.deepEqual([m0.stages[0].state, m0.stages[1].state, m0.stages[2].state, m0.pct], ['done', 'now', 'next', Math.round((m0.done / m0.of) * 100)]);
  r = await ch(OWNER, { op: 'step', id: 's1', done: true });
  assert.equal(r.json.map.done, m0.done + 1);
  assert.equal((await ch(OWNER, { op: 'step', id: 'r1', done: false })).json.map.stages[0].state, 'now');
  await ch(OWNER, { op: 'step', id: 'r1', done: true });
  assert.equal((await ch(OWNER, { op: 'step', id: 'zz', done: true })).status, 400);
  assert.equal((await ch(OWNER, { op: 'group', link: 'https://evil.example/+abcdef' })).json.error, 'bad_link');
  r = await ch(OWNER, { op: 'group', link: 'https://t.me/+abcdef' });
  const ira = r.json.players.find((p) => p.username === 'ira_list');
  assert.deepEqual([ira.roles[0], ira.answers.length, ira.answers[0].title, ira.help.map((h) => h.kind)], ['master', 1, 'Опишите свою практику', ['Деньгами', 'Временем']]);
  assert.deepEqual((await st(IRA)).me.quests.filter((q) => q.id === 'group').map((q) => q.done), [false]);

  // the present: put into the balance once, while it lasts; the bot counts it too
  const g0 = (await st(IRA)).me, def2 = world.worldOf(W), until = def2.gift.until;
  def2.gift.until = new Date(Date.now() + 60000).toISOString();
  assert.equal((await ch(NEW, { op: 'gift' })).json.error, 'form_first');
  r = await ch(IRA, { op: 'gift' });
  assert.deepEqual([r.json.me.club.coins, r.json.me.gift, r.json.me.club.gifts], [g0.club.coins + 108, null, [{ n: 108, title: 'Новогодний подарок' }]]);
  assert.equal((await ch(IRA, { op: 'gift' })).json.me.club.coins, g0.club.coins + 108, 'once');
  assert.match(await require('../src/join').clubText(IRA, 'prooloog_bot'), new RegExp(String(g0.club.coins + 108)));
  def2.gift.until = '2020-01-01T00:00:00Z';
  assert.equal((await st(OLEG)).me.gift, null); assert.equal((await ch(OLEG, { op: 'gift' })).json.error, 'no_gift');
  def2.gift.until = until;

  // the catalogue: open to everybody who has filled in the form; it shows what they wrote for it and nothing of the form
  const folk = (who) => call('POST', '/api/world/' + W + '/people', { json: { initData: initData(who) } });
  assert.equal((await folk(OLEG)).json.people.length, 0, 'a card of one\'s own is not needed to look');
  assert.equal((await folk(NEW)).json.error, 'form_first');
  assert.equal((await ch(NEW, { op: 'card', card: { name: 'Нина', city: 'Батуми', does: 'Йога' } })).json.error, 'form_first');
  assert.equal((await ch(OLEG, { op: 'card', card: { name: 'Олег', city: 'Батуми', does: 'Дом у моря' } })).json.error, 'role_first');
  assert.equal((await st(IRA)).me.cardHint.does, 'Йога и телесная терапия');
  assert.equal((await folk(OWNER)).json.people.length, 0, 'a hint is not a card');
  r = await ch(IRA, { op: 'card', card: { name: 'Ира', city: ' ', does: 'Йога' } });
  assert.deepEqual([r.json.error, r.json.fields], ['card_empty', ['city']]);
  for (const link of ['javascript:alert(1)', 'data:text/html,x', 'https://a@b.com/', 'слово']) assert.equal((await ch(IRA, { op: 'card', card: { name: 'Ира', city: 'Батуми', does: 'Йога', link } })).json.error, 'bad_url');
  const x0 = (await st(IRA)).me.level.xp;
  r = await ch(IRA, { op: 'card', card: { name: 'Ира', city: 'Батуми', does: 'Мягкая\nйога', say: 'Дышать', formats: [{ n: 'Час', p: '20 $' }, { n: ' ' }, 'x'], online: true, link: 'ira.example/yoga', tg: true, photo: true, held: false, id: 'mine' } });
  assert.deepEqual([r.status, xp(r), r.json.cards, r.json.me.card.link], [200, x0 + 70, 1, 'https://ira.example/yoga']);
  await ch(OLEG, { op: 'role', roles: ['hub'] });
  assert.equal((await ch(OLEG, { op: 'card', card: { name: 'Олег', city: 'Батуми', does: 'Дом у моря', tg: true } })).json.me.card.tg, false, 'no username, no button to write');
  r = await folk(OLEG);
  const c1 = r.json.people.find((p) => p.name === 'Ира');
  assert.deepEqual([r.json.people.length, c1.does, c1.username, c1.roles, c1.me, c1.held], [2, 'Мягкая йога', 'ira_list', ['master'], false, undefined]);
  assert.match(c1.id, /^[0-9a-f]{16}$/);
  assert.deepEqual([c1.say, c1.formats, c1.online, c1.offline, c1.place], ['Дышать', [{ n: 'Час', p: '20 $' }], true, false, { name: 'Батуми', lat: 41.65, lon: 41.64 }]);
  assert.deepEqual(['Worldwide, now - Dahab, Egypt', 'Убуд, Бали', 'Грузия, Тбилиси', 'Україна', 'мала Ростовка, село', ''].map((x) => world.placeOf(x).name), ['Дахаб', 'Бали', 'Тбилиси', 'Украина', 'Мала Ростовка', 'Другое место']);
  assert.doesNotMatch(JSON.stringify(r.json), /9008|терапия|евро|полтора часа/, 'neither the account number, nor the form, nor the quests');
  // without the button to write the username is not told; a card hidden leaves the catalogue, its XP stays
  await ch(IRA, { op: 'card', card: { name: 'Ира', city: 'Батуми', does: 'Йога', tg: false } });
  r = await folk(OLEG); assert.equal(r.json.people.find((p) => p.name === 'Ира').id, c1.id); assert.doesNotMatch(JSON.stringify(r.json), /ira_list/);
  assert.equal(xp(await ch(IRA, { op: 'card_off' })), x0 + 70);
  assert.equal((await folk(IRA)).json.people.some((p) => p.me), false); assert.equal((await folk(OLEG)).json.people.length, 1);
  // the team holds a card back: publishing it again does not bring it back, the team does
  await ch(IRA, { op: 'card', card: { name: 'Ира', city: 'Батуми', does: 'Йога' } });
  assert.equal((await ch(OLEG, { op: 'hold', id: c1.id, held: true })).status, 403);
  assert.equal((await ch(OWNER, { op: 'hold', id: c1.id, held: true })).status, 200);
  await ch(IRA, { op: 'card', card: { name: 'Ира', city: 'Батуми', does: 'Йога' } });
  assert.equal((await folk(IRA)).json.people.some((p) => p.me), false); assert.equal((await folk(OLEG)).json.people.length, 1);
  assert.equal((await folk(OWNER)).json.people.find((p) => p.id === c1.id).held, true);
  await ch(OWNER, { op: 'hold', id: c1.id, held: false });
  assert.equal((await folk(OLEG)).json.people.length, 2);

  // a word from the bot: the owner alone; a try, a chat of the project once, the participants once each
  const cast = (who, body) => call('POST', '/api/world/' + W + '/cast', { json: Object.assign({ initData: initData(who), text: 'С Новым <годом>, друзья' }, body) });
  assert.equal((await cast(IRA, { to: 'people' })).status, 403); assert.equal((await st(IRA)).cast, undefined);
  await db.setDoc('chats', 'g77001', { tg: '-10077001', title: 'Команда', on: true, project: W });
  await db.setDoc('chats', 'g77002', { tg: '-10077002', title: 'Чужой', on: true, project: 'p-other' });
  n = tgCalls.length;
  assert.equal((await cast(OWNER, { to: 'test' })).status, 200);
  assert.deepEqual(sinceMark(n, 'sendMessage').map((c) => String(c.params.chat_id)), [String(OWNER.id)]);
  assert.equal((await cast(OWNER, { to: 'chat', chat: 'g77002' })).status, 400);
  n = tgCalls.length;
  r = await cast(OWNER, { to: 'chat', chat: 'g77001' });
  assert.ok(r.json.cast.chats.find((c) => c.id === 'g77001').at);
  const inChat = sinceMark(n, 'sendMessage')[0].params;
  assert.deepEqual([inChat.chat_id, inChat.text, inChat.reply_markup.inline_keyboard[0][0].url], ['-10077001', 'С Новым &lt;годом&gt;, друзья', 'https://t.me/prooloog_test_bot?start=w_' + W]);
  assert.equal((await cast(OWNER, { to: 'chat', chat: 'g77001' })).json.error, 'already');
  n = tgCalls.length;
  r = await cast(OWNER, { to: 'people' });
  const total = r.json.cast.total;
  assert.equal((await cast(OWNER, { to: 'people' })).json.error, 'sending');
  let done; for (let k = 0; k < 100; k++) { done = (await st(OWNER)).cast; if (!done.busy) break; await new Promise((ok) => setTimeout(ok, 50)); }
  const got = sinceMark(n, 'sendMessage').map((c) => String(c.params.chat_id));
  assert.ok(total >= 2); assert.deepEqual([done.sent, got.length, new Set(got).size, got.includes(String(OWNER.id)), got.includes(String(IRA.id))], [total, total, total, false, true]);
  n = tgCalls.length; await cast(OWNER, { to: 'people' }); await new Promise((ok) => setTimeout(ok, 100));
  assert.equal(sinceMark(n, 'sendMessage').length, 0, 'nobody gets it twice');
  await db.deleteDoc('chats', 'g77001'); await db.deleteDoc('chats', 'g77002');

  // whoever fills in the club form of the project gets the button of the profile with the thanks
  const wtok = await require('../src/join').linkFor(W, 'ecochakra-club'), ZOE = { id: 900804, first_name: 'Zoe' };
  n = tgCalls.length;
  assert.equal((await call('POST', '/api/join/' + wtok + '/submit', { json: { initData: initData(ZOE), part: 'core', agree: true, answers: {
    '0.1': 'Участник клуба', '1.1': 'Zoe', '1.2': '+995 555 00 00 02', '1.3': 'guest@example.com', '1.5': ['Telegram'], '2.1': ['Путешественник / участник сети'], '2.2': 'Керамика',
    '3.1': 'Тбилиси, Грузия', '3.2': 'Нет, но хочу быть участником сети', '4.1': ['Медиа и продвижение'], '9.3': ['Знания и обучение'], '5.1': ['Обучение и передача знаний'], '6.1': ['Участник сети / путешественник'],
    '7.1': 'До 2', '8.1': ['Обсуждаемо'], '9.1': 'Пока затрудняюсь ответить', '10.5': 'Пока затрудняюсь ответить' } } })).status, 200);
  const hello = sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(ZOE.id) && c.params.reply_markup);
  assert.equal(hello.params.reply_markup.inline_keyboard[0][0].web_app.url, 'https://prooloog.test/world/' + W);

  // the English: the bot offers it, the choice holds for the form, the profile and the messages; what is stored stays Russian
  const ANN = { id: 900805, first_name: 'Ann', language_code: 'en' }, kbOf = (c) => c.params.reply_markup.inline_keyboard;
  await update(msg(ANN, { text: '/start join_' + wtok }));
  assert.match(lastSay().params.text, /Form for members and masters/); assert.doesNotMatch(lastSay().params.text, /[А-Яа-я]/);
  assert.equal(kbOf(lastSay())[1][0].callback_data, 'jl:ru:' + wtok);
  await update(tap(ANN, 'jl:ru:' + wtok)); assert.match(lastSay().params.text, /Анкета участника и мастера/);
  await update(tap(ANN, 'jl:en:' + wtok)); assert.match(lastSay().params.text, /Form for members and masters/);
  const me5 = await call('POST', '/api/join/' + wtok + '/me', { json: { initData: initData(ANN) } }); assert.equal(me5.json.lang, 'en');
  const e0 = await st(ANN);
  assert.equal(e0.lang, 'en'); assert.equal(e0.roles.find((x) => x.id === 'craft').name, 'Artisan'); assert.doesNotMatch(JSON.stringify([e0.title, e0.lead, e0.roles, e0.map]), /[А-Яа-я]/);
  assert.equal((await st(ZOE)).lang, 'ru');
  assert.equal((await ch(ZOE, { op: 'lang', lang: 'en' })).json.lang, 'en');
  assert.equal((await st(ZOE)).me.form.answers['2.2'], 'Керамика'); assert.equal((await st(ZOE)).me.form.answers['0.1'], 'Участник клуба');
  assert.equal((await ch(ZOE, { op: 'lang', lang: 'xx' })).status, 400);

  // whoever has filled the form in is led to the profile: by the link of the form, by a bare /start, by a word to the bot
  for (const text of ['/start join_' + wtok, '/start', 'hello']) {
    await update(msg(ZOE, { text })); assert.doesNotMatch(lastSay().params.text, /закрытый/);
    assert.equal(kbOf(lastSay())[0][0].web_app.url, 'https://prooloog.test/world/' + W, text);
  }
  await update(msg({ id: 900899, first_name: 'Чужой' }, { text: '/start' })); assert.match(lastSay().params.text, /закрытый/i);
  await ch(ZOE, { op: 'lang', lang: 'ru' });

  // the early form of the team counts as well: the balance, the link and the gift are there, the numbers of the club do not move
  const TASHA = { id: 900806, first_name: 'Таша' }, irasNo = (await st(IRA)).me.club.no;
  await db.setDoc('joins', 'ecochakra-900806', Object.assign(entry(TASHA.id, {}), { form: 'ecochakra', at: '2020-01-01T00:00:00Z' }));
  const t0 = (await st(TASHA)).me;
  assert.deepEqual([t0.joined, t0.club.no, t0.club.coins > 0, /^https:\/\/t\.me\//.test(t0.club.link), (await st(IRA)).me.club.no], [true, 0, true, true, irasNo]);
  await db.deleteDoc('joins', 'ecochakra-900806');

  // her own answers: seen by her alone, changed a step at a time; the contact card follows the phone it took from them
  const z0 = await st(ZOE), card = async () => (await db.getDoc('contacts', 'jn-900804')).data;
  assert.equal(z0.me.form.answers['1.2'], '+995 555 00 00 02'); assert.equal(z0.me.form.steps.some((s) => s.id === 'cm'), false, 'the step of a master goes with the first one');
  assert.equal((await st(NEW)).me.form, null);
  const contacts = { '1.1': 'Zoe Z', '1.2': '+995 555 00 00 03', '1.3': 'guest@example.com', '1.5': ['Telegram'] };
  r = await ch(ZOE, { op: 'answers', step: 'c1', answers: contacts });
  assert.equal(r.status, 200); assert.equal(r.json.me.form.answers['1.2'], '+995 555 00 00 03'); assert.equal(r.json.me.form.answers['2.2'], 'Керамика', 'the other steps stay');
  assert.equal((await card()).phone, '+995 555 00 00 03');
  await db.updateDoc('contacts', 'jn-900804', { phone: '+1 555' });
  await ch(ZOE, { op: 'answers', step: 'c1', answers: Object.assign({}, contacts, { '1.2': '+995 555 00 00 04' }) });
  assert.equal((await card()).phone, '+1 555', 'a phone the team wrote itself stays');
  r = await ch(ZOE, { op: 'answers', step: 'c1', answers: Object.assign({}, contacts, { '1.3': 'nope' }) });
  assert.deepEqual([r.status, r.json.error, r.json.fields], [400, 'bad_answers', ['1.3']]);
  // «Мастер» asks for the practice at once; back to a member, the answers about the practice go
  const mst = { '0.1': 'Мастер: телесные практики, терапия' };
  assert.deepEqual((await ch(ZOE, { op: 'answers', step: 'c0', answers: mst })).json.fields, ['m.1', 'm.2', 'm.3', 'm.4']);
  r = await ch(ZOE, { op: 'answers', step: 'c0', answers: Object.assign({ 'm.1': ['Йога'], 'm.2': ['Онлайн'], 'm.3': 'До года', 'm.4': 'Да, готов(а)' }, mst) });
  assert.deepEqual(r.json.me.form.answers['m.1'], ['Йога']);
  r = await ch(ZOE, { op: 'answers', step: 'c0', answers: { '0.1': 'Участник клуба' } });
  assert.equal(r.json.me.form.answers['m.1'], undefined);
  for (const [who, step] of [[ZOE, 'm1'], [ZOE, 'zz'], [ZOE, 'c9']]) assert.equal((await ch(who, { op: 'answers', step, answers: {} })).status, 400);
  assert.equal((await ch(NEW, { op: 'answers', step: 'c1', answers: contacts })).json.error, 'form_first');

  // the bot: /profile and the link of the world give the button to anybody
  for (const text of ['/profile', '/start w_' + W]) { await update(msg(NEW, { text })); assert.equal(lastSay().params.reply_markup.inline_keyboard[0][0].web_app.url, 'https://prooloog.test/world/' + W); }
  await update(msg(NEW, { text: '/start w_p-circle' }));
  assert.match(lastSay().params.text, /ещё не открыта/);
  assert.ok(cfg().serverOnly.includes('worlds') && cfg().serverOnly.includes('players'));
});

test('the form of an intern: whoever fills it in becomes a member of the project and the intern of its path', async () => {
  const NEW = { id: 777431, first_name: 'Настя', username: 'nastya_new' }, LATE = { id: 777432, first_name: 'Лена' };
  await call('PUT', '/api/db/projects/p-intern', { token: ownerToken, json: { data: { name: 'Путник', status: 'idea', order: 90 } } });
  // the mentor gets the link to the form of an intern on the page of the path
  let r = await call('POST', '/api/path/p-intern/state', { token: ownerToken, json: {} });
  assert.equal(r.status, 200);
  assert.equal(r.json.on, false);
  const tok = /start=join_([A-Za-z0-9_-]+)/.exec(r.json.invite)[1];
  // the bot gives the mentor a button to the page before the path begins
  let k = tgCalls.length;
  await update(msg(OWNER, { text: '/path путник' }));
  assert.match(JSON.stringify(sinceMark(k, 'sendMessage').map((c) => c.params.reply_markup)), /Начать путь · Путник[\s\S]*\/path\/p-intern/);
  // the form of an intern belongs to EcoChakra and to the projects that use it, and is never their team form
  assert.ok(require('../src/join').serves(require('../src/join').form('intern'), 'p-ecochakra'));
  assert.notEqual((require('../src/join').teamFormOf('p-ecochakra') || {}).id, 'intern');
  assert.notEqual((require('../src/join').teamFormOf('p-intern') || {}).id, 'intern');
  const f = require('../src/join').form('intern'), answers = {};
  f.steps.filter((s) => s.part === 'core').forEach((s) => s.qs.forEach((q) => { if (q.req) answers[q.id] = q.t === 'many' ? [q.opts[0]] : q.t === 'one' ? q.opts[0] : 'Ответ'; }));
  let n = tgCalls.length;
  r = await call('POST', '/api/join/' + tok + '/submit', { json: { initData: initData(NEW), part: 'core', answers, agree: true } });
  assert.equal(r.status, 200);
  const m = await require('../src/db').getMember(String(NEW.id));
  assert.ok(m && m.projects.includes('p-intern'), 'she is a member of the project');
  r = await call('POST', '/api/path/p-intern/state', { json: { initData: initData(NEW) } });
  assert.equal(r.status, 200);
  assert.equal(r.json.me.role, 'intern');
  assert.ok(r.json.on && r.json.cards.length);
  assert.equal(r.json.steps.find((s) => s.id === 'form').state, 'done');
  assert.match(r.json.steps.find((s) => s.id === 'form').link, /\/join\//);
  const told = sinceMark(n, 'sendMessage');
  assert.ok(told.some((c) => String(c.params.chat_id) === String(NEW.id) && /путь стажёра/.test(c.params.text)), 'the intern hears her path is open');
  assert.ok(told.some((c) => /заполнила анкету стажёра/.test(c.params.text)), 'the mentor hears of it');
  // a second person by the same link joins the project but does not take the path over
  n = tgCalls.length;
  await call('POST', '/api/join/' + tok + '/submit', { json: { initData: initData(LATE), part: 'core', answers, agree: true } });
  assert.equal((await call('POST', '/api/path/p-intern/state', { json: { initData: initData(LATE) } })).status, 403);
  assert.ok(sinceMark(n, 'sendMessage').some((c) => /уже есть стажёр/.test(c.params.text)));
});

test('a trip: «/trip» under a .json file makes the project, events in the zone of the place with a note in the reminder, tasks', async () => {
  const remind = require('../src/remind'), clock = require('../src/clock'), trip = require('../src/trip');
  const def = {
    project: 'Поездка: тест', link: 'https://example.com/guide', zone: 'Asia/Kolkata',
    events: [
      { key: 'bus', title: 'Автобус в горы', date: '2027-03-05', time: '17:30', rem: [60], note: 'Бронь AB12\nПосадка у <заправки>' },
      { key: 'fly', title: 'Рейс', date: '2027-03-06', time: '13:10', zone: 'Asia/Dubai', rem: [180] },
    ],
    tasks: [{ key: 'buy', title: 'Купить билет', due: '2027-03-04' }],
  };
  const put = (id, body) => { tgFiles['files/' + id] = Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)); return id; };
  const file = (from, cap, id) => msg(from, { document: { file_id: id, file_name: 'trip.json', mime_type: 'application/json', file_size: 900 }, caption: cap });

  // a wrong file is told in plain words and keeps nothing; not the owner: not open
  await update(file(OWNER, '/trip', put('TRIPBAD1', { project: 'X', events: [{ title: 'Без даты' }] })));
  assert.match(lastSay().params.text, /Поездку не сохранил\. Событие №1 «Без даты»: дата/);
  assert.throws(() => trip.shape({ project: 'X', zone: 'Mars/Base', events: [] }), /часовой пояс/);
  await update(file(BOB, '/trip', put('TRIPOK0', def)));
  assert.ok(!(await call('GET', '/api/db/projects', { token: ownerToken })).json.docs.some((p) => p.data.name === 'Поездка: тест'));

  await update(file(OWNER, '/trip', put('TRIPOK1', def)));
  assert.match(lastSay().params.text, /Создал проект <b>Поездка: тест<\/b>: записей новых 3, обновлено 0/);
  const p = (await call('GET', '/api/db/projects', { token: ownerToken })).json.docs.find((x) => x.data.name === 'Поездка: тест');
  assert.deepEqual(p.data.links, [{ t: 'Путеводитель', u: 'https://example.com/guide' }]);
  const tz = await clock.appTz(), evs = (await call('GET', '/api/db/events', { token: ownerToken })).json.docs.filter((e) => e.data.project === p.id);
  assert.equal(evs.length, 2);
  const bus = evs.find((e) => e.data.title === 'Автобус в горы');
  // kept by the app's clock, told in the zone of the place
  const start = clock.wallToMs('2027-03-05', '17:30', 'Asia/Kolkata');
  assert.deepEqual([bus.data.date, bus.data.time], [clock.parts(start, tz).d, clock.parts(start, tz).t]);
  assert.equal(bus.data.zone, 'Asia/Kolkata');

  // the reminder carries the note, to the owner
  const n = tgCalls.length;
  await remind.tick(start - 60 * 60000 + 1000);
  const r = sinceMark(n, 'sendMessage').map((c) => c.params).find((x) => /Автобус в горы/.test(x.text));
  assert.equal(String(r.chat_id), String(OWNER.id));
  assert.match(r.text, /17:30 \(Индия, UTC\+5:30\)[\s\S]*\n\nБронь AB12\nПосадка у &lt;заправки&gt;$/);

  // the same file again: updated, no copies; a task done in the dashboard stays done
  const task = (await call('GET', '/api/db/tasks', { token: ownerToken })).json.docs.find((x) => x.data.project === p.id);
  await call('PATCH', '/api/db/tasks/' + task.id, { token: ownerToken, json: { data: { status: 'done' } } });
  await update(file(OWNER, '/trip', put('TRIPOK2', def)));
  assert.match(lastSay().params.text, /Обновил проект <b>Поездка: тест<\/b>: записей новых 0, обновлено 3/);
  assert.equal((await call('GET', '/api/db/events', { token: ownerToken })).json.docs.filter((e) => e.data.project === p.id).length, 2);
  assert.equal((await call('GET', '/api/db/tasks', { token: ownerToken })).json.docs.find((x) => x.id === task.id).data.status, 'done');
});

test('a club meetup in the same bot: setup, a guest pays by screenshot, the organizer confirms, the QR ticket lets in once', async () => {
  const GUEST = { id: 777301, first_name: 'Гия', username: 'gia_guest' };
  const at = new Date(Date.now() + 7 * 86400e3 + 4 * 3600e3);
  const p2 = (x) => String(x).padStart(2, '0');
  await update(msg(OWNER, { text: '/start' }));   // the owner is known to the bot
  // an admin can be added before the first meeting
  await update(msg(OWNER, { text: '/meet_admin @bob_editor' }));
  assert.match(lastSay().params.text, /@bob_editor теперь администратор встреч[\s\S]*start=kit_meet-admin/);
  const when = p2(at.getUTCDate()) + '.' + p2(at.getUTCMonth() + 1) + '.' + at.getUTCFullYear() + ' 18:00';
  await update(msg(OWNER, { text: '/meet_setup\nНазвание: Форум нетворкинг пати\nДата: ' + when + '\nМесто: Music Lab\nМест: 2\nЦена: 35\nРеквизиты: TBC 0000, Клуб\nСпикеры: Анна — продажи; Давид — маркетинг' }));
  assert.match(lastSay().params.text, /Встреча настроена[\s\S]*t\.me\/prooloog_test_bot\?start=meet/);
  // the bare command opens the form of the meeting in the mini app; the form reads and saves only for an admin
  await update(msg(OWNER, { text: '/meet_setup' }));
  assert.match(JSON.stringify(lastSay().params.reply_markup), /web_app[\s\S]*\/meet\/setup/);
  assert.match((await call('GET', '/meet/setup')).text, /Анкета встречи/);
  assert.equal((await call('POST', '/meet/api/setup', { json: { initData: initData(EVE) } })).status, 403);
  assert.equal((await call('POST', '/meet/api/setup', { json: { initData: 'bad' } })).status, 403);
  const form = (await call('POST', '/meet/api/setup', { json: { initData: initData(OWNER) } })).json.form;
  assert.equal(form.title, 'Форум нетворкинг пати');
  assert.equal(form.time, '18:00');
  assert.equal(form.account, 'TBC 0000, Клуб', 'requisites typed in one line come to the account field');
  assert.equal(form.people.length, 2, 'the form starts from the speakers of the first meeting');
  assert.equal((await call('POST', '/meet/api/photo', { json: { initData: initData(EVE), data: 'data:image/jpeg;base64,AAAA' } })).status, 403);
  const jpeg = 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(300, 7)]).toString('base64');
  const photo = (await call('POST', '/meet/api/photo', { json: { initData: initData(OWNER), data: jpeg } })).json.url;
  assert.match(photo, /^\/f\//);
  assert.equal((await call('GET', photo)).status, 200);
  const people = [{ name: 'Анна', topic: 'Продажи', about: 'О ней', photo }, { name: 'Давид', topic: 'Маркетинг', photo: 'https://evil.test/x.jpg' }, { name: 'Нино', topic: 'Финансы', photo: '/meet/speakers/khoroshilova.jpg' }];
  const saved = await call('POST', '/meet/api/setup', { json: { initData: initData(OWNER), fields: Object.assign({}, form, { venue: 'Music Lab, 2 этаж', bank: 'TBC Bank', account: 'GE29TB7777777777777777', recipient: 'Club Batumi', people, agenda: [{ time: '18:00', text: 'Сбор гостей' }, { time: '18:45', text: 'Спикеры' }, { time: 'После спикеров', text: 'Ужин' }, { time: '', text: '' }], seats: '2' }) } });
  assert.equal(saved.json.ok, true);
  assert.equal(saved.json.ready, true);
  assert.match(saved.json.link, /start=meet/);
  const again = (await call('POST', '/meet/api/setup', { json: { initData: initData(OWNER) } })).json.form;
  assert.equal(again.venue, 'Music Lab, 2 этаж');
  assert.deepEqual(again.people.map((x) => x.photo), [photo, '', '/meet/speakers/khoroshilova.jpg'], 'only our own photos stay');
  assert.equal(again.account, 'GE29TB7777777777777777');
  // the guests' page: programme as a timeline, speakers, requisites; nothing of the admin
  let asked = 0; require('../src/meetbot').use({ geocode: async (q) => { asked++; assert.match(q, /Music Lab, 2 этаж/); return { lat: 41.6404274, lng: 41.6139301 }; } });
  const pub = (await call('GET', '/meet/api/event')).json.event;
  assert.deepEqual(pub.geo, { lat: 41.6404274, lng: 41.6139301 }, 'the page gets the place to draw its own map');
  await call('GET', '/meet/api/event'); assert.equal(asked, 1, 'the place is looked up once');
  assert.deepEqual(pub.plan[1], { time: '18:45', text: 'Спикеры' });
  assert.deepEqual(pub.plan[2], { time: 'После спикеров', text: 'Ужин' });
  assert.equal(pub.plan.length, 3, 'an empty point is dropped');
  assert.equal(again.agenda.length, 3);
  assert.equal(pub.people[0].name, 'Анна');
  assert.equal(pub.recipient, 'Club Batumi');
  assert.equal(pub.left, 2);
  assert.equal(pub.seats, undefined);
  assert.match((await call('GET', '/meet/event')).text, /Встреча клуба/);
  assert.equal((await call('GET', '/meet/speakers/pushkarskaya.jpg')).status, 200);
  assert.equal(again.date, form.date);
  assert.match(again.rules, /QR-билет/);
  // a stranger who is not an admin cannot set a meeting up
  await update(msg(EVE, { text: '/meet_setup\nНазвание: Чужая' }));
  assert.doesNotMatch(lastSay().params.text, /настроена/);

  const n0 = tgCalls.length;
  await update(msg(GUEST, { text: '/start meet' }));
  assert.match(lastSay().params.text, /Форум нетворкинг пати/);
  const mb = sinceMark(n0, 'setChatMenuButton').find((c) => String(c.params.chat_id) === String(GUEST.id));
  assert.ok(mb, 'the guest gets the meeting app by the message box'); assert.match(mb.params.menu_button.web_app.url, /\/meet\/app$/);
  assert.match(JSON.stringify(lastSay().params.reply_markup), /\/meet\/event/);
  await update(tap(GUEST, 'm:reg'));
  assert.match(lastSay().params.text, /35 ₾[\s\S]*Банк: TBC Bank[\s\S]*<code>GE29TB7777777777777777<\/code>[\s\S]*<code>Club Batumi<\/code>/);
  assert.equal(lastSay().params.parse_mode, 'HTML');
  assert.match(JSON.stringify(lastSay().params.reply_markup), /\/meet\/event#pay/);
  await update(msg(GUEST, { text: 'вот' }));
  assert.match(lastSay().params.text, /скриншот/);
  await update(msg(GUEST, { photo: [{ file_id: 'SHOT1' }, { file_id: 'SHOT1BIG' }] }));
  assert.match(lastSay().params.text, /фамилию, имя и отчество/);
  await update(msg(GUEST, { text: 'Беридзе Гия' }));
  let n = tgCalls.length;
  await update(msg(GUEST, { contact: { phone_number: '995555123456', user_id: GUEST.id } }));
  const toOwner = sinceMark(n, 'sendPhoto').find((c) => String(c.params.chat_id) === String(OWNER.id));
  assert.ok(toOwner, 'the organizer gets the screenshot');
  assert.equal(toOwner.params.photo, 'SHOT1BIG');
  assert.match(toOwner.params.caption, /Беридзе Гия[\s\S]*\+995555123456/);
  assert.match(toOwner.params.caption, /билет уже выдан/);
  // nobody waits for the check: the rules (and then the ticket) come right after the screenshot
  assert.match(sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(GUEST.id) && /Вы зарегистрированы/.test(c.params.text)).params.text, /Условия участия/);
  const regOf = async () => (await require('../src/db').listDocs('meetregs')).find((d) => d.id.endsWith(':' + GUEST.id)).data;
  assert.deepEqual([(await regOf()).st, (await regOf()).check], ['paid', true]);

  // only an admin marks the payment as seen
  await update(tap(EVE, 'm:ok:' + GUEST.id));
  assert.equal((await regOf()).check, true);
  n = tgCalls.length;
  await update(tap(OWNER, 'm:ok:' + GUEST.id));
  assert.equal((await regOf()).check, false);
  assert.match(lastSay().params.caption || lastSay().params.text || '', /Оплата подтверждена/);
  n = tgCalls.length;
  await update(tap(GUEST, 'm:agree'));
  const ticket = sinceMark(n, 'sendPhoto').find((c) => c.params.multipart);
  assert.ok(ticket, 'the guest gets a QR picture');
  assert.equal(String(ticket.params.chat_id), String(GUEST.id));
  // right after the ticket the bot offers the menu: «Твоё блюдо уже ждёт»
  const offer = sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(GUEST.id) && /блюдо уже ждёт/.test(c.params.text));
  assert.ok(offer, 'the menu is offered after the ticket');
  assert.match(JSON.stringify(offer.params.reply_markup), /\/meet\/menu/);
  // the stand-in keeps only the caption's first line: the code is read from the list instead
  await update(msg(OWNER, { text: '/meet_list' }));
  assert.match(lastSay().params.text, /оплатили 1\/2[\s\S]*Беридзе Гия @gia_guest \+995555123456 · стол 1/);
  const reg = (await require('../src/db').listDocs('meetregs')).find((d) => d.id.endsWith(':' + GUEST.id));
  const code = reg.data.code;
  assert.match(code, /^BC-[A-Z0-9]{7}$/);

  // the door: without the door's cookie the link only shows the ticket; with it the first scan lets in, the second does not
  const plain = await call('GET', '/meet/t/' + code);
  assert.match(plain.text, /Покажите этот QR/);
  assert.equal((await call('GET', '/meet/door/wrong')).status, 404);
  const door = await fetch(BASE + '/meet/door/' + require('../src/meetbot').doorKey());
  const cookie = door.headers.get('set-cookie').split(';')[0];
  assert.match((await call('GET', '/meet/t/' + code, { headers: { cookie } })).text, /Добро пожаловать|Беридзе/);
  assert.match((await call('GET', '/meet/t/' + code, { headers: { cookie } })).text, /уже использован/);

  await update(msg(OWNER, { text: '/meet_list' }));
  assert.match(lastSay().params.text, /Пришли \(1\)/);
  // the administrator's instruction opens from the bot as a kit page
  assert.match((await call('GET', '/kit/meet-admin')).text, /инструкция администратора/);
  await update(msg(OWNER, { text: '/meet_help' }));
  assert.match(lastSay().params.text, /start=kit_meet-admin/);
  await update(msg(GUEST, { text: '/start kit_meet-admin' }));
  assert.match(JSON.stringify(lastSay().params.reply_markup), /\/kit\/meet-admin/);
  // the restaurant's answers from the instruction: only an admin saves them, the owner hears of them
  assert.equal((await call('POST', '/meet/api/food', { json: { initData: initData(EVE), fields: { card: 'x' } } })).status, 403);
  n = tgCalls.length;
  assert.equal((await call('POST', '/meet/api/food', { json: { initData: initData(OWNER), fields: { bank: 'TBC', account: 'GE11TB1111', recipient: 'Music Lab', confirm: 'musiclab_cash', setsOk: 'changed', sets: { geo: '65' }, share: '10%' } } })).json.ok, true);
  assert.match(sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(OWNER.id)).params.text, /TBC, GE11TB1111, Music Lab[\s\S]*@musiclab_cash[\s\S]*Грузинский: 65 ₾[\s\S]*Сытный: 70 ₾[\s\S]*10%/);
  assert.equal((await call('POST', '/meet/api/food', { json: { initData: initData(OWNER) } })).json.food.sets.geo, 65);
  // the menu: anyone looks, a guest with a ticket orders, pays the restaurant, the restaurant confirms, the kitchen hears
  assert.equal((await call('GET', '/meet/menu')).status, 200);
  // the venue's TVs: the club's emblem, animated
  assert.match((await call('GET', '/meet/tv')).text, /\/meet\/tv\/logo\.jpg/);
  assert.equal((await fetch(BASE + '/meet/tv/logo.jpg')).headers.get('content-type'), 'image/jpeg');
  assert.equal((await fetch(BASE + '/meet/tv/loop.mp4')).headers.get('content-type'), 'video/mp4');
  let mn = (await call('POST', '/meet/api/menu', { json: {} })).json;
  assert.equal(mn.ticket, false); assert.equal(mn.open, true); assert.equal(mn.card, '', 'no card for strangers');
  assert.equal(mn.menu.sets.find((x) => x.id === 'set:geo').price, 65);
  assert.ok(mn.menu.sets.find((x) => x.id === 'set:geo').parts[0].img.startsWith('https://app.mindu.agency/'));
  assert.ok(mn.menu.cats.length > 5);
  assert.equal((await call('POST', '/meet/api/menu', { json: { initData: initData(EVE), items: { '7455ff': 1 } } })).status, 400, 'no ticket, no order');
  mn = (await call('POST', '/meet/api/menu', { json: { initData: initData(GUEST) } })).json;
  assert.equal(mn.ticket, true); assert.equal(mn.table, '1'); assert.equal(mn.card, 'TBC, GE11TB1111, Music Lab'); assert.equal(mn.pay.account, 'GE11TB1111'); assert.equal(mn.min, 50);
  assert.equal((await call('POST', '/meet/api/menu', { json: { initData: initData(GUEST), items: { '7455ff': 1 } } })).status, 400, 'a pre-order starts from 50 ₾ with the service');
  n = tgCalls.length;
  mn = (await call('POST', '/meet/api/menu', { json: { initData: initData(GUEST), items: { 'set:geo': 1, '7455ff': 2, nope: 3 } } })).json;
  assert.deepEqual([mn.order.sub, mn.order.service, mn.order.total], [135, 13.5, 148.5]); assert.equal(mn.order.items.length, 2);
  assert.match(sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(GUEST.id)).params.text, /столу № 1[\s\S]*Обслуживание 10% — 13.5 ₾[\s\S]*Итого: 148.5 ₾[\s\S]*Банк: TBC[\s\S]*<code>GE11TB1111<\/code> 👈 <b>нажми<\/b>[\s\S]*<code>Music Lab<\/code>/);
  const RESTO = { id: 4242, first_name: 'Касса', username: 'musiclab_cash' };
  // the kitchen's group: only an admin binds it, messages go there in English and Georgian
  const KITCHEN = { id: -100777, type: 'supergroup', title: 'Kitchen' };
  await update(msg(EVE, { chat: KITCHEN, text: '/meet_kitchen' }));
  assert.equal(await require('../src/db').kvGet('meet:kitchen'), null, 'a stranger cannot bind the kitchen');
  await update(msg(OWNER, { chat: KITCHEN, text: '/meet_kitchen@prooloog_bot' }));
  assert.match(lastSay().params.text, /ეს ჯგუფი[\s\S]*This group/);
  assert.equal(String(lastSay().params.chat_id), String(KITCHEN.id));
  await update(msg(RESTO, { text: '/start meet' }));
  n = tgCalls.length;
  await update(msg(GUEST, { photo: [{ file_id: 'FOOD1' }] }));
  assert.match(lastSay().params.text, /отправлен ресторану/);
  const toResto = sinceMark(n, 'sendPhoto').find((c) => String(c.params.chat_id) === String(RESTO.id));
  assert.ok(toResto, 'the restaurant gets the screenshot'); assert.match(toResto.params.caption, /стол № 1[\s\S]*Итого: 148.5 ₾/);
  await update(tap(EVE, 'm:fok:' + GUEST.id));
  assert.equal((await require('../src/db').getDoc('meetregs', reg.id)).data.food.st, 'review', 'a stranger cannot confirm');
  n = tgCalls.length;
  await update(tap(RESTO, 'm:fok:' + GUEST.id));
  assert.match(sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(GUEST.id)).params.text, /блюдо уже ждёт[\s\S]*стол № 1/);
  assert.match(sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(OWNER.id)).params.text, /Передано в группу кухни[\s\S]*На кухню · стол № 1[\s\S]*Сет «Грузинский» × 1/);
  const toKitchen = sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(KITCHEN.id));
  assert.match(toKitchen.params.text, /New order[\s\S]*Table № 1[\s\S]*Set «Georgian» \/ სეტი «ქართული» × 1[\s\S]*Kharcho|Set «Georgian»/);
  assert.match(toKitchen.params.text, /Fried chicken \/ შემწვარი წიწილა × 2/);
  assert.doesNotMatch(toKitchen.params.text, /Жареный/, 'no Russian for the kitchen');
  assert.equal((await call('POST', '/meet/api/menu', { json: { initData: initData(GUEST), items: { '7455ff': 1 } } })).status, 400, 'a paid order stays');
  // after the ticket and the food: the profile in the club's app; the other guests see it, strangers do not
  assert.match(lastSay().params.text, /Создайте профиль/);
  assert.match(JSON.stringify(lastSay().params.reply_markup), /\/meet\/me#profile/);
  for (const pg of ['/meet/app', '/meet/me', '/meet/people', '/meet/nav.js']) assert.equal((await call('GET', pg)).status, 200, pg);
  assert.equal((await call('POST', '/meet/api/me', { json: { initData: 'bad' } })).status, 403);
  tgPhotos[String(GUEST.id)] = [{ file_id: 'AVA_S', width: 160 }, { file_id: 'AVA_M', width: 640 }]; tgFiles['files/AVA_M'] = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(400, 3)]);
  let me = (await call('POST', '/meet/api/me', { json: { initData: initData(GUEST) } })).json;
  assert.match(me.profile.photo, /^\/f\//, 'a new profile starts from the Telegram avatar');
  assert.equal((await call('GET', me.profile.photo)).status, 200);
  assert.equal(me.reg.table, '1'); assert.equal(me.profile.fresh, true); assert.equal(me.profile.name, 'Беридзе Гия'); assert.equal(me.order.st, 'paid');
  assert.equal((await call('POST', '/meet/api/me', { json: { initData: initData(EVE), profile: { name: 'Eve' } } })).status, 400, 'no ticket, no profile');
  me = (await call('POST', '/meet/api/me', { json: { initData: initData(GUEST), profile: { name: 'Гия Беридзе', role: 'Винодел', about: 'Делаю вино', services: 'Дегустации', offer: '−10% участникам', links: ['@gia_wine', 'https://gia.ge', 'javascript:alert(1)'], photo: 'https://evil.test/x.jpg', show: true } } })).json;
  assert.deepEqual(me.profile.links, ['@gia_wine', 'https://gia.ge']); assert.equal(me.profile.photo, '');
  assert.equal((await call('POST', '/meet/api/photo', { json: { initData: initData(GUEST), data: jpeg } })).status, 200, 'a guest uploads their own photo');
  assert.equal((await call('POST', '/meet/api/photo', { json: { initData: initData(EVE), data: jpeg } })).status, 403);
  let ppl = (await call('POST', '/meet/api/people', { json: { initData: initData(EVE) } })).json;
  assert.equal(ppl.allowed, false); assert.equal(ppl.people.length, 0, 'strangers see nobody');
  ppl = (await call('POST', '/meet/api/people', { json: { initData: initData(GUEST) } })).json;
  assert.equal(ppl.allowed, true); assert.equal(ppl.people[0].name, 'Гия Беридзе'); assert.equal(ppl.people[0].offer, '−10% участникам'); assert.equal(ppl.people[0].me, true);
  await call('POST', '/meet/api/me', { json: { initData: initData(GUEST), profile: Object.assign({}, me.profile, { show: false }) } });
  assert.equal((await call('POST', '/meet/api/people', { json: { initData: initData(OWNER) } })).json.people.length, 0, 'a hidden profile is not shown');
  await update(msg(OWNER, { text: '/meet_food' }));
  assert.match(lastSay().params.text, /Оплачено: 1, на 148.5 ₾[\s\S]*Жареный цыплёнок × 2[\s\S]*Стол 1 · Беридзе Гия/);
  // the admin's page in the app: everything about the meeting, the same decisions as the bot's buttons
  assert.equal((await call('GET', '/meet/admin')).status, 200);
  assert.equal((await call('POST', '/meet/api/admin', { json: { initData: initData(GUEST) } })).status, 403, 'a guest is not an admin');
  assert.equal((await call('POST', '/meet/api/admin/act', { json: { initData: initData(GUEST), act: 'send', text: 'x' } })).status, 403);
  assert.equal((await call('POST', '/meet/api/whoami', { json: { initData: initData(OWNER) } })).json.admin, true);
  assert.equal((await call('POST', '/meet/api/whoami', { json: { initData: initData(GUEST) } })).json.admin, false);
  assert.equal((await call('POST', '/meet/api/me', { json: { initData: initData(OWNER) } })).json.admin, true, 'the app opens the admin page for an admin');
  const G2 = { id: 777302, first_name: 'Нино', username: 'nino_g' };
  await update(msg(G2, { text: '/start meet' })); await update(tap(G2, 'm:reg'));
  await update(msg(G2, { photo: [{ file_id: 'SHOT2' }] })); await update(msg(G2, { text: 'Капанадзе Нино' })); await update(msg(G2, { text: '+995 555 000 111' }));
  let adm = (await call('POST', '/meet/api/admin', { json: { initData: initData(OWNER) } })).json;
  assert.equal(adm.stats.came, 1); assert.equal(adm.stats.review, 1); assert.equal(adm.stats.foodPaid, 1); assert.equal(adm.stats.foodSum, 148.5); assert.equal(adm.stats.profiles, 1);
  assert.deepEqual(adm.dishes.find((d) => d[0] === 'Жареный цыплёнок'), ['Жареный цыплёнок', 2]);
  const g2 = adm.guests.find((g) => g.tg === String(G2.id)); assert.deepEqual([g2.st, g2.check], ['paid', true]); assert.equal(g2.phone, '+995 555 000 111'); assert.equal(g2.shot, true);
  assert.match(adm.links.door, /\/meet\/door\//); assert.equal(adm.restaurant.kitchen, 'Kitchen');
  // the payment was not checked in time: the door lets in and says to look at the transfer
  const inn = (await call('POST', '/meet/api/admin/act', { json: { initData: initData(OWNER), act: 'in', tg: G2.id } })).json;
  assert.equal(inn.done, true, 'the admin lets in by hand'); assert.match(inn.text, /Оплата ещё не проверена/);
  assert.equal((await call('POST', '/meet/api/admin/act', { json: { initData: initData(OWNER), act: 'ticket', tg: G2.id, ok: true } })).json.done, true);
  assert.equal((await call('POST', '/meet/api/admin/act', { json: { initData: initData(OWNER), act: 'ticket', tg: G2.id, ok: true } })).json.done, false, 'decided once');
  n = tgCalls.length;
  assert.match((await call('POST', '/meet/api/admin/act', { json: { initData: initData(OWNER), act: 'send', text: 'Начинаем!' } })).json.text, /Отправлено 2 из 2/);
  // an admin deletes a (test) food order; a paid one is cancelled in the kitchen
  n = tgCalls.length;
  assert.equal((await call('POST', '/meet/api/admin/act', { json: { initData: initData(OWNER), act: 'foodDel', tg: GUEST.id } })).json.done, true);
  assert.ok(sinceMark(n, 'sendMessage').some((c) => String(c.params.chat_id) === String(KITCHEN.id) && /Order cancelled/.test(c.params.text)));
  assert.equal((await call('POST', '/meet/api/admin', { json: { initData: initData(OWNER) } })).json.guests.find((g) => g.tg === String(GUEST.id)).food, null);
  // the requisites from the admin page: the rest of the restaurant's answers stay, a guest waiting to pay gets them
  assert.equal((await call('POST', '/meet/api/menu', { json: { initData: initData(G2), items: { 'set:geo': 1 } } })).json.order.st, 'pay');
  n = tgCalls.length;
  assert.equal((await call('POST', '/meet/api/food', { json: { initData: initData(OWNER), merge: true, fields: { bank: 'BoG', account: 'GE22BG2222', recipient: 'Music Lab', confirm: 'musiclab_cash' } } })).json.ok, true);
  const fd = (await call('POST', '/meet/api/food', { json: { initData: initData(OWNER) } })).json.food;
  assert.deepEqual([fd.account, fd.sets.geo, fd.confirm], ['GE22BG2222', 65, '@musiclab_cash']);
  assert.match(sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(G2.id)).params.text, /71\.5 ₾[\s\S]*<code>GE22BG2222<\/code>/);
  assert.equal((await call('POST', '/meet/api/admin', { json: { initData: initData(OWNER) } })).json.restaurant.account, 'GE22BG2222');
  // in the evening (after 17:00) a guest orders to the table: the kitchen gets it at once, paid to the waiter or by transfer
  const evNow = await require('../src/db').kvGet('meet:event');
  require('../src/meetbot').use({ clock: () => evNow.at - 30 * 60e3 });
  mn = (await call('POST', '/meet/api/menu', { json: { initData: initData(G2) } })).json;
  assert.deepEqual([mn.open, mn.live], [false, true]);
  n = tgCalls.length;
  assert.equal((await call('POST', '/meet/api/menu', { json: { initData: initData(G2), items: { '7455ff': 1 }, pay: 'waiter' } })).status, 400, 'the first order of the evening is from 50 ₾');
  mn = (await call('POST', '/meet/api/menu', { json: { initData: initData(G2), items: { '7455ff': 2 }, pay: 'waiter' } })).json;
  assert.equal(mn.sent, true); assert.equal(mn.extra.length, 1);
  assert.ok(sinceMark(n, 'sendMessage').some((c) => String(c.params.chat_id) === String(KITCHEN.id) && /Order to the table[\s\S]*Pay at the table/.test(c.params.text)));
  n = tgCalls.length;
  mn = (await call('POST', '/meet/api/menu', { json: { initData: initData(G2), items: { '7455ff': 1 }, pay: 'transfer' } })).json;
  assert.equal(mn.extra.length, 2);
  assert.match(sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(G2.id)).params.text, /Переведите ресторану[\s\S]*GE22BG2222/);
  n = tgCalls.length;
  await update(msg(G2, { photo: [{ file_id: 'LIVESHOT' }] }));
  assert.ok(sinceMark(n, 'sendPhoto').some((c) => c.params.photo === 'LIVESHOT' && /к столу/.test(c.params.caption)));
  require('../src/meetbot').use({ clock: () => Date.now() });
  // an admin seats a guest at another table
  n = tgCalls.length;
  assert.equal((await call('POST', '/meet/api/admin/act', { json: { initData: initData(OWNER), act: 'table', tg: G2.id, table: 0 } })).status, 400);
  assert.equal((await call('POST', '/meet/api/admin/act', { json: { initData: initData(OWNER), act: 'table', tg: G2.id, table: 5 } })).json.done, true);
  assert.match(sinceMark(n, 'sendMessage').find((c) => String(c.params.chat_id) === String(G2.id)).params.text, /стол теперь № 5/);
  assert.ok(sinceMark(n, 'sendMessage').some((c) => String(c.params.chat_id) === String(KITCHEN.id) && /Table changed[\s\S]*№ 5/.test(c.params.text)));
  // a confirmer of the food payments without a username binds themselves with the bot link
  await update(msg(OWNER, { text: '/meet_cashier' }));
  const cashLink = /start=(meetcash_[a-f0-9]+)/.exec(lastSay().params.text)[1];
  const CASH = { id: 4343, first_name: 'Нана' };
  await update(msg(CASH, { text: '/start meetcash_000000000000' }));
  assert.match(lastSay().params.text, /устарела/);
  await update(msg(CASH, { text: '/start ' + cashLink }));
  assert.match(lastSay().params.text, /скриншоты оплаты предзаказов/);
  assert.equal((await require('../src/db').kvGet('meet:cashier')).id, String(CASH.id));
  assert.match((await call('POST', '/meet/api/admin', { json: { initData: initData(OWNER) } })).json.restaurant.confirm, /Нана/);
  await update(msg(OWNER, { text: '/meet_app' }));
  assert.match(JSON.stringify(lastSay().params.reply_markup), /\/meet\/admin/);
  await update(msg(OWNER, { text: '/meet_reset да' }));
  assert.match(lastSay().params.text, /Удалено регистраций: 2/);
  // the code word lets in without paying, in any case: no screenshot, no check
  const G3 = { id: 777303, first_name: 'Дато', username: 'dato_g' };
  await update(msg(G3, { text: '/start meet' })); await update(tap(G3, 'm:reg'));
  await update(msg(G3, { text: 'нет' }));
  assert.match(lastSay().params.text, /скриншот перевода/);
  await update(msg(G3, { text: ' БоГдАн ' }));
  assert.match(lastSay().params.text, /фамилию, имя и отчество/);
  await update(msg(G3, { text: 'Гелашвили Дато' }));
  n = tgCalls.length;
  await update(msg(G3, { text: '+995 555 000 222' }));
  assert.ok(sinceMark(n, 'sendMessage').some((c) => String(c.params.chat_id) === String(OWNER.id) && /код-слову/.test(c.params.text)), 'the admins hear of it');
  const r3 = (await require('../src/db').listDocs('meetregs')).find((d) => d.id.endsWith(':' + G3.id)).data;
  assert.deepEqual([r3.st, r3.free, r3.check], ['paid', true, false]);
  await update(msg(OWNER, { text: '/meet_reset да' }));
  // an ordinary message from someone outside a meeting's dialog still goes to the Prooloog bot
  await update(msg(GUEST, { text: 'привет' }));
  assert.doesNotMatch(lastSay().params.text, /Форум нетворкинг/);
});

test('the New Year games: open to guests by the bot link, two hosts, the state survives a restart', async () => {
  const play = (user, action, payload) => call('POST', '/ny2027', { json: { init: initData(user), action, payload } });
  assert.match((await call('GET', '/ny2027')).text, /Новогодняя ночь в ARTUMI/);
  await update(msg(EVE, { text: '/start ny2027' }));
  assert.equal(lastSay().params.reply_markup.inline_keyboard[0][0].web_app.url, 'https://prooloog.test/ny2027');

  assert.equal((await call('POST', '/ny2027', { json: { init: initData(EVE, 0, '9:OTHER'), action: 'state' } })).status, 401);
  assert.equal((await call('POST', '/ny2027', { json: { init: initData(EVE), as: 'x', host: true, action: 'state' } })).json.state.me.host, false);
  assert.equal((await play(EVE, 'status', { status: 'open' })).json.ok, false, 'a guest does not run the evening');
  assert.equal((await play(OWNER, 'status', { status: 'open' })).json.state.status, 'open');

  await update(msg(EVE, { text: '/artumi host ' + EVE.id }));
  assert.equal((await play(EVE, 'state')).json.state.me.host, false, 'only the owner names hosts');
  await update(msg(OWNER, { text: '/artumi host ' + BOB.id }));
  assert.match(lastSay().params.text, new RegExp(String(BOB.id)));
  await update(msg(OWNER, { text: '/artumi bot 4242' }));
  assert.match(lastSay().params.text, /4242/);
  await update(msg(EVE, { text: '/start music2027' }));
  assert.equal(lastSay().params.reply_markup.inline_keyboard[0][0].web_app.url, 'https://prooloog.test/ny2027?go=track');
  await play(BOB, 'trackStatus', { status: 'open' });
  await play(EVE, 'trackVote', { picks: ['disco', 'party'] });
  const calls = tgCalls.length, report = (await play(BOB, 'trackReport')).json;
  assert.equal(report.sent, true);
  assert.deepEqual(tgCalls.slice(calls).map((c) => c.method), ['sendMessage', 'sendDocument', 'sendDocument']);
  assert.match(tgCalls[calls].params.text, /Проголосовали: 1/);
  assert.equal((await play(EVE, 'trackReport')).json.report, undefined, 'the report is for the hosts');
  // Santa writes into the game and into the chats of those who signed the contract
  await play(EVE, 'agencyJoin', { code: 'Сонный Олень', dept: 'deer' });
  const before = tgCalls.length, order = (await play(BOB, 'santaSend', { text: 'Олени бастуют', to: 'all', push: true })).json;
  assert.deepEqual([order.ok, order.asked, order.sent, order.push], [true, 1, 1, undefined]);
  assert.equal(String(tgCalls[before].params.chat_id), String(EVE.id));
  assert.match(tgCalls[before].params.text, /Олени бастуют/);
  assert.equal(tgCalls[before].params.reply_markup.inline_keyboard[0][0].web_app.url, 'https://prooloog.test/ny2027?go=agency');
  assert.equal((await play(EVE, 'state')).json.state.agency.orders[0].text, 'Олени бастуют');
  assert.equal((await play(EVE, 'santaSend', { text: 'Я Санта', push: true })).json.ok, false);
  assert.equal(tgCalls.length, before + 1);
  // the certificate: Telegram downloads the picture by a link that only the guest gets
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.from('picture')]);
  const cert = (init, raw) => call('POST', '/ny2027/cert', { raw, type: 'image/png', headers: { 'x-init': init } });
  assert.equal((await cert(initData(EVE, 0, '9:OTHER'), png)).status, 401);
  assert.equal((await cert(initData(EVE), Buffer.from('<svg/>'))).status, 400);
  const first = (await cert(initData(EVE), png)).json.path, second = (await cert(initData(EVE), png)).json.path;
  assert.match(second, /^\/ny2027\/cert\/[0-9a-f]{36}\.png$/);
  assert.equal((await call('GET', first)).status, 404, 'the newer picture replaces the older one');
  const file = await call('GET', second);
  assert.deepEqual([file.status, file.headers.get('content-type'), file.headers.get('access-control-allow-origin')], [200, 'image/png', 'https://web.telegram.org']);
  assert.match(file.headers.get('content-disposition'), /^attachment; filename=/);
  const round = (await play(BOB, 'roundStart', { content: 'Q01' })).json.state.round;
  // both guests answer at once
  await Promise.all([EVE, { id: 777009, first_name: 'Нина' }].map((u) => play(u, 'vote', { round: round.id, option: round.options[0].id })));
  const kept = await require('../src/db').kvGet('artumi_state');
  assert.equal(Object.keys(kept.rounds[0].votes).length, 2);
  const engine = require('../deploy/artumi/artumi-games.js').createEngine(require('../deploy/artumi/artumi-games.js').CONTENT, kept);
  assert.equal(engine.call({ id: String(OWNER.id), name: 'Alex', host: true }, 'state').out.state.host.answered, 2);
});

test('the English of the club: every phrase of the form, the profile and the bot has it, with the same blanks', async () => {
  const fs = require('node:fs'), root = path.join(__dirname, '..') + '/', read = (f) => fs.readFileSync(root + f, 'utf8'), json = (f) => JSON.parse(read(f)), keys = new Set();
  const add = (s) => { if (/[А-Яа-яЁё]/.test(s)) keys.add(s); };
  const walk = (v, skip) => { if (typeof v === 'string') add(v); else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!skip.includes(k)) walk(x, skip); };
  for (const f of ['public/join.html', 'public/world.html', 'src/world.js', 'src/join.js']) {
    for (const m of read(f).matchAll(/(?<![\w$])_\(([^()]*?'(?:[^'\\]|\\.)*'(?:[^()']*'(?:[^'\\]|\\.)*')*)/g)) for (const x of m[1].matchAll(/'((?:[^'\\]|\\.)*)'/g)) add(x[1].replace(/\\n/g, '\n').replace(/\\'/g, "'"));
  }
  for (const m of read('public/world.html').match(/const ERR = \{.*\};/)[0].matchAll(/'([^']*)'/g)) add(m[1]);
  walk(json('forms/ecochakra-club.json'), ['id', 'q', 'in', 'invite', 'short', 'master', 'src', 'consent']);
  walk(json('worlds/ecochakra.json'), ['match', 'team']);
  json('worlds/places.json').places.forEach((p) => add(p[0]));
  const en = json('i18n/en.json'), blanks = (s) => (s.match(/\{[\d.]+\}/g) || []).sort().join();
  assert.ok(keys.size > 700);
  assert.deepEqual([...keys].filter((k) => !Object.hasOwn(en, k)), []);
  assert.deepEqual(Object.entries(en).filter(([k, v]) => !v || /[А-Яа-яЁё]/.test(v) || blanks(k) !== blanks(v)), []);
  assert.equal((await call('GET', '/i18n/en.json')).json['Скопировать'], 'Copy');
});

test('the lists of ЭкоЧакра: the page draws what opens over a select, the desks of other projects keep the native one', async () => {
  const r = await call('GET', '/drop.js');
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /javascript/); new Function(r.text);
  const world = (await call('GET', '/world/p-ecochakra')).text, desk = (await call('GET', '/desk/p-ecochakra')).text;
  assert.match(world, /<html data-drop /); assert.match(world, /src="\/drop\.js"/);
  assert.doesNotMatch(desk, /<html[^>]*data-drop/); assert.match(desk, /\^\\\/desk\\\/p-ecochakra/);
});
