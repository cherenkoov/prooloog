// The bottom menu of the club meeting's app (src/meetbot.js): the same black pill on every page of it.
// Served at /meet/nav.js. Pages: /meet/event, /meet/menu, /meet/people, /meet/me. Telegram keeps the sign-in (initData) between them.
(function () {
  var TABS = [
    ['/meet/event', 'Встреча', '<path d="M4 7h16v13H4zM4 11h16M9 4v5M15 4v5"/>'],
    ['/meet/menu', 'Меню', '<path d="M6 3v8a3 3 0 0 0 3 3v7M9 3v6M12 3v8a3 3 0 0 1-3 3M17 21V3c2 1 3 4 3 8h-3"/>'],
    ['/meet/people', 'Участники', '<path d="M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c.6-3.5 3.3-6 6.5-6s5.9 2.5 6.5 6M16 4.3a3.5 3.5 0 0 1 0 6.4M18 14.4c2 .8 3.2 2.8 3.5 5.6"/>'],
    ['/meet/me', 'Кабинет', '<path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c.8-4 4-6.5 8-6.5s7.2 2.5 8 6.5"/>'],
  ];
  var css = document.createElement('style');
  css.textContent = 'body.has-nav{padding-bottom:calc(170px + env(safe-area-inset-bottom))!important}' +
    'body.has-nav .bar{bottom:calc(74px + env(safe-area-inset-bottom))!important;padding-bottom:10px!important}' +
    '.mnav{position:fixed;left:0;right:0;bottom:0;z-index:20;padding:8px 12px calc(10px + env(safe-area-inset-bottom));background:linear-gradient(transparent,#f6edcc 35%)}' +
    '.mnav div{max-width:608px;margin:0 auto;display:grid;grid-template-columns:repeat(4,1fr);background:#1d1a16;border-radius:99px;padding:5px}' +
    '.mnav a{display:flex;flex-direction:column;align-items:center;gap:2px;padding:6px 2px;border-radius:99px;color:#f6edcc;text-decoration:none;font:700 11px Onest,system-ui,sans-serif}' +
    '.mnav a svg{width:22px;height:22px;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}' +
    '.mnav a[aria-current=page]{background:#f2d14b;color:#1d1a16}';
  document.head.appendChild(css);
  var ADMIN = ['/meet/admin', 'Админ', '<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/><path d="M9 12l2 2 4-4"/>'];
  var here = location.pathname.replace(/\/$/, '');
  var nav = document.createElement('nav'); nav.className = 'mnav'; nav.setAttribute('aria-label', 'Разделы');
  var row = document.createElement('div');
  var add = function (t) {
    var a = document.createElement('a'); a.href = t[0];
    a.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + t[2] + '</svg><span>' + t[1] + '</span>';
    if (here === t[0]) a.setAttribute('aria-current', 'page');
    a.onclick = function (e) { if (here === t[0]) { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }); } };
    row.appendChild(a);
  };
  TABS.forEach(add);
  // admins of meetings get one more tab: the page of everything (src/meetbot.js /meet/admin)
  var admin = function () { add(ADMIN); row.style.gridTemplateColumns = 'repeat(5,1fr)'; };
  var tg = window.Telegram && window.Telegram.WebApp, init = (tg && tg.initData) || '';
  if (here === ADMIN[0] || sessionStorage.getItem('meetAdmin') === '1') admin();
  else if (init && sessionStorage.getItem('meetAdmin') !== '0') fetch('/meet/api/whoami', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData: init }) })
    .then(function (r) { return r.json(); }).then(function (j) { sessionStorage.setItem('meetAdmin', j.admin ? '1' : '0'); if (j.admin) admin(); }).catch(function () {});
  nav.appendChild(row);
  var put = function () { document.body.appendChild(nav); document.body.classList.add('has-nav'); };
  if (document.body) put(); else document.addEventListener('DOMContentLoaded', put);
})();
