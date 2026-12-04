// Records a smooth scroll of a page as JPEG frames via Chrome DevTools Protocol.
// usage: node scrollrec.js <url> <outDir> <width> <height> <mobile 0|1> [maxScroll]
const { spawn } = require('child_process');
const fs = require('fs'), path = require('path');
const [url, out, W, H, mob, maxS] = process.argv.slice(2);
const w = +W, h = +H, mobile = mob === '1';
fs.mkdirSync(out, { recursive: true });
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--hide-scrollbars', '--remote-allow-origins=*', `--remote-debugging-port=${port}`,
  `--user-data-dir=${path.resolve(out, '..', 'prof-' + port)}`, 'about:blank'], { stdio: 'ignore' });
const sleep = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  let ws;
  for (let i = 0; i < 120; i++) {
    try { const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); const p = l.find(t => t.type === 'page'); if (p) { ws = new WebSocket(p.webSocketDebuggerUrl); break; } } catch {}
    await sleep(250);
  }
  await new Promise(r => ws.onopen = r);
  let id = 0; const wait = {};
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && wait[m.id]) { wait[m.id](m); delete wait[m.id]; } };
  const send = (method, params = {}) => new Promise(r => { const i = ++id; wait[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async expr => (await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })).result?.result?.value;
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
  if (mobile) await send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  await send('Page.enable');
  await send('Page.navigate', { url });
  await sleep(9000);
  // hide cookie / consent banners so they do not cover the site
  await ev(`(()=>{const s=document.createElement('style');s.textContent='[id*=cookie i],[class*=cookie i],[id*=consent i],[class*=consent i],#shopify-pc__banner,.shopify-pc__banner__dialog{display:none!important}';document.head.appendChild(s);document.documentElement.style.scrollBehavior='auto';return 1})()`);
  // walk the page once so lazy images load
  const full = await ev('document.documentElement.scrollHeight');
  for (let y = 0; y < full; y += h / 2) { await ev(`scrollTo(0,${y})`); await sleep(120); }
  await ev('scrollTo(0,0)'); await sleep(1500);
  const end = Math.min(+(maxS || 1e9), (await ev('document.documentElement.scrollHeight')) - h);
  const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  const hold = 30, move = Math.round(end / 9); // ~9px per frame at 30fps
  const ys = [];
  for (let i = 0; i < hold; i++) ys.push(0);
  for (let i = 0; i <= move; i++) ys.push(Math.round(ease(i / move) * end));
  for (let i = 0; i < hold; i++) ys.push(end);
  let n = 0;
  for (const y of ys) {
    await ev(`scrollTo(0,${y})`);
    await ev('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    const r = await send('Page.captureScreenshot', { format: 'jpeg', quality: 88 });
    fs.writeFileSync(path.join(out, `f${String(n++).padStart(5, '0')}.jpg`), Buffer.from(r.result.data, 'base64'));
  }
  console.log('frames', n, 'scroll', end);
  ws.close(); chrome.kill(); process.exit(0);
})().catch(e => { console.error(e); chrome.kill(); process.exit(1); });
