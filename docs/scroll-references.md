# Scroll-референсы для портфолио (кейс Prooloog)

Документ для подбора scroll-эффектов на страницу портфолио на чистом HTML/CSS/JS.
Приоритет: CSS scroll-driven animations (`animation-timeline: view()` / `scroll()`) + IntersectionObserver, GSAP + ScrollTrigger через CDN только там, где без него никак.

**Бренд-токены (вставлять в каждый промпт):**

```css
:root {
  --navy:  #001F3F;  /* фон / основной текст */
  --cream: #F6F7ED;  /* светлый фон / текст на navy */
  --lime:  #DBE64C;  /* акцент, подсветка, заливка текста */
  --green: #74C365;  /* вторичный акцент, статусы "готово" */
  --font-display: "Fyodor", sans-serif;   /* bold, condensed-ish grotesk */
  --font-body: "Fliege Mono", monospace;  /* light mono */
}
```

**Что уже стоит на странице `/works` (`public/works.html`):**

| Эффект | Где на странице | Как сделано |
|---|---|---|
| Параллакс слоёв | Первый экран: мокапы приложений на подставках цвета фона, дальние размыты | `translate3d` от `scrollY` и мыши, у каждого слоя своя глубина `--d` |
| 8. Marquee от скролла | Зелёная строка «Prooloog / проект в Telegram / …» | `translateX` от `scrollY` |
| 1. Text Fill | Абзац «Проекты разваливаются не на задачах…» загорается по словам | слово = `span`, `opacity` от прогресса блока |
| 4. Scroll-Scrubbed Phone | Пять глав Prooloog: анкета, согласие, счёт, созвон, ревью Claude | секция `5 × 100vh`, сцена `sticky`, экран телефона и текст меняются по прогрессу; полоски сверху кликабельны |
| 3. Sticky Stacked Cards | «Ещё работы»: Nesterov Ceramics, TucanBRAS, ShowTime | `position: sticky` со сдвигом, нижняя карточка сжимается; только на экранах от 900×720 |

Все эффекты считаются одним обработчиком скролла через `requestAnimationFrame` (работает и во встроенном браузере Telegram, где `animation-timeline` есть не везде) и выключаются при `prefers-reduced-motion`. Остальные эффекты из списка ниже — запас на следующие итерации.

**Поддержка браузерами (на конец 2026):** scroll-driven animations есть в Chrome/Edge с 115, в Safari с 26 (сентябрь 2025, по данным ics.media, отдельно я это не перепроверял). Firefox: за флагом / частично. Поэтому любой эффект оборачиваем в `@supports (animation-timeline: view())` и даём фолбэк на IntersectionObserver.

---

## 1. Референсы (найдено и проверено по результатам поиска)

Статус «проверено» значит, что ссылка и награда/техника видны в выдаче поиска. «Не подтверждено» значит, что я нашёл ссылку, но награду или конкретную технику подтвердить не удалось.

