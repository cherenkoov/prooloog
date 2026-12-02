/* The way back to the page of a project (/p/<project>, public/hub.html).
   The page of a project writes itself into sessionStorage of the tab (Telegram keeps it while the mini app moves
   from page to page). A page opened from it then shows a slim bar «← <project>» on top and, inside Telegram, the
   Back button. Opened another way (from the bot, by a link), the tab has no such record and nothing is shown.
   The script tag may say what the page wants: data-bar="off" (no bar: the dashboard has its own ↗), data-tg="off"
   (the page uses Telegram's Back button for its own screens). */
(function(){
  'use strict';
  var KEY='prooloog.back',MAX=12*3600*1000,me=document.currentScript;
  var opt=function(k){return me&&me.getAttribute('data-'+k)};
  var b=null;
  try{b=JSON.parse(sessionStorage.getItem(KEY)||'null')}catch(e){b=null}
  if(!b||typeof b.url!=='string'||!/^\/p\/[A-Za-z0-9_%-]{1,240}$/.test(b.url)||!(Date.now()-(+b.at||0)<MAX))return;
  if(location.pathname.replace(/\/+$/,'')===b.url)return;
  var go=function(){location.href=b.url};
  var tg=window.Telegram&&Telegram.WebApp&&Telegram.WebApp.initData?Telegram.WebApp:null;
  if(tg&&opt('tg')!=='off'&&tg.BackButton){try{tg.BackButton.onClick(go);tg.BackButton.show()}catch(e){}}
  if(opt('bar')==='off')return;
  function bar(){
    if(document.getElementById('pl-back'))return;
    var a=document.createElement('a');
    a.id='pl-back';a.href=b.url;
    a.setAttribute('aria-label','Вернуться на страницу проекта «'+String(b.name||'')+'»');
    a.style.cssText='display:flex;align-items:center;gap:8px;min-height:40px;padding:8px 16px;font:500 14px/1.3 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;text-decoration:none;'+
      'color:#1f6b4a;background:#e3ece5;border-bottom:1px solid #cfdcd2;position:relative;z-index:30';
    if(window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches){a.style.color='#7fd1a8';a.style.background='#16221b';a.style.borderBottomColor='#26352c'}
    var s=document.createElement('span');s.textContent='←';s.setAttribute('aria-hidden','true');s.style.cssText='font-size:17px;line-height:1';
    var t=document.createElement('span');t.textContent=(b.name?b.name:'Проект')+' · страница проекта';t.style.cssText='overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    a.appendChild(s);a.appendChild(t);
    document.body.insertBefore(a,document.body.firstChild);
  }
  if(document.body)bar();else document.addEventListener('DOMContentLoaded',bar);
})();
