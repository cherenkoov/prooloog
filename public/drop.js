// The open list of a <select>, drawn by the page instead of the browser: rounded, in the colours of the page.
// Works where <html data-drop> stands. The <select> itself stays as it was: it holds the value, shows it, takes the
// focus and tells about a change by the same «input» and «change» events; only what opens over it is ours. A screen
// reader or a browser that opens the select in its own way still gets the native list.
// Colours come from the page: --drop-bg, --drop-on, --drop-ink, --drop-line, --drop-mark, or the names below them.
(function () {
  var css = document.createElement('style');
  // the arrow stands as far from its edge as the first letter does from the left one: the letter has a pixel of its own
  css.textContent =
    'html[data-drop] select{pointer-events:none;-webkit-appearance:none;appearance:none;padding-left:16px;padding-right:42px;text-overflow:ellipsis;background-repeat:no-repeat;background-position:right 16.5px center;background-size:14px 14px;' +
    'background-image:url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 14 14\'%3E%3Cpath d=\'M2.500 4.800L7 9.300l4.500-4.500\' fill=\'none\' stroke=\'%23839a8b\' stroke-width=\'2\' stroke-linecap=\'round\' stroke-linejoin=\'round\'/%3E%3C/svg%3E")}' +
    'html[data-drop] select.drop-open{outline:2px solid var(--drop-mark,var(--accent));outline-offset:1px}' +
    '.drop,.drop:focus,.drop:focus-visible{outline:none!important}.drop{position:fixed;left:0;top:0;z-index:2147483000;margin:0;padding:6px;overflow-y:auto;overscroll-behavior:contain;border-radius:18px;box-sizing:border-box;text-align:left;' +
    'background:var(--drop-bg,var(--surface));color:var(--drop-ink,var(--ink));border:1px solid var(--drop-line,var(--line));box-shadow:0 18px 44px rgba(0,0,0,.34);scrollbar-width:thin;scrollbar-color:var(--drop-line,var(--line)) transparent;animation:drop .14s ease-out}' +
    '.drop div{display:flex;align-items:center;gap:12px;min-height:44px;padding:9px 12px;border-radius:12px;box-sizing:border-box;font-size:16px;font-weight:400;line-height:1.3;cursor:pointer;overflow-wrap:anywhere;-webkit-tap-highlight-color:transparent;user-select:none;-webkit-user-select:none}' +
    '.drop div span{flex:1;min-width:0}.drop div.at{background:var(--drop-on,var(--surface2,var(--bg)))}.drop div[aria-selected=true]{font-weight:600;color:var(--drop-mark,var(--accent))}.drop div[aria-disabled=true]{opacity:.45;cursor:default}' +
    '.drop svg{flex:none;width:16px;height:16px}' +
    '@keyframes drop{from{opacity:0;transform:translateY(-4px)}}@media (prefers-reduced-motion:reduce){.drop{animation:none}}';
  document.head.appendChild(css);

  var sel = null, box = null, at = -1, typed = '', typedAt = 0, watch = null;
  var on = function () { return document.documentElement.hasAttribute('data-drop'); };
  var rows = function () { return box.children; };

  function close(back) {
    if (!box) return;
    var s = sel; watch.disconnect(); box.remove(); s.classList.remove('drop-open'); sel = box = null; at = -1;
    if (back && s.isConnected) s.focus({ preventScroll: true });
  }
  function mark(i, scroll) {
    if (i < 0 || i >= rows().length) return;
    if (rows()[at]) rows()[at].classList.remove('at');
    at = i; rows()[i].classList.add('at'); box.setAttribute('aria-activedescendant', rows()[i].id);
    if (scroll) rows()[i].scrollIntoView({ block: 'nearest' });
  }
  function step(from, by) { for (var i = from + by; i >= 0 && i < rows().length; i += by) if (!sel.options[i].disabled) return mark(i, true); }
  function choose(i) {
    var s = sel, o = s.options[i]; if (!o || o.disabled) return;
    var fresh = s.selectedIndex !== i; close(true); if (!fresh) return;
    s.selectedIndex = i;
    s.dispatchEvent(new Event('input', { bubbles: true })); s.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function place() {
    var r = sel.getBoundingClientRect(), W = document.documentElement.clientWidth, H = window.innerHeight, gap = 6, edge = 8;
    box.style.minWidth = Math.min(r.width, W - edge * 2) + 'px'; box.style.maxWidth = Math.min(Math.max(r.width, 340), W - edge * 2) + 'px'; box.style.maxHeight = 'none';
    var below = H - r.bottom - gap - edge, above = r.top - gap - edge, need = Math.min(box.offsetHeight, 380), up = below < need && above > below;
    var h = Math.min(need, Math.max(up ? above : below, 120)); box.style.maxHeight = h + 'px';
    // inside a dialog that is moved by a transform «fixed» counts from the dialog: take its shift out
    var z = box.getBoundingClientRect(), x = Math.max(edge, Math.min(r.left, W - box.offsetWidth - edge));
    box.style.left = x - (z.left - box.offsetLeft) + 'px'; box.style.top = (up ? r.top - gap - box.offsetHeight : r.bottom + gap) - (z.top - box.offsetTop) + 'px';
  }
  function open(s) {
    if (sel === s) return close(true);
    close(); if (s.disabled || !s.options.length) return;
    sel = s; box = document.createElement('div'); box.className = 'drop'; box.tabIndex = -1; box.setAttribute('role', 'listbox');
    var name = s.getAttribute('aria-label') || (s.labels && s.labels[0] && s.labels[0].firstChild ? s.labels[0].firstChild.textContent : ''); if (name) box.setAttribute('aria-label', name);
    box.style.fontFamily = getComputedStyle(s).fontFamily;
    Array.prototype.forEach.call(s.options, function (o, i) {
      var d = document.createElement('div'), t = document.createElement('span');
      d.id = 'drop-' + i; d.setAttribute('role', 'option'); d.setAttribute('aria-selected', String(o.selected)); if (o.disabled) d.setAttribute('aria-disabled', 'true');
      t.textContent = o.textContent; d.appendChild(t);
      if (o.selected) d.insertAdjacentHTML('beforeend', '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8.500l3.400 3.400L13 5" fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"/></svg>');
      box.appendChild(d);
    });
    (s.closest('dialog[open]') || document.body).appendChild(box);
    s.classList.add('drop-open'); box.style.animation = 'none'; place(); box.style.animation = '';
    box.focus({ preventScroll: true }); mark(Math.max(0, s.selectedIndex)); if (rows()[at]) box.scrollTop = rows()[at].offsetTop - box.clientHeight / 2 + 22;
    // the page was drawn anew under the open list
    watch = new MutationObserver(function () { if (sel && (!sel.isConnected || !box.isConnected)) close(); }); watch.observe(document.documentElement, { childList: true, subtree: true });
  }
  // The select lets the pointer through, so that no browser opens its own list: the click comes to what holds it.
  function hit(e) {
    var t = e.target; if (!t || !t.closest) return null;
    if (t.tagName === 'SELECT') return t;
    var all = t.querySelectorAll('select');
    if (e.detail || e.clientX || e.clientY) for (var i = 0; i < all.length; i++) { var r = all[i].getBoundingClientRect(); if (r.width && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) return all[i]; }
    var l = t.closest('label'); return l && l.control && l.control.tagName === 'SELECT' && !t.closest('button,a,input,textarea') ? l.control : null;
  }
  document.addEventListener('click', function (e) {
    if (!on()) return;
    if (box && box.contains(e.target)) { e.preventDefault(); e.stopPropagation(); var d = e.target.closest('[role=option]'); if (d) choose(Array.prototype.indexOf.call(rows(), d)); return; }
    // a tap beside the open list only closes it
    var s = hit(e); if (!s && !box) return;
    e.preventDefault(); e.stopPropagation(); if (s) open(s); else close();
  }, true);
  document.addEventListener('pointermove', function (e) { if (!box || e.pointerType === 'touch') return; var d = box.contains(e.target) && e.target.closest('[role=option]'); if (d) mark(Array.prototype.indexOf.call(rows(), d)); }, true);
  document.addEventListener('keydown', function (e) {
    if (!on() || e.ctrlKey || e.metaKey) return;
    var k = e.key;
    if (!box) { if (e.target.tagName === 'SELECT' && (k === 'Enter' || k === ' ' || k === 'ArrowDown' || k === 'ArrowUp')) { e.preventDefault(); e.stopPropagation(); open(e.target); } return; }
    if (k === 'Tab') return close(true);
    e.stopPropagation(); e.preventDefault();
    if (k === 'Escape') close(true);
    else if (k === 'Enter' || (k === ' ' && !(typed && Date.now() - typedAt < 700))) choose(at);
    else if (k === 'ArrowDown') step(at, 1); else if (k === 'ArrowUp') step(at, -1);
    else if (k === 'Home') step(-1, 1); else if (k === 'End') step(rows().length, -1);
    else if (k.length === 1) {
      typed = (Date.now() - typedAt < 700 ? typed : '') + k.toLowerCase(); typedAt = Date.now();
      for (var i = 0; i < rows().length; i++) if (!sel.options[i].disabled && sel.options[i].textContent.trim().toLowerCase().indexOf(typed) === 0) return mark(i, true);
    }
  }, true);
  document.addEventListener('scroll', function (e) { if (box && !box.contains(e.target)) close(); }, true);
  window.addEventListener('resize', function () { close(); });
})();