| # | Сайт / материал | Ссылка | Награда / источник | Техника скролла |
|---|---|---|---|---|
| 1 | More Nutrition: You Deserve More | https://www.awwwards.com/more-nutrition-you-deserve-more.html | Awwwards SOTD, 3 ноября 2025 (проверено) | Покадровая анимация продукта, привязанная к скроллу (image sequence на GSAP), mobile-mockup вид |
| 2 | Terminal Industries | https://www.awwwards.com/sites/terminal-industries | Awwwards SOTD (в списке SOTM указан сентябрь 2025, точный месяц не подтверждён); номинант Webby 2026 Best UX | Scroll-driven презентация продукта («Yard Operating System»); детали техники в выдаче не описаны |
| 3 | Gianluca Gradogna Portfolio | https://www.awwwards.com/inspiration_search/winner_category_portfolio/ | Awwwards SOTD + Developer Award, 23 января 2025 (проверено по листингу) | Элемент «About Scroll & Interaction», точная техника не описана |
| 4 | Lusion v3 | https://www.awwwards.com/sites/lusion-v3 , элемент: https://www.awwwards.com/inspiration/home-page-lusion-v3 | Awwwards Site of the Year + Developer SOTY 2023 (старше 2024, но эталон жанра) | WebGL-сцена, управляемая скроллом |
| 5 | Rauno Freiberg, portfolio 2025 | https://www.awwwards.com/inspiration/horizontal-scroll-rauno-portfolio-2025 | Элемент Awwwards; награда сайта не подтверждена | Горизонтальный скролл |
| 6 | Chromia (Sigma Software Design) | https://www.awwwards.com/inspiration/horizontal-scroll-chromia-com | Элемент Awwwards; год/награда не подтверждены | Pinned horizontal scroll секция |
| 7 | Oaksun Studio | https://www.awwwards.com/inspiration/work-cards-stacking-scroll-animation-oaksun-studio , https://www.awwwards.com/inspiration/text-reveal-animation-oaksun-studio , https://www.awwwards.com/inspiration/silky-smooth-marquee-scroll-oaksun-studio | Элементы Awwwards; награда не подтверждена | Стопка карточек при скролле, text reveal, marquee (GSAP, Astro) |
| 8 | Eliot Besson Portfolio 2025 | https://www.awwwards.com/inspiration/homepage-scroll-eliot-besson-portfolio-2025 | Элемент Awwwards; награда не подтверждена | Homepage scroll |
| 9 | Eduard Bodak Portfolio (разбор на Codrops) | https://tympanus.net/codrops/2025/07/29/built-to-move-a-closer-look-at-the-animations-behind-eduard-bodaks-portfolio/ | Codrops case study, июль 2025 | Sticky-контейнер высотой 350vh, 3D-переворот карточек услуг по скроллу |
| 10 | Horeca (Cyd Stumpel), разбор | https://tympanus.net/codrops/2026/06/10/building-horeca-advanced-motion-design-in-webflow-without-the-performance-trade-offs/ | Codrops case study, июнь 2026 | Sticky card stacks, pinned-секции, Lenis; разбор проблем с jitter на мобильных |
| 11 | Codrops: Layered Zoom Scroll Effect | https://tympanus.net/codrops/2025/10/29/building-a-layered-zoom-scroll-effect-with-gsap-scrollsmoother-and-scrolltrigger/ | Codrops tutorial, октябрь 2025 | Zoom-through («телескоп»): слои масштабируются на одном timeline |
| 12 | Codrops: Sticky Grid Scroll | https://tympanus.net/codrops/2026/03/02/sticky-grid-scroll-building-a-scroll-driven-animated-grid/ | Codrops tutorial, март 2026 | Sticky-сетка, анимируемая скроллом (GSAP + Lenis) |
| 13 | Codrops: SVG Mask Transitions on Scroll | https://tympanus.net/codrops/2026/03/11/svg-mask-transitions-on-scroll-with-gsap-and-scrolltrigger/ | Codrops tutorial, март 2026 | Mask reveal полноэкранных картинок (сетка, «жалюзи») |
| 14 | Codrops: Dual-Wave Text Animation | https://tympanus.net/codrops/2026/01/15/building-a-scroll-driven-dual-wave-text-animation-with-gsap/ | Codrops tutorial, январь 2026 | Кинетическая типографика, волна по строкам при скролле |
| 15 | Codrops: On-Scroll Text Highlight (repo) | https://www.github.com/codrops/OnScrollTextHighlight | Codrops demo (дата не подтверждена) | Подсветка/заливка текста по скроллу |
| 16 | Codrops: 2025 Demo Highlights | https://tympanus.net/codrops/hub/2025-demo-highlights/ | Подборка Codrops | Elastic Grid Scroll, 3D scroll text, on-scroll 3D carousel и др. |

**Что не удалось проверить:**
- godly.website поиском не индексируется, конкретные сайты оттуда не привожу. Смотреть вручную: https://godly.website
- FWA: в выдаче только RSS-лента (октябрь 2026), скролл-сайтов с подтверждённой техникой там не нашёл.
- CSS Design Awards: отдельно не искал, ссылок не даю.
- Для Awwwards-элементов (Rauno, Chromia, Oaksun, Eliot Besson) награду всего сайта поиск не подтвердил: это примеры техники, а не «наградные» сайты.

Справка по технологии: MDN Timelines https://developer.mozilla.org/en-US/docs/Web/CSS/Guides/Scroll-driven_animations/Timelines , Chrome https://developer.chrome.com/docs/css-ui/scroll-driven-animations , WebKit https://webkit.org/blog/17101/a-guide-to-scroll-driven-animations-with-just-css/ , Codrops intro https://tympanus.net/codrops/?p=75216

---

## 2. Эффекты (10 штук) с готовыми промптами

Общие правила для всех промптов (их можно дописать в конец любого):
> Без сборщика, один `index.html` + `styles.css` + `main.js`. Анимировать только `transform`, `opacity`, `clip-path`, `background-position`, `color`, без `top/left/width/height`. Уважать `@media (prefers-reduced-motion: reduce)`: показывать финальное состояние без анимации. Контент должен быть читаем без JS.

---

### Эффект 1. Text Fill: текст заливается цветом по скроллу

**Как выглядит:** крупный абзац-манифест сначала приглушённый (cream 20% opacity), по мере скролла слова или буквы «заливаются» lime/cream слева направо, как будто текст читается вслух.
**Где видели:** Codrops OnScrollTextHighlight (#15), Oaksun text reveal (#7), Webflow-примеры «text color fills in while scrolling».
**Куда в портфолио:** блок «Проблема» в кейсе Prooloog: «Проекты живут в чатах, таблицах и голове менеджера…». Также интро «обо мне».
**Перф/доступность:** чистый CSS, без JS работает в Chrome/Safari 26. Для reduced-motion сразу полный цвет. На мобильных абзац не больше 3–4 строк на экран, иначе заливка идёт слишком медленно.

**Промпт:**
```
Сделай на vanilla HTML/CSS эффект "text fill on scroll" для секции .manifesto.
Структура: <section class="manifesto"><p class="fill-text">Проекты живут в чатах, таблицах и в голове менеджера. Prooloog собирает их в одно место прямо в Telegram.</p></section>.
Секция: background var(--navy), min-height 150vh, абзац в position: sticky; top: 20vh; font-family var(--font-display), font-size clamp(32px, 6vw, 88px), line-height 1.05, max-width 18ch.
Техника: у .fill-text color: transparent; background: linear-gradient(90deg, var(--lime) 0 50%, rgb(246 247 237 / .18) 50% 100%); background-size: 200% 100%; background-position: 100% 0; -webkit-background-clip: text; background-clip: text.
Анимация @keyframes fill { to { background-position: 0 0; } }, animation: fill linear both; animation-timeline: view(); animation-range: contain 0% contain 80% (для sticky используй timeline секции: view-timeline-name: --manifesto на section, animation-timeline: --manifesto).
Заливка должна идти построчно: оберни каждую строку в span (JS разбивает по словам и определяет строки через offsetTop), каждой строке задай свой animation-range со сдвигом по --i (calc(var(--i) * 15%)).
Фолбэк (@supports not (animation-timeline: view())): JS со scroll-listener через requestAnimationFrame считает progress = clamp((vh - rect.top) / (rect.height), 0, 1) и пишет в style.setProperty('--p', progress); background-position: calc(100% - var(--p) * 100%) 0.
prefers-reduced-motion: color: var(--cream), без градиента.
```

---

### Эффект 2. Split-Line Reveal: заголовки выезжают построчно из-под маски

**Как выглядит:** заголовок секции появляется строками: каждая строка выезжает снизу из `overflow: hidden` с лёгкой задержкой, иногда по буквам.
**Где видели:** Codrops Dual-Wave Text (#14), 3D scroll-driven text (Codrops 2025 Demo Highlights, #16), Oaksun text reveal (#7).
**Куда:** заголовки всех секций кейса («Задачи», «Оферта», «Счета», «Claude внутри»), hero.
**Перф/доступность:** однократная анимация по IntersectionObserver (не scrub), это дешевле и не мешает чтению. Не дробить на буквы длинный текст: screen reader прочитает буквы по отдельности, поэтому оригинал в `aria-label`, спаны в `aria-hidden`.

**Промпт:**
```
Сделай reveal заголовков по строкам на vanilla JS без GSAP.
Разметка: <h2 class="reveal" data-split="lines">Оферта, которую клиент принимает в один тап</h2>.
JS: для каждого .reveal сохрани textContent в aria-label, разбей на слова, обёрнутые в span, определи строки по offsetTop, собери каждую строку в <span class="line"><span class="line-inner">…</span></span>, внутренние спаны aria-hidden="true". Пересчитывай строки на resize (debounce 150ms).
CSS: .line { display:block; overflow:hidden; } .line-inner { display:block; transform: translateY(110%); transition: transform .9s cubic-bezier(.2,.7,.1,1); transition-delay: calc(var(--i) * 80ms); }
.reveal.is-in .line-inner { transform: none; }
IntersectionObserver с threshold 0.3, rootMargin "0px 0px -10% 0px", добавляет .is-in один раз и делает unobserve.
Шрифт var(--font-display), цвет var(--cream) на var(--navy). Вариант: последнее слово строки цветом var(--lime).
Альтернатива на CSS scroll-driven (если хочется scrub): animation: rise linear both; animation-timeline: view(); animation-range: entry 10% entry 70%.
prefers-reduced-motion: .line-inner { transform:none; transition:none; }. Без JS заголовок показывается как обычный текст.
```

---

### Эффект 3. Sticky Stacked Cards: карточки складываются в стопку

**Как выглядит:** карточки фич по очереди «приезжают» снизу и ложатся поверх предыдущей; нижние слегка уменьшаются (scale .92) и темнеют, создавая стопку.
**Где видели:** Oaksun Studio work cards stacking (#7), Horeca sticky card stacks (#10), Eduard Bodak sticky 350vh (#9).
**Куда:** главный блок функций Prooloog: Задачи → Майлстоуны → Онбординг-анкета с QR → Оферта → Счета → Напоминания о созвонах → Claude AI. Одна карточка на фичу со скрином мини-аппа.
**Перф/доступность:** работает на чистом `position: sticky`, без JS. Scale через scroll-driven CSS. На мобильных уменьшить top-offset и высоту карточек (max 75svh), использовать `svh`, а не `vh`, из-за адресной строки.

**Промпт:**
```
Сделай секцию "stacked sticky cards" на HTML/CSS для 7 фич Telegram mini app Prooloog.
Разметка: <section class="stack"><article class="card" style="--i:0">…</article> ×7</section>. В карточке: номер (Fliege Mono, var(--lime)), заголовок (Fyodor, 48–64px), 2 строки описания, справа скрин мини-аппа в рамке телефона.
CSS: .card { position: sticky; top: calc(10svh + var(--i) * 16px); height: 75svh; border-radius: 28px; background: var(--cream); color: var(--navy); margin-bottom: 20svh; transform-origin: 50% 0; }
Чередуй фон карточек: cream / navy с border 1px rgb(246 247 237 / .15) / lime.
Сжатие нижних карточек: каждой .card задай view-timeline-name: --card; и анимацию @keyframes sink { to { transform: scale(.9); filter: brightness(.6); } } с animation-timeline: --card; animation-range: exit-crossing 0% exit-crossing 100%; animation-fill-mode: both. Последняя карточка не сжимается.
Фолбэк без scroll-timeline: IntersectionObserver на следующую карточку, при пересечении добавляет предыдущей класс .is-behind с transform: scale(.94) и transition .4s.
Мобильные (<768px): top: calc(6svh + var(--i) * 10px), скрин под текстом, height: auto, min-height 70svh.
prefers-reduced-motion: убрать sticky (position: static), карточки просто идут списком.
```

---

### Эффект 4. Scroll-Scrubbed Phone: телефон закреплён, экраны меняются по скроллу

**Как выглядит:** по центру/справа закреплён мокап телефона с мини-аппом, слева прокручиваются текстовые шаги («Клиент сканирует QR» → «Заполняет анкету» → «Принимает оферту» → «Получает счёт»), экран внутри телефона переключается/прокручивается синхронно; можно добавить лёгкий 3D-поворот.
**Где видели:** More Nutrition, SOTD 3 ноября 2025 (#1): покадровая scroll-анимация продукта; Terminal Industries (#2): scroll-driven презентация продукта; Awwwards SoFi app showcase (тег scroll animation + phone, год не подтверждён): https://www.awwwards.com/inspiration/sofi-app-showcase-sofi
**Куда:** сердце кейса: сценарий клиента (onboarding → оферта → счёт) и сценарий команды (задачи → напоминание о созвоне → Claude).
**Перф/доступность:** скрины как `<img>` в `<picture>` с WebP/AVIF, `loading="lazy"` кроме первого. Без image sequence из 200 кадров (тяжело); 4–6 экранов с crossfade и translateY внутри рамки. На мобильных телефон над текстом, sticky только для телефона высотой 60svh.

**Промпт:**
```
Сделай scrollytelling-секцию "sticky phone" на vanilla HTML/CSS/JS.
Layout: .story { display:grid; grid-template-columns: 1fr 1fr; } слева .steps (5 блоков .step, каждый min-height: 100svh, display:flex; align-items:center), справа .phone-wrap { position: sticky; top: 0; height: 100svh; display:grid; place-items:center; }.
.phone: width min(340px, 80vw), aspect-ratio 9/19.5, border-radius 48px, border 10px solid var(--navy), background var(--navy), box-shadow 0 40px 80px rgb(0 31 63 / .35); внутри .screen с 5 <img class="shot" data-step="0..4"> absolutely positioned.
Фон секции var(--cream), текст var(--navy), номер шага var(--green), активное ключевое слово подсвечено background var(--lime).
Переключение: IntersectionObserver на .step (threshold 0.6) ставит phone.dataset.active = index; CSS: .shot { opacity:0; transform: translateY(24px) scale(.98); transition: opacity .5s, transform .6s cubic-bezier(.2,.7,.1,1); } .phone[data-active="2"] .shot[data-step="2"] { opacity:1; transform:none; } (сгенерируй правила для 0–4).
Внутри длинного экрана (например, список задач) добавь scrub: у .step--scroll view-timeline-name: --long; img внутри телефона animation: scrollShot linear both; animation-timeline: --long; @keyframes scrollShot { to { transform: translateY(calc(-100% + 100cqh)); } } (container-type: size на .screen).
Бонус: лёгкий поворот телефона rotateY(-12deg) → 0 на входе секции через animation-timeline: view(); animation-range: entry 0% cover 30%; perspective 1200px на .phone-wrap.
Мобильные <768px: grid в одну колонку, .phone-wrap sticky top: 0, height: 62svh, z-index 1, фон cream; .step min-height 80svh, текст под телефоном с градиентной подложкой.
prefers-reduced-motion: без transform, только мгновенная смена opacity. Без JS: показывать все скрины по порядку рядом с шагами (класс .no-js по умолчанию на html, JS его снимает).
```

---

### Эффект 5. Pinned Horizontal Scroll: секция крутится вбок

**Как выглядит:** секция закрепляется, вертикальный скролл двигает ленту карточек горизонтально; когда лента закончилась, страница едет дальше.
**Где видели:** Chromia (#6), Rauno portfolio 2025 (#5), Codrops ScrollTrigger horizontal clip-path demo (Moussa Mamadou, 2025, через #16 и hub).
**Куда:** таймлайн проекта / майлстоуны («Бриф → Оферта → Предоплата → Дизайн → Сдача»), или лента других кейсов внизу страницы.
**Перф/доступность:** pin делается через sticky + высоту обёртки, без GSAP. Важно: на тач-устройствах горизонтальная лента внутри вертикального скролла иногда путает; на мобильных лучше отключить pin и сделать нативный `overflow-x: auto` + `scroll-snap`.

**Промпт:**
```
Сделай pinned horizontal scroll на чистом CSS (scroll-driven) с JS-фолбэком.
Разметка: <section class="hscroll" style="--count:5"><div class="hscroll__sticky"><ol class="hscroll__track"><li class="milestone">…</li>×5</ol></div></section>.
CSS: .hscroll { height: calc(var(--count) * 100svh); view-timeline-name: --h; } .hscroll__sticky { position: sticky; top:0; height:100svh; overflow:hidden; display:flex; align-items:center; } .hscroll__track { display:flex; gap: 4vw; padding-inline: 8vw; width: max-content; animation: slide linear both; animation-timeline: --h; animation-range: contain 0% contain 100%; } @keyframes slide { to { transform: translateX(calc(-100% + 100vw)); } }
Карточка .milestone: width 70vw (max 720px), height 60svh, background var(--navy), color var(--cream), номер этапа Fyodor 160px var(--lime), статус-чип "готово" background var(--green). Под лентой прогресс-бар: .bar { transform: scaleX(0); transform-origin: left; animation: grow linear both; animation-timeline: --h; } background var(--lime).
Фолбэк @supports not (animation-timeline: view()): JS, rAF-цикл на scroll: progress = clamp(-rect.top / (rect.height - innerHeight), 0, 1); track.style.transform = `translateX(${-progress * (track.scrollWidth - innerWidth)}px)`.
Мобильные <768px и prefers-reduced-motion: .hscroll { height:auto } .hscroll__sticky { position: static; height:auto } .hscroll__track { animation:none; overflow-x:auto; scroll-snap-type: x mandatory; width:auto } .milestone { scroll-snap-align: center; width: 85vw }.
```

---

### Эффект 6. Clip-Path Reveal: картинка раскрывается из маски

**Как выглядит:** большой скрин или видео сначала виден в узком прямоугольнике/круге по центру, при скролле маска расширяется до полного экрана, скругления углов уходят в 0.
**Где видели:** Codrops SVG Mask Transitions on Scroll (#13), Codrops pinned image mask reveal demo (сентябрь 2025, упомянут в hub, детали не проверены), Noxediem fullscreen case studies sticky scroll: https://www.awwwards.com/inspiration/fullscreen-case-studies-sticky-scroll-animation-noxediem-creative-production
**Куда:** переход от hero к кейсу: «окно» с видео работы мини-аппа в Telegram раскрывается на весь экран. Или промо-видео Claude-ассистента.
**Перф/доступность:** `clip-path: inset()` анимируется дёшево (композитинг в Chrome). Видео `muted playsinline`, `preload="metadata"`, не автоплей при reduced-motion.

**Промпт:**
```
Сделай scroll-driven clip-path reveal для медиа в секции .reveal-media.
Разметка: <section class="reveal-media"><div class="reveal-media__sticky"><video src="prooloog-demo.mp4" muted playsinline loop poster="poster.webp"></video><h2 class="reveal-media__title">Весь проект в одном чате</h2></div></section>.
CSS: .reveal-media { height: 250svh; view-timeline-name: --rm; background: var(--navy); } .reveal-media__sticky { position: sticky; top:0; height:100svh; display:grid; place-items:center; overflow:hidden; }
video { width:100%; height:100%; object-fit:cover; clip-path: inset(30% 35% round 32px); animation: open linear both; animation-timeline: --rm; animation-range: contain 0% contain 60%; } @keyframes open { to { clip-path: inset(0 0 round 0); } }
Параллельно video scale 1.15 → 1 (animation scaleDown на той же timeline), заголовок Fyodor var(--cream) с mix-blend-mode: difference, opacity 1 → 0 в диапазоне contain 0% contain 30%.
Видео играет только в зоне видимости: IntersectionObserver play()/pause().
Фолбэк без scroll-timeline: JS пишет --p (0..1) в style, clip-path: inset(calc(30% * (1 - var(--p))) calc(35% * (1 - var(--p))) round calc(32px * (1 - var(--p)))).
prefers-reduced-motion: clip-path: none, видео не автоплеится, показывается poster с кнопкой Play.
Мобильные: стартовая маска inset(20% 10% round 24px), height секции 200svh.
```

---

### Эффект 7. Zoom-Through Hero: пролёт внутрь

**Как выглядит:** крупное слово/логотип в hero при скролле увеличивается так, что «камера» пролетает сквозь букву (или сквозь экран телефона) и попадает в следующую секцию.
**Где видели:** Codrops Layered Zoom Scroll Effect (#11), Lusion v3 (#4, через WebGL), Codrops cinematic 3D scroll (2025 Demo Highlights, #16).
**Куда:** hero страницы: слово «PROOLOOG» (Fyodor, огромное), сквозь букву «O» пролетаем в экран мини-аппа.
**Перф/доступность:** scale до 30–60x даёт размытие текста: использовать SVG-текст или SVG-маску, не HTML-текст. `will-change: transform` только на время анимации. Reduced-motion: статичный hero.

**Промпт:**
```
Сделай hero с эффектом zoom-through на CSS scroll-driven animations.
Разметка: <section class="hero"><div class="hero__sticky"><div class="hero__inside"><img src="miniapp-home.webp" alt="Главный экран Prooloog"></div><svg class="hero__mask" viewBox="0 0 1600 400">…</svg></div></section>.
Маска: SVG поверх на весь экран, rect fill var(--navy) с вырезанным текстом "PROOLOOG" (mask с <text> font-family Fyodor, font-weight 700, fill black), через вырезанные буквы видно .hero__inside.
CSS: .hero { height: 300svh; view-timeline-name: --hero; } .hero__sticky { position: sticky; top:0; height:100svh; overflow:hidden; }
.hero__mask { transform-origin: <координаты центра второй буквы O в %>; animation: zoom linear both; animation-timeline: --hero; animation-range: contain 0% contain 70%; } @keyframes zoom { 0% { transform: scale(1);} 100% { transform: scale(40);} } используй easing через несколько кейфреймов (20%: scale(1.4), 60%: scale(8)), чтобы старт был медленным.
.hero__inside img: scale 1.3 → 1 на той же timeline. В конце (contain 70%–100%) маска opacity → 0.
Подпись под словом (Fliege Mono, var(--cream), 14px, letter-spacing .1em): "Telegram mini app для управления проектами", исчезает в первые 15% прогресса.
Фолбэк: JS с rAF пишет --p, transform: scale(calc(1 + var(--p) * var(--p) * 39)).
prefers-reduced-motion: .hero height 100svh, маска статична, скрин виден под ней ниже.
```

---

### Эффект 8. Velocity Marquee: бегущая строка ускоряется от скролла

**Как выглядит:** бесконечная строка слов («Задачи • Оферты • Счета • QR-анкеты • Созвоны • Claude •») едет сама, при быстром скролле ускоряется и наклоняется (skew), меняет направление вслед за скроллом.
**Где видели:** Oaksun silky smooth marquee (#7), Awwwards skew distortion on scroll: https://www.awwwards.com/inspiration/skew-distortion-effect-on-scroll , Togethxr multi-direction text: https://www.awwwards.com/inspiration/togethxr-scrolling-text
**Куда:** разделитель между hero и кейсом, или перечень фич Prooloog. Две строки в противоположные стороны: lime на navy и navy на lime.
**Перф/доступность:** тут нужен JS (скорость скролла CSS не видит). Один rAF-цикл, только transform. Дубликат строки `aria-hidden`. Reduced-motion: статичная строка.

**Промпт:**
```
Сделай velocity-based marquee на vanilla JS (без библиотек).
Разметка: <div class="marquee" data-dir="1"><div class="marquee__track"><span>Задачи • Майлстоуны • QR-анкеты • Оферты • Счета • Созвоны • Claude AI •&nbsp;</span><span aria-hidden="true">(копия)</span></div></div>, вторая строка data-dir="-1".
Стиль: строка 1 background var(--lime), color var(--navy); строка 2 background var(--navy), color var(--lime); font Fyodor, font-size clamp(40px, 8vw, 120px), uppercase, white-space: nowrap; padding-block 2vw; вторая строка повёрнута rotate(-2deg).
JS: один requestAnimationFrame-цикл на все marquee. baseSpeed = 0.04 (% ширины трека за кадр). velocity = (scrollY - lastScrollY); smoothV = lerp(smoothV, velocity, 0.1). x -= (baseSpeed + Math.abs(smoothV) * 0.02) * dir * Math.sign(smoothV || 1); x оборачивается по модулю 50% (ширина одной копии). track.style.transform = `translate3d(${x}%,0,0) skewX(${clamp(smoothV * -0.3, -12, 12)}deg)`.
Используй delta time (performance.now), чтобы скорость не зависела от 60/120Hz. Ставь цикл на паузу, когда marquee вне экрана (IntersectionObserver).
prefers-reduced-motion: цикл не запускается, строка статична, overflow hidden.
```

---

### Эффект 9. Number Counters: цифры набегают при появлении

**Как выглядит:** метрики кейса считают от 0 до значения, когда блок попадает в экран; моноширинный шрифт не даёт цифрам «прыгать».
**Где видели:** распространённый паттерн на продуктовых SOTD; в найденных материалах отдельного наградного примера именно счётчиков я не подтвердил.
**Куда:** блок результатов Prooloog: «N проектов», «−X% времени на онбординг», «оферта за 1 тап», «N счетов выставлено».
**Перф/доступность:** однократно, по IntersectionObserver. Итоговое значение в HTML (SEO, no-JS, screen reader), анимируется только визуальная копия. Fliege Mono + `font-variant-numeric: tabular-nums`.

**Промпт:**
```
Сделай блок метрик с анимированными счётчиками на vanilla JS.
Разметка: <dl class="stats"><div class="stat"><dt>проектов ведётся</dt><dd><span class="count" data-to="48" data-suffix="+">48+</span></dd></div>…×4</dl>. Финальное значение уже в HTML.
Стиль: фон var(--navy), числа Fliege Mono, font-size clamp(56px, 10vw, 140px), font-weight 300, color var(--lime), font-variant-numeric: tabular-nums; подписи Fliege Mono 14px var(--cream) 60% opacity. Grid 4 колонки → 2 на мобильных. Тонкая линия-разделитель сверху у каждой .stat растёт scaleX 0 → 1 (CSS, animation-timeline: view(); animation-range: entry 20% entry 80%; фолбэк: transition по классу .is-in).
JS: IntersectionObserver threshold .5, один раз. Анимация 1400ms, easing easeOutExpo, rAF, поддержка десятичных (data-decimals) и отрицательных значений, суффикс/префикс. Числа с разделителем тысяч через Intl.NumberFormat('ru-RU'). Задержка между карточками 120ms.
Для доступности: span с анимацией aria-hidden="true", рядом visually-hidden span с финальным значением.
prefers-reduced-motion: сразу финальное значение.
```

---

### Эффект 10. Parallax Depth Layers: слои с разной скоростью

**Как выглядит:** скрины мини-аппа, чат-баблы бота, стикеры-чипы («Оплачено», «Созвон в 15:00») плавают на разной глубине и смещаются с разной скоростью, создавая объём вокруг центрального телефона.
**Где видели:** Codrops Elastic Grid Scroll и Sticky Grid Scroll (#12, #16), Lusion v3 (#4, в WebGL-варианте), Eduard Bodak (#9).
**Куда:** блок «Бот + мини-апп»: вокруг телефона летают уведомления бота (напоминание о созвоне, «клиент принял оферту», «счёт оплачен», ответ Claude).
**Перф/доступность:** не больше 6–8 слоёв, только translate3d. На мобильных амплитуду делить на 2–3. Reduced-motion: всё статично.

**Промпт:**
```
Сделай parallax-композицию на CSS scroll-driven animations с переменной глубиной.
Разметка: <section class="depth"><div class="depth__phone">…скрин…</div><div class="chip" style="--d:0.6; --x:-38%; --y:-20%">✅ Клиент принял оферту</div> … ещё 5 chip/bubble с разными --d (от -0.4 до 1.2), --x, --y.</section>.
Стиль: секция min-height 160svh, фон var(--cream). .chip: position:absolute; left: calc(50% + var(--x)); top: calc(50% + var(--y)); padding 12px 18px; border-radius 999px; Fliege Mono 15px; варианты: navy/cream, lime/navy, green/navy; бабл бота с хвостиком как в Telegram (border-radius 18px 18px 18px 4px), подпись "Prooloog Bot".
Анимация: .chip { animation: float linear both; animation-timeline: view(); animation-range: cover 0% cover 100%; } @keyframes float { from { transform: translate3d(0, calc(var(--d) * 120px), 0) rotate(calc(var(--d) * -4deg)); } to { transform: translate3d(0, calc(var(--d) * -120px), 0) rotate(calc(var(--d) * 4deg)); } } Телефон --d: 0.15.
Входное появление чипов: opacity 0 → 1 и scale .8 → 1 в animation-range: entry 0% entry 60% (вторая анимация через запятую).
Фолбэк: JS rAF, progress секции (-1..1), el.style.transform = translate3d(0, -progress*d*120px, 0).
Мобильные <768px: --amp уменьши до 50px, скрой 2 дальних чипа (display:none). prefers-reduced-motion: transform:none, чипы на местах.
```

---

## 3. Рекомендованная раскладка страницы кейса Prooloog

1. **Hero:** Zoom-Through (эффект 7) или упрощённо Split-Line Reveal (2).
2. **Velocity Marquee** (8) как разделитель со списком фич.
3. **Проблема:** Text Fill (1).
4. **Сценарий клиента и команды:** Scroll-Scrubbed Phone (4).
5. **Функции:** Sticky Stacked Cards (3).
6. **Бот вокруг мини-аппа:** Parallax Depth (10).
7. **Этапы проекта:** Pinned Horizontal Scroll (5).
8. **Демо-видео:** Clip-Path Reveal (6).
9. **Результаты:** Number Counters (9).

Не больше 4–5 «тяжёлых» эффектов на страницу, иначе каждый перестаёт впечатлять. Самое главное: эффект 4 (телефон), 3 (карточки), 1 (заливка текста).

---

## 4. Как искать похожее в Instagram

**Хештеги:**
- `#scrollanimation`
- `#scrollytelling`
- `#gsap` и `#scrolltrigger`
- `#awwwards`
- `#webdesigninspiration`
- `#webanimation`
- `#motionui` / `#uimotion`
- `#interactiondesign`
- `#creativedeveloper` / `#creativecoding`
- `#webflowdesign` (много scroll-кейсов, техника переносится на ванильный CSS)
- `#landingpagedesign`
- `#appshowcase` (подача мобильных приложений, близко к кейсу мини-аппа)

**Типы аккаунтов:**
- Официальные аккаунты наград и галерей: Awwwards, Codrops, GSAP, Webflow.
- Креативные студии, которые постят screen-recordings своих сайтов (ищите по «studio» + «Site of the Day» в профиле).
- Creative developers (в био: «creative dev», «WebGL», «GSAP»), они выкладывают короткие разборы эффектов с кодом.
- Motion/UI-дизайнеры с рилсами «UI animation», «app interaction».

**Поисковые фразы (в поиске Instagram и Reels):**
- «scroll animation website»
- «awwwards site of the day»
- «gsap scrolltrigger tutorial»
- «sticky scroll cards»
- «text reveal on scroll»
- «app landing page animation»
- «telegram mini app design» (для референсов по самому продукту)

**Совет:** сохраняйте рилсы в отдельную коллекцию и подписывайте в комментарии номер эффекта из этого файла (1–10). Когда находите сайт, ищите его на awwwards.com: там часто есть разбивка на элементы с тегами технологий.

## 11. Сайт скроллится в мокапе (кейсы в «Ещё работы»)

Как сделано: запись настоящего сайта, а не анимация картинки. `scripts/scrollrec.js` открывает сайт в Chrome без окна (1440×900), плавно пролистывает его сверху вниз с паузами в начале и конце и сохраняет кадры. ffmpeg собирает из них mp4 (H.264, 1280×800, `-crf 27`, `+faststart`). Видео стоит в рамке браузера: `muted loop playsinline preload="none"`, играет только пока кейс на экране (IntersectionObserver). При `prefers-reduced-motion` видео не запускается, показывается постер.

```
node scripts/scrollrec.js https://example.com/ frames 1440 900 0 6000
ffmpeg -framerate 30 -i frames/f%05d.jpg -vf "scale=1280:800,format=yuv420p" -c:v libx264 -crf 27 -movflags +faststart -an public/works/video/example.mp4
```

Промпт:
> Сделай блок кейса в продуктовом стиле: слева сцена (скругление 32px, тёмный фон в цвет проекта, мягкие радиальные блики), в ней окно браузера с точками и адресом сайта; внутри без звука по кругу играет запись скролла сайта, только пока блок в зоне видимости. На десктопе окно сначала наклонено (rotateX 7°) и выпрямляется при появлении. Справа: метка-пилюля, крупный заголовок, одна строка о продукте, «Задача / Что сделал / Результат» строками с тонкими разделителями, 2–3 факта-плашки и тёмная кнопка со стрелкой, которая сдвигается при наведении. На телефоне сцена сверху, текст под ней.
