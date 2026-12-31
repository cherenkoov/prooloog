/*
 * ARTUMI · Новогодняя ночь 2027 · игры для Telegram-бота
 * ======================================================
 * Один файл, без npm-зависимостей. Нужен Node.js 18+.
 * Это Telegram Mini App: игры открываются по кнопке внутри вашего бота.
 * Код бота (на любом языке) почти не меняется: нужна одна кнопка.
 *
 * ЗАПУСК
 *   1. Положите файл на сервер с HTTPS и постоянным диском.
 *   2. Запустите:
 *        BOT_TOKEN=токен_бота HOST_IDS=111111,222222 PORT=3000 node artumi-games.js
 *      BOT_TOKEN  токен того бота, в котором стоит кнопка. Он нужен только для
 *                 проверки подписи Telegram. Файл сам ничего не отправляет и
 *                 не читает обновления, поэтому работе бота не мешает.
 *      BOT_ID     вместо BOT_TOKEN, если токен давать не хочется: только число до
 *                 двоеточия в токене. Подпись тогда проверяется открытым ключом Telegram.
 *      HOST_IDS   Telegram ID двух ведущих через запятую. Только им виден пульт.
 *                 Свой ID ведущий увидит на экране ожидания, если откроет игры
 *                 до начала мероприятия.
 *      DATA_FILE  где хранить состояние, по умолчанию ./artumi-games-data.json.
 *                 Если диск очищается при перезапуске, пропадут карточки и голоса.
 *      Запускайте ОДИН процесс (без cluster и нескольких реплик).
 *   3. Направьте на порт HTTPS-адрес, например https://ваш-домен/ny2027
 *      (подойдёт любой путь, страница обращается к своему же адресу).
 *   4. Добавьте в бота ответ на /start ny2027 с кнопкой web_app.
 *      QR-код на столах: https://t.me/ИМЯ_БОТА?start=ny2027
 *
 *      Bot API, для любого языка, метод sendMessage:
 *        { "chat_id": ..., "text": "Добро пожаловать в ARTUMI!",
 *          "reply_markup": { "inline_keyboard": [[
 *            { "text": "Новогодняя ночь", "web_app": { "url": "https://ваш-домен/ny2027" } } ]] } }
 *
 *      aiogram 3 (этот обработчик должен стоять ВЫШЕ обычного /start):
 *        @router.message(CommandStart(deep_link=True, magic=F.args == "ny2027"))
 *        async def ny(m: Message):
 *            await m.answer("Добро пожаловать в ARTUMI!", reply_markup=InlineKeyboardMarkup(
 *                inline_keyboard=[[InlineKeyboardButton(text="Новогодняя ночь",
 *                    web_app=WebAppInfo(url="https://ваш-домен/ny2027"))]]))
 *
 *      Важно: нужна именно inline-кнопка или кнопка меню бота. Кнопка web_app в обычной
 *      (reply) клавиатуре не передаёт подпись пользователя, и вход не сработает.
 *
 * ЕСЛИ БОТ УЖЕ НА NODE.JS, отдельный процесс не нужен:
 *        const { createHandler } = require('./artumi-games.js');
 *        app.use('/ny2027', createHandler({ token, hostIds: ['111111', '222222'] }));
 *      Подключайте до express.json(), файл читает тело запроса сам.
 *
 * ПРОВЕРКА НА КОМПЬЮТЕРЕ, без Telegram:
 *        DEV=1 node artumi-games.js
 *        гость    http://localhost:3000/?as=Нина
 *        ведущий  http://localhost:3000/?as=Саша&host=1
 *      DEV=1 отключает проверку входа. На рабочем сервере не включайте.
 *
 * ВЕЧЕР
 *   Ведущий открывает «Пульт» и нажимает «Открыть мероприятие».
 *   После репетиции: закрыть мероприятие и нажать «Удалить все данные».
 *   То же самое после праздника, чтобы не хранить имена и заявки гостей.
 *
 * Тексты, вопросы и задания лежат сразу ниже, в CONTENT. id не меняйте после старта.
 */
'use strict';

const CONTENT = {
  "schema_version": "1.0",
  "event_id": "artumi_nye_2027",
  "locale": "ru",
  "timezone": "Asia/Tbilisi",
  "feature_priorities": {
    "bingo": "P0",
    "missions": "P0",
    "host_control": "P0",
    "quiz": "P1",
    "music_requests": "P1",
    "host_decks": "P1",
    "wishes": "P2",
    "compass": "P2"
  },
  "texts": {
    "welcome": "Добро пожаловать в ARTUMI! Сегодня знакомимся, играем и создаём приятные воспоминания вместе. Выбирай активность по настроению — участие добровольное.",
    "menu": "Что хочешь попробовать?",
    "guest_buttons": {
      "bingo": "Социальное бинго",
      "mission": "Моя тайная миссия",
      "quiz": "Новогодний квиз",
      "music": "Заказать песню",
      "wish": "Тайное пожелание",
      "compass": "Новогодний компас",
      "back": "Назад в меню"
    },
    "host_buttons": {
      "open_event": "Открыть мероприятие",
      "close_event": "Закрыть мероприятие",
      "start_quiz": "Начать викторину",
      "current_round": "Текущий вопрос",
      "close_round": "Закрыть и показать результат",
      "next_question": "Следующий вопрос",
      "music_queue": "Музыкальные заявки",
      "host_decks": "Карточки ведущего",
      "wish_review": "Пожелания на модерацию"
    },
    "bingo_intro": "Найди человека, которому подходит утверждение, и отметь клетку. Три клетки по горизонтали, вертикали или диагонали — БИНГО! По возможности найди разных собеседников. Не обязательно заполнить всё поле.",
    "bingo_progress": "Совпадений: {marked_count} из 9.",
    "bingo_win": "БИНГО! Линия собрана 🎉 Сегодня стало на несколько знакомств больше.",
    "bingo_host_notice": "Гость собрал линию бинго: {display_name}.",
    "mission_intro": "Твоя секретная миссия:",
    "mission_done": "Миссия выполнена! Спасибо, что сделал этот вечер чуть теплее.",
    "mission_buttons": {
      "get": "Получить миссию",
      "done": "Выполнено ✓",
      "replace": "Другая миссия",
      "skip": "Пропустить",
      "next": "Получить новую миссию"
    },
    "round_open": "Выбери один вариант. До окончания раунда можешь изменить свой ответ.",
    "vote_saved": "Твой ответ принят: {option_text}. Результаты объявим вместе.",
    "round_closed": "Раунд завершён. Ответы больше не принимаются.",
    "no_round": "Сейчас нет активного вопроса. Следи за объявлениями ведущих.",
    "round_empty": "В этом раунде пока никто не проголосовал.",
    "quiz_answer": "Правильный ответ: {correct_text}.\n{explanation}",
    "music_prompt": "Какую песню ты точно хотел бы услышать сегодня? Напиши исполнителя и название композиции одним сообщением. Передадим пожелание ведущим.",
    "music_received": "Спасибо! Твоя заявка передана ведущим. Музыку будем выбирать по настроению всей компании.",
    "wish_prompt": "Напиши небольшое доброе пожелание человеку, с которым, возможно, ещё незнаком. Или выбери одну из готовых карточек. Не указывай личные данные.",
    "wish_received": "Спасибо! Пожелание принято и будет доступно после проверки ведущими.",
    "wish_draw": "Твоё пожелание на 2027 год: {wish_text}",
    "wish_pending": "Пожелания ещё не открыты. Возвращайся после встречи Нового года.",
    "compass_intro": "Выбери вопрос, который откликается. Можно ответить про себя или поделиться с человеком рядом. Бот не просит записывать личные ответы.",
    "host_card_prefix": "Карточка ведущего — {category}:",
    "host_next_card": "Следующая карточка",
    "event_closed": "Спасибо, что были с нами! Активности новогодней ночи завершены.",
    "not_available": "Эта активность пока недоступна.",
    "cancel": "Отмена",
    "stale_button": "Эта кнопка больше не актуальна. Открой меню мероприятия.",
    "error": "Не удалось выполнить действие. Попробуй ещё раз или обратись к ведущему."
  },
  "bingo": {
    "size": 3,
    "recommended_bingo_ids": [
      "B09",
      "B11",
      "B01",
      "B10",
      "B04",
      "B13",
      "B06",
      "B08",
      "B02"
    ],
    "cells": [
      { "id": "B01", "text": "Любит готовить" },
      { "id": "B02", "text": "Любит танцевать" },
      { "id": "B03", "text": "Умеет играть на музыкальном инструменте" },
      { "id": "B04", "text": "Любит настольные игры" },
      { "id": "B05", "text": "Читает книги перед сном" },
      { "id": "B06", "text": "Занимается каким-нибудь творчеством" },
      { "id": "B07", "text": "Любит петь" },
      { "id": "B08", "text": "Может порекомендовать хороший фильм" },
      { "id": "B09", "text": "Любит море зимой" },
      { "id": "B10", "text": "Знает несколько языков" },
      { "id": "B11", "text": "Освоил новый навык" },
      { "id": "B12", "text": "Попробовал новое блюдо" },
      { "id": "B13", "text": "Побывал в новом для себя городе" },
      { "id": "B14", "text": "Нашёл новое увлечение" },
      { "id": "B15", "text": "Познакомился с интересным человеком" },
      { "id": "B16", "text": "Открыл любимое место в Батуми" },
      { "id": "B17", "text": "Сделал что-то впервые" },
      { "id": "B18", "text": "Был на концерте или фестивале" },
      { "id": "B19", "text": "Исполнил небольшую мечту" },
      { "id": "B20", "text": "Занимался спортом" },
      { "id": "B21", "text": "Любит чай больше кофе" },
      { "id": "B22", "text": "Любит спонтанные путешествия" },
      { "id": "B23", "text": "Любит собак" },
      { "id": "B24", "text": "Любит кошек" },
      { "id": "B25", "text": "Любит горы больше моря" },
      { "id": "B26", "text": "Умеет готовить любимое блюдо из детства" },
      { "id": "B27", "text": "Часто слушает музыку из нулевых" },
      { "id": "B28", "text": "Родился в том же месяце, что и ты" },
      { "id": "B29", "text": "Может посоветовать интересное место в Грузии" },
      { "id": "B30", "text": "Уже знает, чего хочет от нового года" }
    ]
  },
  "missions": [
    { "id": "M01", "text": "Узнай, какое место в Батуми особенно нравится новому знакомому." },
    { "id": "M02", "text": "Получи рекомендацию хорошего фильма." },
    { "id": "M03", "text": "Найди человека, с которым у тебя есть общее увлечение." },
    { "id": "M04", "text": "Узнай, какое блюдо напоминает кому-то детство." },
    { "id": "M05", "text": "Найди человека, который в этом году попробовал что-то впервые." },
    { "id": "M06", "text": "Попроси кого-нибудь посоветовать песню для танцпола." },
    { "id": "M07", "text": "Узнай, куда кто-нибудь мечтает отправиться в путешествие." },
    { "id": "M08", "text": "Найди человека, который любит тот же музыкальный жанр, что и ты." },
    { "id": "M09", "text": "Узнай, какой Новый год особенно запомнился твоему собеседнику." },
    { "id": "M10", "text": "Найди человека, с которым у тебя совпадают кулинарные предпочтения." },
    { "id": "M11", "text": "Получи рекомендацию интересной книги." },
    { "id": "M12", "text": "Узнай, чему кто-нибудь хотел бы научиться в новом году." },
    { "id": "M13", "text": "Найди человека, который умеет делать что-то необычное." },
    { "id": "M14", "text": "Узнай, какой запах ассоциируется у кого-нибудь с Новым годом." },
    { "id": "M15", "text": "Поделись с новым знакомым одним приятным воспоминанием года." },
    { "id": "M16", "text": "Пожелай человеку рядом чего-нибудь хорошего на 2027 год." },
    { "id": "M17", "text": "Узнай, какое простое удовольствие делает кого-нибудь счастливым." },
    { "id": "M18", "text": "Найди человека, с которым у тебя совпадает любимое время года." },
    { "id": "M19", "text": "Узнай, какой концерт кто-нибудь хотел бы посетить." },
    { "id": "M20", "text": "Найди человека, который тоже сегодня пришёл за новыми знакомствами." }
  ],
  "quiz": [
    {
      "id": "Q01",
      "question": "Что традиционно съедают испанцы под бой часов в новогоднюю ночь?",
      "options": [
        { "id": "A", "text": "12 оливок" },
        { "id": "B", "text": "12 виноградин" },
        { "id": "C", "text": "12 мандаринов" }
      ],
      "correct_id": "B",
      "explanation": "В Испании принято съедать по одной виноградине на каждый из двенадцати ударов часов.",
      "source": "https://www.spain.info/en/game/tradition-fun-facts-spain-quiz/"
    },
    {
      "id": "Q02",
      "question": "Сколько раз традиционно звучит колокол в буддийских храмах Японии в канун Нового года?",
      "options": [
        { "id": "A", "text": "12" },
        { "id": "B", "text": "48" },
        { "id": "C", "text": "108" }
      ],
      "correct_id": "C",
      "explanation": "108 ударов — часть буддийской новогодней традиции очищения Joya no Kane.",
      "source": "https://www.japan.travel/pt/br/press-release/ano-novo-no-japao-celebracao-mais-importante-do-calendario-do-arquipelago-busca-renovacao-e-purificacao/"
    },
    {
      "id": "Q03",
      "question": "Как в Грузии называется традиционное новогоднее деревце с завитой древесной стружкой?",
      "options": [
        { "id": "A", "text": "Чичилаки" },
        { "id": "B", "text": "Чурчхела" },
        { "id": "C", "text": "Чонгури" }
      ],
      "correct_id": "A",
      "explanation": "Чичилаки традиционно делают из ветви орешника.",
      "source": "https://georgia.travel/georgian-traditions-and-rituals/two-new-years-eves-and-more"
    },
    {
      "id": "Q04",
      "question": "Что в Италии традиционно едят на Новый год как символ достатка?",
      "options": [
        { "id": "A", "text": "Чечевицу" },
        { "id": "B", "text": "Мороженое" },
        { "id": "C", "text": "Картофель" }
      ],
      "correct_id": "A",
      "explanation": "Чечевица ассоциируется с монетами и благополучием.",
      "source": "https://www.italia.it/en/italy/things-to-do/new-year-traditions-in-italy"
    },
    {
      "id": "Q05",
      "question": "Что некоторые датчане традиционно делают в момент наступления Нового года?",
      "options": [
        { "id": "A", "text": "Прыгают со стула" },
        { "id": "B", "text": "Надевают две шапки" },
        { "id": "C", "text": "Прячут часы" }
      ],
      "correct_id": "A",
      "explanation": "Это символический прыжок в новый год. Мы только угадываем традицию и не предлагаем повторять её в зале.",
      "source": "https://www.visitdenmark.com/denmark/inspiration/seasons/new-years-eve"
    },
    {
      "id": "Q06",
      "question": "Когда впервые опустили новогодний шар на Таймс-сквер?",
      "options": [
        { "id": "A", "text": "1907" },
        { "id": "B", "text": "1950" },
        { "id": "C", "text": "1985" }
      ],
      "correct_id": "A",
      "explanation": "Традиция опускания новогоднего шара в Нью-Йорке началась в 1907 году.",
      "source": "https://www.timessquarenyc.org/nye/nye-history-times-square-ball"
    },
    {
      "id": "Q07",
      "question": "Как называется грузинский праздник 2 января, связанный с судьбой наступающего года?",
      "options": [
        { "id": "A", "text": "Тбилисоба" },
        { "id": "B", "text": "Бедоба" },
        { "id": "C", "text": "Ртвели" }
      ],
      "correct_id": "B",
      "explanation": "Существует поверье, что то, как проходит этот день, связано с будущим годом.",
      "source": "https://georgia.travel/georgian-traditions-and-rituals/new-years-supra"
    },
    {
      "id": "Q08",
      "question": "Кто такой меквле в грузинской новогодней традиции?",
      "options": [
        { "id": "A", "text": "Первый гость дома" },
        { "id": "B", "text": "Повар" },
        { "id": "C", "text": "Музыкант" }
      ],
      "correct_id": "A",
      "explanation": "Первый посетитель нового года символически приносит дому благополучие.",
      "source": "https://georgia.travel/georgian-traditions-and-rituals/two-new-years-eves-and-more"
    },
    {
      "id": "Q09",
      "question": "Из чего традиционно готовят грузинские гозинаки?",
      "options": [
        { "id": "A", "text": "Мука и сыр" },
        { "id": "B", "text": "Орехи и мёд" },
        { "id": "C", "text": "Виноград и рис" }
      ],
      "correct_id": "B",
      "explanation": "Это традиционное новогоднее лакомство из орехов и мёда.",
      "source": "https://georgia.travel/georgian-traditions-and-rituals/new-years-supra"
    },
    {
      "id": "Q10",
      "question": "В каком году вышла песня ABBA Happy New Year?",
      "options": [
        { "id": "A", "text": "1970" },
        { "id": "B", "text": "1980" },
        { "id": "C", "text": "1990" }
      ],
      "correct_id": "B",
      "explanation": "Песня вошла в альбом Super Trouper 1980 года.",
      "source": "https://abbasite.com/articles/in-focus-happy-new-year/"
    },
    {
      "id": "Q11",
      "question": "Кто сыграл одну из главных ролей в фильме «Карнавальная ночь»?",
      "options": [
        { "id": "A", "text": "Людмила Гурченко" },
        { "id": "B", "text": "Алиса Фрейндлих" },
        { "id": "C", "text": "Рената Литвинова" }
      ],
      "correct_id": "A",
      "explanation": "Людмила Гурченко — одна из звёзд музыкальной комедии 1956 года.",
      "source": "https://www.mosfilm.ru/cinema/films/karnavalnaya-noch/"
    },
    {
      "id": "Q12",
      "question": "Какой из этих фильмов был создан раньше?",
      "options": [
        { "id": "A", "text": "Карнавальная ночь" },
        { "id": "B", "text": "Ирония судьбы" }
      ],
      "correct_id": "A",
      "explanation": "«Карнавальная ночь» — 1956 год, «Ирония судьбы» была создана в 1975-м и впервые показана в 1976-м.",
      "source": [
        "https://www.mosfilm.ru/cinema/films/karnavalnaya-noch/",
        "https://www.mosfilm.ru/about/news/novaya-ekspozitsiya-v-ekskursionnom-marshrute/"
      ]
    }
  ],
  "music_requests": {
    "max_chars": 150,
    "pre_event_prompt": "Назови одну песню, под которую точно не сможешь усидеть на месте, и одну песню, которая напоминает о молодости."
  },
  "wishes": {
    "max_chars": 250,
    "presets": [
      { "id": "W01", "text": "Пусть в новом году будет больше моментов, в которых ты чувствуешь себя живым." },
      { "id": "W02", "text": "Пусть рядом будут люди, с которыми можно быть собой." },
      { "id": "W03", "text": "Пусть найдётся время на то, что давно хотелось сделать." },
      { "id": "W04", "text": "Пусть у тебя появится место, в котором ты чувствуешь себя дома." },
      { "id": "W05", "text": "Пусть новый год принесёт приятные и неожиданные знакомства." },
      { "id": "W06", "text": "Пусть тебе чаще удаётся замечать красоту в обычных вещах." },
      { "id": "W07", "text": "Пусть у тебя будет достаточно смелости начать что-то новое." },
      { "id": "W08", "text": "Пусть сбудется одна мечта, о которой ты пока никому не рассказал." },
      { "id": "W09", "text": "Пусть в твоей жизни будет больше музыки, путешествий и смеха." },
      { "id": "W10", "text": "Пусть ты найдёшь что-то, что по-настоящему тебя вдохновляет." },
      { "id": "W11", "text": "Пусть будет больше дней, которые хочется запомнить." },
      { "id": "W12", "text": "Пусть наступающий год окажется добрее к тебе." }
    ]
  },
  "compass": {
    "before_midnight": [
      { "id": "C01", "text": "За что я благодарен уходящему году?" },
      { "id": "C02", "text": "Что хочу оставить в прошлом?" },
      { "id": "C03", "text": "Что хорошее хочу взять с собой в новый год?" }
    ],
    "after_midnight": [
      { "id": "N01", "text": "В 2027 году мне хочется чаще…" },
      { "id": "N02", "text": "Я хочу научиться…" },
      { "id": "N03", "text": "Через год хочу поблагодарить себя за…" },
      { "id": "N04", "text": "Какое событие хочу прожить в новом году?" }
    ]
  },
  "host_decks": {
    "charades": {
      "name": "Крокодил",
      "cards": [
        { "id": "CHARADES_01", "text": "Ёлка" },
        { "id": "CHARADES_02", "text": "Мандарин" },
        { "id": "CHARADES_03", "text": "Снеговик" },
        { "id": "CHARADES_04", "text": "Распутывать новогоднюю гирлянду" },
        { "id": "CHARADES_05", "text": "Пингвин опаздывает на самолёт" },
        { "id": "CHARADES_06", "text": "Дед Мороз застрял в лифте" },
        { "id": "CHARADES_07", "text": "Кот пытается украсть мандарин" },
        { "id": "CHARADES_08", "text": "Собирать ёлку без инструкции" },
        { "id": "CHARADES_09", "text": "Танцевать на льду" },
        { "id": "CHARADES_10", "text": "Открывать бутылку шампанского" },
        { "id": "CHARADES_11", "text": "Заснуть под новогодний салют" },
        { "id": "CHARADES_12", "text": "Снеговик впервые увидел море" },
        { "id": "CHARADES_13", "text": "Дед Мороз потерял мешок" }
      ],
      "how": "Участник показывает без слов, зал угадывает. Для «испорченного крокодила» жесты передают по цепочке, угадывает последний."
    },
    "questions": {
      "name": "Вопросы для знакомства",
      "cards": [
        { "id": "QUESTIONS_01", "text": "Какой Новый год из детства тебе особенно запомнился?" },
        { "id": "QUESTIONS_02", "text": "Какой момент 2026 года хочется сохранить?" },
        { "id": "QUESTIONS_03", "text": "Какой запах напоминает тебе дом?" },
        { "id": "QUESTIONS_04", "text": "Какую мечту ты хотел бы осуществить в новом году?" },
        { "id": "QUESTIONS_05", "text": "Какую песню ты ассоциируешь со своей молодостью?" },
        { "id": "QUESTIONS_06", "text": "Какое маленькое открытие года тебя порадовало?" },
        { "id": "QUESTIONS_07", "text": "Какое место в Батуми можно порекомендовать новому знакомому?" },
        { "id": "QUESTIONS_08", "text": "Какой вкус или звук напоминает тебе о доме?" }
      ],
      "how": "Для знакомства в парах или за столом."
    },
    "sounds": {
      "name": "Звуковой крокодил",
      "cards": [
        { "id": "SOUNDS_01", "text": "Кипящий чайник" },
        { "id": "SOUNDS_02", "text": "Кот просит еду" },
        { "id": "SOUNDS_03", "text": "Старый холодильник" },
        { "id": "SOUNDS_04", "text": "Кофемашина" },
        { "id": "SOUNDS_05", "text": "Машина не заводится" },
        { "id": "SOUNDS_06", "text": "Новогодний салют" },
        { "id": "SOUNDS_07", "text": "Ветер у моря" },
        { "id": "SOUNDS_08", "text": "Телефон вибрирует на столе" }
      ],
      "how": "Участник изображает только звуком, зал угадывает."
    },
    "telephone": {
      "name": "Испорченный телефон",
      "cards": [
        { "id": "TELEPHONE_01", "text": "Пусть твои планы сбываются быстрее, чем исчезают мандарины со стола." },
        { "id": "TELEPHONE_02", "text": "Дед Мороз приехал в Батуми на самокате и заказал пять хачапури." },
        { "id": "TELEPHONE_03", "text": "Желаю тебе встретить Новый год без тревог, с горячим хачапури и тёплыми носками." },
        { "id": "TELEPHONE_04", "text": "На следующий Новый год пингвины обещали открыть в Батуми танцевальную студию." }
      ],
      "how": "Прошепчите фразу первому гостю, дальше она идёт по столам. Сравните начало и финал."
    },
    "neighbor": {
      "name": "Угадай своего соседа",
      "cards": [
        { "id": "NEIGHBOR_01", "text": "Море или горы?" },
        { "id": "NEIGHBOR_02", "text": "Спонтанное путешествие или продуманный маршрут?" },
        { "id": "NEIGHBOR_03", "text": "Домашний вечер или танцы до утра?" },
        { "id": "NEIGHBOR_04", "text": "Приключения или спокойствие?" },
        { "id": "NEIGHBOR_05", "text": "Чай или кофе?" },
        { "id": "NEIGHBOR_06", "text": "Встречать рассвет или закат?" }
      ],
      "how": "Гости в парах угадывают выбор соседа, потом он отвечает сам."
    },
    "operations": {
      "name": "Спецоперации отделов",
      "cards": [
        { "id": "OPERATIONS_01", "text": "Гимн отдела: спойте строчку «В лесу родилась ёлочка» как оперу, рэп, марш или колыбельную." },
        { "id": "OPERATIONS_02", "text": "Немой рапорт: один агент жестами докладывает, что натворили олени. Отдел переводит." },
        { "id": "OPERATIONS_03", "text": "Эвакуация мандарина: передайте мандарин по цепочке в ложках. Уронили, начинаем сначала." },
        { "id": "OPERATIONS_04", "text": "Живой салют: изобразите салют голосом и руками. Чей убедительнее, решает зал." },
        { "id": "OPERATIONS_05", "text": "Рапорт в три слова: опишите 2026 год тремя словами. Лучший выбирают аплодисментами." },
        { "id": "OPERATIONS_06", "text": "Объяснительная: за 20 секунд докажите Санте, почему подарок опоздал и вы не виноваты." },
        { "id": "OPERATIONS_07", "text": "Живая ёлка: за минуту нарядите одного добровольца салфетками и мишурой." },
        { "id": "OPERATIONS_08", "text": "Перевод с оленьего: один агент фыркает, второй серьёзно переводит это залу." }
      ],
      "how": "По одному-два добровольца от отдела, две-три минуты. Победителю начислите XP на вкладке «Агенты»."
    }
  },
  "track": {
    "title": "Саундтрек нашей ночи",
    "question": "Под какую музыку тебе хотелось бы танцевать?",
    "hint": "Выбери до трёх вариантов. До конца голосования ответ можно изменить.",
    "wish": "Есть песня, которую обязательно хочется услышать {when}?",
    "done": "Принято! Теперь и ты немного диджей нашего новогоднего вечера 🪩",
    "closed": "Голосование завершено. Спасибо!",
    "max": 3,
    "options": [
      { "id": "disco", "text": "Disco & Funk", "years": "70–80-е",
        "songs": [
          ["Gs069dndIYk", "Earth, Wind & Fire, September"],
          ["c3vtOEiO6TY", "Sylvester, You Make Me Feel (Mighty Real)"],
          ["zx0_xHliFNo", "Donna Summer, Hot Stuff"],
          ["aXgSHL7efKg", "CHIC, Le Freak"],
          ["E2muOFNlvVk", "Diana Ross, I'm Coming Out"],
          ["SkypZuY6ZvA", "Bee Gees, Night Fever"],
          ["fI569nw0YUQ", "Cheryl Lynn, Got to Be Real"],
          ["TFfws7uhtXQ", "Bee Gees, You Should Be Dancing"],
          ["u-XqzY5y8uA", "Lipps Inc., Funkytown"],
          ["1eRBRL27rCQ", "Anita Ward, Ring My Bell"],
          ["bjnFXgdyyLw", "Carl Douglas, Kung Fu Fighting"],
          ["GQcCRo2b-ZE", "Tavares, More Than A Woman"],
          ["6dYWe1c3OyU", "Gloria Gaynor, I Will Survive"],
          ["MH2E6peFz3Q", "KC & The Sunshine Band, That's the Way (I Like It)"],
          ["DkjwyAk2GRw", "Michael Jackson, Don't Stop 'Til You Get Enough"],
          ["fNFzfwLM72c", "Bee Gees, Stayin' Alive"],
          ["j3-R8oVuwmE", "The Trammps, Disco Inferno"],
          ["PP_JBPGkd-Y", "CHIC, Good Times"],
          ["GTR27qWXGqU", "Heatwave, Boogie Nights"],
          ["xFrGuyw1V8s", "ABBA, Dancing Queen"],
          ["BXIBEW5MLuU", "KC & The Sunshine Band, Get Down Tonight"],
          ["CS9OO0S5w2k", "Village People, Y.M.C.A."],
          ["w3e8SXWjNg4", "Peaches & Herb, Shake Your Groove Thing"],
          ["LjG7-5kbevo", "Kool & The Gang, Ladies Night"],
          ["Po0BbGMSX4g", "Diana Ross, Upside Down"],
          ["3GwjfUFyY6M", "Kool & The Gang, Celebration"],
          ["god7hAPv8f0", "Earth, Wind & Fire, Boogie Wonderland"],
          ["SFzMs2SN--s", "Van McCoy, The Hustle"],
          ["8iwBM_YB1sE", "The Pointer Sisters, I'm So Excited"],
          ["nqxVMLVe62U", "The Jacksons, Blame It on the Boogie"],
          ["ku7W0BZcxdw", "LaBelle, Lady Marmalade"],
          ["gSP_Jqn5eUM", "Hues Corporation, Rock the Boat"],
          ["NQG66QVZI0k", "Barry White, You're The First, The Last, My Everything"],
          ["l5aZJBLAu1E", "The Weather Girls, It's Raining Men"],
          ["x0I6mhZ5wMw", "Barry White, Can't Get Enough Of Your Love, Babe"],
          ["8sAbzZjXLy8", "Thelma Houston, Don't Leave Me This Way"],
          ["-crgQGdpZR0", "ABBA, Take A Chance On Me"],
          ["r3Rd33DvJ7w", "The Emotions, Best of My Love"],
          ["ayh2nPkkKuk", "Candi Staton, Young Hearts Run Free"],
          ["yZBfry8bA0w", "Donna Summer, I Feel Love"],
          ["FYGTT7YhywA", "Boney M., Daddy Cool"],
          ["5UCbUXo9ZVE", "Tavares, Heaven Must Be Missing An Angel"],
          ["V5AztWseIdU", "Donna Summer, Love To Love You Baby"],
          ["k7qHQiv4cEI", "Gloria Gaynor, Never Can Say Goodbye"],
          ["vqZY8P42pLo", "Donna Summer, Last Dance"],
          ["xzW3uNh91ak", "Village People, Macho Man"],
          ["jLK3sQhnbIw", "Silver Convention, Fly Robin Fly"],
          ["uyGY2NfYpeE", "Sister Sledge, We Are Family"],
          ["QjZbPA1cMIU", "Ohio Players, Love Rollercoaster"],
          ["Bucljr7jX3I", "Donna Summer, Bad Girls"],
          ["c3e0cuDoX_0", "A Taste Of Honey, Boogie Oogie Oogie"],
          ["i2FW1WJc0lg", "McFadden & Whitehead, Ain't No Stoppin' Us Now"],
          ["phNLASyPsUU", "Commodores, Lady (You Bring Me Up)"],
          ["vz9pZW5OvM4", "Vicki Sue Robinson, Turn the Beat Around"],
          ["V1lRIGvhX8g", "The Three Degrees, TSOP (The Sound of Philadelphia)"],
          ["_BlkTSKqE_8", "The O'Jays, Love Train"],
          ["PkxaunLybuM", "Rose Royce, Car Wash"],
          ["cdEoclFadWI", "Harold Melvin & The Blue Notes, The Love I Lost"],
          ["OMbty5vEBGU", "Evelyn \"Champagne\" King, Shame"],
          ["G9y7iglijMQ", "Andrea True Connection, More, More, More"],
          ["sw1OwMrh7XA", "Heatwave, The Groove Line"],
          ["y2PpLJ80CsM", "Silver Convention, Get Up and Boogie"],
          ["PblSmVR7hCk", "Manu Dibango, Soul Makossa"],
          ["aKmJxpKKvYM", "CHIC, Everybody Dance"],
          ["NZZVCED3gxQ", "Phyllis Hyman, You Know How to Love Me"],
          ["S4jGRe9m-Pw", "Teena Marie, I Need Your Lovin'"],
          ["qRYnbd2tW78", "The Whispers, And the Beat Goes On"],
          ["YqGZqHoVKXA", "CHIC, Dance, Dance, Dance (Yowsah, Yowsah, Yowsah)"],
          ["cQEmpk-aS-Q", "Shalamar, The Second Time Around"],
          ["Hcp5HtfT0eI", "The Isley Brothers, It's a Disco Night (Rock Don't Stop)"],
          ["PVRQMlbkt74", "Johnnie Taylor, Disco Lady"],
          ["36RAB8sKeY4", "Eddie Kendricks, Girl You Need A Change Of Mind"],
          ["DVSH2FQcqPc", "Ashford & Simpson, Found a Cure"],
          ["5i4Q1fkg9no", "The Supremes, I'm Gonna Let My Heart Do The Walking"],
          ["ibLiesZP8PA", "Disco Tex & The Sex-O-Lettes, Get Dancin'"]] },
      { "id": "eighties", "text": "Хиты 80-х", "years": "",
        "songs": [
          ["6Cs3Pvmmv0E", "George Michael, Faith"],
          ["79fzeNUqQbQ", "Madonna, Like a Prayer"],
          ["j2F4INQFjEI", "Belinda Carlisle, Heaven Is A Place On Earth"],
          ["m3-hY-hlhBg", "Whitney Houston, How Will I Know"],
          ["djV11Xbc914", "a-ha, Take on Me"],
          ["lDK9QqIzhwk", "Bon Jovi, Livin' On A Prayer"],
          ["FTQbiNvZqaY", "TOTO, Africa"],
          ["oRdxUFDoQe0", "Michael Jackson, Beat It"],
          ["3eT464L1YRA", "Bryan Adams, Heaven"],
          ["pAgnJDJN4VA", "AC/DC, Back In Black"],
          ["6p-lDYPR2P8", "Madonna, Material Girl"],
          ["92cwKCU8Z5c", "ABBA, The Winner Takes It All"],
          ["bWcASV2sey0", "Bonnie Tyler, Holding Out for a Hero"],
          ["Qt2mbGP6vFI", "Phil Collins, Another Day in Paradise"],
          ["6dOwHzCHfgA", "Cutting Crew, (I Just) Died In Your Arms"],
          ["yRYFKcMa_Ek", "Daryl Hall & John Oates, Maneater"],
          ["ElN_4vUvTPs", "Michael Jackson, Human Nature"],
          ["lcOxhH8N3Bo", "Bonnie Tyler, Total Eclipse of the Heart"],
          ["eH3giaIzONA", "Whitney Houston, I Wanna Dance with Somebody (Who Loves Me)"],
          ["8PGppDW8kD0", "Bronski Beat, Smalltown Boy"],
          ["r3Pr1_v7hsw", "Foreigner, I Want to Know What Love Is"],
          ["aGCdLKXNF3w", "Tears For Fears, Everybody Wants To Rule The World"],
          ["4TYv2PhG89A", "Sade, Smooth Operator"],
          ["YkADj0TPrJA", "Phil Collins, In the Air Tonight"],
          ["9f06QZCVUHg", "Bryan Adams, Summer Of '69"],
          ["1ti2YCFgCoI", "Bob Marley & The Wailers, Could You Be Loved"],
          ["AIOAlaACuv4", "Tracy Chapman, Fast Car"],
          ["129kuDCQtHs", "Bruce Springsteen, Dancing In the Dark"],
          ["qeMFqkcPYcg", "Eurythmics, Sweet Dreams (Are Made of This)"],
          ["YHRvDo8rUoQ", "Alphaville, Forever Young"],
          ["sO4vI8P88NM", "Michael Jackson, Thriller"],
          ["siO6dkqidc4", "The Smiths, There Is a Light That Never Goes Out"],
          ["lrpXArn3hII", "Bruce Springsteen, I'm On Fire"],
          ["BN1WwnEDWAM", "The Clash, Should I Stay or Should I Go"],
          ["hCuMWrfXG4E", "Billy Joel, Uptown Girl"],
          ["XfR9iY5y94s", "Men At Work, Down Under"],
          ["eNvUS-6PTbs", "Modern Talking, Cheri Cheri Lady"],
          ["8D4hcrkI2xU", "Earth, Wind & Fire, Let's Groove"],
          ["EErSKhC0CZs", "Daryl Hall & John Oates, You Make My Dreams (Come True)"],
          ["gm5F1-kfaJ8", "Laura Branigan, Self Control"],
          ["wuvtoyVi7vY", "Phil Collins, Against All Odds (Take a Look at Me Now)"],
          ["2f1Ny74_ou0", "Metallica, Master Of Puppets"],
          ["EPOIS5taqA8", "Kim Carnes, Bette Davis Eyes"],
          ["UbxUSsFXYo4", "Dolly Parton, 9 to 5"],
          ["S_E2EHVxNAE", "Richard Marx, Right Here Waiting"],
          ["1ZZQuj6htF4", "Michael Jackson, P.Y.T. (Pretty Young Thing)"],
          ["uCGD9dT12C0", "Fleetwood Mac, Little Lies"],
          ["9jK-NcRmVcw", "Europe, The Final Countdown"],
          ["1Cw1ng75KP0", "Heart, Alone"],
          ["VtPLdL5GWDg", "Stevie Wonder, I Just Called To Say I Love You"],
          ["GC5E8ie2pdM", "Tina Turner, The Best"],
          ["mwgg1Pu6cNg", "Fleetwood Mac, Gypsy"],
          ["Zi_XLOBDo_Y", "Michael Jackson, Billie Jean"],
          ["bJ9r8LMU9bQ", "The Clash, Rock the Casbah"],
          ["SwYN7mTi6HM", "Van Halen, Jump"],
          ["iPUmE-tne5U", "Katrina & The Waves, Walking On Sunshine"],
          ["aGSKrC7dGcY", "Depeche Mode, Enjoy the Silence"],
          ["nCBASt507WA", "Bryan Adams, Run To You"],
          ["uxX2gA18grk", "Billy Ocean, Caribbean Queen (No More Love On the Run)"],
          ["eFTLKWw542g", "Billy Joel, We Didn't Start the Fire"],
          ["SGyOaCXr8Lw", "The Rolling Stones, Start Me Up"],
          ["_6FBfAQ-NDE", "Depeche Mode, Just Can't Get Enough"],
          ["OCAdHBrVD2E", "The Smiths, How Soon Is Now?"],
          ["DqoLMGSBGYc", "Tracy Chapman, Baby Can I Hold You"],
          ["BshxCIjNEjY", "ABBA, Super Trouper"],
          ["1k8craCGpgs", "Journey, Don't Stop Believin'"],
          ["s86K-p089R8", "Bon Jovi, Runaway"],
          ["btPJPFnesV4", "Survivor, Eye of the Tiger"],
          ["jaiaaar88EM", "Def Leppard, Hysteria"],
          ["oJL-lCzEXgI", "Duran Duran, Hungry Like the Wolf"],
          ["uq-gYOrU8bA", "Paul Simon, You Can Call Me Al"],
          ["KrZHPOeOxQQ", "Bon Jovi, You Give Love A Bad Name"],
          ["VsNtkuJEgRQ", "Stevie Nicks, Edge of Seventeen"],
          ["ujNeHIo7oTE", "U2, With Or Without You"],
          ["4N1iwQxiHrs", "The Outfield, Your Love"],
          ["zpzdgmqIHOQ", "Madonna, La Isla Bonita"],
          ["NrLkTZrPZA4", "Elton John, Sacrifice"],
          ["Lp2qcCrdBLA", "Modern Talking, Brother Louie"],
          ["d27gTrPPAyk", "Sting, Englishman In New York"],
          ["cAxA-okbK_Q", "The Cars, Drive"],
          ["ILWSp0m9G2U", "Irene Cara, Flashdance...What a Feeling"],
          ["aENX1Sf3fgQ", "The Police, Every Little Thing She Does Is Magic"],
          ["yQHhqDRn4_c", "Peter Cetera, Glory of Love"],
          ["74mL5f7tr5w", "Stevie Wonder, Part-Time Lover"],
          ["6Uxc9eFcZyM", "Duran Duran, Save a Prayer"],
          ["EPhWR4d3FJQ", "Bruce Springsteen, Born in the U.S.A."],
          ["J9gKyRmic20", "Crowded House, Don't Dream It's Over"],
          ["qmOLtTGvsbM", "TOTO, Rosanna"],
          ["CRfy1yorkec", "Chicago, You're the Inspiration"],
          ["H9tEvfIsDyo", "Prince, Kiss"],
          ["Qq4j1LtCdww", "Alice Cooper, Poison"],
          ["wJ6zs2WSCjk", "Christopher Cross, Arthur's Theme (Best That You Can Do)"],
          ["WtdRv6GT9Zg", "Frankie Goes To Hollywood, The Power Of Love"],
          ["tT4d1LQy4es", "Alannah Myles, Black Velvet"],
          ["yG07WSu7Q9w", "Simply Red, Holding Back the Years"],
          ["SVOuYquXuuc", "Yes, Owner of a Lonely Heart"],
          ["Bx51eegLTY8", "Berlin, Take My Breath Away"],
          ["nvlTJrNJ5lA", "Tom Petty, I Won't Back Down"],
          ["zpOULjyy-n8", "REO Speedwagon, Can't Fight This Feeling"],
          ["cFH5JgyZK1I", "Talk Talk, It's My Life"]] },
      { "id": "eurodance", "text": "Eurodance", "years": "90-е",
        "songs": [
          ["ZMtf_ouMTHw", "Culture Beat, Mr. Vain"],
          ["ViP87WipSm0", "La Bouche, Be My Lover"],
          ["rFmGxGUaqZc", "Haddaway, What Is Love"],
          ["NzZIbrKbSCE", "Ice Mc, It's a Rainy Day"],
          ["Pav2f4b-1ZE", "Real McCoy, Another Night"],
          ["JYIaWeVL1JM", "SNAP!, Rhythm Is A Dancer"],
          ["oW0VovnyjPY", "Dr. Alban, It's My Life"],
          ["r6FVk2k4qsM", "2 Unlimited, No Limit"],
          ["0Bb_w7nOBwg", "Captain Jack, Captain Jack"],
          ["S4JQ917l4xM", "7dance, Come with us"],
          ["wgAKnsO6N-s", "Magic Affair, Omen III"],
          ["AvwX81COn6Y", "Corona, The Rhythm of the Night"],
          ["zA52uNzx7Y4", "Eiffel 65, Blue (Da Ba Dee)"],
          ["4SBkMIX1aDE", "Fun Factory, Close to You"],
          ["IBnshjEceKA", "Masterboy, Feel The Heat Of The Night"],
          ["uKXxDHKPQgI", "7dance, Up and Away"],
          ["V-rS174AUT0", "Captain Hollywood Project, More And More"],
          ["ZyhrYis509A", "Aqua, Barbie Girl"],
          ["AA-y4oqjOUs", "Prince Ital Joe, United"],
          ["qZYGKFLTIzM", "Mr. President, Up'n Away"],
          ["U955SJLMqCg", "Pharao, There Is a Star"],
          ["xeJ3LDWfRuE", "Mo-Do, Eins Zwei Polizei"],
          ["Se237UXFKlQ", "A Touch Of Class, Around the World (La La La La La)"],
          ["y3KihWJRh6U", "Cappella, U Got 2 Let The Music"],
          ["7uhWJATdXMA", "Maxx, Get A Way"],
          ["rqs6pverp5U", "Ice Mc, Think About the Way"],
          ["WDkIEzAiEfg", "Daze, Toy Boy"],
          ["Du5IKruLDZs", "DJ BoBo, Somebody Dance with Me"],
          ["vuo8kD5zF5I", "Reel 2 Real, I Like To Move It"],
          ["Hy8kmNEo1i8", "Scatman John, Scatman (ski-ba-bop-ba-dop-bop)"],
          ["_dx0qWHL7dc", "Real McCoy, Run Away"],
          ["mOYZaiDZ7BM", "Rednex, Cotton Eye Joe"],
          ["wh-07BzfgYY", "Ace of Base, Beautiful Life"],
          ["lHjNmyzrVvM", "Alice Deejay, Better Off Alone"],
          ["6Zbi0XmGtMw", "Vengaboys, We like to Party! (The Vengabus)"],
          ["w15oWDh02K4", "Gigi D'Agostino, L'amour Toujours"],
          ["pKxJca7LLNM", "Dr. Alban, Sing Hallelujah!"],
          ["tiKcjawMVgI", "Daddy DJ, Daddy DJ"],
          ["NzQukhhp734", "HERBIE, Right Type of Mood"],
          ["zq6RCqg2H04", "2 Brothers On The 4th Floor, Dreams (Will Come Alive)"],
          ["LM9kN4v065Y", "Rozalla, Everybody's Free (To Feel Good)"],
          ["stPmAjQFhpA", "Solid Base, This Is How We Do It"],
          ["pQkdvn0SoIY", "DJ BoBo, Love Is All Around"],
          ["2wUvlTUi8kQ", "French Affair, Sexy"],
          ["6M3Kg1_5xFw", "Twenty 4 Seven, Slave To The Music"],
          ["AjV2efqAQIE", "U96, Love Sees No Colour"],
          ["i3pf39fsqxA", "B.G. The Prince Of Rap, The Colour of My Dreams"],
          ["K9Tw8baMPpM", "E-Type, Set The World On Fire"],
          ["FWcZzwphG40", "Basic Element, This Must Be a Dream"],
          ["-Tghu0N7LZs", "Centory, Take It to the Limit"],
          ["yJZZSOvyd3M", "Double You, Run to Me"],
          ["9EcjWd-O4jI", "Technotronic, Pump Up The Jam"],
          ["8DNQRtmIMxk", "Whigfield, Saturday Night"],
          ["_WWy0c9fyLs", "Le Click, Tonight Is The Night"],
          ["RxGhIY35nFM", "Corona, Baby Baby"],
          ["_iyuiYB2N3k", "Mr. President, I Give You My Heart"],
          ["9cQlVww0zKo", "Sash!, Ecuador"],
          ["6KpCMsixGF0", "Basic Element, The Promise Man"],
          ["Ai6G6eqjvjA", "Daze, Superhero"],
          ["5RQxHyCTi18", "Captain Jack, Drill Instructor"],
          ["eUSLy1NTSJk", "Lady Violet, Inside to Outside"]] },
      { "id": "party", "text": "Party Hits", "years": "2000-е",
        "songs": [
          ["2Abk1jAONjw", "Lady Gaga, Just Dance"],
          ["oEauWw9ZGrA", "Rihanna, Pon de Replay"],
          ["oPQ3o14ksaM", "Sean Paul, Get Busy"],
          ["zudbz4hOcbc", "David Guetta, When Love Takes Over"],
          ["DUT5rEU6pqM", "Shakira, Hips Don't Lie"],
          ["GxBSyx85Kp8", "USHER, Yeah!"],
          ["U5rLz5AZBIA", "Timbaland, The Way I Are"],
          ["kTHNpusq654", "Katy Perry, Hot N Cold"],
          ["LOZuxwVk7TU", "Britney Spears, Toxic"],
          ["AV4smtJrIOM", "Cascada, Everytime We Touch"],
          ["E1mU6h4Xdxc", "Rihanna, Disturbia"],
          ["iP6XpLQM2Cs", "Kesha, TiK ToK"],
          ["CcCw1ggftuQ", "Flo Rida, Right Round"],
          ["C7H5WSe0Gyw", "David Guetta, Sexy Bitch"],
          ["ViwtNLUqkMY", "Beyoncé, Crazy In Love"],
          ["weRHyjj34ZE", "Shakira, Whenever, Wherever"],
          ["kE0unyetlBw", "Alex Gaudino, Destination Calabria"],
          ["2CiHQpN58Mo", "Daddy Yankee, Gasolina"],
          ["PWgvGjAhvIw", "Outkast, Hey Ya!"],
          ["RQa7SvVCdZk", "Christina Aguilera, Lady Marmalade"],
          ["dW2MmuA1nI4", "Sean Paul, Temperature"],
          ["GeZZr_p6vB8", "Nelly, Hot In Herre"],
          ["5qm8PH4xAss", "50 Cent, In Da Club"],
          ["vk6014HuxcE", "JAY-Z, Empire State Of Mind"],
          ["YVkUvmDQ3HY", "Eminem, Without Me"],
          ["CvBfHwUxHIk", "Rihanna, Umbrella"],
          ["3gOHvDP_vCs", "Justin Timberlake, SexyBack"],
          ["elueA2rofoo", "Britney Spears, Gimme More"],
          ["PLolag3YSYU", "Nelly Furtado, Maneater"],
          ["XPpTgCho5ZA", "Maroon 5, This Love"],
          ["uSD4vsh1zDA", "Black Eyed Peas, I Gotta Feeling"],
          ["bESGLojNYSo", "Lady Gaga, Poker Face"],
          ["eJO5HU_7_1w", "Eminem, The Real Slim Shady"],
          ["MYxAiK6VnXw", "Outkast, Ms. Jackson"],
          ["CduA0TULnow", "Britney Spears, Oops!...I Did It Again"],
          ["BuMBmK5uksg", "The Game, Hate It Or Love It"],
          ["ZaI2IlHwmgQ", "Black Eyed Peas, Pump It"],
          ["-nQFdzvm36s", "JAY-Z, 03' Bonnie & Clyde"],
          ["znlFu_lemsU", "Mary J. Blige, Family Affair"],
          ["TSVHoHyErBQ", "Justin Timberlake, Rock Your Body"],
          ["mMfxI3r_LyA", "Modjo, Lady (Hear Me Tonight)"],
          ["I7HahVwYpwo", "Black Eyed Peas, Meet Me Halfway"],
          ["FGBhQbmPwH8", "Daft Punk, One More Time"],
          ["GllEDACUbNo", "50 Cent, Just A Lil Bit"],
          ["EDwb9jOVRtU", "Madonna, Hung Up"],
          ["lVhJ_A8XUgc", "Britney Spears, Circus"],
          ["5sMKX22BHeE", "Chris Brown, Forever"],
          ["xFYQQPAOz7Y", "Eminem, Lose Yourself"],
          ["SRcnnId15BA", "50 Cent, Candy Shop"],
          ["c18441Eh_WE", "Kylie Minogue, Can't Get You out of My Head"],
          ["rMqayQ-U74s", "Britney Spears, Womanizer"],
          ["QZXc39hT8t4", "Dr. Dre, The Next Episode"],
          ["RtSDWq6HsJE", "Nelly, Ride Wit Me"],
          ["Ro7yHf_pU14", "Kardinal Offishall, Dangerous"],
          ["IXmF4GbA86E", "Rihanna, SOS"],
          ["N3xU63cBj0U", "50 Cent, P.I.M.P."],
          ["VpvyG2NrS1Y", "Fat Joe, What's Luv?"],
          ["6vwNcNOTVzY", "Kanye West, Gold Digger"],
          ["atz_aZA3rf0", "Ne-Yo, Because Of You"],
          ["zMaNfqfsMtE", "Justin Timberlake, Summer Love"],
          ["iEe_eraFWWs", "Black Eyed Peas, My Humps"],
          ["yeKpRl3-Uh0", "Guru Josh Project, Infinity 2008"],
          ["Se237UXFKlQ", "A Touch Of Class, Around the World (La La La La La)"],
          ["qetW6R9Jxs4", "Eric Prydz, Call on Me"],
          ["8UFIYGkROII", "Soulja Boy, Crank That (Soulja Boy)"],
          ["iBHNgV6_znU", "Ciara, 1, 2 Step"],
          ["tAp9BKosZXs", "Katy Perry, I Kissed A Girl"],
          ["z_aC5xPQ2f4", "Ne-Yo, Closer"],
          ["w6QGe-pXgdI", "Chris Brown, Run It!"],
          ["GNqYWkiBHHw", "50 Cent, Disco Inferno"],
          ["1mB0tP1I-14", "Lady Gaga, LoveGame"],
          ["Kk8eJh4i8Lo", "La Roux, Bulletproof"],
          ["kMIaYXxLnUA", "Juanes, A Dios Le Pido"],
          ["Oai1V7kaFBk", "Sisqo, Thong Song"],
          ["9osbpEHvQVE", "will.i.am, I Like To Move It"],
          ["Kgjkth6BRRY", "Gwen Stefani, Hollaback Girl"],
          ["gAjR4_CbPpQ", "Daft Punk, Harder, Better, Faster, Stronger"],
          ["wfTC2o05OEw", "Blu Cantrell, Breathe"],
          ["KDKva-s_khY", "Timbaland, If We Ever Meet Again"],
          ["GP3Exc5tCtc", "Kevin Lyttle, Turn Me On"],
          ["cjIvu7e6Wq8", "Missy Elliott, Work It"],
          ["uUGFhVWPOFs", "Sean Paul, We Be Burnin'"],
          ["LMOKlXfXn50", "Blu Cantrell, Hit 'Em Up Style (Oops!)"],
          ["u2_E62NY3hg", "Nina Sky, Move Ya Body"],
          ["4m48GqaOz90", "Black Eyed Peas, Boom Boom Pow"],
          ["RZuJ_OHBN78", "Beyoncé, Naughty Girl"],
          ["XNtTEibFvlQ", "LMFAO, Shots"],
          ["k85mRPqvMbE", "Crazy Frog, Axel F"],
          ["dly6p4Fu5TE", "Jennifer Lopez, Jenny from the Block"],
          ["umAL-6-j1Ew", "Yeah Yeah Yeahs, Heads Will Roll"],
          ["xI5NQ-0Ubfs", "Outkast, The Way You Move"],
          ["CtwJvgPJ9xw", "Chamillionaire, Ridin'"],
          ["YNSxNsr4wmA", "The Pussycat Dolls, Don't Cha"],
          ["C27NShgTQE4", "*NSYNC, Bye Bye Bye"],
          ["SPlQpGeTbIE", "Junior Senior, Move Your Feet"],
          ["FPoKiGQzbSQ", "Missy Elliott, Get Ur Freak On"],
          ["y6120QOlsfU", "Darude, Sandstorm"],
          ["Wmc8bQoL-J0", "Destiny's Child, Survivor"],
          ["BnO3nijfYmU", "Robbie Williams, Rock DJ"],
          ["g4tpuu-Up90", "Michael Jackson, You Rock My World"]] },
      { "id": "modern", "text": "Современная танцевальная музыка", "years": "",
        "songs": [["oygrmJFKYZY", "Dua Lipa, Don't Start Now"], ["4NRXx6U8ABQ", "The Weeknd, Blinding Lights"], ["ekr2nIex040", "ROSÉ и Bruno Mars, APT."]] },
      { "id": "soviet", "text": "Советские хиты", "years": "",
        "songs": [["BsmMIvsqEp8", "Кино, Группа крови"], ["AaAvxqfhdiI", "Альянс, На заре"], ["GjOvzWJbFdA", "Мираж, Музыка нас связала"], ["WuiCOPve18I", "Ласковый май, Белые розы"], ["C4Pajis7OOU", "Земляне, Трава у дома"]] },
      { "id": "russian", "text": "Русские хиты", "years": "",
        "songs": [["nj5nuYYrZvg", "Мумий Тролль, Владивосток 2000"], ["0bshk2Ithlk", "Технология, Нажми на кнопку"], ["xviBEvbxgZ0", "Дискотека Авария, Новогодняя"], ["Hxab_Sr132o", "Руки Вверх!, 18 мне уже"], ["X5Z9-4JV99c", "Иванушки International, Тучи"]] }
    ]
  },
  "agency": {
    "title": "Santa Agency",
    "intro": "Добро пожаловать на корпоратив компании, о существовании которой вы узнали пятнадцать минут назад. Ваша работа: вкусно поесть, отдохнуть и по возможности сделать кому-нибудь приятно. Смена одна, премия: хорошее настроение.",
    "xp": { "join": 5, "mission": 10, "code": 15, "bingo": 20, "quiz": 5, "guess": 5 },
    "bonus": [5, 10, 20, 50],
    "depts": [
      { "id": "citrus", "name": "Мандариновый отдел", "short": "Мандарины", "motto": "Поднимаем настроение без косточек" },
      { "id": "lights", "name": "Департамент гирлянд", "short": "Гирлянды", "motto": "Распутаем любое дело к утру" },
      { "id": "salad", "name": "Управление оливье", "short": "Оливье", "motto": "Запасов хватит до третьего января" },
      { "id": "deer", "name": "Олений спецтранспорт", "short": "Олени", "motto": "Доставим всё, кроме объяснений" }
    ],
    "ranks": [
      { "from": 0, "name": "Стажёр полярного круга" },
      { "from": 30, "name": "Младший агент" },
      { "from": 60, "name": "Агент с допуском к ёлке" },
      { "from": 100, "name": "Старший сотрудник" },
      { "from": 160, "name": "Правая варежка Санты" }
    ],
    // Все слова мужского рода: любая пара согласуется.
    "names": {
      "first": ["Сонный", "Секретный", "Полярный", "Бархатный", "Невозмутимый", "Ледяной", "Загадочный", "Северный", "Штатный", "Внезапный", "Блестящий", "Хрустящий", "Стремительный", "Пушистый", "Подозрительный", "Легендарный", "Вежливый", "Искристый", "Бесшумный", "Особый"],
      "second": ["Мандарин", "Пингвин", "Олень", "Сугроб", "Снеговик", "Бубенчик", "Глинтвейн", "Пряник", "Леденец", "Валенок", "Колокольчик", "Барсук", "Салют", "Филин", "Фонарь", "Ёж", "Холодец", "Конверт", "Чемодан", "Сервелат"]
    },
    "powers": [
      { "id": "teleport", "name": "Телепортация", "text": "Один раз за вечер подсядь за любой стол. Скажи, что тебя прислали из центра." },
      { "id": "xray", "name": "Рентген настроения", "text": "Угадай, о чём думает собеседник. Не угадал, с тебя комплимент." },
      { "id": "freeze", "name": "Остановка времени", "text": "Скажи «Стоп, снято!» и собери общее фото из тех, кто рядом и не против." },
      { "id": "hypno", "name": "Гипноз гирляндой", "text": "Пригласи кого угодно на танец. Отказ принимается с достоинством." },
      { "id": "immunity", "name": "Дипломатический иммунитет", "text": "Откажись от любого конкурса без объяснения причин. Санта прикроет." },
      { "id": "citrus", "name": "Новогодняя магия", "text": "Скажи незнакомцу добрый тост в одно предложение." }
    ],
    "badges": [
      { "id": "signed", "name": "Подписал не читая", "text": "Вступил в агентство" },
      { "id": "contact", "name": "Первый контакт", "text": "Выполнил миссию" },
      { "id": "talker", "name": "Серийный собеседник", "text": "Выполнил пять миссий" },
      { "id": "cipher", "name": "Криптограф", "text": "Нашёл шифр" },
      { "id": "hacker", "name": "Взломал Santa OS", "text": "Нашёл все шифры" },
      { "id": "line", "name": "Три в ряд", "text": "Собрал линию бинго" },
      { "id": "crowd", "name": "Голос народа", "text": "Трижды угадал большинство" },
      { "id": "brain", "name": "Ходячая энциклопедия", "text": "Трижды верно ответил в квизе" },
      { "id": "dj", "name": "Диджей под прикрытием", "text": "Заказал песню" },
      { "id": "kind", "name": "Сентиментальный агент", "text": "Написал пожелание незнакомцу" },
      { "id": "late", "name": "Опоздал, но элегантно", "text": "Устроился уже в новом году" },
      { "id": "overtime", "name": "Сверхурочные", "text": "Заработал 100 XP" }
    ],
    // Достаются только агентам, вместе с обычными миссиями.
    "missions": [
      { "id": "A01", "text": "Выясни, какой рецепт оливье собеседник считает единственно верным. Сведения совершенно секретны." },
      { "id": "A02", "text": "Сфотографируйся с агентом другого отдела. Повод придумайте на ходу." },
      { "id": "A03", "text": "Вставь в разговор слово «снегоуборщик» так, чтобы никто не удивился." },
      { "id": "A04", "text": "Придумай с кем-нибудь тайное рукопожатие, которого раньше не существовало." },
      { "id": "A05", "text": "Узнай у человека из другой компании, какая песня точно поднимет его на танцпол." },
      { "id": "A06", "text": "Найди агента своего отдела и договоритесь о секретном жесте отдела." },
      { "id": "A07", "text": "Узнай, за какой поступок этого года Санта обязан был подарить собеседнику подарок." },
      { "id": "A08", "text": "Скажи искреннее хорошее слово человеку, с которым ещё не разговаривал." },
      { "id": "A09", "text": "Найди сотрудника, который согласен с тобой, что 1 января следует официально высыпаться." },
      { "id": "A10", "text": "Предложи чокнуться за смешной и безобидный повод. Подойдёт любой напиток." },
      { "id": "A11", "text": "Узнай, какую песню собеседник поёт, когда никто не слышит." },
      { "id": "A12", "text": "Произнеси добрый тост ровно из трёх слов. Можно только соседу." },
      { "id": "A13", "text": "Передай привет другому филиалу, будто вы вместе работаете в Santa Agency уже полгода." },
      { "id": "A14", "text": "Выясни, кто за твоим столом дольше всех распутывал гирлянду." },
      { "id": "A15", "text": "Спроси у кого-нибудь, что бы он написал Санте в графе «Особые отметки»." },
      { "id": "A16", "text": "Спроси собеседника, какое блюдо у него ассоциируется с Новым годом." },
      { "id": "A17", "text": "Выясни, любит ли кто-нибудь зимнее море, как и ты. Или почему нет." },
      { "id": "A18", "text": "Попроси желающего показать его любимое танцевальное движение." },
      { "id": "A19", "text": "Узнай, какой подарок человеку был бы приятнее: путешествие, свободный день или сюрприз." },
      { "id": "A20", "text": "Если оба не против, познакомь двух людей, которые ещё не знакомы." },
      { "id": "A21", "text": "Спроси у человека, какой звук или запах напоминает ему о детстве." },
      { "id": "A22", "text": "Попроси совет, что приятного сделать в Батуми зимой." },
      { "id": "A23", "text": "Найди человека с таким же любимым временем дня, как у тебя." },
      { "id": "A24", "text": "Придумайте вдвоём смешное название нового года. Достаточно одного слова от каждого." },
      { "id": "A25", "text": "Если оба согласны, обменяйтесь маленькими пожеланиями." },
      { "id": "A26", "text": "Узнай у собеседника название его любимого новогоднего фильма." },
      { "id": "A27", "text": "Найди человека, который отдыхает так же, как ты: дома или в движении." }
    ],
    // Слова печатают и прячут в зале. place видят только ведущие.
    "codes": [
      { "id": "K1", "text": "САЛАЗКИ", "place": "на ёлке" },
      { "id": "K2", "text": "ВАРЕЖКА", "place": "в меню или под подставкой для стакана" },
      { "id": "K3", "text": "ЛЕДОКОЛ", "place": "у бара" },
      { "id": "K4", "text": "БУБЕНЧИК", "place": "знает шеф-повар, скажет, если вежливо спросить" },
      { "id": "K5", "text": "САМОВАР", "place": "у входа или на зеркале" },
      { "id": "K6", "text": "ПОЛНОЧЬ", "place": "ведущие назовут со сцены после боя часов" }
    ],
    // Комикс-пролог перед контрактом, по два кадра на странице. at: где на рисунке тот, кто говорит, в процентах ширины.
    "comic": [
      { "id": "C1", "scene": "childhood", "cap": "Одесса. Много лет назад.", "who": "Коля", "at": 72, "text": "Саша, только не расстраивайся. Санты нет." },
      { "id": "C2", "scene": "lost", "cap": "И чудо исчезло.", "who": "Саша", "at": 50, "text": "Как нет? А кому же я тогда писал письма?" },
      { "id": "C3", "scene": "meet", "cap": "Много лет спустя. Балкон Коли, ночь.", "who": "Коля", "at": 78, "text": "Так. Гирлянду я вешал. А вас… Борода настоящая?! Санта, это вы?" },
      { "id": "C4", "scene": "convince", "cap": "Коля сразу побежал к Саше.", "who": "Коля", "at": 74, "text": "Санта есть! И чудеса есть, я сам видел! Не веришь? Сейчас докажу." },
      { "id": "C5", "scene": "proof", "cap": "Доказательство: Santa OS из той самой гирлянды.", "who": "Санта", "at": 50, "text": "Саша, приём! Твои письма я храню до сих пор. Но взрослые пишут всё чаще, и одному мне не успеть." },
      { "id": "C6", "scene": "hired", "cap": "Так мы устроились к Санте на работу.", "who": "Саша", "at": 14, "text": "Ладно, верю. Но о форме с ушами можно было и предупредить!" },
      { "id": "C7", "scene": "crowd", "cap": "31 декабря. Батуми, кафе ARTUMI.", "who": "Саша", "at": 12, "text": "Санта, писем много, а нас двое. Зато тут полный зал, и все уже нарядные!" },
      { "id": "C8", "scene": "contract", "cap": "Теперь твой ход.", "who": "Санта", "at": 72, "text": "Стань моим эльфом на этот вечер! Поешь, отдохни и сделай кому-нибудь приятно. Берёшься?" }
    ],
    // cue: что ведущие делают в зале, гости этого не видят.
    "orders": [
      { "id": "O01", "scene": "signal", "name": "Связь установлена", "text": "Проверка связи. Это Санта. Да, тот самый. Santa OS собрали из гирлянды и честного слова, а она работает. Приветствую батумский филиал! Мне нужны эльфы на этот вечер: помогите понять, что делает взрослых счастливыми.", "cue": "Начало. Ведущие «ловят сигнал» с телефоном над головой и зовут гостей подписать контракт." },
      { "id": "O02", "scene": "strike", "name": "Олени ушли в отпуск", "text": "Отдел доставки в полном составе ушёл в отпуск. Имеют право. Хорошее настроение сегодня доставляете вы: возьмите по одной тайной миссии, если хочется.", "cue": "Дайте 10 минут на миссии. Потом спросите в зале, кто что узнал." },
      { "id": "O03", "scene": "auditor", "name": "К нам едет аудитор", "text": "В филиал направлен аудитор праздника. Когда он появится, аплодируйте так, будто всё идёт по плану.", "cue": "Второй ведущий входит с блокнотом, серьёзно осматривает зал, кивает и уходит." },
      { "id": "O06", "scene": "gym", "name": "Звонила миссис Санта", "text": "Звонила миссис Санта, спрашивала, где я. Вы меня не видели. Общая легенда: я в спортзале.", "cue": "Чуть позже ведущий отвечает на «звонок» по громкой связи, а зал хором говорит: «В спортзале!»" },
      { "id": "O08", "scene": "delivered", "name": "2027 год доставлен", "text": "2027 успешно доставлен. Спасибо всем сотрудникам батумского филиала. Пусть этот год будет добрее к нам. Полномочия делать маленькие чудеса остаются бессрочными. С Новым годом!", "cue": "Только после живых поздравлений. Назовите со сцены шифр ПОЛНОЧЬ." },
      { "id": "O11", "scene": "podium", "name": "Смена окончена", "text": "Операция «Вернуть сказку» завершена. Благодарим сотрудников батумского филиала. Сезонная смена окончена. Отпуск на 365 дней, а полномочия делать маленькие чудеса остаются бессрочными!", "cue": "Перед уходом гостей. Во вкладке «Итоги» готовые номинации." }
    ],
    // Общие миссии «Санта на связи». Гостям уходят только title, text, task и purpose; cue, criterion и other видят ведущие.
    // module: какую игру открыть (none и offline: всё происходит в зале). fragment: какое открытие даёт досье.
    "fragments": [{ "id": "contact", "name": "Контакт" }, { "id": "understanding", "name": "Понимание" }, { "id": "connection", "name": "Связь" }, { "id": "memory", "name": "Память" }, { "id": "care", "name": "Забота" }],
    "liveCases": [
      { "id": "L01", "scene": "contact", "title": "Открытие филиала", "module": "bingo", "fragment": "contact", "text": "В Батуми зарегистрирован новый филиал. Сотрудники пока знают друг друга не полностью. Отдел кадров просит исправить это без анкет на сорок страниц.", "task": "Познакомьтесь с одним новым человеком или найдите общую примету в бинго. Уже знакомы? Узнайте друг о друге что-то новое.", "purpose": "Почувствовать себя частью компании.", "success": "В филиале появились новые знакомства. Отдел кадров наконец-то доволен.", "alternative": "Контакты нашли в обход анкеты. И это работает.", "duration": "1–3 минуты", "cue": "Дайте людям познакомиться там, где сидят. Бинго идёт фоном, линию от всех не ждём.", "criterion": "Состоялось хотя бы одно живое знакомство.", "other": "Познакомьте одного гостя с другим или спросите: «Кто тоже любит море зимой?»" },
      { "id": "L02", "scene": "neuro", "title": "Нейросеть не понимает людей", "module": "majority", "fragment": "understanding", "text": "Santa OS никак не может понять, чего люди хотят первого января. Научите её на небольшой группе настоящих взрослых.", "task": "Сначала ответьте за себя, потом угадайте самый популярный ответ сегодняшней компании.", "purpose": "Лучше понять друг друга.", "success": "Теперь система знает немного больше о людях в ARTUMI. Отчёт принят.", "alternative": "Ручной анализ сработал лучше искусственного интеллекта.", "duration": "6–8 минут", "cue": "Откройте вкладку «Большинство» и сыграйте 2–3 вопроса. Саша ведёт раунд, Коля комментирует.", "criterion": "Закрыт хотя бы один раунд с результатом.", "other": "Один вопрос вслух, прогноз про себя и голосование на пальцах от 1 до 4. Сложите ответы двух залов." },
      { "id": "L03", "scene": "corner", "title": "Курьерская связь", "module": "offline", "fragment": "connection", "text": "В новом филиале есть прекрасный архитектурный угол. К сожалению, Santa OS пока не умеет поворачивать за угол. Передайте один пакет данных вручную.", "task": "Передайте сообщение шёпотом от одного человека к другому через два филиала. В конце сравним, что отправляли и что пришло.", "purpose": "Соединить два филиала.", "success": "Канал работает! Некоторые буквы решили встретить Новый год отдельно.", "alternative": "Резервная связь восстановлена.", "duration": "5 минут", "cue": "Фраза только для вас: «Дед Мороз приехал в Батуми на самокате и заказал пять хачапури». Другие на выбор: «Пингвины собираются открыть в Батуми танцевальную студию», «Северный полюс перепутал контейнеры с подарками и пиццей». Коля шепчет её первому гостю, Саша встречает в другом зале. Последний говорит вслух, что пришло. Если фраза дошла без изменений, впишите свой итог: «Канал неожиданно точен. Инженеры Санты в восторге».", "criterion": "Сообщение дошло до другого зала, даже если исказилось.", "other": "Каждый зал отправляет другому свой привет, ведущие зачитывают." },
      { "id": "L04", "scene": "auditor", "title": "Полярная аттестация", "module": "quiz", "fragment": "understanding", "text": "Отдел обучения попросил проверить, что новый филиал знает о новогодних традициях. Никаких экзаменов, обещаю.", "task": "Ответьте на один, два или три вопроса квиза.", "purpose": "Узнать о празднике что-то новое.", "success": "Аттестация пройдена. Северный полюс тоже узнал кое-что новое.", "alternative": "У нас тут образование в свободном формате. Отлично.", "duration": "3–5 минут", "cue": "По желанию. Откройте вкладку «Квиз» и задайте 1–3 вопроса.", "criterion": "Гости попробовали ответить хотя бы на один вопрос.", "other": "Прочитайте вопрос вслух, голосуйте на пальцах, расскажите ответ." },
      { "id": "L05", "scene": "archive", "title": "Архив 2026", "module": "compass", "fragment": "memory", "text": "До доставки нового года осталось совсем немного. Прежде чем мы закроем архив, вспомните одну хорошую вещь, которую хотите забрать с собой в 2027-й. Человека, событие, маленький момент.", "task": "Можно сказать соседу, можно оставить при себе. Записывать ничего не нужно.", "purpose": "Сохранить то, что действительно важно.", "success": "Архив оставляет место для тех вещей, которые не измеряются баллами.", "alternative": "В архиве всегда есть место для хорошего.", "duration": "20–60 секунд", "cue": "23:48–23:53. Дайте тишину подумать. Не собирайте ответы и не просите говорить вслух.", "criterion": "У людей была спокойная минута вспомнить хорошее.", "other": "Задайте тот же вопрос внутри речи." },
      { "id": "L06", "scene": "midnight", "title": "Последняя связь перед полуночью", "module": "none", "fragment": null, "text": "Дорогие агенты, дальше Santa OS вам не понадобится. Отложите телефоны. Самое важное происходит прямо сейчас рядом с вами. Увидимся в 2027-м!", "task": "Налейте то, что любите, и встретьте Новый год вместе.", "purpose": "Быть рядом.", "success": "2027 доставлен. Спасибо, что были рядом.", "alternative": "2027 доставлен. Спасибо, что были рядом.", "duration": "До полуночи", "cue": "23:50 или прямо перед речью. Во время тоста ничего не отправляйте. Закройте досье уже после полуночи и поздравлений.", "criterion": "Наступила настоящая полночь, все вместе.", "other": "То же самое словами, без телефона." },
      { "id": "L07", "scene": "mail", "title": "Почта Северного полюса", "module": "offline", "fragment": "care", "text": "Обычно письма отправляют мне. Но сегодня я передаю право быть отправителем чуда вам. Напишите пару хороших слов кому-нибудь из этой компании.", "task": "Напишите пожелание на карточке: конкретному человеку или случайному. Можно с именем, можно анонимно, можно просто сказать.", "purpose": "Сделать кому-нибудь приятно.", "success": "Почта работает. Некоторым чудесам вообще не нужен Wi-Fi.", "alternative": "Доставлено лично. Самый надёжный способ.", "duration": "По настроению", "cue": "После поздравлений. Нужны карточки, фломастеры и коробка. Перемешайте письма, следите, чтобы никто не получил своё. Танцы ради этого не останавливаем.", "criterion": "Передано хотя бы одно пожелание.", "other": "Тёплые слова соседу или готовая карточка от ведущих." },
      { "id": "L08", "scene": "update", "title": "Обновление Santa OS", "module": "music", "fragment": null, "text": "Обновление снова зависло на 3%. По данным музыкального отдела, поможет только хорошая музыка.", "task": "Закажите любимый трек. И танцуйте, если хочется.", "purpose": "Просто порадоваться.", "success": "Музыкальный отдел снимает все ограничения. Филиал переходит в праздничный режим.", "alternative": "Установлен режим комфортного отдыха.", "duration": "Сколько хочется", "cue": "Сразу включайте заранее выбранный трек. Проценты объявляйте вслух: 14, 99, 98, готово.", "criterion": "Играет музыка, гости отдыхают как хотят.", "other": "Если люди сидят и общаются, включите музыку фоном и не мешайте." },
      { "id": "R01", "scene": "neuro", "title": "Калибровка реакции", "module": "offline", "fragment": null, "text": "Santa OS проверяет скорость человеческого интерфейса.", "task": "Ведущий показывает камень, ножницы или бумагу. Покажите жест, который проигрывает.", "purpose": "Немного посмеяться.", "success": "Система убедилась, что люди умеют ошибаться с удовольствием.", "alternative": "Система убедилась, что люди отлично понимают друг друга без слов.", "duration": "90 секунд", "cue": "Запас. Четыре раза покажите жест. Пример: на камень отвечаем ножницами.", "criterion": "Зал попробовал хотя бы раз.", "other": "Покажите любой жест, остальные повторяют." },
      { "id": "R02", "scene": "sea", "title": "Визуальный сбой", "module": "offline", "fragment": "connection", "text": "Санта прислал изображение, но оно не загрузилось. Нужны люди, которые покажут его сами.", "task": "Один показывает без слов, остальные угадывают.", "purpose": "Понять друг друга без слов.", "success": "Распознавание изображений восстановлено человеческим способом.", "alternative": "Изображение описали словами. Тоже сработало.", "duration": "3 минуты", "cue": "Запас. Крокодил: «снеговик впервые увидел море», «Дед Мороз застрял в лифте», «олень пытается оплатить парковку». Ведущий показывает первым.", "criterion": "Была хотя бы одна попытка угадать.", "other": "Опишите картинку словами, не называя её." },
      { "id": "R03", "scene": "neuro", "title": "Бюро потерянного слова", "module": "offline", "fragment": null, "text": "Из словарной базы Santa OS пропало одно важное зимнее слово. Помогите его вернуть.", "task": "Добровольцы дают по одной подсказке, остальные угадывают слово.", "purpose": "Поработать одной командой.", "success": "Словарная база Santa OS обновлена.", "alternative": "Слово нашли сообща. Так даже надёжнее.", "duration": "3 минуты", "cue": "Запас. Покажите 2–3 добровольцам слово: «каникулы», «пижама» или «гирлянда».", "criterion": "Слово пытались угадать.", "other": "Дайте вторую готовую подсказку сами." },
      { "id": "R04", "scene": "contact", "title": "Исследование вкусов", "module": "offline", "fragment": "contact", "text": "У системы сбой в распознавании соседей. Проверьте вручную, что они любят.", "task": "Про себя угадайте выбор соседа. На счёт три покажите один или два пальца: море или горы, чай или кофе, рассвет или закат, вечер дома или танцы.", "purpose": "Узнать соседа чуть лучше.", "success": "Профиль предпочтений уточнён.", "alternative": "Весь столик проголосовал сразу. Данные приняты.", "duration": "3 минуты", "cue": "Запас. Лучше в парах с малознакомыми людьми, никого не пересаживайте. Говорите варианты по очереди.", "criterion": "Хотя бы одна пара попробовала.", "other": "Один вопрос на весь столик." },
      { "id": "R05", "scene": "crowd", "title": "Сканер агентов", "module": "offline", "fragment": null, "text": "Santa OS ищет сотрудников с одинаковыми настройками. Кто так же?", "task": "Ведущий называет примету. Подходит вам? Поднимите руку и посмотрите, кто ещё.", "purpose": "Найти своих.", "success": "Сканирование окончено. Совпадений больше, чем ожидала система.", "alternative": "Совпадения нашли в разговоре. Сканер может отдохнуть.", "duration": "1–2 минуты", "cue": "Хорошо для первых столиков. Приметы: любит зимнее море, любит танцевать, смотрит новогоднее кино, попробовал новое в 2026-м.", "criterion": "Кто-то увидел, с кем совпал.", "other": "Спросите один столик, что у них общего." },
      { "id": "R06", "scene": "signal", "title": "Сбой аудиоканала", "module": "offline", "fragment": null, "text": "Северный полюс слышит вас, но не понимает звуки. Помогите их распознать.", "task": "Ведущий изображает звук, остальные угадывают, что это.", "purpose": "Посмеяться вместе.", "success": "Аудиоканал восстановлен. Чайник опознан.", "alternative": "Звуки описали словами. Система всё записала.", "duration": "2–3 минуты", "cue": "Для бодрых гостей. Звуковой крокодил: чайник, кофемашина, машина не заводится, вибрация телефона. Показываете вы, гости по желанию.", "criterion": "Угадали хотя бы один звук.", "other": "Опишите звук словами, не называя предмет." },
      { "id": "R07", "scene": "strike", "title": "Бюро объяснительных", "module": "offline", "fragment": null, "text": "Один подарок опоздал. Бухгалтерии нужна объяснительная, и желательно смешная.", "task": "Выберите причину: олени ушли в отпуск, навигатор привёл к хачапури или бухгалтерия ждёт подпись кота. Можно придумать свою.", "purpose": "Посмеяться над опозданиями.", "success": "Объяснительная принята. Кот поставил подпись.", "alternative": "Причину утвердили аплодисментами. Дело закрыто.", "duration": "2 минуты", "cue": "Начните фразу «Подарок опоздал, потому что…», прочитайте три варианта, гости голосуют рукой. Свой вариант только по желанию.", "criterion": "Зал выбрал причину.", "other": "Выберите причину сами и попросите зал поаплодировать." },
      { "id": "R08", "scene": "archive", "title": "Тёплое досье", "module": "offline", "fragment": null, "text": "В личных делах сотрудников слишком много цифр. Добавим немного тепла.", "task": "Выберите один вопрос и обсудите с соседом: любимый запах дома, маленькая радость года или лучший новогодний момент.", "purpose": "Поговорить о хорошем.", "success": "Личные дела стали теплее. Цифр никто не хватился.", "alternative": "Каждый вспомнил своё. Этого достаточно.", "duration": "Сколько хочется", "cue": "Для спокойной беседы. Только по желанию, вслух на весь зал никого не спрашивайте.", "criterion": "Хотя бы одна пара поговорила.", "other": "Расскажите свой маленький момент первыми." },
      { "id": "R09", "scene": "delivered", "title": "Компас будущего", "module": "compass", "fragment": null, "text": "2027-й уже здесь. Santa OS предлагает настроить направление.", "task": "Закончите фразу про себя или вслух: «В 2027 году мне хочется чаще…» или «Через год хочу поблагодарить себя за…».", "purpose": "Выбрать, куда смотреть в новом году.", "success": "Направление настроено. Дальше дорогу выбираете вы.", "alternative": "Компас оставили в кармане. Он подождёт.", "duration": "2–3 минуты", "cue": "После полуночи, в спокойную минуту, танцы не прерывайте. Ответ можно оставить при себе или записать на бумаге. Кнопка в досье открывает «Компас», он по желанию.", "criterion": "Была пауза, чтобы подумать.", "other": "Закончите фразу сами и пожелайте гостям того же." },
      { "id": "D01", "scene": "dance", "title": "Танцевальный испорченный телефон", "module": "offline", "fragment": null, "text": "Северный полюс прислал инструкцию по танцам, но часть её потерялась при передаче.", "task": "Первый показывает одно или два простых движения следующему, тот передаёт дальше. Последний показывает, что получилось.", "purpose": "Потанцевать без правил.", "success": "Инструкция доставлена. Хореографический отдел явно импровизировал.", "alternative": "Инструкцию прочитали по-своему. Получилось даже лучше.", "duration": "3–5 минут", "cue": "Если люди уже танцуют, не прерывайте. Нужны 4–6 желающих. Движения простые, без касаний и акробатики. Между залами движение переносите вы.", "criterion": "Последний показал хоть какое-то движение.", "other": "Покажите движение сами, зал повторяет с места." },
      { "id": "D02", "scene": "vinyl", "title": "Битва десятилетий", "module": "offline", "fragment": null, "text": "Музыкальный отдел не может решить, в каком десятилетии лучше танцевали. Нужна консультация.", "task": "Танцуйте под то, что нравится, или выберите музыку аплодисментами.", "purpose": "Найти музыку этого вечера.", "success": "Музыкальные предпочтения отделов уточнены.", "alternative": "Отдел выбрал один трек и не хочет его менять. Имеет право.", "duration": "4–5 минут", "cue": "Если люди уже танцуют, не прерывайте. Коля готовит четыре узнаваемых трека: диско 70–80-х, евродэнс 90-х, хиты 2000-х, современный. По 20–40 секунд каждый, потом оставьте то, под что ожили. Возраст не обсуждаем, точных процентов по аплодисментам не называем.", "criterion": "Зал выбрал, под что танцевать дальше.", "other": "Один трек всем понравился сразу? Не переключайте." },
      { "id": "D03", "scene": "dance", "title": "Повторяй за агентом", "module": "offline", "fragment": null, "text": "Нужна калибровка двигательного интерфейса. Это быстро и почти не больно.", "task": "Повторяйте движения за Колей и Сашей, стоя или сидя. Хотите показать своё? Покажите.", "purpose": "Немного размяться.", "success": "Двигательный интерфейс работает. Некоторые агенты превысили наши ожидания.", "alternative": "Калибровку прошли сидя. Система не возражает.", "duration": "2–3 минуты", "cue": "Если люди уже танцуют, не прерывайте. Покажите по одному простому смешному движению. Никто не выбывает.", "criterion": "Кто-то повторил движение.", "other": "Движения только руками, с места." },
      { "id": "D04", "scene": "battle", "title": "Батл братьев", "module": "offline", "fragment": null, "text": "Координаторы спорят, чей филиал лучше подготовлен к танцам.", "task": "Смотрите, смейтесь и поддерживайте аплодисментами. Хотите помочь своему филиалу? Выходите танцевать.", "purpose": "Открыть танцпол.", "success": "Профессиональная комиссия объявила ничью. Танцпол открыт всем.", "alternative": "Комиссия не смогла выбрать и пошла танцевать сама.", "duration": "3 минуты", "cue": "Если люди уже танцуют, не прерывайте. Дурачьтесь под музыку по очереди. Смешными выглядите вы, гостей в центр не вытаскивайте. Закончить лучше общим танцем, а не победителем.", "criterion": "Вы оба станцевали.", "other": "Станцуйте вместе один короткий припев." },
      { "id": "D05", "scene": "cassette", "title": "Угадай хит", "module": "offline", "fragment": null, "text": "В аудиоархиве Северного полюса исчезли названия треков.", "task": "Слушайте начало песни. Узнали? Назовите исполнителя или название.", "purpose": "Вспомнить любимые песни.", "success": "Аудиоархив восстановлен.", "alternative": "Название не вспомнили, зато подпевали. Засчитано.", "duration": "1–3 трека", "cue": "Если люди уже танцуют, не прерывайте. Музыку включает Коля со своего устройства, не из приложения. Угадали? Дайте песне доиграть, чтобы под неё танцевали. Больше трёх треков не нужно.", "criterion": "Узнали хотя бы одну песню.", "other": "Подскажите первую букву или напойте припев." }
    ]
  },
  "majority": {
    "recommended": ["majority_01", "majority_03", "majority_06", "majority_08", "majority_11", "majority_18"],
    "texts": {
      "title": "Угадай большинство",
      "intro": "Насколько хорошо ты чувствуешь сегодняшнюю компанию? Сначала выбери свой ответ, затем угадай самый популярный ответ гостей.",
      "wait": "Ведущие скоро зададут вопрос.",
      "step1": "Шаг 1 из 2. Выбери то, что нравится лично тебе.",
      "step2_title": "Угадай выбор большинства",
      "step2": "Шаг 2 из 2. А теперь угадай: какой вариант окажется самым популярным среди гостей ARTUMI?",
      "final": "После отправки изменить выбор нельзя.",
      "accepted": "Твой ответ и прогноз приняты! Ждём остальных участников.",
      "closed": "Голосование закрыто. Ведущие сейчас объявят результат.",
      "hit": "Ты угадал большинство! +1 балл.",
      "miss": "В этот раз большинство выбрало другой вариант.",
      "none": "Ты не отправил прогноз.",
      "cancelled": "Раунд отменён",
      "tie": "Ничья: верны все лидирующие варианты.",
      "ready": "Результат «Угадай большинство» готов.",
      "host_rules": "Сначала выбираем то, что нравится лично вам. Потом угадываем, что выберет наша компания. За каждый правильный прогноз балл. Здесь нет правильных вкусов, есть только интуиция!"
    },
    "questions": [
      { "id": "majority_01", "category": "Разогрев", "question": "Как выглядит идеальное утро 1 января?",
        "options": [{ "id": "a", "text": "Выспаться" }, { "id": "b", "text": "Прогуляться у моря" }, { "id": "c", "text": "Вкусно позавтракать" }, { "id": "d", "text": "Продолжить праздник" }] },
      { "id": "majority_02", "category": "Разогрев", "question": "Что сложнее всего сделать 1 января?",
        "options": [{ "id": "a", "text": "Встать с кровати" }, { "id": "b", "text": "Убрать праздничный стол" }, { "id": "c", "text": "Перестать есть салаты" }, { "id": "d", "text": "Выполнить новогодние обещания" }] },
      { "id": "majority_03", "category": "Разогрев", "question": "Без чего Новый год уже не Новый год?",
        "options": [{ "id": "a", "text": "Мандарины" }, { "id": "b", "text": "Ёлка и гирлянды" }, { "id": "c", "text": "Праздничный стол" }, { "id": "d", "text": "Любимые люди рядом" }] },
      { "id": "majority_04", "category": "Разогрев", "question": "Какой подарок приятнее получить?",
        "options": [{ "id": "a", "text": "Неожиданный сюрприз" }, { "id": "b", "text": "Деньги" }, { "id": "c", "text": "Впечатление или путешествие" }, { "id": "d", "text": "Что-то сделанное своими руками" }] },
      { "id": "majority_05", "category": "Разогрев", "question": "Что быстрее всего поднимает настроение?",
        "options": [{ "id": "a", "text": "Любимая музыка" }, { "id": "b", "text": "Вкусная еда" }, { "id": "c", "text": "Хорошая компания" }, { "id": "d", "text": "Прогулка на природе" }] },
      { "id": "majority_06", "category": "Разогрев", "question": "Какой суперспособностью хотелось бы обладать?",
        "options": [{ "id": "a", "text": "Телепортация" }, { "id": "b", "text": "Чтение мыслей" }, { "id": "c", "text": "Остановка времени" }, { "id": "d", "text": "Исцеление людей" }] },
      { "id": "majority_07", "category": "Юмор", "question": "Что ты сделаешь, если неожиданно получишь миллион долларов?",
        "options": [{ "id": "a", "text": "Куплю дом" }, { "id": "b", "text": "Отправлюсь путешествовать" }, { "id": "c", "text": "Вложу в своё дело" }, { "id": "d", "text": "Помогу близким" }] },
      { "id": "majority_08", "category": "Юмор", "question": "Какое новогоднее обещание сложнее всего выполнить?",
        "options": [{ "id": "a", "text": "Регулярно заниматься спортом" }, { "id": "b", "text": "Раньше ложиться спать" }, { "id": "c", "text": "Меньше сидеть в телефоне" }, { "id": "d", "text": "Перестать откладывать дела" }] },
      { "id": "majority_09", "category": "Юмор", "question": "Что ты возьмёшь на необитаемый остров?",
        "options": [{ "id": "a", "text": "Телефон" }, { "id": "b", "text": "Любимого человека" }, { "id": "c", "text": "Музыкальный инструмент" }, { "id": "d", "text": "Чемодан еды" }] },
      { "id": "majority_10", "category": "Юмор", "question": "Какой талант хотелось бы получить за одну ночь?",
        "options": [{ "id": "a", "text": "Красиво петь" }, { "id": "b", "text": "Свободно говорить на всех языках" }, { "id": "c", "text": "Великолепно танцевать" }, { "id": "d", "text": "Готовить как шеф-повар" }] },
      { "id": "majority_11", "category": "Ностальгия", "question": "Музыка какого десятилетия быстрее поднимет тебя на танцпол?",
        "options": [{ "id": "a", "text": "80-е" }, { "id": "b", "text": "90-е" }, { "id": "c", "text": "2000-е" }, { "id": "d", "text": "2010-е" }] },
      { "id": "majority_12", "category": "Ностальгия", "question": "Что сильнее всего возвращает тебя в детство?",
        "options": [{ "id": "a", "text": "Запахи" }, { "id": "b", "text": "Музыка" }, { "id": "c", "text": "Старые фотографии" }, { "id": "d", "text": "Любимые блюда" }] },
      { "id": "majority_13", "category": "Ностальгия", "question": "Какой новогодний фильм ты предпочёл бы посмотреть?",
        "options": [{ "id": "a", "text": "Один дома" }, { "id": "b", "text": "Ирония судьбы" }, { "id": "c", "text": "Гарри Поттер" }, { "id": "d", "text": "Карнавальная ночь" }] },
      { "id": "majority_14", "category": "Предпочтения", "question": "Где хотелось бы встретить следующий Новый год?",
        "options": [{ "id": "a", "text": "В горах среди снега" }, { "id": "b", "text": "На берегу океана" }, { "id": "c", "text": "В большом красивом городе" }, { "id": "d", "text": "Дома с близкими" }] },
      { "id": "majority_15", "category": "Предпочтения", "question": "Что самое важное в путешествии?",
        "options": [{ "id": "a", "text": "Природа" }, { "id": "b", "text": "Люди" }, { "id": "c", "text": "Еда" }, { "id": "d", "text": "Архитектура и культура" }] },
      { "id": "majority_16", "category": "Предпочтения", "question": "Как выглядит идеальный свободный день?",
        "options": [{ "id": "a", "text": "Ничего не делать" }, { "id": "b", "text": "Отправиться в приключение" }, { "id": "c", "text": "Заняться творчеством" }, { "id": "d", "text": "Провести время с близкими" }] },
      { "id": "majority_17", "category": "Предпочтения", "question": "Что делает место по-настоящему уютным?",
        "options": [{ "id": "a", "text": "Освещение и интерьер" }, { "id": "b", "text": "Музыка" }, { "id": "c", "text": "Запахи и еда" }, { "id": "d", "text": "Люди" }] },
      { "id": "majority_18", "category": "Новый год", "question": "Чего хочется больше в 2027 году?",
        "options": [{ "id": "a", "text": "Приключений" }, { "id": "b", "text": "Спокойствия" }, { "id": "c", "text": "Творчества" }, { "id": "d", "text": "Любви" }] },
      { "id": "majority_19", "category": "Новый год", "question": "Какой подарок хотелось бы сделать самому себе в новом году?",
        "options": [{ "id": "a", "text": "Больше свободного времени" }, { "id": "b", "text": "Новое путешествие" }, { "id": "c", "text": "Новый навык" }, { "id": "d", "text": "Заботу о здоровье" }] },
      { "id": "majority_20", "category": "Новый год", "question": "Какое слово хотелось бы сделать девизом 2027 года?",
        "options": [{ "id": "a", "text": "Свобода" }, { "id": "b", "text": "Гармония" }, { "id": "c", "text": "Смелость" }, { "id": "d", "text": "Радость" }] },
      { "id": "majority_21", "category": "Новый год", "question": "Что хотелось бы чаще делать в новом году?",
        "options": [{ "id": "a", "text": "Смеяться" }, { "id": "b", "text": "Путешествовать" }, { "id": "c", "text": "Создавать что-то новое" }, { "id": "d", "text": "Встречаться с близкими" }] },
      { "id": "majority_22", "category": "Новый год", "question": "Что больше всего хочется сохранить из сегодняшнего вечера?",
        "options": [{ "id": "a", "text": "Новые знакомства" }, { "id": "b", "text": "Тёплые разговоры" }, { "id": "c", "text": "Весёлые моменты" }, { "id": "d", "text": "Ощущение праздника" }] },
      { "id": "majority_23", "category": "Юмор", "question": "Что чаще всего обещают себе в новом году?",
        "options": [{ "id": "a", "text": "Заняться спортом" }, { "id": "b", "text": "Больше путешествовать" }, { "id": "c", "text": "Меньше работать" }, { "id": "d", "text": "Больше зарабатывать" }] },
      { "id": "majority_24", "category": "Предпочтения", "question": "Какой Новый год уютнее?",
        "options": [{ "id": "a", "text": "Дома" }, { "id": "b", "text": "В ресторане" }, { "id": "c", "text": "В путешествии" }, { "id": "d", "text": "На большой вечеринке" }] },
      { "id": "majority_25", "category": "Ностальгия", "question": "Какую музыку включаем после полуночи?",
        "options": [{ "id": "a", "text": "80-е" }, { "id": "b", "text": "90-е" }, { "id": "c", "text": "2000-е" }, { "id": "d", "text": "Современное диско" }] }
    ]
  }
};

/* ------------------------------------------------------------------ */
/* Правила игр. Чистая функция состояния, без сети и диска.            */
/* ------------------------------------------------------------------ */
function createEngine(base, saved, opts) {
  let content = base; // исходные тексты вместе с правками ведущих
  const now = (opts && opts.now) || Date.now;
  const random = (opts && opts.random) || Math.random;
  const LINES = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
  const FEATURES = ['bingo', 'missions', 'rounds', 'music', 'wishes', 'compass', 'majority', 'agency'];
  const T = base.texts;
  const TR = base.track;
  const AG = base.agency;

  const blank = () => ({
    status: 'draft', seq: 0,
    features: Object.fromEntries(FEATURES.map(f => [f, true])),
    players: {}, bingo: {}, missions: {}, rounds: [], winners: [],
    music: [], wishes: [], wishesOpen: false, draws: {}, decks: {},
    majority: { session: 1, finished: false, rounds: [] },
    champion: null, // объявленный победитель по тайным миссиям
    // agents: гость → { id, code, dept, ... }. id короткий: Telegram ID другим гостям не показываем.
    agency: { agents: {}, orders: [], bonuses: [], fav: { status: 'draft', nominees: [], votes: {} }, final: null, live: { active: null, log: [] } }
  });
  let S = saved || blank();
  // Состояние могли сохранить до появления этой игры.
  if (!S.majority) { S.majority = blank().majority; S.features.majority = true; }
  if (!S.agency) { S.agency = blank().agency; S.features.agency = true; }
  if (!S.agency.live) S.agency.live = blank().agency.live;
  if (!S.track) S.track = { status: 'draft', votes: {} }; // саундтрек собираем до праздника, независимо от S.status
  if (!S.track.likes) S.track.likes = {}; // гость → { name, songs: { ролик: название } }
  // Простое голосование убрано: его вопросы теперь в «Угадай большинство».
  S.rounds = S.rounds.filter(r => r.type === 'quiz');

  // Правки ведущих: S.edits[раздел][id][поле] = текст. Исходный CONTENT не меняется, к нему всегда можно вернуться.
  if (!S.edits) S.edits = {};
  // 31 декабря в плеер встали новые списки Алекса. Прежние правки этих жанров один раз снимаем, иначе они закрыли бы новые песни.
  if (S.edits.lists !== 2) { ['disco', 'eighties', 'eurodance', 'party'].forEach(id => { if (S.edits.songs) delete S.edits.songs[id]; }); S.edits.lists = 2; }
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const copy = x => JSON.parse(JSON.stringify(x));
  const sections = c => [
    ['majority', c.majority.texts.title, c.majority.questions], ['quiz', 'Квиз', c.quiz],
    ...Object.keys(c.host_decks).map(k => [k, c.host_decks[k].name, c.host_decks[k].cards]),
    ['bingo', 'Социальное бинго', c.bingo.cells.filter(x => c.bingo.recommended_bingo_ids.includes(x.id))],
    ['mission', 'Тайные миссии', c.missions], ['secret', 'Миссии агентов', c.agency.missions],
    ['comic', 'Комикс: пролог', c.agency.comic], ['order', 'Сообщения Санты', c.agency.orders], ['live', 'Общие миссии', c.agency.liveCases], ['code', 'Шифры', c.agency.codes], ['wish', 'Готовые пожелания', c.wishes.presets],
    ['compass', 'Новогодний компас', c.compass.before_midnight.concat(c.compass.after_midnight)]
  ];
  const LIMITS = { question: 140, option: 60, explanation: 250, text: 160, bingo: 50, order: 400, live: 400, task: 200, result: 250, code: 30, comic: 160 };
  // Поля карточки по порядку: [имя, текст, наибольшая длина].
  const fields = (kind, c) => ['text', 'question', 'task'].filter(k => k in c).map(k => [k, c[k], k === 'task' ? LIMITS.task : LIMITS[kind] || LIMITS[k]])
    .concat((c.options || []).map(o => ['option:' + o.id, o.text, LIMITS.option]), 'explanation' in c ? [['explanation', c.explanation, LIMITS.explanation]] : []);
  const baseCard = (kind, id) => { const f = sections(base).find(x => x[0] === kind); return f && f[2].find(x => x.id === id); };
  function applyEdits() {
    content = copy(base);
    sections(content).forEach(([kind, , cards]) => cards.forEach(c => {
      const e = S.edits[kind] && S.edits[kind][c.id];
      if (!e) return;
      ['text', 'question', 'task', 'explanation'].forEach(k => { if (own(e, k)) c[k] = e[k]; });
      (c.options || []).forEach(o => { if (own(e, 'option:' + o.id)) o.text = e['option:' + o.id]; });
    }));
  }
  applyEdits();

  const byId = (list, id) => list.find(x => x.id === id);
  const nextId = p => p + (++S.seq);
  const pick = list => list[Math.floor(random() * list.length)];
  const shuffle = list => {
    const a = list.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const fail = msg => { const e = new Error(msg); e.user = true; throw e; };
  const openRound = () => S.rounds.find(r => r.status === 'open') || null;
  // Раунд помнит вопрос таким, каким его задали: правка карточки не меняет уже собранные ответы.
  const question = r => r.asked || byId(content.quiz, r.content_id);
  // «Угадай большинство»: open → closed (видит только ведущий) → published либо cancelled.
  const guessRound = () => S.majority.rounds.find(r => r.status === 'open' || r.status === 'closed') || null;
  const guessQuestion = r => r.asked || byId(content.majority.questions, r.question_id);
  const guessShut = r => {
    if (r.status !== 'open') return;
    r.status = Object.keys(r.answers).length ? 'closed' : 'cancelled';
    r.closed_at = now();
  };
  const guessBusy = () => { if (guessRound()) fail('Идёт «Угадай большинство». Сначала покажите результат или отмените раунд.'); };
  const wins = marked => LINES.filter(l => l.every(i => marked[i]));
  const cleanText = (v, max) => {
    const t = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
    if (!t) fail('Напиши хотя бы пару слов.');
    if (t.length > max) fail('Слишком длинно. Максимум ' + max + ' символов.');
    return t;
  };

  const MISSION_MIN = 2 * 60000;
  // Ведущие в споре за награду не участвуют. При равном счёте выше тот, кто пришёл к нему раньше.
  const missionTable = () => Object.keys(S.missions).filter(uid => S.missions[uid].done && !S.missions[uid].host)
    .map(uid => ({ uid, done: S.missions[uid].done, at: S.missions[uid].at || 0 }))
    .sort((a, b) => b.done - a.done || a.at - b.at);
  const missionBank = uid => S.features.agency && S.agency.agents[uid] ? content.missions.concat(content.agency.missions) : content.missions;
  const missionOf = id => byId(content.missions, id) || byId(content.agency.missions, id);
  function newMission(uid) {
    const m = S.missions[uid] || (S.missions[uid] = { current: null, seen: [], done: 0 });
    const bank = missionBank(uid);
    let pool = bank.filter(x => !m.seen.includes(x.id));
    if (!pool.length) {
      const last = m.seen[m.seen.length - 1];
      m.seen = [];
      pool = bank.filter(x => x.id !== last);
    }
    const card = pick(pool);
    m.seen.push(card.id);
    m.current = { id: nextId('a'), mission_id: card.id, at: now() };
  }

  // Агентство. XP нигде не копится: каждый раз считается из того, что гость сделал, поэтому дважды начислить нельзя,
  // а сделанное до регистрации засчитывается само. Вручную начисляют только ведущие, это список S.agency.bonuses.
  const plain = t => String(t).toUpperCase().replace(/Ё/g, 'Е').replace(/[^A-ZА-Я0-9]/g, '');
  const agentOf = u => S.agency.agents[u.id] || fail('Сначала подпиши контракт с Santa Agency.');
  const uidOf = id => Object.keys(S.agency.agents).find(uid => S.agency.agents[uid].id === id);
  function freeCode(text, uid) {
    const code = cleanText(String(text == null ? '' : text).replace(/[\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, ' '), 30);
    const taken = Object.keys(S.agency.agents).filter(x => x !== uid).map(x => S.agency.agents[x].code.toLowerCase());
    for (let n = 1; ; n++) { const c = n > 1 ? code + ' ' + n : code; if (!taken.includes(c.toLowerCase())) return c; }
  }
  // Ведущие вне конкурса: в отделах, таблицах и номинациях их нет.
  const deptSize = id => Object.values(S.agency.agents).filter(a => a.dept === id && !a.host).length;
  // Отделы держим ровными, но так, чтобы двое, которые пришли вместе, попали в один.
  function openDepts() {
    const sizes = AG.depts.map(d => deptSize(d.id)), min = Math.min(...sizes);
    return AG.depts.filter((d, i) => sizes[i] <= min + 1).map(d => d.id);
  }
  const placed = list => list.map(x => Object.assign(x, { place: 1 + list.filter(y => y.xp > x.xp).length })).sort((a, b) => a.place - b.place);
  function agencyTable() {
    const right = { quiz: {}, guess: {} }; // вопрос → гости: тот же вопрос, заданный ещё раз, второй раз не приносит XP
    const hit = (kind, q, uid) => (right[kind][q] || (right[kind][q] = new Set())).add(uid);
    S.rounds.filter(r => r.status === 'closed').forEach(r => Object.keys(r.votes).forEach(uid => { if (r.votes[uid] === question(r).correct_id) hit('quiz', r.content_id, uid); }));
    S.majority.rounds.filter(r => r.status === 'published').forEach(r => { const res = guessResults(r); Object.keys(r.guesses).forEach(uid => { if (guessHit(res, r.guesses[uid])) hit('guess', r.question_id, uid); }); });
    const count = (kind, uid) => Object.values(right[kind]).filter(s => s.has(uid)).length;
    const bonus = to => S.agency.bonuses.filter(b => !b.off && b.to === to).reduce((n, b) => n + b.xp, 0);
    const all = Object.keys(S.agency.agents).map(uid => {
      const a = S.agency.agents[uid], m = S.missions[uid];
      const n = { join: 1, mission: m ? m.done - (m.repeats || 0) : 0, code: a.codes.length, bingo: S.winners.some(w => w.uid === uid) ? 1 : 0, quiz: count('quiz', uid), guess: count('guess', uid) };
      const extra = bonus(a.id);
      return { uid, dept: a.dept, host: a.host, n, bonus: extra, xp: Object.keys(n).reduce((s, k) => s + n[k] * AG.xp[k], extra) };
    });
    const agents = placed(all.filter(x => !x.host));
    return { agents, hosts: all.filter(x => x.host), depts: placed(AG.depts.map(d => ({ id: d.id, size: deptSize(d.id), xp: agents.filter(x => x.dept === d.id).reduce((s, x) => s + x.xp, bonus(d.id)) }))) };
  }
  const BADGE = {
    signed: () => true, contact: n => n.mission > 0, talker: n => n.mission >= 5, cipher: n => n.code > 0, hacker: n => n.code >= AG.codes.length,
    line: n => n.bingo > 0, crowd: n => n.guess >= 3, brain: n => n.quiz >= 3, dj: (n, uid) => S.music.some(x => x.uid === uid), kind: (n, uid) => S.wishes.some(x => x.uid === uid),
    late: (n, uid) => S.agency.agents[uid].joined_at >= Date.parse('2027-01-01T00:00:00+04:00'), overtime: (n, uid, xp) => xp >= 100
  };
  function favResults() {
    const F = S.agency.fav, votes = Object.values(F.votes), rows = F.nominees.map(id => ({ id, votes: votes.filter(v => v === id).length }));
    const max = Math.max(0, ...rows.map(r => r.votes));
    return { voters: votes.length, rows: rows.map(r => Object.assign(r, { leader: max > 0 && r.votes === max })).sort((a, b) => b.votes - a.votes) };
  }
  function nominations(table) {
    const L = table.agents, out = [], add = (name, list, value) => { if (list.length) out.push({ name, who: list, value }); };
    const best = (name, of, unit) => { const max = Math.max(0, ...L.map(of)); if (max) add(name, L.filter(x => of(x) === max).map(x => x.uid), max + ' ' + unit); };
    const at = x => S.agency.agents[x.uid].joined_at;
    best('Агент года', x => x.xp, 'XP');
    const fav = favResults(); // пока голосуют, результата нет ни у кого
    if (S.agency.fav.status === 'closed') add('Приз зрительских симпатий', fav.rows.filter(r => r.leader).map(r => uidOf(r.id)), 'голосов: ' + (fav.rows.length ? fav.rows[0].votes : 0));
    best('Серийный собеседник', x => x.n.mission, 'миссий');
    best('Криптограф', x => x.n.code, 'шифров');
    best('Ясновидящий при исполнении', x => x.n.guess, 'раз угадал большинство');
    best('Ходячая энциклопедия', x => x.n.quiz, 'верных ответов в квизе');
    if (L.length > 1) {
      const by = L.slice().sort((a, b) => at(a) - at(b));
      add('Первый сотрудник', [by[0].uid], 'подписал не читая');
      add('Опоздал, но элегантно', [by[by.length - 1].uid], 'последний контракт за вечер');
    }
    return out;
  }
  // После объявления итогов таблица заморожена: дальше играют для удовольствия.
  const agencyNow = () => S.agency.final || agencyTable();
  function agencyView(u, name) {
    const G = S.agency, me = G.agents[u.id], t = agencyNow(), F = G.fav;
    const row = me && (t.agents.concat(t.hosts).find(x => x.uid === u.id) || agencyTable().agents.concat(agencyTable().hosts).find(x => x.uid === u.id));
    const codeOf = uid => G.agents[uid] ? G.agents[uid].code : 'Агент', open = openDepts();
    const v = { me: null, agents: t.agents.length, depts: AG.depts.map(d => { const x = t.depts.find(y => y.id === d.id); return { id: d.id, xp: x.xp, place: x.place, size: deptSize(d.id), open: open.includes(d.id) }; }), orders: [], fav: null, final: null };
    if (me) {
      const rank = AG.ranks.filter(r => row.xp >= r.from).pop(), next = AG.ranks[AG.ranks.indexOf(rank) + 1];
      v.me = { id: me.id, code: me.code, dept: me.dept, power: me.power, mute: me.mute, xp: row.xp, n: row.n, bonus: row.bonus, place: me.host ? 0 : row.place || 0, rank: rank.name,
        next: next ? { name: next.name, left: next.from - row.xp } : null, badges: AG.badges.filter(b => BADGE[b.id](row.n, u.id, row.xp)).map(b => b.id), codes: me.codes.length, codesAll: AG.codes.length };
      v.orders = G.orders.filter(o => o.to === 'all' || o.to === me.dept).slice(-20).reverse().map(o => ({ id: o.id, text: o.text, name: o.name || '', scene: o.scene || 'santa', dept: o.to !== 'all', at: o.at }));
    }
    // Общие миссии видят все гости, и без контракта. Подсказок ведущим здесь нет.
    const L = G.live, done = L.log.filter(x => x.outcome !== 'skipped');
    v.live = { active: L.active && Object.assign({ runId: L.active.runId, at: L.active.startedAt }, L.active.snapshot),
      log: done.map(x => ({ id: x.runId, name: x.title, scene: x.scene, text: x.resultText, at: x.resolvedAt })), found: [...new Set(done.map(x => x.fragment).filter(Boolean))] };
    if (F.status === 'open') v.fav = { my: F.votes[u.id] || null, list: F.nominees.map(id => ({ id, code: codeOf(uidOf(id)), name: name(uidOf(id)), mine: !!me && me.id === id })) };
    if (G.final) v.final = { depts: t.depts.filter(d => d.place === 1).map(d => d.id), top: t.agents.filter(x => x.place <= 3).slice(0, 5).map(x => ({ code: codeOf(x.uid), xp: x.xp, place: x.place })), fav: G.final.fav.map(codeOf) };
    if (u.host) {
      const live = agencyTable(), res = favResults(), label = to => (byId(AG.depts, to) || {}).name || codeOf(uidOf(to));
      const last = G.bonuses[G.bonuses.length - 1];
      v.host = {
        live: { caseId: L.active && L.active.caseId, was: Object.fromEntries(L.log.map(x => [x.caseId, x.outcome])) },
        agents: t.agents.concat(live.agents.filter(x => !t.agents.some(y => y.uid === x.uid))).map(x => ({ id: G.agents[x.uid].id, code: codeOf(x.uid), name: name(x.uid), dept: G.agents[x.uid].dept, xp: x.xp, nominee: F.nominees.includes(G.agents[x.uid].id) })),
        orders: G.orders.slice().reverse().map(o => ({ id: o.id, text: o.text, to: o.to === 'all' ? 'Всем' : label(o.to) })),
        bonuses: G.bonuses.slice(-15).reverse().map(b => ({ id: b.id, to: label(b.to), xp: b.xp, off: !!b.off })), lastBonus: last ? last.id : '',
        // Пока идёт голосование, расклада не видит и ведущий.
        fav: { status: F.status, voters: res.voters, rows: F.nominees.length ? res.rows.map(r => ({ id: r.id, code: codeOf(uidOf(r.id)), name: name(uidOf(r.id)), votes: F.status === 'closed' ? r.votes : null, leader: F.status === 'closed' && r.leader })) : [] },
        nominations: nominations(t).map(x => ({ name: x.name, value: x.value, who: x.who.map(uid => codeOf(uid) + ' (' + name(uid) + ')') }))
      };
    }
    return v;
  }

  let mail = null; // письмо Санты, которое сервер после ответа разошлёт в чаты
  const guest = {
    bingoGet(u) {
      if (S.bingo[u.id]) return;
      S.bingo[u.id] = { cards: shuffle(content.bingo.recommended_bingo_ids), marked: Array(9).fill(false), notified: false };
    },
    // Клиент присылает нужное состояние клетки, а не «переключить»: повтор запроса безопасен.
    bingoMark(u, p) {
      const b = S.bingo[u.id];
      if (!b || !Number.isInteger(p.cell) || p.cell < 0 || p.cell > 8) fail(T.stale_button);
      b.marked[p.cell] = !!p.on;
      if (wins(b.marked).length && !b.notified) {
        b.notified = true;
        S.winners.push({ uid: u.id, at: now() });
      }
    },
    missionGet(u) {
      const m = S.missions[u.id];
      if (!m || !m.current) newMission(u.id);
    },
    missionDone(u, p) {
      const m = S.missions[u.id];
      if (!m || !m.current || m.current.id !== p.id) return; // повторное нажатие
      // За миссии дают награду: набрать счёт одними нажатиями нельзя.
      if (now() - (m.current.at || 0) < MISSION_MIN) fail('Так быстро? Сначала поговори с гостями, а через пару минут отметь миссию.');
      // Когда банк кончается, миссии идут по второму кругу. В счёт миссий повтор входит, а XP за него нет.
      const paid = m.paid || (m.paid = []);
      if (paid.includes(m.current.mission_id)) m.repeats = (m.repeats || 0) + 1; else paid.push(m.current.mission_id);
      m.done++; m.at = now(); m.host = !!u.host; m.current = null;
    },
    missionReplace(u, p) {
      const m = S.missions[u.id];
      if (!m || !m.current || m.current.id !== p.id) return;
      newMission(u.id);
    },
    vote(u, p) {
      const r = openRound();
      if (!r || r.id !== p.round) fail(T.round_closed);
      if (!byId(question(r).options, p.option)) fail(T.stale_button);
      r.votes[u.id] = p.option;
    },
    // Ответ и прогноз принимаются один раз: повторное нажатие ничего не меняет.
    guessAnswer(u, p) {
      const r = guessRound();
      if (!r || r.id !== p.round || r.status !== 'open') fail(T.round_closed);
      if (!byId(guessQuestion(r).options, p.option)) fail(T.stale_button);
      if (!r.answers[u.id]) r.answers[u.id] = p.option;
    },
    guessPredict(u, p) {
      const r = guessRound();
      if (!r || r.id !== p.round || r.status !== 'open') fail(T.round_closed);
      if (!byId(guessQuestion(r).options, p.option)) fail(T.stale_button);
      if (!r.answers[u.id]) fail('Сначала выбери свой ответ.');
      if (!r.guesses[u.id]) r.guesses[u.id] = p.option;
    },
    music(u, p) {
      const text = cleanText(p.text, content.music_requests.max_chars);
      const mine = S.music.filter(x => x.uid === u.id);
      if (mine.some(x => x.text === text && now() - x.at < 60000)) return; // повторная отправка
      if (mine.length >= 10) fail('У тебя уже 10 заявок. Дадим шанс и другим гостям!');
      S.music.push({ id: nextId('s'), uid: u.id, text, status: 'new', at: now() });
    },
    wish(u, p) {
      const text = cleanText(p.text, content.wishes.max_chars);
      const mine = S.wishes.filter(x => x.uid === u.id);
      if (mine.some(x => x.text === text)) return;
      if (mine.length >= 5) fail('Пять пожеланий от одного гостя, больше не принимаем. Спасибо!');
      S.wishes.push({ id: nextId('w'), uid: u.id, text, status: 'new', to: null, at: now() });
    },
    wishDraw(u) {
      if (!S.wishesOpen) fail(T.wish_pending);
      if (S.draws[u.id]) return;
      const own = S.wishes.filter(w => w.status === 'ok' && !w.to && w.uid !== u.id);
      if (own.length) {
        const w = pick(own);
        w.to = u.id;
        S.draws[u.id] = w.text;
        return;
      }
      const used = Object.values(S.draws);
      const fresh = content.wishes.presets.filter(w => !used.includes(w.text));
      S.draws[u.id] = pick(fresh.length ? fresh : content.wishes.presets).text;
    },
    // Регистрация в одно нажатие. Повторное ничего не меняет.
    agencyJoin(u, p) {
      const all = S.agency.agents;
      if (all[u.id]) return;
      if (!byId(AG.depts, p.dept)) fail(T.stale_button);
      if (!u.host && !openDepts().includes(p.dept)) fail('В этом отделе пока нет мест. Выбери другой.');
      all[u.id] = { id: nextId('ag'), code: freeCode(p.code), dept: p.dept, power: null, codes: [], mute: false, host: !!u.host, joined_at: now() };
    },
    agencyPower(u, p) {
      if (!byId(AG.powers, p.id)) fail(T.stale_button);
      agentOf(u).power = p.id;
    },
    agencyMute(u, p) { agentOf(u).mute = !!p.on; },
    agencyCode(u, p) {
      const a = agentOf(u), word = plain(cleanText(p.text, 60)), c = word && content.agency.codes.find(x => plain(x.text) === word);
      if (!c) fail('Такого шифра в базе нет. Проверь буквы или поищи ещё.');
      if (a.codes.includes(c.id)) fail('Этот шифр у тебя уже засчитан.');
      a.codes.push(c.id);
    },
    // Приз симпатий выбирают все гости, не только агенты. До закрытия голос можно изменить.
    favVote(u, p) {
      const F = S.agency.fav, mine = S.agency.agents[u.id];
      if (u.host) fail('Ведущие не голосуют.');
      if (F.status !== 'open') fail(T.round_closed);
      if (!F.nominees.includes(p.id)) fail(T.stale_button);
      if (mine && mine.id === p.id) fail('За себя нельзя. Скромность тоже украшает агента.');
      F.votes[u.id] = p.id;
    }
  };
  // Ссылка из буфера часто приходит вместе с текстом: берём из него только адрес Spotify или YouTube.
  const YOUTUBE = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|embed\/|live\/))([\w-]{11})(?![\w-])/;
  // Примеры песен: свои у ведущих (S.edits.songs) или исходные.
  const songsOf = o => (S.edits.songs && S.edits.songs[o.id]) || o.songs;
  const MUSIC_LINK = /(?:https?:\/\/)?(?:[a-z]+\.)?(?:spotify\.com|spotify\.link|spotify\.app\.link|youtube\.com|youtu\.be)\/[^\s"'<>]+/i;
  const musicLink = t => { const m = MUSIC_LINK.exec(t); return m && (m.index === 0 || /\s/.test(t[m.index - 1])) ? 'https://' + m[0].replace(/^https?:\/\//i, '') : ''; };
  // Работают и до открытия мероприятия.
  const early = {
    trackVote(u, p) {
      if (S.track.status !== 'open') fail(TR.closed);
      const picks = TR.options.map(o => o.id).filter(id => Array.isArray(p.picks) && p.picks.includes(id));
      if (!picks.length) fail('Выбери хотя бы один вариант.');
      if (picks.length > TR.max) fail('Можно выбрать не больше трёх вариантов.');
      const was = S.track.votes[u.id] || { song: '', link: '' };
      S.track.votes[u.id] = Object.assign(was, { name: u.name, picks, at: now() });
    },
    trackLike(u, p) {
      if (S.track.status !== 'open') fail(TR.closed);
      const song = TR.options.flatMap(songsOf).find(x => x[0] === p.song), mine = S.track.likes[u.id] || { songs: {} };
      if (p.on && !song) fail('Этой песни уже нет в плеере.');
      if (p.on) mine.songs[song[0]] = song[1]; else delete mine.songs[p.song];
      mine.name = u.name;
      if (Object.keys(mine.songs).length) S.track.likes[u.id] = mine; else delete S.track.likes[u.id];
    },
    trackWish(u, p) {
      if (S.track.status !== 'open') fail(TR.closed);
      const v = S.track.votes[u.id];
      if (!v) fail('Сначала выбери музыку.');
      const clean = x => String(x == null ? '' : x).replace(/\s+/g, ' ').trim();
      let song = clean(p.song), link = clean(p.link);
      if (link) { link = musicLink(link); if (!link) fail('Нужна ссылка на Spotify или YouTube.'); }
      else if (musicLink(song)) { link = musicLink(song); song = clean(song.replace(MUSIC_LINK, '')); }
      if (!song) fail('Напиши исполнителя и название песни.');
      if (song.length > 150 || link.length > 300) fail('Слишком длинно. Напиши короче.');
      Object.assign(v, { song, link, name: u.name });
    }
  };
  function trackResults() {
    const votes = Object.values(S.track.votes), voters = votes.length;
    const rows = TR.options.map(o => { const count = votes.filter(v => v.picks.includes(o.id)).length; return { id: o.id, text: o.text, years: o.years, count, percent: voters ? Math.round(count / voters * 100) : 0 }; })
      .sort((a, b) => b.count - a.count);
    const likes = {};
    Object.values(S.track.likes).forEach(l => Object.entries(l.songs).forEach(([id, name]) => { const x = likes[id] || (likes[id] = { id, name, count: 0 }); x.count++; }));
    return { voters, rows, liked: Object.values(likes).sort((a, b) => b.count - a.count), wishes: votes.filter(v => v.song).sort((a, b) => a.at - b.at).map(v => ({ name: v.name, song: v.song, link: v.link })) };
  }
  function trackReport() {
    const r = trackResults();
    const text = ['ARTUMI. ' + TR.title, 'Проголосовали: ' + r.voters, ''].concat(r.rows.map((o, i) => (i + 1) + '. ' + o.text + (o.years ? ' (' + o.years + ')' : '') + ': ' + o.count + ', ' + o.percent + '%'),
      r.liked.length ? ['', 'Лайки в плеере:'].concat(r.liked.map(x => x.name + ': ' + x.count)) : [], '', 'Песни от гостей: ' + r.wishes.length, r.wishes.map((w, i) => (i + 1) + '. ' + w.name + ': ' + [w.song, w.link].filter(Boolean).join('\n'))).join('\n').trim();
    // Имя вроде «=1+1» таблица не должна считать формулой.
    const cell = t => '"' + String(t).replace(/^[=+\-@\t]/, "'$&").replace(/"/g, '""') + '"';
    const names = id => byId(TR.options, id).text;
    const csv = '\uFEFF' + [['Имя', 'Музыка 1', 'Музыка 2', 'Музыка 3', 'Песня', 'Ссылка', 'Понравилось в плеере']].concat([...new Set(Object.keys(S.track.votes).concat(Object.keys(S.track.likes)))].map(uid => {
      const v = S.track.votes[uid] || { picks: [], song: '', link: '' }, l = S.track.likes[uid];
      return [v.name || l.name, ...[0, 1, 2].map(i => v.picks[i] ? names(v.picks[i]) : ''), v.song, v.link, l ? Object.values(l.songs).join('; ') : ''];
    }))
      .map(row => row.map(cell).join(';')).join('\r\n');
    // Плейлист для диджея: весь каталог, сначала песни с лайками, при равенстве порядок списка. Имён гостей здесь нет.
    const all = new Map(), likes = {};
    r.liked.forEach(x => { likes[x.id] = x.count; });
    TR.options.forEach(o => songsOf(o).forEach(([id, name]) => { const x = all.get(id); if (x) x.kinds.push(o.text); else all.set(id, { id, name, kinds: [o.text] }); }));
    r.liked.forEach(x => { if (!all.has(x.id)) all.set(x.id, { id: x.id, name: x.name, kinds: [] }); });
    const songs = '\uFEFF' + [['Место', 'ID', 'Исполнитель', 'Название', 'Музыка', 'Лайки', 'Ссылка']].concat([...all.values()].map((x, i) => ({ x, i, n: likes[x.id] || 0 })).sort((a, b) => b.n - a.n || a.i - b.i)
      .map(({ x, n }, i) => [i + 1, x.id, ...songParts(x.name), x.kinds.join(', '), n, 'https://youtu.be/' + x.id])).map(row => row.map(cell).join(';')).join('\r\n');
    return { text, csv, songs };
  }
  // «Исполнитель, Название»: запятая бывает и внутри, поэтому режем по первой, кроме Earth, Wind & Fire.
  const songParts = name => { const m = /^(Earth, Wind & Fire|[^,]*), (.*)$/.exec(name); return m ? [m[1], m[2]] : ['', name]; };
  const FEATURE_OF = {
    bingoGet: 'bingo', bingoMark: 'bingo', missionGet: 'missions', missionDone: 'missions',
    missionReplace: 'missions', vote: 'rounds', guessAnswer: 'majority', guessPredict: 'majority', music: 'music', wish: 'wishes', wishDraw: 'wishes',
    agencyJoin: 'agency', agencyPower: 'agency', agencyMute: 'agency', agencyCode: 'agency', favVote: 'agency'
  };

  const host = {
    status(u, p) {
      if (!['open', 'closed'].includes(p.status)) fail(T.error);
      if (p.status === 'closed') S.rounds.forEach(r => { if (r.status === 'open') { r.status = 'closed'; r.closed_at = now(); } });
      if (p.status === 'closed') S.majority.rounds.forEach(guessShut);
      S.status = p.status;
    },
    feature(u, p) {
      if (!FEATURES.includes(p.name)) fail(T.error);
      S.features[p.name] = !!p.on;
    },
    roundStart(u, p) {
      if (S.status !== 'open') fail('Сначала откройте мероприятие.');
      if (openRound()) fail('Вопрос уже идёт. Сначала закройте его.');
      guessBusy();
      const q = byId(content.quiz, p.content);
      if (!q) fail(T.stale_button);
      const ids = q.options.map(o => o.id);
      S.rounds.push({
        id: nextId('r'), type: 'quiz', content_id: q.id, asked: copy(q), status: 'open',
        // Варианты перемешиваются, иначе верный слишком часто стоит первым.
        order: shuffle(ids),
        votes: {}, opened_at: now(), closed_at: null
      });
    },
    roundClose(u, p) {
      const r = byId(S.rounds, p.round);
      if (!r) fail(T.stale_button);
      if (r.status === 'open') { r.status = 'closed'; r.closed_at = now(); }
    },
    guessOpen(u, p) {
      if (S.status !== 'open') fail('Сначала откройте мероприятие.');
      if (!S.features.majority) fail('Игра скрыта от гостей. Включите её в настройках.');
      if (openRound()) fail('Идёт квиз. Сначала закройте вопрос.');
      guessBusy();
      const q = byId(content.majority.questions, p.question);
      if (!q) fail(T.stale_button);
      const G = S.majority;
      if (G.finished) { G.session++; G.finished = false; }
      G.rounds.push({ id: nextId('g'), session: G.session, question_id: q.id, asked: copy(q), status: 'open',
        answers: {}, guesses: {}, opened_at: now(), closed_at: null });
    },
    guessClose(u, p) {
      const r = byId(S.majority.rounds, p.round);
      if (!r) fail(T.stale_button);
      guessShut(r);
    },
    guessCancel(u, p) {
      const r = byId(S.majority.rounds, p.round);
      if (!r || r.status === 'published') fail(T.stale_button);
      if (r.status !== 'cancelled') { r.status = 'cancelled'; r.closed_at = now(); }
    },
    guessPublish(u, p) {
      const r = byId(S.majority.rounds, p.round);
      if (!r || !['closed', 'published'].includes(r.status)) fail(T.stale_button);
      r.status = 'published';
    },
    guessFinish() {
      guessBusy();
      if (!guessPublished().length) fail('Сначала сыграйте хотя бы один раунд.');
      S.majority.finished = true;
    },
    musicStatus(u, p) {
      const m = byId(S.music, p.id);
      if (!m || !['new', 'reviewed', 'played'].includes(p.status)) fail(T.stale_button);
      m.status = p.status;
    },
    wishReview(u, p) {
      const w = byId(S.wishes, p.id);
      if (!w || !['ok', 'no'].includes(p.status)) fail(T.stale_button);
      if (w.to) fail('Это пожелание уже получил гость.');
      w.status = p.status;
    },
    wishesOpen(u, p) { S.wishesOpen = !!p.on; },
    deckNext(u, p) {
      const deck = Object.prototype.hasOwnProperty.call(content.host_decks, p.deck) && content.host_decks[p.deck];
      if (!deck) fail(T.stale_button);
      const d = S.decks[p.deck] || (S.decks[p.deck] = { seen: [], current: {} });
      let pool = deck.cards.filter(c => !d.seen.includes(c.id));
      if (!pool.length) {
        const last = d.seen[d.seen.length - 1];
        d.seen = [];
        pool = deck.cards.filter(c => c.id !== last);
      }
      const card = pick(pool);
      d.seen.push(card.id);
      d.current[u.id] = card.id; // у каждого ведущего своя карточка на экране
    },
    reset() {
      if (S.status === 'open') fail('Сначала закройте мероприятие.');
      S = Object.assign(blank(), { edits: S.edits, rev: S.rev, track: S.track }); // исправленные тексты и саундтрек остаются
    },
    // Название награды хранится с правками текстов и переживает «Удалить все данные». Пусто: гостям о награде не говорим.
    prizeSave(u, p) {
      const text = String(p.text == null ? '' : p.text).replace(/\s+/g, ' ').trim();
      if (text.length > 120) fail('Слишком длинно. Максимум 120 символов.');
      if (text) S.edits.prize = text; else delete S.edits.prize;
    },
    championShow() {
      if (S.champion) return; // второй ведущий нажал следом
      const top = missionTable()[0];
      if (!top) fail('Пока никто не выполнил ни одной миссии.');
      S.champion = { uid: top.uid, done: top.done, at: now() };
    },
    championHide() { S.champion = null; },
    santaSend(u, p) {
      if (S.status !== 'open') fail('Сначала откройте мероприятие.');
      if (!S.features.agency) fail('Santa Agency скрыто от гостей. Включите его в настройках.');
      const text = cleanText(p.text, LIMITS.order), to = p.to || 'all', G = S.agency;
      if (to !== 'all' && !byId(AG.depts, to)) fail(T.stale_button);
      if (G.orders.some(o => o.text === text && o.to === to && now() - o.at < 60000)) return; // двойное нажатие или второй ведущий
      const o = byId(content.agency.orders, p.order); // готовое событие, даже если ведущий поправил слова
      G.orders.push({ id: nextId('o'), text, to, name: o ? o.name : '', scene: o ? o.scene : 'santa', at: now() });
      if (p.push) mail = { text, to: Object.keys(G.agents).filter(uid => !G.agents[uid].mute && (to === 'all' || G.agents[uid].dept === to)) };
    },
    // Общая миссия идёт одна на всех. Повтор запроса и нажатие второго ведущего не запускают её снова и не шлют второе письмо.
    liveCaseStart(u, p) {
      const L = S.agency.live, c = byId(content.agency.liveCases, p.caseId);
      if (!c) fail(T.stale_button);
      if (L.active && L.active.caseId === c.id) return;
      if (S.status !== 'open') fail('Сначала откройте мероприятие.');
      if (!S.features.agency) fail('Santa Agency скрыто от гостей. Включите его в настройках.');
      if (L.active) fail('Сейчас идёт «' + L.active.snapshot.title + '». Сначала закройте её.');
      if (L.log.some(x => x.caseId === c.id && x.outcome !== 'skipped')) fail('Эта миссия сегодня уже была.');
      // Снимок: правка текста не меняет то, что гости уже читают.
      L.active = { runId: nextId('l'), caseId: c.id, startedAt: now(), fragment: c.fragment, snapshot: { title: c.title, scene: c.scene, module: c.module, text: c.text, task: c.task, purpose: c.purpose } };
      if (p.push) mail = { text: c.title + '\n\n' + c.text + '\n\n' + c.task, to: Object.keys(S.agency.agents).filter(uid => !S.agency.agents[uid].mute) };
    },
    liveCaseResolve(u, p) {
      const L = S.agency.live, a = L.active;
      if (!['success', 'alternative', 'skipped'].includes(p.outcome)) fail(T.error);
      if (L.log.some(x => x.runId === p.runId)) return; // уже закрыта
      if (!a || a.runId !== p.runId) fail(T.stale_button);
      const skip = p.outcome === 'skipped', own = !skip && String(p.text == null ? '' : p.text).trim(), c = byId(content.agency.liveCases, a.caseId);
      const text = own ? cleanText(own, LIMITS.result) : skip || !c ? '' : c[p.outcome];
      L.log.push({ runId: a.runId, caseId: a.caseId, title: a.snapshot.title, scene: a.snapshot.scene, startedAt: a.startedAt, resolvedAt: now(), outcome: p.outcome, fragment: skip ? null : a.fragment, resultText: text });
      L.active = null;
    },
    // after: последнее начисление, которое видел ведущий. Повтор после обрыва связи и нажатие второго ведущего не начислят дважды.
    bonusAdd(u, p) {
      const G = S.agency, last = G.bonuses[G.bonuses.length - 1], uid = uidOf(p.to);
      if (G.final) fail('Итоги уже объявлены. Сначала верните игру.');
      if (!byId(AG.depts, p.to) && !(uid && !G.agents[uid].host) || !AG.bonus.includes(p.xp)) fail(T.stale_button);
      if ((p.after || '') !== (last ? last.id : '')) fail('Только что уже начислили XP. Проверьте журнал и нажмите ещё раз, если нужно.');
      G.bonuses.push({ id: nextId('b'), to: p.to, xp: p.xp, at: now() });
    },
    bonusOff(u, p) {
      const b = byId(S.agency.bonuses, p.id);
      if (!b) fail(T.stale_button);
      if (S.agency.final) fail('Итоги уже объявлены. Сначала верните игру.');
      b.off = true;
    },
    agentMove(u, p) {
      const uid = uidOf(p.id);
      if (!uid || !byId(AG.depts, p.dept)) fail(T.stale_button);
      if (S.agency.final) fail('Итоги уже объявлены. Сначала верните игру.');
      S.agency.agents[uid].dept = p.dept;
    },
    agentRename(u, p) {
      const uid = uidOf(p.id);
      if (!uid) fail(T.stale_button);
      S.agency.agents[uid].code = freeCode(pick(AG.names.first) + ' ' + pick(AG.names.second), uid);
    },
    nominee(u, p) {
      const F = S.agency.fav, uid = uidOf(p.id);
      if (!uid || S.agency.agents[uid].host) fail(T.stale_button);
      if (F.status === 'open') fail('Голосование идёт. Сначала завершите его.');
      F.nominees = F.nominees.filter(id => id !== p.id);
      if (p.on) F.nominees.push(p.id);
      Object.keys(F.votes).forEach(k => { if (!F.nominees.includes(F.votes[k])) delete F.votes[k]; });
    },
    favStatus(u, p) {
      const F = S.agency.fav;
      if (!['open', 'closed'].includes(p.status)) fail(T.error);
      if (S.agency.final) fail('Итоги уже объявлены. Сначала верните игру.');
      if (p.status === 'open' && S.status !== 'open') fail('Сначала откройте мероприятие.');
      if (p.status === 'open' && F.nominees.length < 2) fail('Нужно хотя бы два номинанта. Отметьте их на вкладке «Агенты».');
      F.status = p.status;
    },
    finalShow() {
      const G = S.agency;
      if (G.final) return;
      if (!Object.values(G.agents).some(a => !a.host)) fail('Пока нет ни одного агента.');
      if (G.fav.status === 'open') G.fav.status = 'closed';
      G.final = Object.assign(copy(agencyTable()), { at: now(), fav: G.fav.status === 'closed' ? favResults().rows.filter(r => r.leader).map(r => uidOf(r.id)) : [] });
    },
    finalHide() { S.agency.final = null; },
    trackStatus(u, p) {
      if (!['open', 'closed'].includes(p.status)) fail(T.error);
      S.track.status = p.status;
    },
    trackReport() { if (!Object.keys(S.track.votes).length && !Object.keys(S.track.likes).length) fail('Пока никто не проголосовал.'); },
    songsSave(u, p) {
      const o = byId(TR.options, p.id);
      if (!o || !Array.isArray(p.songs)) fail(T.stale_button);
      const songs = p.songs.slice(0, 200).map(x => [String(x && x.link || '').trim(), String(x && x.name || '').replace(/\s+/g, ' ').trim()]).filter(x => x[0] || x[1]).map(([link, name], i) => {
        const id = YOUTUBE.exec(link);
        if (!name) fail('Песня ' + (i + 1) + ': напишите исполнителя и название.');
        if (name.length > 100) fail('Песня ' + (i + 1) + ': слишком длинное название.');
        if (!id) fail('Песня ' + (i + 1) + ': нужна ссылка на ролик YouTube.');
        return [id[1], name];
      });
      if (!songs.length) fail('Оставьте хотя бы одну песню.');
      if (songs.length > 120) fail('Можно не больше 120 песен.');
      const all = S.edits.songs || (S.edits.songs = {});
      if (JSON.stringify(songs) === JSON.stringify(o.songs)) delete all[o.id]; else all[o.id] = songs;
      S.rev = (S.rev || 0) + 1;
    },
    songsReset(u, p) {
      if (S.edits.songs) delete S.edits.songs[p.id];
      S.rev = (S.rev || 0) + 1;
    },
    trackClear() {
      if (S.track.status === 'open') fail('Сначала завершите голосование.');
      S.track = { status: 'draft', votes: {}, likes: {} };
    },
    cardSave(u, p) {
      const c = baseCard(p.kind, p.id);
      if (!c) fail(T.stale_button);
      const v = p.values && typeof p.values === 'object' ? p.values : {}, edit = {}, options = [];
      fields(p.kind, c).forEach(([key, was, max]) => {
        const text = own(v, key) ? String(v[key] == null ? '' : v[key]).replace(/\s+/g, ' ').trim() : was;
        if (!text) fail('Заполните все поля.');
        if (text.length > max) fail('Слишком длинно. Максимум ' + max + ' символов.');
        if (key.startsWith('option:')) options.push(text.toLowerCase());
        if (text !== was) edit[key] = text;
      });
      if (new Set(options).size < options.length) fail('Варианты ответа не должны повторяться.');
      const all = S.edits[p.kind] || (S.edits[p.kind] = {});
      if (Object.keys(edit).length) all[p.id] = edit; else delete all[p.id];
      S.rev = (S.rev || 0) + 1;
      applyEdits();
    },
    cardReset(u, p) {
      if (!baseCard(p.kind, p.id)) fail(T.stale_button);
      if (S.edits[p.kind]) delete S.edits[p.kind][p.id];
      S.rev = (S.rev || 0) + 1;
      applyEdits();
    }
  };

  function tally(list, votes) {
    const count = {};
    Object.values(votes).forEach(o => { count[o] = (count[o] || 0) + 1; });
    const total = Object.values(votes).length;
    const max = Math.max(0, ...Object.values(count));
    const options = list.map(({ id, text }) => ({
      id, text, count: count[id] || 0,
      percent: total ? Math.round((count[id] || 0) / total * 100) : 0,
      leader: max > 0 && count[id] === max
    }));
    return { total, options, tie: options.filter(o => o.leader).length > 1 };
  }
  function results(r) {
    const q = question(r), t = tally(r.order.map(id => byId(q.options, id)), r.votes);
    if (r.type === 'quiz') t.options.forEach(o => { o.correct = o.id === q.correct_id; });
    return Object.assign({ id: r.id, type: r.type, question: q.question, explanation: q.explanation }, t);
  }

  const guessPublished = () => S.majority.rounds.filter(r => r.session === S.majority.session && r.status === 'published');
  const guessResults = r => Object.assign({ id: r.id, type: 'guess', question: guessQuestion(r).question }, tally(guessQuestion(r).options, r.answers));
  const guessHit = (res, option) => res.options.some(o => o.leader && o.id === option);
  // Баллы нигде не копятся, а считаются по опубликованным раундам: дважды начислить их нельзя.
  function guessTable() {
    const points = {};
    guessPublished().forEach(r => {
      const res = guessResults(r);
      Object.keys(r.answers).forEach(uid => { points[uid] = (points[uid] || 0) + (guessHit(res, r.guesses[uid]) ? 1 : 0); });
    });
    const all = Object.values(points);
    return Object.keys(points).map(uid => ({ uid, points: points[uid], place: 1 + all.filter(x => x > points[uid]).length }))
      .sort((a, b) => a.place - b.place);
  }
  function guessView(u, name) {
    const G = S.majority, r = guessRound(), table = guessTable(), mine = table.find(x => x.uid === u.id);
    // Новое всегда добавляется в конец: последний раунд без текущего и есть последний завершённый.
    const last = (G.finished ? guessPublished() : G.rounds.filter(x => x.session === G.session && x !== r)).pop();
    const own = x => ({ my: x.answers[u.id] || null, guess: x.guesses[u.id] || null });
    const v = {
      round: r ? Object.assign({ id: r.id, open: r.status === 'open', question: guessQuestion(r).question, options: guessQuestion(r).options }, own(r)) : null,
      last: null, rounds: guessPublished().length, points: mine ? mine.points : 0, place: mine ? mine.place : 0, finished: G.finished
    };
    if (last && last.status === 'cancelled') v.last = { id: last.id, cancelled: true, question: guessQuestion(last).question };
    else if (last) { v.last = Object.assign(guessResults(last), own(last)); v.last.hit = guessHit(v.last, v.last.guess); }
    if (u.host) {
      const shown = r ? (r.status === 'closed' ? r : null) : last && last.status === 'published' ? last : null;
      v.host = {
        answers: r ? Object.keys(r.answers).length : 0, pairs: r ? Object.keys(r.guesses).length : 0,
        used: Object.fromEntries(G.rounds.filter(x => x.status !== 'cancelled').map(x => [x.question_id, true])),
        // До закрытия распределения не видит и ведущий, только сколько ответов пришло.
        result: null, table: table.map(x => ({ name: name(x.uid), points: x.points, place: x.place }))
      };
      if (shown) {
        const res = guessResults(shown), who = test => Object.keys(shown.answers).filter(uid => test(shown.guesses[uid])).map(name);
        v.host.result = Object.assign(res, { right: who(g => g && guessHit(res, g)), wrong: who(g => g && !guessHit(res, g)), none: who(g => !g) });
      }
    }
    return v;
  }

  function view(u) {
    const r = openRound();
    const closed = S.rounds.filter(x => x.status === 'closed');
    const last = closed.sort((a, b) => b.closed_at - a.closed_at)[0];
    const b = S.bingo[u.id];
    const m = S.missions[u.id];
    const name = uid => (S.players[uid] ? S.players[uid].name : 'Гость');
    const race = missionTable(), place = race.findIndex(x => x.uid === u.id) + 1, prize = S.edits.prize || '';
    const v = {
      now: now(), rev: S.rev || 0, me: { id: u.id, name: u.name, host: !!u.host }, status: S.status, features: S.features,
      bingo: b ? { cells: b.cards.map(id => byId(content.bingo.cells, id).text), marked: b.marked,
        won: [...new Set(wins(b.marked).flat())] } : null,
      mission: m && m.current ? { id: m.current.id, text: missionOf(m.current.mission_id).text } : null,
      missionsDone: m ? m.done : 0,
      // Имён соперников гость не видит, только своё место и счёт лидера.
      prize, race: prize && !u.host ? { place, total: race.length, best: race.length ? race[0].done : 0 } : null,
      champion: S.champion ? { name: name(S.champion.uid), done: S.champion.done, mine: S.champion.uid === u.id } : null,
      round: r ? { id: r.id, type: r.type, question: question(r).question,
        options: r.order.map(id => ({ id, text: byId(question(r).options, id).text })), my: r.votes[u.id] || null } : null,
      last: last ? Object.assign(results(last), { my: last.votes[u.id] || null }) : null,
      music: S.music.filter(x => x.uid === u.id).map(x => x.text),
      wishSent: S.wishes.filter(x => x.uid === u.id).length,
      wishesOpen: S.wishesOpen, wishDrawn: S.draws[u.id] || null,
      guess: guessView(u, name), agency: agencyView(u, name),
      track: { status: S.track.status, vote: S.track.votes[u.id] ? { picks: S.track.votes[u.id].picks, song: S.track.votes[u.id].song, link: S.track.votes[u.id].link } : null, likes: S.track.likes[u.id] ? Object.keys(S.track.likes[u.id].songs) : [] }
    };
    if (u.host) Object.assign(v.track, trackResults());
    if (u.host) {
      const used = {};
      S.rounds.forEach(x => { used[x.content_id] = true; });
      v.host = {
        deckIds: Object.fromEntries(Object.keys(content.host_decks).map(k => [k, S.decks[k] && S.decks[k].current[u.id] || null])),
        players: Object.keys(S.players).length, used,
        answered: r ? Object.keys(r.votes).length : 0,
        correct: r && r.type === 'quiz' ? question(r).correct_id : null,
        missions: race.map(x => ({ name: name(x.uid), done: x.done })),
        winners: S.winners.map(w => ({ name: name(w.uid), at: w.at })),
        music: S.music.map(x => ({ id: x.id, text: x.text, status: x.status, name: name(x.uid) })),
        wishes: S.wishes.map(x => ({ id: x.id, text: x.text, status: x.status, given: !!x.to })),
        decks: Object.fromEntries(Object.entries(content.host_decks).map(([k, d]) => {
          const cur = S.decks[k] && S.decks[k].current[u.id];
          return [k, cur ? byId(d.cards, cur).text : null];
        }))
      };
    }
    return v;
  }

  // Статичные тексты. Правильные ответы сюда не попадают.
  function statics(u) {
    const s = { rev: S.rev || 0, texts: T, presets: content.wishes.presets.map(w => w.text), compass: content.compass,
      musicMax: content.music_requests.max_chars, musicHint: content.music_requests.pre_event_prompt,
      wishMax: content.wishes.max_chars, guess: content.majority.texts,
      agency: { title: AG.title, intro: AG.intro, xp: AG.xp, depts: AG.depts, names: AG.names, powers: AG.powers, badges: AG.badges, comic: content.agency.comic, fragments: AG.fragments },
      track: Object.assign({}, TR, { options: TR.options.map(o => Object.assign({}, o, { songs: songsOf(o), edited: !!(u.host && S.edits.songs && S.edits.songs[o.id]) })) }) };
    if (u.host) {
      const short = q => ({ id: q.id, question: q.question });
      s.host = { orders: content.agency.orders, cases: content.agency.liveCases, resultMax: LIMITS.result, codes: content.agency.codes, bonus: AG.bonus, orderMax: LIMITS.order, quiz: content.quiz.map(short), guess: content.majority.recommended.map(id => byId(content.majority.questions, id))
          .concat(content.majority.questions.filter(q => !content.majority.recommended.includes(q.id))).map(q => ({ id: q.id, question: q.question, category: q.category })),
        decks: Object.entries(content.host_decks).map(([id, d]) => ({ id, name: d.name, how: d.how })),
        cards: sections(content).map(([kind, name, cards]) => ({ kind, name, cards: cards.map(c => ({
          id: c.id, fields: fields(kind, c), right: c.correct_id || null, edited: !!(S.edits[kind] && S.edits[kind][c.id]) })) })) };
    }
    return s;
  }

  function call(u, action, payload) {
    const p = payload || {};
    let error = null, changed = false;
    mail = null;
    try {
      if (S.status === 'open' && (!S.players[u.id] || S.players[u.id].name !== u.name)) {
        S.players[u.id] = { name: u.name, joined_at: S.players[u.id] ? S.players[u.id].joined_at : now() };
        changed = true;
      }
      const agent = S.agency.agents[u.id];
      if (agent && agent.host !== !!u.host) { agent.host = !!u.host; changed = true; } // ведущего назначили по ходу вечера
      if (action !== 'state') {
        if (own(host, action)) {
          if (!u.host) fail('Это доступно только ведущим.');
          host[action](u, p);
        } else if (own(early, action)) early[action](u, p);
        else if (own(guest, action)) {
          if (S.status !== 'open') fail(S.status === 'closed' ? T.event_closed : T.not_available);
          if (!S.features[FEATURE_OF[action]]) fail(T.not_available);
          guest[action](u, p);
        } else fail(T.stale_button);
        changed = true;
      }
    } catch (e) {
      if (!e.user) throw e;
      error = e.message;
    }
    const out = { ok: !error, error, state: view(u) };
    if (p.first || !error && ['cardSave', 'cardReset', 'songsSave', 'songsReset'].includes(action)) out.content = statics(u);
    if (!error && action === 'trackReport') out.report = trackReport();
    if (!error && mail) out.push = mail;
    return { out, changed };
  }

  return { call, dump: () => S };
}

/* ------------------------------------------------------------------ */
/* Страница                                                            */
/* ------------------------------------------------------------------ */
const PAGE = String.raw`<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>Новогодняя ночь в ARTUMI</title>
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="dark">
<!--TG--><script async src="https://telegram.org/js/telegram-web-app.js" onload="window.onTelegram&&onTelegram()"></script><!--/TG-->
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Dela+Gothic+One&family=Golos+Text:wght@400;500;600&display=swap">
<style>
:root{color-scheme:dark;--shine:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 50 22'%3E%3Cpath d='M4 16l8-9 5 9 8-10 5 8 5-6M45 7v.1' fill='none' stroke='%23fff3c4' stroke-width='6' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");--grain:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='1.7' numOctaves='1' stitchTiles='stitch'/%3E%3CfeColorMatrix values='0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 0 0 0 1.4 -.62'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)'/%3E%3C/svg%3E");--sea:#083a66;--deep:#05203f;--lift:#164a7a;--line:#3a6b98;--ink:#fff8ea;--soft:#bfd6ea;--peel:#ff8e2e;--rind:#d96a10;--leaf:#5cb574;--dark:#241203;--paper:#fffaf0;--ease:cubic-bezier(.23,1,.32,1)}
*{box-sizing:border-box;min-width:0;-webkit-tap-highlight-color:transparent}
html{background:#04172f}
body{margin:0;min-height:100dvh;color:var(--ink);font:400 17px/1.45 "Golos Text",system-ui,sans-serif;overflow-x:clip}
#app{max-width:560px;margin:0 auto;padding:calc(16px + env(safe-area-inset-top) + var(--tg-safe-area-inset-top,0px) + var(--tg-content-safe-area-inset-top,0px)) 16px calc(40px + env(safe-area-inset-bottom))}
.hastabs #app{padding-bottom:calc(120px + env(safe-area-inset-bottom))}
h1,h2,.big{font-family:"Dela Gothic One","Golos Text",system-ui,sans-serif;font-weight:400;line-height:1.12;margin:0;text-wrap:balance}
h1{font-size:clamp(27px,8vw,36px)}h2{font-size:21px}
p{margin:0}.soft{color:var(--soft)}.small{font-size:15px}
button,textarea{font:inherit;color:inherit}
button{touch-action:manipulation;user-select:none;-webkit-user-select:none;cursor:pointer;border:0;background:none;text-align:left;transition:transform .14s var(--ease),background-color .14s,opacity .14s}
button:active{transform:scale(.97)}
button:disabled{opacity:.45;cursor:default}
:focus-visible{outline:3px solid var(--ink);outline-offset:2px}
.btn,.call i,.opt,.menu button,.dock [aria-pressed=true],.seg [aria-pressed=true],.chips [aria-pressed=true]{--glow:#5f97ff;--core:#123a68;background:var(--grain),var(--core);background-blend-mode:soft-light,normal;box-shadow:inset 0 0 0 1.5px var(--glow),inset 0 0 18px 1px var(--glow)}
.btn{display:block;width:100%;min-height:56px;padding:13px 18px;border-radius:28px;font-weight:600;text-align:center}
.row>.btn{padding-inline:10px}
.btn.main,.call i,.opt[aria-pressed=true],.dock [aria-pressed=true]{--glow:#ff6f1f;--core:radial-gradient(farthest-side,#ffc46b,#ff9c3c 75%);color:var(--dark);background:var(--shine) 17px 6px/25px 11px no-repeat,var(--grain),var(--core);background-blend-mode:normal,soft-light,normal}
.btn.line{--glow:#3f6da6;--core:#0a2c52}
.btn.slim{border-radius:22px;min-height:44px;padding:9px 14px;font-size:15px}
.stack{display:grid;gap:12px}.stack.wide{gap:22px}
.row{display:flex;gap:10px;align-items:center}.row>.btn{flex:1}
.back{display:inline-flex;width:auto;align-items:center;gap:6px;padding:9px 18px 9px 11px;margin:0 0 14px;position:relative;z-index:1}.back svg{width:22px;height:22px}
svg{display:block}

.hero{position:relative;margin:calc(-16px - env(safe-area-inset-top)) -16px 0}
.hero::after{content:"";position:absolute;inset:0;pointer-events:none;opacity:.22;background:var(--grain);-webkit-mask:linear-gradient(#000 70%,transparent);mask:linear-gradient(#000 70%,transparent)}
@media(min-width:600px){.hero::after{-webkit-mask:radial-gradient(closest-side,#000 70%,transparent);mask:radial-gradient(closest-side,#000 70%,transparent)}}
#sky{position:fixed;inset:0;z-index:-1;overflow:hidden;pointer-events:none;background:linear-gradient(#04172f,#07335c 45%,#0a4a7c)}
#sky::after{content:"";position:absolute;inset:0;opacity:.22;background:var(--grain)}
#sky svg{position:absolute;top:0;left:0}
.hero svg{width:100%;height:auto;overflow:visible}
.hero+div{margin-top:-6px;margin-bottom:20px}
.menu{display:grid;gap:12px}
.menu button{display:grid;grid-template-columns:40px 1fr auto;gap:14px;align-items:center;min-height:76px;padding:12px 20px 12px 18px;border-radius:30px}
.menu button:nth-child(4n+2){--glow:#86c787;--core:#123f52}.menu button:nth-child(4n+3){--glow:#f6b3ab;--core:#23385f}.menu button:nth-child(4n){--glow:#ff66a3;--core:#1f3263}
.menu svg{width:40px;height:40px}
.menu b{display:block;font-weight:600;font-size:18px;line-height:1.25}
.menu small{display:block;font-size:15px;color:var(--soft);line-height:1.35}
.tag{font-size:14px;font-weight:600;color:var(--peel);white-space:nowrap;flex:none}
.toy{--mid:#4f84e2;--edge:#5f97ff;--r:15px;position:relative;color:var(--ink);background:var(--grain),radial-gradient(farthest-side,#0b2f57 var(--a,30%),#17406f var(--b,58%),var(--mid) var(--c,88%),var(--edge) var(--d,106%));background-blend-mode:soft-light,normal;
-webkit-mask:linear-gradient(#000 0 0) center/calc(100% - 1.1*var(--r)) calc(100% - 1.1*var(--r)) no-repeat,radial-gradient(farthest-side,#000 96%,transparent) 0 0/calc(2*var(--r)) calc(2*var(--r)) round;mask:linear-gradient(#000 0 0) center/calc(100% - 1.1*var(--r)) calc(100% - 1.1*var(--r)) no-repeat,radial-gradient(farthest-side,#000 96%,transparent) 0 0/calc(2*var(--r)) calc(2*var(--r)) round}
.toy.pink{--mid:#c9558f;--edge:#ff66a3}.toy.green{--mid:#5f9f7f;--edge:#86c787}.toy.peach{--mid:#c08f95;--edge:#f6b3ab}
.hang{position:relative;padding-top:15px}
.hang>svg{position:absolute;top:0;left:50%;width:30px;height:20px;margin-left:-15px;z-index:1}
.call{display:block;width:100%;text-align:center;padding:30px 34px 32px}
.menu{margin-top:20px}
body:has(.ping) #app{padding-bottom:calc(180px + env(safe-area-inset-bottom))}
.call b{display:block;font:400 21px/1.2 "Dela Gothic One","Golos Text",sans-serif;margin:6px 0 14px;text-wrap:balance}
.call span{font-weight:600;font-size:15px}
.call i{font-style:normal;font-weight:600;display:inline-block;border-radius:24px;padding:12px 34px}
.call:focus-visible{filter:brightness(1.25)}
.talk{display:grid;grid-template-columns:clamp(52px,18.5vw,72px) 1fr clamp(52px,18.5vw,72px);gap:6px;align-items:center;margin:4px -8px 18px}
.talk p{background:radial-gradient(farthest-side,#17406f 40%,#2a6199);border-radius:22px;padding:12px 14px;text-align:center;font-weight:500;line-height:1.3;text-wrap:balance}
@media(max-width:360px){.talk p{font-size:15px;padding:10px}}
.pic{margin:0 0 14px}.pic>*{display:block;width:100%;max-width:420px;height:auto;margin:0 auto;aspect-ratio:390/190;overflow:visible}
.face{display:block;width:100%;height:auto;aspect-ratio:196/218}
.mission .face{width:104px;margin:0 auto}

.grid{--r:13px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));padding:20px 16px;gap:4px}
.cell{position:relative;aspect-ratio:1/1.12;padding:4px;display:grid;place-items:center;text-align:center;font-size:clamp(12px,3.65vw,15.5px);line-height:1.2;font-weight:500;border-radius:18px;background:#05203f59;hyphens:manual;overflow-wrap:break-word;color:var(--ink)}
.cell svg{position:absolute;inset:-3%;width:106%;height:106%;opacity:0;transform:scale(.8);transition:transform .28s var(--ease),opacity .16s}
.cell span{position:relative}
.cell[aria-pressed=true] svg{opacity:1;transform:none}
.cell[aria-pressed=true]{font-weight:600}
.cell.won{background:#05203f8c;box-shadow:inset 0 0 0 2px #fff0a0}
.note{border-radius:22px;padding:16px 18px;background:radial-gradient(farthest-side,#17406f 40%,#2a6199)}
.note.win{background:radial-gradient(farthest-side,#0f4a52 35%,#2f7a64 80%,#5fae7c 108%);color:var(--ink)}
.mission{--a:48%;--b:78%;--c:104%;--d:122%;padding:38px 38px 42px;min-height:250px;display:grid;align-content:center;gap:14px;text-align:center}

.mission p{font-size:22px;line-height:1.3;font-weight:500;text-wrap:balance}

.opt{display:flex;justify-content:space-between;align-items:center;gap:12px;width:100%;min-height:62px;padding:14px 22px;border-radius:31px;font-weight:500;font-size:18px}
.opt[aria-pressed=true]{font-weight:600}
.opt svg{width:26px;height:26px;flex:none}
.bar{display:grid;gap:6px}
.bar div{display:flex;justify-content:space-between;gap:12px}
.bar em{flex:none;font-style:normal;font-variant-numeric:tabular-nums;white-space:nowrap}
.bar i{display:block;height:14px;border-radius:7px;background:var(--lift);overflow:hidden}
.bar i::before{content:"";display:block;height:100%;width:var(--w);background:var(--soft);border-radius:7px}
.bar.top i::before{background:var(--peel)}.bar.top{font-weight:600}
textarea{display:block;width:100%;min-height:112px;resize:vertical;border:1.5px solid var(--line);background:var(--deep);border-radius:16px;padding:14px 16px;font-size:17px}
textarea::placeholder{color:#93b4d2}
.list{display:grid}.list>*{padding:14px 0;border-bottom:1px solid var(--line);overflow-wrap:anywhere}
.list>button{display:flex;justify-content:space-between;gap:12px;align-items:center;width:100%;min-height:52px}
.pick{display:flex;gap:6px;align-items:center}.list>.pick{padding:0}.pick>button:first-child{flex:1;display:flex;justify-content:space-between;gap:12px;align-items:center;min-height:52px;padding:14px 0}
.pen{flex:none;width:44px;height:44px;margin-right:-8px;display:grid;place-items:center;border-radius:22px;color:var(--soft)}.pen svg{width:24px;height:24px}
.edit label{display:grid;gap:6px}
.edit textarea{--glow:#5f97ff;--core:#123a68;min-height:0;resize:none;overflow:hidden;border:0;background:var(--grain),var(--core);background-blend-mode:soft-light,normal;box-shadow:inset 0 0 0 1.5px var(--glow),inset 0 0 18px 1px var(--glow);font-weight:500;font-size:18px;line-height:1.35}
.edit .one{border-radius:31px;padding:18px 22px}
.edit .card{--glow:#ff66a3;--core:#1f3263;border-radius:30px;padding:24px 22px;font-size:20px;text-align:center}
.listen{flex:none;width:56px;height:56px;border-radius:50%;display:grid;place-items:center;color:var(--peel);background:var(--grain),#0a2c52;background-blend-mode:soft-light,normal;box-shadow:inset 0 0 0 1.5px #ff8e2e,inset 0 0 14px 1px #ff8e2e80}.listen svg{width:26px;height:26px}
.row>.opt{flex:1;width:auto}.opt b{display:block;font-weight:600;line-height:1.25}.opt small{display:block;font-size:15px;font-weight:400;opacity:.85}
.player{display:grid;gap:12px;padding:12px;border-radius:26px;background:var(--grain),#0a2c52;background-blend-mode:soft-light,normal;box-shadow:inset 0 0 0 1.5px #3f6da6}
.player iframe{display:block;width:100%;aspect-ratio:16/9;border:0;border-radius:16px;background:#04172f}.player p{padding:0 6px}
.song{display:flex;align-items:center;justify-content:space-between;gap:12px}.like{flex:none;width:48px;height:48px;border-radius:50%;display:grid;place-items:center;color:#ff8fbb;background:var(--grain),#1f3263;background-blend-mode:soft-light,normal;box-shadow:inset 0 0 0 1.5px #ff66a3,inset 0 0 12px 1px #ff66a370}.like svg{width:26px;height:26px;fill:none}.like[aria-pressed=true] svg{fill:currentColor}
.chips.in{flex-wrap:wrap;margin:0;padding:0;overflow:visible}
.opt:disabled small{opacity:1}
.cert{background:var(--paper);color:var(--dark);border-radius:22px;padding:26px 20px 24px;text-align:center;display:grid;gap:10px;box-shadow:inset 0 0 0 6px var(--paper),inset 0 0 0 8px #c98f2c,inset 0 0 0 12px var(--paper),inset 0 0 0 13px #c98f2c}
.cert .pic{margin:0;padding:6px;border-radius:14px;overflow:hidden;background:linear-gradient(#04172f,#0a4a7c)}.cert .pic>*{overflow:hidden}.cert .big{font-size:26px;overflow-wrap:anywhere}.cert b{font-weight:600}.cert small{font-size:14px;color:#6b4a2a}.cert .row{justify-content:space-between;text-align:left;margin-top:8px;padding:0 6px}.cert .row>:last-child{text-align:right}
.comic{background:#fff4dc;padding:10px;margin:0 -6px;border-radius:8px;display:grid;gap:10px}
.ends{justify-content:space-between}.ends>.btn{flex:none}
.frame{margin:0;position:relative;background:#fffaf0;color:#140b10;border:4px solid #140b10;border-radius:4px;overflow:hidden;display:grid}
.frame img{display:block;width:100%;height:auto;aspect-ratio:390/250;object-fit:cover;background:#0b2f57}
.frame figcaption{background:#fff0a0;border-bottom:4px solid #140b10;padding:7px 12px;font-weight:600;font-size:16px;line-height:1.25}
.frame p{position:relative;margin:-14px 10px 10px;padding:10px 14px 11px;background:#fff;border:3.5px solid #140b10;border-radius:22px;font-weight:500;font-size:17px;line-height:1.3;overflow-wrap:anywhere}
.frame p::before{content:"";position:absolute;left:var(--at);top:-14px;width:18px;height:18px;margin-left:-9px;background:#fff;border:solid #140b10;border-width:3.5px 0 0 3.5px;transform:rotate(45deg) skew(12deg,12deg)}
.frame p b{display:block;font-size:14px;color:#b3261e;font-weight:600}
.clock{display:grid;justify-items:center;gap:4px;text-align:center;border-radius:22px;padding:14px 14px 16px;margin:14px 0 4px;background:radial-gradient(farthest-side,#17406f 40%,#2a6199)}
.clock b{font:400 clamp(30px,10.5vw,44px)/1.15 "Dela Gothic One","Golos Text",sans-serif;color:var(--peel);display:flex;justify-content:center}.clock i{font-style:normal;width:.88em}.clock .dots{width:.4em}
.clock b.last{color:var(--ink)}.clock span{font-weight:600}.clock small{font-size:14px;color:var(--soft)}.clock p{margin:8px 0 2px}.clock .row{justify-content:center}
.clock.done{background:radial-gradient(farthest-side,#0f4a52 35%,#2f7a64 80%,#5fae7c 108%)}.clock .year{font:400 25px/1.2 "Dela Gothic One","Golos Text",sans-serif;text-wrap:balance}
.finds{display:flex;flex-wrap:wrap;gap:8px}.finds span{border-radius:16px;padding:6px 14px;font-size:15px;font-weight:600;background:#ffffff14;color:var(--soft)}.finds .on{background:var(--peel);color:#140b10}
.steps{display:flex;justify-content:center;gap:8px}.steps i{width:9px;height:9px;border-radius:5px;background:var(--line)}.steps i.on{width:26px;background:var(--peel)}
.wrap{overflow-wrap:anywhere}a{color:var(--peel)}
.seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;background:var(--deep);border-radius:27px;padding:4px}
.seg button{min-height:46px;border-radius:23px;text-align:center;font-weight:500;font-size:16px;color:var(--soft)}
.seg [aria-pressed=true]{color:var(--ink);font-weight:600}
.chips{display:flex;gap:4px;overflow-x:auto;margin:0 -16px;padding:4px 16px;scrollbar-width:none}
.chips::-webkit-scrollbar{display:none}
.chips button{flex:none;min-height:44px;padding:0 16px;border-radius:22px;font-weight:500;color:var(--soft)}
.chips [aria-pressed=true]{color:var(--ink)}
.count{font-size:64px;line-height:1;font-variant-numeric:tabular-nums}
.switch{display:flex;padding:0;align-items:center;justify-content:space-between;width:100%;min-height:52px;gap:12px}
.switch::after{content:"";flex:none;width:52px;height:32px;border-radius:16px;background:radial-gradient(circle at 16px 16px,#17406f 4px,#5f97ff 11px,transparent 12px) var(--deep);box-shadow:inset 0 0 0 1.5px #3f6da6}
.switch[aria-checked=true]::after{background:radial-gradient(circle at 36px 16px,#fff3c4 3px,#ffb04d 11px,transparent 12px) #a8480c;box-shadow:inset 0 0 0 1.5px #ff8e2e}
.tabs{position:fixed;inset:auto 0 0;z-index:3;display:flex;justify-content:center;padding:36px 16px calc(16px + env(safe-area-inset-bottom));background:linear-gradient(#04172f00,#04172fd9 62%);pointer-events:none}
.dock{display:flex;gap:4px;padding:6px;border-radius:34px;background:var(--grain),#05203f;background-blend-mode:soft-light,normal;box-shadow:inset 0 0 0 1.5px #3f6da6,inset 0 0 18px 1px #3f6da6,0 10px 20px #020d1cb0;pointer-events:auto}
.dock button{display:flex;gap:8px;align-items:center;min-height:54px;padding:0 24px 0 18px;border-radius:27px;font-weight:600;color:var(--soft)}
.dock svg{width:28px;height:28px}
.ping{position:fixed;left:16px;right:16px;width:calc(100% - 32px);bottom:calc(16px + env(safe-area-inset-bottom));max-width:528px;margin:auto;z-index:2;filter:drop-shadow(0 8px 14px #020d1cb0)}
.hastabs .ping{bottom:calc(94px + env(safe-area-inset-bottom))}
#toast{position:fixed;left:16px;right:16px;top:calc(16px + env(safe-area-inset-top) + var(--tg-content-safe-area-inset-top,0px));max-width:528px;margin:auto;background:var(--paper);color:var(--dark);border-radius:14px;padding:14px 18px;font-weight:500;z-index:9;opacity:0;transform:translateY(-12px);pointer-events:none;transition:opacity .2s,transform .3s var(--ease)}
#toast.on{opacity:1;transform:none}
@media(hover:hover) and (pointer:fine){.list button:hover{background:#ffffff0a}.menu button:hover,.btn:hover,.opt:hover{filter:brightness(1.07)}}
@media(prefers-reduced-motion:reduce){*{transition-duration:.01ms!important}button:active{transform:none}}
</style>
</head>
<body>
<div id="sky" aria-hidden="true"></div>
<main id="app"><p class="soft">Открываем игры…</p></main>
<div id="nav"></div>
<div id="toast" role="status" aria-live="polite"></div>
<script>
{
'use strict';
const app = document.getElementById('app'), nav = document.getElementById('nav'), toastEl = document.getElementById('toast');
const query = new URLSearchParams(location.search);
// Подпись Telegram читаем из адреса сами: вход работает, даже если их скрипт не загрузился.
const initData = new URLSearchParams(location.hash.slice(1)).get('tgWebAppData') || '';
let S = null, C = null, tg = null, busy = false, seq = 0, lastKey = '';
let screen = 'home', tab = 'play', panel = 'guess', deck = '', year = '', compassAt = 0, choice = '', edit = null, textsOf = '';
let trackStep = '', trackNode = null, picks = null, report = '';
if (query.get('go') === 'track') screen = 'track';
if (query.get('go') === 'agency') screen = 'agency';
let comicAt = 0, comicSeen = false, orderOf = '';
try { comicSeen = !!localStorage.getItem('artumi-comic'); } catch (e) {}
let dept = '', aim = '', orderTo = 'all', orderPush = true, caseId = '', seenOrder = '', seenCase = '';
try { seenOrder = localStorage.getItem('artumi-order') || ''; seenCase = localStorage.getItem('artumi-case') || ''; } catch (e) {}
let justDone = false, sure = false, offline = false, fatal = '';
const draft = { music: '', wish: '', song: '', link: '', code: '', cipher: '', santa: '', result: '' };
try { Object.assign(draft, JSON.parse(sessionStorage.getItem('artumi-draft') || '{}')); } catch (e) {}
const keepDraft = () => { try { sessionStorage.setItem('artumi-draft', JSON.stringify(draft)); } catch (e) {} };

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const k in props || {}) {
    if (props[k] == null || props[k] === false && !k.startsWith('aria')) continue;
    if (k === 'on') el.addEventListener('click', props[k]);
    else if (k === 'w') el.style.setProperty('--w', props[k] + '%');
    else el.setAttribute(k, props[k] === true && !k.startsWith('aria') ? '' : props[k]);
  }
  el.append(...kids.flat(3).filter(x => x != null && x !== false));
  return el;
}
const svg = (box, body) => { const t = document.createElement('template'); t.innerHTML = '<svg viewBox="' + box + '" aria-hidden="true">' + body + '</svg>'; return t.content.firstChild; };
// Девять форм, по одной на клетку бинго. Середина у всех широкая: в ней до пяти строк текста.
// Форма: сколько лучей, их длина, вид волны (0 плавная, 1 фестоны, 2 острая) и насколько основа квадратная.
const FORMS = [[0, 0, 0, 2.3], [6, .085, 0, 2.3], [12, .07, 1, 3.4], 'M50 14C68 14 79 23 83 38C86 50 86 62 95 74C100 82 96 90 86 90H64C63 95 57 98 50 98S37 95 36 90H14C4 90 0 82 5 74C14 62 14 50 17 38C21 23 32 14 50 14z',
  [8, .1, 1, 2.7], [18, .075, 2, 2.3], 'M50 14C78 14 98 29 98 50C98 71 80 81 63 86C56 88 53 92 50 98C47 92 44 88 37 86C20 81 2 71 2 50C2 29 22 14 50 14z', [4, .1, 1, 3.2], [0, 0, 0, 1.55]
].map(f => {
  if (typeof f === 'string') return f;
  const [n, amp, wave, pow] = f, pts = [];
  for (let k = 0; k < 180; k++) {
    const a = k / 90 * Math.PI, t = n * a, c = Math.cos(a), d = Math.sin(a);
    const w = wave === 1 ? 2 * Math.abs(Math.cos(t / 2)) - 1 : wave === 2 ? 1 - 2 * Math.acos(Math.cos(t)) / Math.PI : Math.cos(t);
    const r = (1 + amp * w) / Math.pow(Math.pow(Math.abs(c), pow) + Math.pow(Math.abs(d), pow), 1 / pow);
    pts.push([r * d, -r * c]);
  }
  const mx = Math.max(...pts.map(p => Math.abs(p[0]))), my = Math.max(...pts.map(p => Math.abs(p[1])));
  return 'M' + pts.map(p => (50 + p[0] / mx * 48).toFixed(1) + ' ' + (56 + p[1] / my * 42).toFixed(1)).join('L') + 'z';
});
const flat = i => '<path d="M43 6h14l2 9H41z" fill="url(#t-gold)"/><path d="' + FORMS[i % 9] + '" fill="url(#t-' + ['pink', 'blue', 'green', 'peach'][i % 4] + '-w)"/>';
const stroke = body => '<g fill="none" stroke="#ff8e2e" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">' + body + '</g>';
const ICON = {
  play: '<path d="M20 6l4 9 10 1-7.500 7 2 10-8.500-5-8.500 5 2-10L6 16l10-1z"/>',
  desk: '<path d="M6 12h5.500M18.500 12H34M6 20h16.500M29.500 20H34M6 28h3.500M16.500 28H34"/><circle cx="15" cy="12" r="3.500"/><circle cx="26" cy="20" r="3.500"/><circle cx="13" cy="28" r="3.500"/>',
  bingo: '<rect x="6" y="6" width="28" height="28" rx="5"/><path d="M15.3 6v28M24.700 6v28M6 15.300h28M6 24.700h28"/>',
  mission: '<rect x="5" y="10" width="30" height="21" rx="4"/><path d="M6 13l14 10 14-10"/>',
  round: '<path d="M7 33V21h7v12M16.500 33V8h7v25M26 33V15h7v18M4 33h32"/>',
  guess: '<circle cx="18" cy="22" r="13"/><circle cx="18" cy="22" r="6"/><path d="M18 22L33 7M27.500 7.500V13H33"/>',
  track: '<circle cx="20" cy="23" r="12.500"/><path d="M20 4v6.500M7.500 23h25M20 10.500c-7 6-7 19 0 25M20 10.500c7 6 7 19 0 25M10 16.500h20M10 29.500h20"/>',
  music: '<circle cx="12" cy="29" r="5"/><circle cx="29" cy="26" r="5"/><path d="M17 29V10l17-4v20"/>',
  wish: '<path d="M20 33S6 25 6 15.500C6 7 16.500 5.500 20 13c3.500-7.500 14-6 14 2.500C34 25 20 33 20 33z"/>',
  agency: '<path d="M7 27c0-12 6-19 14-19 6 0 9 4 11 11l-5-1c1 3 2 6 2 9M5 27h26v6H5z"/><circle cx="33" cy="22" r="3"/>',
  case: '<path d="M6 11h11l4 5h13v18H6z"/><path d="M13 23h14M13 28h9"/>',
  story: '<rect x="6" y="6" width="28" height="28" rx="3"/><path d="M6 20h28M22 6v14M16 20v14"/>',
  fav: '<path d="M12 6h16v10a8 8 0 0 1-16 0zM12 9H6c0 6 2 8 6 8M28 9h6c0 6-2 8-6 8M20 24v6M13 34h14l-2-4H15z"/>',
  compass: '<circle cx="20" cy="20" r="14.500"/><path d="M26 14l-3.500 8.500L14 26l3.500-8.500z"/>'
};
const icon = n => svg('0 0 40 40', stroke(ICON[n]));
const check = () => svg('0 0 24 24', '<path d="M4 12.500l5.500 5.500L20 7" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>');
// Ёлочные игрушки на главном экране. Каждая висит от точки 0,0: колпачок там, где кончается нитка.
const TOY = {
  ball: '<ellipse cy="40" rx="48" ry="40"/>',
  star: '<path d="M-6.3 8.5Q0.0 0.0 6.3 8.5L10.1 13.7Q17.5 23.7 29.8 25.1L36.2 25.8Q46.8 27.0 42.5 36.7L39.9 42.7Q35.0 54.0 39.9 65.3L42.5 71.3Q46.8 81.0 36.2 82.2L29.8 82.9Q17.5 84.3 10.2 94.3L6.3 99.5Q0.0 108.0 -6.3 99.5L-10.1 94.3Q-17.5 84.3 -29.8 82.9L-36.2 82.2Q-46.8 81.0 -42.5 71.3L-39.9 65.3Q-35.0 54.0 -39.9 42.7L-42.5 36.7Q-46.8 27.0 -36.2 25.8L-29.8 25.1Q-17.5 23.7 -10.2 13.7z"/>',
  cone: '<path d="M-22 0H22A13 13 0 0 1 32 24A13 13 0 0 1 32 48A13 13 0 0 1 25 71A12 12 0 0 1 14 91A15 15 0 0 1-14 91A12 12 0 0 1-25 71A13 13 0 0 1-32 48A13 13 0 0 1-32 24A13 13 0 0 1-22 0z"/>',
  drop: '<path d="M0 0C30 0 50 16 50 36C50 56 32 62 19 68C11 72 11 78 19 82C32 88 40 96 40 108C40 124 20 130 11 140C6 146 4 156 2 164Q0 168-2 164C-4 156-6 146-11 140C-20 130-40 124-40 108C-40 96-32 88-19 82C-11 78-11 72-19 68C-32 62-50 56-50 36C-50 16-30 0 0 0z"/>'
};
const toy = (kind, color, x, y, k, thread, solid) => '<path d="M' + x + ' 0V' + (y - 9 * k) + '" stroke="#f3e6c0" stroke-width="1.6" opacity="' + (thread || 1) + '"/>' +
  '<g transform="translate(' + x + ' ' + y + ') scale(' + k + ')"><g fill="url(#t-' + color + ')" opacity="' + (solid || .9) + '">' + TOY[kind] + '</g>' +
  '<path d="M-7-10H7L9 3H-9z" fill="url(#t-gold)" stroke="url(#t-gold)" stroke-width="2" stroke-linejoin="round"/></g>';
const glow = (id, edge, mid, wide) => '<radialGradient id="t-' + id + '" r=".56"><stop stop-color="#0b2f57"/><stop offset="' + (wide ? .6 : .22) + '" stop-color="#143a63"/><stop offset="' + (wide ? .86 : .66) + '" stop-color="' + mid + '"/><stop offset="1" stop-color="' + edge + '"/></radialGradient>';
const spark = (x, y, k) => '<path transform="translate(' + x + ' ' + y + ') scale(' + k + ')" d="M0-14Q1-1 14 0Q1 1 0 14Q-1 1-14 0Q-1-1 0-14z"/>';
const DEFS = '<defs>' + glow('blue', '#5f97ff', '#4f84e2') + glow('green', '#86c787', '#69a883') + glow('pink', '#ff66a3', '#d65c9a') + glow('peach', '#f6b3ab', '#cb9a9c') +
  // то же с широкой тёмной серединой: под текст в клетках бинго
  glow('blue-w', '#5f97ff', '#4f84e2', 1) + glow('green-w', '#86c787', '#69a883', 1) + glow('pink-w', '#ff66a3', '#d65c9a', 1) + glow('peach-w', '#f6b3ab', '#cb9a9c', 1) +
  '<linearGradient id="t-gold" x2="1" y2="1"><stop stop-color="#a86a12"/><stop offset=".45" stop-color="#f4d58a"/><stop offset=".6" stop-color="#c98f2c"/><stop offset="1" stop-color="#8f5a10"/></linearGradient></defs>';
const hero = () => h('div', { class: 'hero' }, svg('0 0 390 262',
  '<g fill="#3f7fb5" opacity=".45">' + spark(24, 206, 1) + spark(158, 226, .8) + spark(262, 214, .55) + spark(372, 176, .8) + spark(118, 30, .5) + spark(300, 24, .6) + '</g>' +
  toy('drop', 'blue', 112, 34, 1.02) + toy('ball', 'peach', 292, 44, 1) +
  toy('cone', 'green', 34, 104, .98) + toy('star', 'pink', 206, 112, 1.12) + toy('drop', 'green', 342, 118, .8)));
// Дальний ряд под контентом: он не прокручивается, поэтому страница едет над ним. Игрушки держатся у краёв, где меньше текста.
// Строка: игрушка, цвет, отступ от левого (или, если минус, от правого) края, высота в долях экрана, размер.
const FAR = [
  ['cone', 'green', -10, .36, .85], ['star', 'pink', 0, .45, .55], ['drop', 'blue', -16, .56, .85],
  ['drop', 'green', 0, .63, .62], ['ball', 'peach', -8, .79, .85], ['cone', 'blue', 2, .85, .7]
];
let skyW = 0, skyH = 0;
function sky() {
  const w = innerWidth, hh = Math.max(skyW === w ? skyH : 0, innerHeight); // клавиатура уменьшает окно, фон при этом не прыгает
  if (w === skyW && hh === skyH) return;
  skyW = w; skyH = hh;
  // На широком экране по бокам от колонки пусто: там свой ряд, гуще.
  const side = (w - 560) / 2, kinds = ['drop', 'star', 'ball', 'cone'], colors = ['blue', 'pink', 'peach', 'green'];
  const list = side > 100 ? [] : FAR.map(([kind, color, x, y, k]) => [kind, color, x < 0 ? w + x : x, y * hh, k]);
  for (let i = 0, x = 60; x < side - 40; i++, x += 110) [x, w - x].forEach((at, right) => {
    const n = i + right * 2;
    list.push([kinds[n % 4], colors[n % 4], at, hh * (.08 + (n * 37 % 50) / 100), 1.1], [kinds[(n + 2) % 4], colors[(n + 1) % 4], at + 40, hh * (.5 + (n * 23 % 32) / 100), .95]);
  });
  // Верхняя игрушка непрозрачная, к самой нижней плавно до 60%.
  const ys = list.map(t => t[3]), top = Math.min(...ys), drop = Math.max(...ys) - top || 1;
  list.sort((a, b) => b[3] - a[3]);
  const dots = Array.from({ length: Math.round(w * hh / 26000) }, (_, i) => spark(Math.round((i * .7549 + .1) % 1 * w), Math.round((i * .5698 + .2) % 1 * hh), .4 + i % 3 * .25)).join('');
  const el = svg('0 0 ' + w + ' ' + hh, DEFS + '<g fill="#5a9bd0" opacity=".35">' + dots + '</g>' +
    list.map(t => '<g opacity="' + (1 - .4 * (t[3] - top) / drop).toFixed(2) + '">' + toy(t[0], t[1], t[2], t[3], t[4], side > 100 ? .8 : .3, 1) + '</g>').join(''));
  el.setAttribute('width', w); el.setAttribute('height', hh);
  document.getElementById('sky').replaceChildren(el);
}
sky();
addEventListener('resize', sky);

// Маскоты приложения, ведущие вечера: sasha и kolya. Настроение: calm, joy или wink.
const MASCOT = (() => {
  const ink = 'stroke="#140b10" stroke-linecap="round" stroke-linejoin="round"';
  const line = (d, w) => '<path d="' + d + '" fill="none" ' + ink + ' stroke-width="' + (w || 5) + '"/>';
  const shape = (d, fill, w) => '<path d="' + d + '" fill="' + fill + '" ' + ink + ' stroke-width="' + (w || 6) + '"/>';
  // Кудри: круги сначала обводятся все вместе, потом заливаются, и контур получается общий.
  const curls = (list, fill) => '<g fill="#140b10">' + list.map(c => '<circle cx="' + c[0] + '" cy="' + c[1] + '" r="' + (c[2] + 5.5) + '"/>').join('') + '</g><g fill="' + fill + '">' +
    list.map(c => '<circle cx="' + c[0] + '" cy="' + c[1] + '" r="' + c[2] + '"/>').join('') + '</g>';
  const ringlet = (x, y, r, t) => '<path transform="translate(' + x + ' ' + y + ') rotate(' + (t || 0) + ') scale(' + r / 10 + ')" d="M-9 2C-8-8 7-9 8 0C8 7-3 8-3 1C-2-3 3-2 2 1" fill="none" ' + ink + ' stroke-width="' + 32 / r + '"/>';
  const face = 'M56 122C54 180 88 216 124 216C160 216 194 180 192 122C191 84 166 68 124 68C82 68 57 84 56 122Z';
  const eye = (x, y, look, mood, right) => {
    if (mood === 'joy' || mood === 'wink' && right) return line('M' + (x - 17) + ' ' + (y + 6) + 'Q' + x + ' ' + (y - 18) + ' ' + (x + 17) + ' ' + (y + 6), 7);
    return '<ellipse cx="' + x + '" cy="' + y + '" rx="19" ry="17" fill="#fff4dc" ' + ink + ' stroke-width="4"/>' +
      '<ellipse cx="' + (x + look * 6) + '" cy="' + (y + 1) + '" rx="12.500" ry="14.500" fill="#140b10"/><circle cx="' + (x + look * 6 + 4) + '" cy="' + (y - 5) + '" r="4" fill="#fff4dc"/>' +
      '<circle cx="' + (x + look * 6 - 4) + '" cy="' + (y + 7) + '" r="2" fill="#fff4dc"/>' + line('M' + (x - 21) + ' ' + (y - 6) + 'Q' + x + ' ' + (y - 24) + ' ' + (x + 21) + ' ' + (y - 6), 7);
  };
  // Пока идёт квест, у ведущих шапки Санты и уши эльфов.
  let dressed = false;
  const elfEar = shape('M64 122C46 96 22 84 4 86C10 112 26 146 62 158Z', '#fb9a76', 6) + '<path d="M52 122C40 108 28 100 18 98" fill="none" stroke="#ffd2b0" stroke-width="5" stroke-linecap="round"/>' + line('M28 108C38 122 44 130 54 142', 3.5);
  const base = look => (dressed ? elfEar + '<g transform="matrix(-1 0 0 1 248 0)">' + elfEar + '</g>' : shape('M58 128C40 116 32 132 38 148C42 160 54 162 62 154Z', '#fb9a76', 6) + shape('M190 128C208 116 216 132 210 148C206 160 194 162 186 154Z', '#fb9a76', 6) +
    line('M46 134Q54 138 50 148', 3.5) + line('M202 134Q194 138 198 148', 3.5)) +
    shape(face, '#ffab86', 0) + '<path d="M192 122C194 180 160 216 124 216C112 216 101 212 91 206C140 206 172 170 172 84C186 92 192 104 192 122Z" fill="#f77a5a"/>' +
    '<path d="M62 112C58 150 68 180 88 200" fill="none" stroke="#ffe39a" stroke-width="7" stroke-linecap="round"/>' +
    '<circle cx="78" cy="161" r="14" fill="#f4503f" opacity=".75"/><circle cx="170" cy="161" r="14" fill="#f4503f" opacity=".75"/>';
  const nose = '<path d="M116 156l7-9-2 11 9-10-3 11 6-6" fill="none" stroke="#e23c2c" stroke-width="3.500" stroke-linecap="round" stroke-linejoin="round"/>';
  const mouth = (y, mood) => mood === 'sad' ? line('M106 ' + (y + 9) + 'Q124 ' + (y - 8) + ' 143 ' + (y + 9), 5) : mood === 'doubt' ? line('M108 ' + (y + 5) + 'L141 ' + (y - 4), 5) : mood === 'calm' ? line('M106 ' + y + 'Q124 ' + (y + 13) + ' 143 ' + (y - 3), 5) :
    '<path d="M101 ' + (y - 3) + 'Q124 ' + (y + 5) + ' 147 ' + (y - 3) + 'Q143 ' + (y + 20) + ' 124 ' + (y + 20) + 'Q105 ' + (y + 20) + ' 101 ' + (y - 3) + 'Z" fill="#7c1522" ' + ink + ' stroke-width="5"/><path d="M106 ' + y + 'Q124 ' + (y + 6) + ' 142 ' + y + 'L140 ' + (y + 6) + 'Q124 ' + (y + 11) + ' 108 ' + (y + 6) + 'Z" fill="#fff4dc"/>';
  const shine = d => '<path d="' + d + '" fill="none" stroke="#fff0a0" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>';
  const dots = '<pattern id="h" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><circle cx="2.500" cy="2.500" r="1.150" fill="#a3232b"/></pattern>';

  function sasha(mood) {
    const gold = '#e6ad55';
    return base(1) +
      // борода и усы
      '<path d="M58 146C62 186 92 217 124 217C156 217 187 186 190 146C182 164 172 172 160 172C148 160 134 164 124 168C114 164 100 160 88 172C76 172 66 164 58 146Z" fill="#c27a38"/>' +
      '<g fill="none" stroke="#8d4d20" stroke-width="3.500" stroke-linecap="round"><path d="M74 182l5 8M88 196l4 8M108 204l2 7M138 204l-1 7M158 196l-4 8M173 182l-5 8M100 172l-6 5M148 172l6 5"/></g>' +
      line(face, 7) + eye(96, 130, 1, mood) + eye(151, 130, 1, mood, true) +
      (mood === 'sad' ? line('M74 112Q90 106 108 93', 9) + line('M140 93Q158 106 175 112', 9) : line('M76 107Q92 95 112 104', 9) + line(mood === 'doubt' ? 'M137 96Q156 80 174 96' : 'M137 104Q156 95 172 107', 9)) + nose + mouth(181, mood) +
      curls([[62,88,17],[76,66,20],[98,52,22],[124,45,23],[150,51,22],[173,65,20],[187,88,17]], gold) +
      '<path d="M54 92C70 100 84 84 92 74C106 90 118 80 124 70C134 88 152 86 160 74C168 88 180 98 194 92L186 66L124 40L62 66Z" fill="' + gold + '"/>' +
      line('M56 98C72 102 84 86 92 75C104 90 118 82 124 70C134 88 150 88 160 75C168 88 180 102 193 98', 6) +
      ringlet(74, 72, 11, 10) + ringlet(176, 70, 11, 200) + ringlet(148, 58, 10, 120) + shine('M88 48q8-10 11 0t10 0t10 0') + '<circle cx="132" cy="44" r="4" fill="#fff0a0"/>';
  }
  function kolya(mood) {
    const gold = '#f3ad48', dark = '#d17f2e';
    return base(-1) +
      '<path d="M64 160C70 194 98 217 124 217C150 217 178 194 184 160C176 178 164 184 154 182C146 170 134 168 124 173C114 168 102 170 94 182C84 184 72 178 64 160Z" fill="#e39a45"/>' +
      '<g fill="none" stroke="#b8662a" stroke-width="3.500" stroke-linecap="round"><path d="M108 203l3 7M124 206v7M140 203l-3 7M76 184l3 5M172 184l-3 5M84 194l3 4M164 194l-3 4"/></g>' +
      line(face, 7) + eye(94, 134, -1, mood, true) + eye(153, 134, -1, mood) +
      line('M74 104Q92 97 110 107', 9) + line('M138 107Q156 97 174 104', 9) +
      '<g ' + ink + ' stroke-width="6" fill="#bfe4ff" fill-opacity=".14"><rect x="66" y="112" width="53" height="45" rx="17"/><rect x="129" y="112" width="53" height="45" rx="17"/></g>' + line('M119 130Q124 125 129 130', 6) + line('M66 126L57 122M182 126L191 122', 6) +
      '<path d="M75 146l14-26M83 150l10-18M139 146l14-26" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" opacity=".7"/>' +
      nose.replace('<path', '<path transform="translate(1 9)"') + mouth(186, mood) +
      shape('M126 30C112 14 84 20 74 32C54 34 40 54 42 72C30 86 36 106 46 112C44 124 50 134 58 136C56 122 60 114 70 110C68 98 78 92 90 92C94 80 108 82 114 72C122 68 126 60 126 52C130 62 132 68 140 72C146 82 158 80 162 92C174 92 182 98 180 110C190 114 194 124 191 136C200 134 206 124 204 112C214 106 218 86 208 72C210 54 196 36 176 32C164 18 140 16 126 30Z', gold, 7) +
      '<path d="M50 106C46 92 58 86 56 74C70 76 70 88 62 98C58 104 56 112 56 122ZM200 106C204 92 192 86 194 74C180 76 180 88 188 98C192 104 194 112 194 122Z" fill="' + dark + '"/>' +
      line('M126 54C120 46 128 38 126 30', 5) + line('M78 88C80 74 96 76 100 60', 4) + line('M174 88C172 74 156 76 152 60', 4) +
      shine('M66 58q8-14 13-2t12-8t11-4') + '<circle cx="114" cy="38" r="4" fill="#fff0a0"/>';
  }
  // Сценки над играми: те же лица, рядом предмет из игры. Поле 390 на 190.
  const put = (body, x, y, k, t) => '<g transform="translate(' + x + ' ' + y + ') rotate(' + (t || 0) + ') scale(' + (k || 1) + ')">' + body + '</g>';
  const headAt = (who, mood, x, y, k, t) => put(put(art[who](mood), -124, -113), x, y, k || .7, t);
  const box = (x, y, w, h, rx, fill, sw) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + rx + '" fill="' + fill + '" ' + ink + ' stroke-width="' + (sw || 4.5) + '"/>';
  const grip = (x, y, t) => put([0, 1, 2, 3].map(i => box(-13 + (i % 3 ? 3 : 0), -23 + i * 11.5, 27, 12, 6, '#ffab86', 3.5)).join(''), x, y, 1, t);
  const star = (x, y, k) => put('<path d="M0-14Q1.500-1.500 14 0Q1.500 1.500 0 14Q-1.500 1.500-14 0Q-1.500-1.500 0-14z" fill="#fff0a0"/>', x, y, k);
  const scenes = {
    bingo: () => headAt('sasha', 'joy', 82, 86, .72, -7) + headAt('kolya', 'wink', 308, 86, .72, 7) +
      put(box(-64, -72, 128, 146, 16, '#5f97ff', 5) + [0, 1, 2, 3, 4, 5, 6, 7, 8].map(i => {
        const x = -53 + i % 3 * 37, y = -60 + Math.floor(i / 3) * 42, on = i % 4 === 0;
        return box(x, y, 32, 36, 8, on ? '#ff9c3c' : '#123a68', 3) + (on ? line('M' + (x + 9) + ' ' + (y + 19) + 'l5 6l10-13', 4.5) : '');
      }).join(''), 195, 92, 1, -4) + grip(130, 112, -4) + put(grip(0, 0), 261, 106, 1, 176) + star(138, 20, .8) + star(254, 14, 1.1) + star(20, 30, .7) + star(372, 34, .8),
    mission: () => headAt('sasha', 'wink', 128, 88, .76, -4) +
      put(box(-62, -42, 124, 88, 10, '#ffe2bd', 5) + line('M-60 42L-14 4M60 42L14 4', 4) + shape('M-60-38L0 14L60-38Z', '#f6b3ab', 4.5) +
        '<circle cy="10" r="17" fill="#ff5a4d" ' + ink + ' stroke-width="4.500"/>' + '<path d="M0 18S-9 12-9 6C-9 1-3 0 0 5C3 0 9 1 9 6C9 12 0 18 0 18z" fill="#fff4dc"/>', 268, 92, 1, 8) +
      grip(207, 104, 8) + put(box(-6.5, -30, 13, 40, 6.5, '#ffab86', 4) + box(-17, 2, 34, 27, 12, '#ffab86', 4) + line('M-6 10v9M4 10v9', 3), 129, 146, 1, 4) +
      star(212, 26, 1.1) + star(344, 24, .8) + star(352, 150, .9) + star(50, 24, .8),
    round: () => headAt('sasha', 'joy', 74, 92, .72, -4) + headAt('kolya', 'calm', 318, 94, .72, 5) +
      shape('M154 22H236Q258 22 258 44V88Q258 110 236 110H188L158 132L164 110H154Q134 110 134 88V44Q134 22 154 22Z', '#ff9c3c', 5) +
      line('M180 56Q180 42 196 42Q212 42 212 56Q212 66 196 71V80', 9) + '<circle cx="196" cy="94" r="5.500" fill="#140b10"/>' +
      put(box(-8, 0, 16, 64, 7, '#2a6199', 4.5) + '<circle cy="-8" r="17" fill="#f6b3ab" ' + ink + ' stroke-width="4.500"/>' + line('M-11-14L5 4M-3-20L13-3M11-15L-6 4', 2.2) + box(-13, 4, 26, 8, 4, '#f4d58a', 3.5), 138, 126, 1, 34) + put(grip(0, 0, 0), 120, 153, .8, 34) +
      star(124, 14, .9) + star(272, 22, 1) + star(20, 22, .7) + star(376, 24, .7)
  };
  const bald = { sasha, kolya }, art = {};
  Object.keys(bald).forEach(who => { art[who] = mood => bald[who](mood) + (dressed ? put(santaCap, who === 'sasha' ? 128 : 126, 46, 1.12, -5) : ''); });
  // Комикс агентства: кадры 390 на 250. Каждый возвращает [фон, рисунок], слова живут в разметке, а не на картинке.
  const dot = (x, y, r, fill, sw) => '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + fill + '" ' + ink + ' stroke-width="' + (sw == null ? 5 : sw) + '"/>';
  const say = (x, y, size, text, fill) => '<text x="' + x + '" y="' + y + '" text-anchor="middle" font-family="Arial,sans-serif" font-weight="900" font-size="' + size + '" fill="' + (fill || '#140b10') + '">' + text + '</text>';
  const mitt = (x, y, t, k) => put(shape('M-15 16C-22-2-16-20 0-20S20-6 16 16Z', '#2f7a64', 5) + shape('M-13 4C-26 6-28-10-18-12C-10-12-8-4-8 2', '#2f7a64', 4.5) + box(-18, 12, 37, 13, 6, '#fff8ea', 4.5), x, y, k, t);
  function santa(mood, bare) {
    const joy = mood === 'joy';
    return '<g>' + shape('M-92 178C-96 104-52 78 0 78S96 104 92 178Z', '#e5352b') + (bare ? '' : line('M-60 178C-60 150-58 134-52 122M60 178C60 150 58 134 52 122', 4)) + '</g>' +
      curls([[-52,26,20],[-50,50,24],[-32,74,24],[0,86,26],[32,74,24],[50,50,24],[52,26,20],[0,50,38]], '#fff8ea') + '<path d="M-34 62q8 14 20 14M36 58q-6 16-18 20M0 78q-2 12-8 18" fill="none" stroke="#c9b99a" stroke-width="4" stroke-linecap="round"/>' +
      shape('M-50 0C-50-34-30-48 0-48S50-34 50 0C50 32 28 44 0 44S-50 32-50 0Z', '#ffab86', 6) + '<circle cx="-34" cy="16" r="11" fill="#f4503f" opacity=".7"/><circle cx="34" cy="16" r="11" fill="#f4503f" opacity=".7"/>' +
      put(eye(0, 0, .3, mood), -21, -6, .74) + put(eye(0, 0, .3, mood, true), 21, -6, .74) +
      (joy ? '<path d="M-14 34Q0 54 14 34Z" fill="#7c1522" ' + ink + ' stroke-width="4.5"/>' : '') +
      shape('M0 24C-12 12-38 16-52 38C-34 44-12 44 0 33C12 44 34 44 52 38C38 16 12 12 0 24Z', '#fff8ea', 5) + dot(0, 14, 11, '#f77a5a', 5) +
      shape('M-54-36C-52-92-14-116 26-104C60-94 84-66 82-30C70-54 56-62 46-62C52-54 56-46 56-36Z', '#e5352b') + '<path d="M-38-54C-34-80-16-92 2-94" fill="none" stroke="#ff9a7a" stroke-width="6" stroke-linecap="round"/>' +
      box(-64, -48, 128, 25, 12, '#fff8ea', 6) + dot(83, -22, 14, '#fff8ea', 6);
  }
  const deer = mood => ['M-20-36C-34-52-44-62-40-88M-37-66L-62-78M-39-80L-58-100', 'M20-36C34-52 44-62 40-88M37-66L62-78M39-80L58-100'].map(d => line(d, 15) + '<path d="' + d + '" fill="none" stroke="#a86a3a" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>').join('') +
    shape('M-30-26C-50-38-66-28-62-14C-52-6-38-8-28-14Z', '#b9743c', 5) + shape('M30-26C50-38 66-28 62-14C52-6 38-8 28-14Z', '#b9743c', 5) +
    shape('M-34-20C-34-40-18-46 0-46S34-40 34-20C36 8 32 56 0 58S-36 8-34-20Z', '#c98448', 6) + '<path d="M-24 34C-24 14-12 12 0 12S24 14 24 34C22 50 12 55 0 55S-22 50-24 34Z" fill="#f0c08c"/>' +
    put(eye(0, 0, 0, mood), -15, -14, .56) + put(eye(0, 0, 0, mood, true), 15, -14, .56) + dot(0, 22, 11, '#f4503f', 4.5) + (mood === 'joy' ? '<path d="M-10 38Q0 52 10 38Z" fill="#7c1522" ' + ink + ' stroke-width="4"/>' : line('M-10 44Q0 38 10 44', 4));
  const bulbs = (y, sag) => { const at = t => [t * 390, y + sag * 4 * t * (1 - t)]; return line('M0 ' + y + 'Q195 ' + (y + 2 * sag) + ' 390 ' + y, 3.5) + [0, 1, 2, 3, 4, 5, 6, 7].map(i => { const p = at((i + .5) / 8); return dot(p[0].toFixed(1), (p[1] + 9).toFixed(1), 7.5, ['#ff9c3c', '#ff66a3', '#fff0a0', '#86c787'][i % 4], 3.5); }).join(''); };
  const letter = (x, y, t, k) => put(box(-26, -18, 52, 36, 4, '#fff4dc', 4) + line('M-24-16L0 4L24-16', 3.5) + '<circle cy="4" r="5" fill="#ff5a4d"/>', x, y, k, t);
  const tangerine = (x, y, k, t) => put('<circle r="24" fill="#ff9c3c" ' + ink + ' stroke-width="5"/><path d="M-14-6C-12-14-6-17 0-17" fill="none" stroke="#ffe39a" stroke-width="5" stroke-linecap="round"/>' + shape('M0-22C6-36 20-38 28-34C24-24 12-18 0-22Z', '#5cb574', 4), x, y, k, t);
  const device = (inside, x, y, k, t) => put(line('M-34-52L-58-92M34-52L62-96', 6) + dot(-58, -94, 8, '#ff66a3', 4.5) + dot(62, -98, 8, '#fff0a0', 4.5) + box(-92, -16, 26, 34, 10, '#c98f2c', 5) + box(66, -16, 26, 34, 10, '#c98f2c', 5) +
    box(-74, -54, 148, 112, 18, '#5f97ff', 6) + box(-60, -42, 120, 70, 10, '#0b2f57', 5) + inside + dot(-46, 43, 7, '#ff9c3c', 4) + dot(-24, 43, 7, '#86c787', 4) + box(2, 38, 52, 10, 5, '#123a68', 3.5), x, y, k, t);
  const waves = (x, y, c) => [16, 30, 44].map(r => '<path d="M' + (x - r) + ' ' + (y - r) + 'A' + r * 1.4 + ' ' + r * 1.4 + ' 0 0 0 ' + (x - r) + ' ' + (y + r) + 'M' + (x + r) + ' ' + (y - r) + 'A' + r * 1.4 + ' ' + r * 1.4 + ' 0 0 1 ' + (x + r) + ' ' + (y + r) + '" fill="none" stroke="' + (c || '#fff0a0') + '" stroke-width="5" stroke-linecap="round"/>').join('');
  const snow = '<g fill="#fff8ea">' + [[24,40],[70,92],[118,26],[262,30],[316,84],[362,36],[352,130],[36,140],[210,18]].map(p => '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="4"/>').join('') + '</g>';
  const rays = (x, y, c) => Array.from({ length: 12 }, (_, i) => { const a = i * Math.PI / 6, p = d => (x + 420 * Math.cos(a + d)).toFixed(0) + ' ' + (y + 420 * Math.sin(a + d)).toFixed(0); return '<path d="M' + x + ' ' + y + 'L' + p(-.12) + 'L' + p(.12) + 'Z" fill="' + c + '"/>'; }).join('');
  const floor = (y, c) => '<path d="M-10 ' + y + 'H400V260H-10Z" fill="' + c + '"/>' + line('M-10 ' + y + 'H400', 5);
  const glass = (x, y, t) => put(shape('M-13-34H13L10 0C9 12-9 12-10 0Z', '#ffe39a', 4.5) + line('M0 10V34M-13 35H13', 5) + '<g fill="#fff8ea"><circle cx="-3" cy="-14" r="2.500"/><circle cx="4" cy="-4" r="2.500"/></g>', x, y, 1.1, t);
  const person = (x, y, skin, coat, hair, hat) => shape('M' + (x - 34) + ' 262C' + (x - 36) + ' ' + (y + 34) + ' ' + (x - 20) + ' ' + (y + 24) + ' ' + x + ' ' + (y + 24) + 'S' + (x + 36) + ' ' + (y + 34) + ' ' + (x + 34) + ' 262Z', coat, 5) + dot(x, y, 24, skin, 5) +
    '<path d="M' + (x - 24) + ' ' + (y + 2) + 'C' + (x - 28) + ' ' + (y - 34) + ' ' + (x + 28) + ' ' + (y - 34) + ' ' + (x + 24) + ' ' + (y + 2) + 'C' + (x + 12) + ' ' + (y - 14) + ' ' + (x - 12) + ' ' + (y - 14) + ' ' + (x - 24) + ' ' + (y + 2) + 'Z" fill="' + hair + '" ' + ink + ' stroke-width="4.500"/>' +
    line('M' + (x - 11) + ' ' + (y + 4) + 'q3-5 6 0M' + (x + 5) + ' ' + (y + 4) + 'q3-5 6 0M' + (x - 7) + ' ' + (y + 11) + 'q7 7 14 0', 3) + (hat ? shape('M' + (x - 15) + ' ' + (y - 21) + 'L' + (x + 3) + ' ' + (y - 58) + 'L' + (x + 17) + ' ' + (y - 20) + 'Z', hat, 4.5) : '');
  const kid = body => body.replace(/<path [^>]*fill="#(c27a38|e39a45)"\/>/, '').replace(/<g [^>]*stroke="#(8d4d20|b8662a)"[^>]*>.*?<\/g>/, ''); // без бороды
  const plain = draw => { const was = dressed; dressed = false; const out = draw(); dressed = was; return out; };
  const comic = {
    signal: () => ['#ff9c3c', rays(195, 126, '#ffc46b') + device('<clipPath id="sc"><rect x="-58" y="-40" width="116" height="66" rx="8"/></clipPath><g clip-path="url(#sc)">' + put(santa('joy', 1), 0, 6, .42) + '</g>', 195, 142, 1.3) + waves(195, 26, '#e5352b') + put(headAt('sasha', 'joy', 0, 0, .5, -10), 36, 206) + put(headAt('kolya', 'calm', 0, 0, .5, 10), 356, 206)],
    crowd: () => ['#164a7a', bulbs(12, 20) + person(48, 128, '#f0b08a', '#c9558f', '#5a3320', '#ff9c3c') + person(118, 118, '#8d5a3a', '#5f97ff', '#241203') + person(190, 126, '#ffc9a0', '#5cb574', '#e6ad55', '#ff66a3') + person(258, 116, '#d99a6c', '#f6b3ab', '#7a2f1c') + person(334, 128, '#ffc9a0', '#c98f2c', '#3a2a24', '#86c787') +
      person(84, 178, '#ffc9a0', '#ff9c3c', '#a8480c') + person(158, 184, '#d99a6c', '#e5352b', '#241203', '#5f97ff') + person(230, 180, '#f0b08a', '#2f7a64', '#c98f2c') + person(300, 184, '#8d5a3a', '#fff0a0', '#140b10') + person(20, 190, '#d99a6c', '#5f97ff', '#5a3320') + person(372, 188, '#ffc9a0', '#c9558f', '#e6ad55')],
    contract: () => ['#2f7a64', rays(195, 130, '#3f8f76') + put(box(-104, -96, 208, 206, 8, '#fff4dc', 6) + say(0, -62, 27, 'КОНТРАКТ', '#e5352b') + '<g stroke="#c9b99a" stroke-width="6" stroke-linecap="round"><path d="M-80-40H80M-80-22H64M-80-4H76M-80 14H20"/></g>' + line('M-80 74H16', 4) + tangerine(66, 62, 1.15), 178, 124, 1, -5) +
      put(box(-7, -74, 14, 78, 6, '#ff66a3', 5) + shape('M-7 4H7L0 22Z', '#f4d58a', 4), 218, 184, 1, 38) + mitt(262, 152, 40, 1.9)],
    strike: () => ['#5f97ff', snow + floor(206, '#fff8ea') + put(deer('calm'), 84, 158, .92) + put(deer('calm'), 306, 158, .92) + line('M196 250V96', 12) + '<path d="M196 250V96" stroke="#c98f2c" stroke-width="6"/>' + box(108, 22, 176, 78, 8, '#fff4dc', 6) + say(196, 72, 31, 'ОТПУСК!', '#e5352b') + put(deer('wink'), 196, 192, .82)],
    auditor: () => ['#c98f2c', '<path d="M-10-10H70C60 80 40 150-10 180ZM400-10H320C330 80 350 150 400 180Z" fill="#a8480c" ' + ink + ' stroke-width="6"/>' + floor(200, '#8d4d20') +
      dot(196, 206, 60, '#fff8ea', 6) + dot(196, 110, 44, '#fff8ea', 6) + shape('M192 112L244 122L194 130Z', '#ff8e2e', 5) + '<circle cx="180" cy="98" r="6" fill="#140b10"/><circle cx="212" cy="98" r="6" fill="#140b10"/>' + line('M166 86L190 90M202 90L226 84M178 142q16-8 34 0', 5) + '<circle cx="212" cy="98" r="14" fill="none" ' + ink + ' stroke-width="4"/>' + box(150, 62, 92, 14, 6, '#241203', 5) + box(166, 14, 60, 50, 6, '#3a2a24', 5) + '<path d="M168 52H224" stroke="#e5352b" stroke-width="9"/>' +
      '<circle cx="196" cy="178" r="5" fill="#140b10"/><circle cx="196" cy="204" r="5" fill="#140b10"/>' + line('M144 190L102 172', 7) + put(box(-34, -44, 68, 90, 6, '#fff4dc', 5) + box(-14, -52, 28, 14, 5, '#5f97ff', 4) + line('M-22-22l6 6l10-12M-22 2l6 6l10-12M-20 22l12 12M-8 22l-12 12M4-18H22M4 6H22M4 28H22', 4.5), 84, 152, 1, -8) +
      shape('M284 204H372C370 236 350 244 328 244S286 236 284 204Z', '#5f97ff', 5.5) + [[300,200,'#86c787'],[318,192,'#ff9c3c'],[338,194,'#fff0a0'],[356,201,'#86c787'],[328,203,'#ff66a3']].map(p => dot(p[0], p[1], 11, p[2], 4)).join('')],
    update: () => ['#c9558f', rays(195, 60, '#d9729f') + device(say(0, -8, 32, '3%', '#fff0a0') + box(-48, 2, 96, 16, 8, '#123a68', 4) + box(-46, 4, 14, 12, 6, '#ff9c3c', 0), 195, 148, 1.35) + headAt('sasha', 'joy', 44, 176, .56, -16) + headAt('kolya', 'joy', 346, 176, .56, 16) + [[104,42],[290,36]].map(p => line('M' + p[0] + ' ' + p[1] + 'v-26l22-6v26', 6) + dot(p[0] - 7, p[1] + 2, 8, '#fff0a0', 4) + dot(p[0] + 15, p[1] - 4, 8, '#fff0a0', 4)).join('')],
    gym: () => ['#5cb574', '<path d="M30 20H130V120H30ZM260 20H360V120H260Z" fill="#bfe4ff" ' + ink + ' stroke-width="6"/>' + floor(204, '#2f7a64') + put(santa('joy'), 195, 132, .92) + 
      put(box(-104, -6, 208, 12, 6, '#bfd6ea', 5) + dot(-108, 0, 27, '#ff66a3', 6) + dot(108, 0, 27, '#ff66a3', 6), 195, 206, 1, -4) + mitt(140, 212, -4, 1.1) + mitt(250, 204, -4, 1.1) + put(box(-17, -30, 34, 60, 8, '#140b10', 4) + box(-12, -22, 24, 40, 4, '#fff0a0', 0) + dot(0, -4, 7, '#ff5a4d', 0), 334, 168, 1, 14) + waves(334, 168, '#fff0a0')],
    midnight: () => ['#0b2f57', snow + rays(195, 112, '#123a68') + dot(195, 112, 88, '#c98f2c', 7) + dot(195, 112, 74, '#fff4dc', 5) + line('M195 48V60M195 164V176M131 112H143M247 112H259M228 55L222 65M252 79L242 85M162 55L168 65M138 79L148 85', 6) + line('M195 112L189 74', 9) + line('M195 112L143 82', 6) + dot(195, 112, 8, '#e5352b', 4) + glass(50, 196, 14) + glass(96, 204, -10) + glass(296, 204, 10) + glass(342, 196, -14)],
    delivered: () => ['#07335c', [[70,56,'#ff66a3'],[330,48,'#fff0a0'],[306,150,'#86c787'],[44,158,'#ff9c3c']].map(p => Array.from({ length: 10 }, (_, i) => { const a = i * Math.PI / 5, q = r => (p[0] + r * Math.cos(a)).toFixed(0) + ' ' + (p[1] + r * Math.sin(a)).toFixed(0); return '<path d="M' + q(12) + 'L' + q(30) + '" stroke="' + p[2] + '" stroke-width="6" stroke-linecap="round"/>'; }).join('')).join('') +
      shape('M92 88C92 20 140-2 195-2S298 20 298 88C284 76 266 76 254 88C240 76 216 76 195 88C174 76 150 76 136 88C124 76 106 76 92 88Z', '#e5352b') + line('M136 88C138 40 160 8 195-2C230 8 252 40 254 88', 4.5) + line('M94 88L146 150M136 88L166 150M254 88L224 150M296 88L244 150', 4) + box(134, 148, 122, 86, 8, '#ff9c3c', 6) + '<path d="M195 150V232" stroke="#ff66a3" stroke-width="18"/>' + box(142, 174, 106, 36, 6, '#fff4dc', 5) + say(195, 203, 30, '2027', '#e5352b')],
    // Дети ночью под ёлкой: Коля делится открытием. Ни шапок, ни ушей: до работы у Санты ещё много лет.
    childhood: () => plain(() => ['#123a68', '<path d="M24 20H148V120H24Z" fill="#07335c" ' + ink + ' stroke-width="6"/><circle cx="112" cy="52" r="17" fill="#fff0a0"/><g fill="#fff8ea"><circle cx="50" cy="44" r="3"/><circle cx="72" cy="78" r="3"/><circle cx="44" cy="98" r="3"/><circle cx="122" cy="96" r="3"/></g>' + line('M86 20V120M24 70H148', 5) +
      shape('M320-10L372 74H350L396 146H372L420 214H250L286 146H262L298 74H276Z', '#2f7a64', 6) + [[316,60,'#ff9c3c'],[340,112,'#ff66a3'],[292,128,'#fff0a0'],[352,164,'#5f97ff'],[288,180,'#e5352b']].map(p => dot(p[0], p[1], 9, p[2], 4)).join('') + floor(206, '#8d4d20') +
      shape('M40 262C38 214 62 196 96 196S154 214 152 262Z', '#5cb574', 6) + shape('M206 262C204 214 228 196 262 196S320 214 318 262Z', '#ff9c3c', 6) + [214,234].map(y => dot(96, y, 5, '#fff4dc', 3) + dot(262, y, 5, '#fff4dc', 3)).join('') +
      put(put(kid(bald.sasha('calm')), -124, -113), 96, 146, .62, 5) + put(put(kid(bald.kolya('calm')), -124, -113), 262, 146, .62, -5) + put(shape('M-9 20L-15-12Q0-18 15-12L9 20Z', '#c98f2c', 4) + '<path d="M-15-14L-40-70H40L15-14Z" fill="#fff0a0" opacity=".35"/>', 180, 224, 1, 0)]),
    // Чудо исчезло: Саша один, гирлянда погасла, письма Санте на полу.
    lost: () => plain(() => ['#23385f', '<path d="M24 20H148V120H24Z" fill="#0b2038" ' + ink + ' stroke-width="6"/><path d="M40 34l8 16M66 48l8 16M100 32l8 16M124 60l8 16M44 82l8 16M106 86l8 16" stroke="#5f97ff" stroke-width="4" stroke-linecap="round"/>' + line('M86 20V120M24 70H148', 5) +
      shape('M320-10L372 74H350L396 146H372L420 214H250L286 146H262L298 74H276Z', '#29504f', 6) + [[316,60],[340,112],[292,128],[352,164],[288,180]].map(p => dot(p[0], p[1], 9, '#4b5a73', 4)).join('') + floor(206, '#4d3a35') +
      shape('M118 262C116 210 150 190 195 190S274 210 272 262Z', '#5cb574', 6) + dot(195, 212, 5, '#fff4dc', 3) + put(put(kid(bald.sasha('sad')), -124, -113), 195, 126, .86, 4) +
      '<path d="M166 158C158 170 157 178 164 181C172 181 172 172 166 158Z" fill="#bfe4ff" ' + ink + ' stroke-width="3.500"/>' + letter(60, 226, -16, 1.3) + letter(98, 240, 10, 1.1) + letter(322, 236, 14, 1.2)]),
    // Много лет спустя: Санта запутался в гирлянде на балконе Коли и висит вниз головой.
    meet: () => plain(() => ['#0b2f57', snow + '<circle cx="42" cy="40" r="20" fill="#fff0a0"/>' + '<path d="M196-10H400V262H196Z" fill="#7c3a63"/>' + line('M196-10V262', 6) + box(292, 30, 84, 196, 4, '#ffc46b', 6) + box(302, 40, 64, 176, 2, '#ffd98f', 4) +
      line('M118-10V34M150-10V30', 9) + put(shape('M-40-150C-44-120-50-96-44-70H44C50-96 44-120 40-150Z', '#e5352b', 6) + shape('M-46-172H-6V-140H-46ZM6-172H46V-140H6Z', '#3a2a24', 5), 134, 236, 1, 0) + put(santa('wow'), 134, 128, .84, 180) +
      '<path d="M-10 26C60 54 84 34 134 44S190 70 206 22" fill="none" ' + ink + ' stroke-width="4"/><path d="M66 70C100 96 168 92 204 62M70 34C108 62 160 60 198 38" fill="none" ' + ink + ' stroke-width="4"/>' +
      [[20,38,'#ff9c3c'],[58,45,'#86c787'],[84,82,'#ff66a3'],[116,90,'#fff0a0'],[152,89,'#5f97ff'],[186,75,'#ff9c3c'],[92,50,'#fff0a0'],[128,58,'#ff66a3'],[166,54,'#86c787']].map(p => dot(p[0], p[1], 8, p[2], 4)).join('') +
      letter(46, 196, -24, 1) + letter(222, 40, 16, .9) + letter(30, 132, 18, .9) + shape('M246 262C246 222 266 204 304 204S364 222 364 262Z', '#ff9c3c', 6) + headAt('kolya', 'wow', 304, 142, .76, 7) + line('M238 86L222 74M232 108L212 106M242 66L236 48', 6) + floor(236, '#a8480c')]),
    // Коля переубеждает Сашу, Саша пока не верит.
    convince: () => plain(() => ['#c9558f', rays(300, 130, '#d9729f') + floor(214, '#7c3a63') + shape('M44 262C44 216 66 200 104 200S164 216 164 262Z', '#5cb574', 6) + shape('M224 262C224 216 246 200 284 200S346 216 346 262Z', '#ff9c3c', 6) +
      headAt('sasha', 'doubt', 104, 144, .76, -3) + headAt('kolya', 'joy', 284, 142, .76, 6) + line('M228 236Q200 232 194 204', 24) + '<path d="M228 236Q200 232 194 204" fill="none" stroke="#ff9c3c" stroke-width="14" stroke-linecap="round"/>' + dot(193, 198, 13, '#ffab86', 5) +
      line('M340 232Q368 222 368 192', 24) + '<path d="M340 232Q368 222 368 192" fill="none" stroke="#ff9c3c" stroke-width="14" stroke-linecap="round"/>' + dot(368, 186, 13, '#ffab86', 5) +
      shape('M146 12H222Q236 12 236 26V58Q236 72 222 72H212L222 92L190 72H146Q132 72 132 58V26Q132 12 146 12Z', '#fff8ea', 5) + put(santa('joy', 1), 184, 48, .26) + star(28, 40, .9) + star(362, 40, 1.1)]),
    // Первая связь: шапок и ушей ещё нет.
    proof: () => plain(comic.signal),
    // Санта берёт обоих на работу и выдаёт форму.
    hired: () => ['#2f7a64', rays(195, 110, '#3f8f76') + bulbs(8, 10) + put(santa('joy'), 195, 132, .86) + shape('M10 262C10 226 30 212 66 212S122 226 122 262Z', '#5cb574', 6) + shape('M268 262C268 226 288 212 324 212S380 226 380 262Z', '#5cb574', 6) + headAt('sasha', 'wink', 66, 160, .7, -5) + headAt('kolya', 'joy', 324, 160, .7, 5) +
      [66, 324].map(x => box(x - 24, 222, 48, 26, 5, '#fff4dc', 4) + say(x, 241, 15, 'ЭЛЬФ', '#e5352b')).join('') + mitt(138, 206, -40, 1.15) + mitt(252, 206, 40, 1.15) + star(130, 48, 1) + star(262, 44, 1)],
    // Знакомство: рукопожатие двух сотрудников с бейджами.
    contact: () => ['#ff9c3c', rays(195, 130, '#ffb866') + put(person(0, 0, '#ffc9a0', '#5f97ff', '#5a3320', '#e5352b'), 92, 96, 1.55) + put(person(0, 0, '#8d5a3a', '#2f7a64', '#241203', '#ff66a3'), 298, 96, 1.55) +
      line('M136 196Q164 206 190 186M254 196Q226 206 200 186', 25) + '<path d="M136 196Q164 206 190 186" fill="none" stroke="#5f97ff" stroke-width="15" stroke-linecap="round"/><path d="M254 196Q226 206 200 186" fill="none" stroke="#2f7a64" stroke-width="15" stroke-linecap="round"/>' + dot(187, 186, 13, '#ffc9a0', 5) + dot(204, 186, 13, '#8d5a3a', 5) +
      box(66, 170, 42, 28, 5, '#fff4dc', 4) + line('M75 180H99M75 189H92', 3.5) + box(284, 170, 42, 28, 5, '#fff4dc', 4) + line('M293 180H317M293 189H310', 3.5) + line('M195 148V126M170 154L158 136M220 154L232 136', 6)],
    // Santa OS думает о людях и не справляется.
    neuro: () => ['#7c3a63', rays(195, 150, '#93507a') + device(line('M-34-20L-22-8M-22-20L-34-8M22-20L34-8M34-20L22-8', 11) + '<path d="M-34-20L-22-8M-22-20L-34-8M22-20L34-8M34-20L22-8" stroke="#fff0a0" stroke-width="6" stroke-linecap="round"/><path d="M-24 16q8-9 16 0t16 0t16 0" fill="none" stroke="#fff0a0" stroke-width="6" stroke-linecap="round"/>', 195, 160, 1.3) +
      [[62,64,'#5f97ff',-8],[322,58,'#ff9c3c',9],[40,170,'#5cb574',6],[352,168,'#ff66a3',-6]].map(p => put(shape('M-34-28H34Q42-28 42-20V14Q42 22 34 22H4L-12 38L-10 22H-34Q-42 22-42 14V-20Q-42-28-34-28Z', p[2], 5) + say(0, 11, 36, '?', '#fff8ea'), p[0], p[1], 1, p[3])).join('')],
    // Пакет данных передают за угол.
    corner: () => ['#ffc46b', floor(214, '#a8480c') + person(82, 128, '#ffc9a0', '#e5352b', '#7a2f1c', '#5f97ff') + person(318, 128, '#d99a6c', '#5cb574', '#241203', '#ff9c3c') +
      shape('M170-10H230V226H170Z', '#c9558f', 6) + line('M170 34H230M170 78H230M170 122H230M170 166H230M200-10V34M186 34V78M214 78V122M186 122V166M208 166V226', 4) +
      line('M112 178Q140 176 156 158', 23) + '<path d="M112 178Q140 176 156 158" fill="none" stroke="#e5352b" stroke-width="13" stroke-linecap="round"/>' + letter(150, 142, -12, 1.35) + line('M288 178Q264 180 250 194', 23) + '<path d="M288 178Q264 180 250 194" fill="none" stroke="#5cb574" stroke-width="13" stroke-linecap="round"/>' + dot(248, 194, 11, '#d99a6c', 5) +
      '<path d="M150 104Q198 20 252 160" fill="none" ' + ink + ' stroke-width="5" stroke-dasharray="2 14"/>' + line('M252 160l-14-9M252 160l5-16', 5)],
    // Архив хороших моментов: коробка со снимками.
    archive: () => ['#2a6199', bulbs(8, 12) + floor(212, '#164a7a') +
      put(box(-38, -44, 76, 84, 5, '#fff8ea', 5) + box(-29, -35, 58, 50, 3, '#5f97ff', 4) + '<circle cx="12" cy="-20" r="8" fill="#fff0a0"/>' + shape('M-28 14V2Q-14-8 0 2T28 0V14Z', '#5cb574', 3), 116, 100, 1.05, -14) +
      put(box(-38, -44, 76, 84, 5, '#fff8ea', 5) + box(-29, -35, 58, 50, 3, '#ff9c3c', 4) + dot(-10, -10, 9, '#ffc9a0', 3.5) + dot(12, -10, 9, '#8d5a3a', 3.5) + line('M-14 6q12 9 28 0', 4), 272, 98, 1.05, 13) +
      put(box(-38, -44, 76, 84, 5, '#fff8ea', 5) + box(-29, -35, 58, 50, 3, '#c9558f', 4) + shape('M0 6C-26-10-16-30 0-18C16-30 26-10 0 6Z', '#fff0a0', 4), 195, 84, 1.1, 0) +
      shape('M78 136H312L296 246H94Z', '#c98f2c', 6) + box(66, 126, 258, 30, 7, '#e0a63c', 6) + box(136, 172, 118, 44, 6, '#fff4dc', 5) + say(195, 206, 32, '2026', '#e5352b')],
    // Почтовый ящик Северного полюса.
    mail: () => ['#2f7a64', snow + floor(212, '#fff8ea') + box(178, 170, 34, 70, 4, '#a86a3a', 6) + shape('M100 178V104C100 66 124 48 150 48H254C280 48 300 70 300 104V178Z', '#e5352b', 6) + shape('M100 178V104C100 66 124 48 150 48S200 66 200 104V178Z', '#ff6a55', 6) + box(122, 106, 56, 13, 6, '#140b10', 3) +
      line('M300 118H326V70', 8) + shape('M326 66H362V92H326Z', '#fff0a0', 5) + letter(150, 92, -10, 1.15) + shape('M250 134C224 114 236 94 250 106C264 94 276 114 250 134Z', '#fff4dc', 4.5) + letter(54, 64, -18, 1.1) + letter(340, 146, 14, 1.1) + letter(46, 168, 12, 1.2) + letter(286, 218, -8, 1.1) + letter(110, 224, 8, 1.1)],
    // Снеговик впервые увидел море.
    sea: () => ['#8fd0f0', dot(326, 48, 26, '#fff0a0', 5) + '<path d="M-10 118H400V262H-10Z" fill="#2a6199"/>' + line('M-10 118H400', 5) + line('M230 146q14-10 28 0t28 0M300 172q14-10 28 0t28 0M214 188q12-9 24 0t24 0', 5) + shape('M-10 262V196Q110 168 220 214Q270 236 290 262Z', '#ffd98f', 6) +
      dot(118, 196, 52, '#fff8ea', 6) + dot(118, 112, 40, '#fff8ea', 6) + shape('M124 114L172 122L126 130Z', '#ff8e2e', 5) + dot(106, 102, 6, '#140b10', 0) + dot(134, 102, 6, '#140b10', 0) + dot(130, 140, 8, '#7c1522', 4) + line('M72 176L40 142M164 176L200 146', 7) + shape('M70 84C84 58 152 58 166 84Z', '#ff66a3', 5) + line('M58 86H178', 11) + dot(118, 184, 5, '#140b10', 0) + dot(118, 206, 5, '#140b10', 0) + shape('M330 118V84L304 112H352L330 84', '#fff4dc', 4.5)],
    // Танцы: гости под диско-шаром.
    dance: () => ['#7c3a63', '<path d="M195 54L40 262H120ZM195 54L270 262H350Z" fill="#c9558f"/>' + floor(222, '#3c1f4a') + line('M195-10V24', 5) + dot(195, 52, 29, '#bfe4ff', 6) + '<path d="M168 44H222M168 60H222M182 28V76M208 28V76" stroke="#5f97ff" stroke-width="3.500"/>' +
      [[76, '#5f97ff', '#ffc9a0', 'M48 186Q22 164 34 128M104 186Q132 176 138 142'], [195, '#ff9c3c', '#8d5a3a', 'M167 192Q142 172 146 138M223 192Q250 172 244 138'], [314, '#5cb574', '#ffc9a0', 'M286 186Q258 176 252 142M342 186Q370 164 358 128']].map((p, i) => person(p[0], i === 1 ? 138 : 130, p[2], p[1], ['#5a3320', '#241203', '#e6ad55'][i], ['#e5352b', '#ff66a3', '#fff0a0'][i]) +
        line(p[3], 21) + '<path d="' + p[3] + '" fill="none" stroke="' + p[1] + '" stroke-width="11" stroke-linecap="round"/>' + p[3].match(/\d+ \d+(?=M|$)/g).map(q => dot(...q.split(' '), 10, p[2], 4.5)).join('')).join('') + star(46, 40, 1.1) + star(340, 44, 1.1) + star(120, 24, .8) + star(274, 22, .8)],
    // Четыре десятилетия на пластинках.
    vinyl: () => ['#ff9c3c', rays(195, 125, '#ffb866') + [[76, 84, '#e5352b', '80'], [314, 84, '#5f97ff', '90'], [132, 184, '#5cb574', '00'], [262, 184, '#c9558f', '20']].map(p => dot(p[0], p[1], 60, '#241203', 6) + '<g fill="none" stroke="#6b4a3a" stroke-width="3"><circle cx="' + p[0] + '" cy="' + p[1] + '" r="48"/><circle cx="' + p[0] + '" cy="' + p[1] + '" r="39"/></g>' + dot(p[0], p[1], 28, p[2], 5) + say(p[0], p[1] + 10, 27, p[3], '#fff8ea')).join('') + star(195, 40, 1.4) + star(195, 112, 1) + star(28, 196, 1) + star(364, 196, 1)],
    // Батл братьев: колонка посередине.
    battle: () => ['#2a6199', rays(195, 130, '#3a75b0') + floor(222, '#123a68') + box(140, 126, 110, 104, 12, '#c98f2c', 6) + dot(172, 184, 21, '#241203', 5) + dot(218, 184, 21, '#241203', 5) + dot(172, 184, 8, '#ff66a3', 0) + dot(218, 184, 8, '#ff66a3', 0) + box(156, 138, 78, 16, 6, '#0b2f57', 4) + line('M160 126V108H230V126', 6) +
      shape('M34 262C34 224 50 206 82 206S130 224 130 262Z', '#5cb574', 6) + shape('M260 262C260 224 276 206 308 206S356 224 356 262Z', '#ff9c3c', 6) + headAt('sasha', 'joy', 82, 146, .72, -10) + headAt('kolya', 'wink', 308, 146, .72, 10) +
      line('M40 236Q10 214 20 178', 23) + '<path d="M40 236Q10 214 20 178" fill="none" stroke="#5cb574" stroke-width="13" stroke-linecap="round"/>' + dot(20, 172, 12, '#ffab86', 5) + line('M350 236Q380 214 370 178', 23) + '<path d="M350 236Q380 214 370 178" fill="none" stroke="#ff9c3c" stroke-width="13" stroke-linecap="round"/>' + dot(370, 172, 12, '#ffab86', 5) +
      [[176, 62], [214, 40]].map(p => line('M' + p[0] + ' ' + p[1] + 'v-26l20-6v26', 6) + dot(p[0] - 7, p[1] + 2, 8, '#fff0a0', 4) + dot(p[0] + 13, p[1] - 4, 8, '#fff0a0', 4)).join('')],
    // Кассета без названия.
    cassette: () => ['#5cb574', rays(195, 125, '#78c48d') + put(box(-118, -76, 236, 152, 16, '#ff66a3', 7) + box(-98, -60, 196, 88, 8, '#fff4dc', 5) + line('M-84-42H84', 4) + box(-72, -30, 144, 48, 20, '#241203', 5) + dot(-44, -6, 15, '#fff8ea', 4) + dot(44, -6, 15, '#fff8ea', 4) + dot(-44, -6, 5, '#241203', 0) + dot(44, -6, 5, '#241203', 0) + say(0, 8, 38, '?', '#fff0a0') + shape('M-70 76L-58 44H58L70 76Z', '#c9558f', 5), 195, 126, 1, -5) +
      [[44, 66], [330, 60], [40, 206], [338, 206]].map(p => line('M' + p[0] + ' ' + p[1] + 'v-28l22-6v28', 6) + dot(p[0] - 7, p[1] + 2, 8, '#fff0a0', 4) + dot(p[0] + 15, p[1] - 4, 8, '#fff0a0', 4)).join('')],
    podium: () => ['#7c3a63', rays(195, 110, '#93507a') + [[40,40,'#ff9c3c'],[90,24,'#86c787'],[134,52,'#fff0a0'],[270,30,'#5f97ff'],[318,58,'#ff9c3c'],[356,28,'#86c787'],[24,110,'#5f97ff'],[368,112,'#fff0a0']].map((p, i) => put('<rect x="-6" y="-3.500" width="13" height="8" rx="2" fill="' + p[2] + '"/>', p[0], p[1], 1.2, i * 47)).join('') + put(santa('joy'), 195, 128, .92) +
      '<path d="M172 126C166 136 164 142 170 146C178 146 178 138 172 126Z" fill="#bfe4ff" ' + ink + ' stroke-width="3.500"/>' + put(shape('M-30-40H30V-12A30 30 0 0 1-30-12Z', '#f4d58a', 5.5) + line('M-30-30H-46C-46-10-40-4-28-4M30-30H46C46-10 40-4 28-4', 6) + shape('M-7 18H7V34H20V46H-20V34H-7Z', '#c98f2c', 5), 195, 210, .9) + headAt('sasha', 'joy', 58, 176, .62, -6) + headAt('kolya', 'joy', 334, 176, .62, 6)],
    santa: () => ['#164a7a', bulbs(10, 12) + put(santa('wink'), 170, 134, 1) + device(waves(0, -7, '#86c787') + dot(0, -7, 6, '#fff0a0', 3), 318, 178, .66, 6)]
  };
  // Шапка Санты на ведущих, пока идёт квест.
  const santaCap = put(shape('M-46-4C-44-52-8-76 28-62C58-50 74-22 70 8C58-14 48-22 40-22C44-16 46-10 46-4Z', '#e5352b', 6) + '<path d="M-28-20C-24-40-10-48 4-50" fill="none" stroke="#ff9a7a" stroke-width="6" stroke-linecap="round"/>' + box(-56, -14, 112, 26, 13, '#fff8ea', 6) + dot(70, 14, 14, '#fff8ea', 6), 0, 0, 1, 0);
  return (who, mood, hat) => {
    dressed = !!hat || who.startsWith('comic:');
    if (who.startsWith('comic:')) {
      const [bg, body] = comic[who.slice(6)]();
      return wrap(body, 390, 250, '0 0 390 250', '<rect width="390" height="250" fill="' + bg + '"/>');
    }
    const top = hat ? -34 : 0;
    return scenes[who] ? wrap(scenes[who](), 390, 190, '0 ' + top + ' 390 ' + (190 - top)) : wrap(art[who](mood || 'calm'), 248, 236, hat ? '-2 -40 252 280' : '26 4 196 218');
  };
  function wrap(body, w, height, view, under) { const k = view.split(' '); return 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="' + view + '" width="' + k[2] * 2 + '" height="' + k[3] * 2 + '"><defs>' + dots +
    '<filter id="w" x="-5%" y="-5%" width="110%" height="110%"><feTurbulence type="fractalNoise" baseFrequency=".045" numOctaves="2" seed="4"/><feDisplacementMap in="SourceGraphic" scale="5" xChannelSelector="R" yChannelSelector="G"/></filter>' +
    '<g id="a" filter="url(#w)">' + body + '</g><mask id="m"><use href="#a" style="filter:brightness(9)"/></mask></defs>' + (under || '') + '<use href="#a"/><rect y="-40" width="' + w + '" height="' + (height + 40) + '" fill="url(#h)" opacity=".3" mask="url(#m)"/></svg>'); }
})();
// Одна картинка на место: при перерисовке экрана она переезжает, а не загружается заново.
const faces = {};
const quest = () => !!(C && S && S.features.agency);
const mascot = (who, mood) => { const k = who + mood + quest(); return faces[k] || (faces[k] = h('img', { class: 'face', alt: '', src: MASCOT(who, mood, quest()) })); };
// Иллюстрация над текстом игры. Сценка с ведущими или, где их нет, предметы игры в виде ёлочных игрушек.
const cap = (x, y, k) => '<path d="M' + x + '-400V' + (y - 9) + '" stroke="#f3e6c0" stroke-width="1.6"/><path transform="translate(' + x + ' ' + y + ') scale(' + (k || 1) + ')" d="M-7-10H7L9 3H-9z" fill="url(#t-gold)" stroke="url(#t-gold)" stroke-width="2" stroke-linejoin="round"/>';
const bits = (...list) => '<g fill="#3f7fb5" opacity=".6">' + list.map(p => spark(...p)).join('') + '</g>';
const HEART = 'M0 100C-20 84-56 60-56 28C-56 2-18-10 0 14C18-10 56 2 56 28C56 60 20 84 0 100z';
const HAT = '<path d="M112 132C112 74 146 34 198 34C240 34 270 58 284 104C268 90 252 84 240 86C250 100 254 116 254 132Z" fill="url(#t-pink)"/><rect x="98" y="122" width="170" height="36" rx="18" fill="#fff8ea"/><circle cx="288" cy="116" r="19" fill="#fff8ea"/>';
const ART = {
  agency: () => bits([28, 44, .9], [92, 158, .7], [330, 160, .8], [370, 60, .8], [150, 24, .6]) + HAT + toy('star', 'blue', 52, 46, .62).replace(/ 0V/, '-400V') + toy('drop', 'green', 344, 30, .6).replace(/ 0V/, '-400V'),
  fav: () => bits([30, 50, .9], [110, 150, .8], [290, 154, .8], [366, 60, .9]) +
    '<path d="M138 30H252V82A57 57 0 0 1 138 82Z" fill="url(#t-gold)"/><g fill="none" stroke="#f4d58a" stroke-width="9"><path d="M138 46H108C108 84 122 98 146 98M252 46H282C282 84 268 98 244 98"/></g><path d="M186 136H204V158H186zM152 158H238V174H152z" fill="url(#t-gold)"/><g transform="translate(195 50) scale(.5)"><path d="' + HEART + '" fill="url(#t-pink)"/></g>' +
    toy('ball', 'blue', 56, 62, .6).replace(/ 0V/, '-400V') + toy('cone', 'green', 338, 52, .55).replace(/ 0V/, '-400V'),
  music: () => bits([24, 40, .8], [150, 24, .7], [262, 150, .9], [372, 30, .7]) +
    '<circle cx="195" cy="98" r="70" fill="url(#t-blue-w)"/><g fill="none" stroke="#8fb8ff" stroke-width="1.6" opacity=".5"><circle cx="195" cy="98" r="55"/><circle cx="195" cy="98" r="45"/><circle cx="195" cy="98" r="35"/></g><circle cx="195" cy="98" r="23" fill="#ff9c3c"/><circle cx="195" cy="98" r="5" fill="#0b2f57"/>' + cap(195, 26, 1.2) +
    '<path d="M54 38L112 24Q118 23 118 30V104A18 15 0 1 1 104 90V56L68 64V118A18 15 0 1 1 54 104V44Z" fill="url(#t-pink)"/>' + cap(86, 28) +
    '<path d="M306 50Q312 46 316 52Q322 70 340 76Q352 84 344 104Q340 88 320 84V130A20 16 0 1 1 306 116Z" fill="url(#t-green)"/>' + cap(312, 46),
  wish: () => bits([30, 120, .8], [128, 20, .7], [270, 26, .8], [366, 140, .7]) +
    '<g transform="translate(195 34) scale(1.36)"><path d="' + HEART + '" fill="url(#t-pink)"/></g>' + cap(195, 44, 1.2) +
    '<g transform="rotate(-7 78 92)"><rect x="32" y="62" width="92" height="66" rx="12" fill="url(#t-peach)"/><path d="M38 70L78 102L118 70" fill="none" stroke="#ffe2d8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></g>' + cap(75, 60) +
    '<g transform="translate(318 54) scale(.74)"><path d="' + HEART + '" fill="url(#t-green)"/></g>' + cap(318, 60),
  guess: () => bits([28, 40, .8], [118, 156, .8], [286, 164, .8], [366, 118, .7]) +
    '<circle cx="195" cy="100" r="74" fill="url(#t-gold)"/><circle cx="195" cy="100" r="67" fill="url(#t-pink-w)"/><g fill="none" stroke="#ffd9e6" stroke-width="7"><circle cx="195" cy="100" r="47"/><circle cx="195" cy="100" r="28"/></g><circle cx="195" cy="100" r="13" fill="#ff9c3c"/>' + cap(195, 24, 1.3) +
    '<g stroke-linecap="round" stroke-linejoin="round"><path d="M196 99L274 40" stroke="#a86a12" stroke-width="9"/><path d="M196 99L274 40" stroke="#f4d58a" stroke-width="5"/><path d="M262 49L266 26L286 12L284 32L304 38L286 52z" fill="url(#t-green)" stroke="#86c787" stroke-width="3"/></g>' +
    toy('star', 'blue', 72, 58, .84).replace(/ 0V/, '-400V') + toy('ball', 'peach', 334, 72, .7).replace(/ 0V/, '-400V'),
  track: () => { // зеркальный шар
    let tiles = '';
    for (let r = 0; r < 9; r++) for (let c = 0; c < 9; c++) {
      const y0 = -72 + r * 16, at = (q, y) => (Math.sin((q / 9 - .5) * Math.PI) * Math.sqrt(Math.max(0, 72 * 72 - y * y))).toFixed(1);
      tiles += '<path d="M' + at(c, y0) + ' ' + y0 + 'L' + at(c + 1, y0) + ' ' + y0 + 'L' + at(c + 1, y0 + 16) + ' ' + (y0 + 16) + 'L' + at(c, y0 + 16) + ' ' + (y0 + 16) + 'z" fill="' + ['#5f97ff', '#17406f', '#ff66a3', '#2a6199', '#f6b3ab', '#4f84e2', '#fff0a0', '#123a68'][(r * 5 + c * 3 + r * c) % 8] + '"/>';
    }
    return bits([30, 60, .9], [116, 24, .8], [276, 158, .9], [366, 52, .8], [100, 158, .7], [290, 30, .7]) +
      '<g transform="translate(195 102)"><circle r="74" fill="#0b2f57"/><g stroke="#0b2f57" stroke-width="2" stroke-linejoin="round">' + tiles + '</g><circle r="74" fill="none" stroke="url(#t-gold)" stroke-width="4"/></g><g fill="#fff8ea">' + spark(168, 66, 1.3) + spark(226, 122, .8) + '</g>' + cap(195, 26, 1.3) +
      '<path d="M54 58L100 47Q106 46 106 53V112A15 12 0 1 1 94 101V73L66 79V124A15 12 0 1 1 54 113V63Z" fill="url(#t-pink)"/>' + cap(80, 50) + toy('drop', 'green', 322, 52, .7).replace(/ 0V/, '-400V');
  },
  compass: () => bits([26, 34, .8], [122, 150, .8], [268, 24, .8], [368, 130, .8]) +
    '<circle cx="195" cy="98" r="72" fill="url(#t-gold)"/><circle cx="195" cy="98" r="64" fill="url(#t-blue-w)"/><g stroke="#fff0a0" stroke-width="3" stroke-linecap="round"><path d="M195 42v10M195 144v10M139 98h10M241 98h10"/></g><g stroke="#8fb8ff" stroke-width="2" stroke-linecap="round" opacity=".7"><path d="M155 58l5 5M235 58l-5 5M155 138l5-5M235 138l-5-5"/></g>' +
    '<g transform="rotate(32 195 98)"><path d="M195 50L207 98H183z" fill="#ff8e2e"/><path d="M195 146L207 98H183z" fill="#fff8ea"/><circle cx="195" cy="98" r="6" fill="url(#t-gold)"/></g>' + cap(195, 24, 1.3) +
    toy('star', 'pink', 74, 52, .84).replace(/ 0V/, '-400V') + toy('drop', 'green', 318, 38, .68).replace(/ 0V/, '-400V')
};
const pics = {};
const picture = name => h('div', { class: 'pic', 'aria-hidden': 'true' }, ART[name] ? svg('0 0 390 190', ART[name]()) : pics[name + quest()] || (pics[name + quest()] = h('img', { alt: '', src: MASCOT(name, '', quest()) })));
// Кадр комикса: подпись сверху, рисунок, реплика с хвостиком к тому, кто говорит (at: доля ширины).
const kadr = (key, art, cap, text, who, at) => h('figure', { class: 'frame' }, cap && h('figcaption', {}, cap),
  pics['c' + key] || (pics['c' + key] = h('img', { alt: '', src: MASCOT('comic:' + art) })), text && h('p', { style: '--at:' + (at || 50) + '%' }, who && h('b', {}, who), text));
const talk = (text, sasha, kolya) => h('div', { class: 'talk' }, mascot('sasha', sasha || 'calm'), h('p', {}, text), mascot('kolya', kolya || sasha || 'calm'));
const hang = card => h('div', { class: 'hang' }, svg('0 0 30 20', '<path d="M7 2h16l3 17H4z" fill="url(#t-gold)" stroke="url(#t-gold)" stroke-width="2" stroke-linejoin="round"/>'), card);

// Мягкий перенос только в очень длинных словах, чтобы клетки читались на узком экране.
const soften = t => t.replace(/[а-яё]{12,}/gi, w => { const m = w.slice(5).search(/[бвгджзклмнпрстфхцчшщ][аеёиоуыэюя]/i); return m < 0 ? w : w.slice(0, 5 + m) + '\u00AD' + w.slice(5 + m); });
const plural = (n, a, b, c) => n % 10 === 1 && n % 100 !== 11 ? a : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? b : c;
const buzz = kind => { try { tg && tg.HapticFeedback && tg.HapticFeedback.notificationOccurred(kind); } catch (e) {} };
let toastTimer;
function toast(text) {
  toastEl.textContent = text; toastEl.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('on'), 3600);
}

async function send(action, payload) {
  if (window.ARTUMI_DEMO) return window.ARTUMI_DEMO(action, payload);
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 9000);
  try {
    const r = await fetch(location.pathname, { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ init: initData, as: query.get('as'), host: query.get('host') === '1', action, payload }) });
    return await r.json();
  } finally { clearTimeout(t); }
}
async function act(action, payload, after) {
  if (busy) return;
  busy = true; const my = ++seq;
  try {
    const started = performance.now(), r = await send(action, payload || {});
    offline = false;
    if (r.state && my === seq) { S = r.state; setSync(started); }
    if (r.content) C = r.content;
    if (r.ok) { if (after) after(r); } else { buzz('error'); toast(r.error); }
  } catch (e) { toast('Нет связи. Проверь интернет и нажми ещё раз.'); }
  busy = false; draw(true);
}
async function refresh() {
  if (busy || document.hidden) return;
  const my = seq;
  try {
    const started = performance.now(), r = await send('state', { first: !C || S && C.rev !== S.rev });
    if (my !== seq) return;
    if (!r.state) { fatal = r.error || 'Не удалось открыть игры.'; return draw(true); }
    if (r.content) { C = r.content; lastKey = ''; }
    const fresh = (was, is) => is && (!was || was.id !== is.id), G = r.state.guess;
    const isNew = S && (fresh(S.round, r.state.round) || fresh(S.guess.round, G.round)), isResult = S && G.last && !G.last.cancelled && fresh(S.guess.last, G.last);
    if (!S && r.state.me.host && r.state.status !== 'open') { panel = 'track'; if (query.get('go') === 'track' && r.state.track.status === 'draft') tab = 'desk'; }
    const isOrder = S && S.agency.me && fresh(S.agency.orders[0], r.state.agency.orders[0]);
    const was = S && S.agency.live.active, isCase = S && fresh(was && { id: was.runId }, r.state.agency.live.active && { id: r.state.agency.live.active.runId });
    S = r.state; fatal = ''; setSync(started);
    if (isCase && S.features.agency && !S.me.host) { buzz('success'); if (screen === 'home') scrollTo(0, 0); }
    if (isOrder && !S.me.host) { buzz('success'); if (['home', 'agency'].includes(screen)) scrollTo(0, 0); }
    if (offline) { offline = false; toast('Связь вернулась.'); }
    if (isNew && !S.me.host) { buzz('success'); if (['round', 'guess'].includes(screen)) scrollTo(0, 0); }
    if (isResult && !S.me.host) { if (screen === 'guess') { buzz(G.last.hit ? 'success' : 'warning'); scrollTo(0, 0); } else toast(C.guess.ready); }
    draw();
  } catch (e) {
    if (!C) { fatal = 'Нет связи. Пробуем ещё раз…'; draw(true); }
    else if (!offline) { offline = true; toast('Нет связи. Пробуем ещё раз…'); }
  }
}
function go(to) { screen = to; toastEl.classList.remove('on'); justDone = false; scrollTo(0, 0); draw(true); }
const back = () => go('home');

const btn = (text, on, cls, extra) => h('button', Object.assign({ class: 'btn ' + (cls || ''), on }, extra), text);
// Своя кнопка «Назад» видна всегда: стрелку Telegram в шапке легко не заметить.
const backBtn = (text, on) => h('button', { class: 'btn slim line back', on }, svg('0 0 24 24', '<path d="M14.500 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round"/>'), text);
const head = (title, text, pic) => [backBtn('Назад', back), pic && picture(pic),
  h('div', { class: 'stack' }, h('h1', {}, title), text && h('p', { class: 'soft' }, text))];
const seg = (items, cur, set) => h('div', { class: 'seg' }, items.map(([id, name]) => h('button', { 'aria-pressed': String(id === cur), on: () => { set(id); draw(true); } }, name)));

function results(r) {
  const right = r.options.find(o => o.correct);
  return h('div', { class: 'stack wide' },
    h('h2', {}, r.question),
    r.type === 'quiz' && h('div', { class: 'note win stack' }, h('b', {}, 'Правильный ответ: ' + right.text), h('p', {}, r.explanation)),
    r.type === 'quiz' && r.my && h('p', {}, r.my === right.id ? 'Верно, ты угадал ответ!' : 'Твой ответ был другим. В следующий раз повезёт!'),
    r.total ? h('div', { class: 'stack' }, r.options.map(o => h('div', { class: 'bar' + ((r.type === 'quiz' ? o.correct : o.leader) ? ' top' : '') },
      h('div', {}, h('span', {}, o.text + (r.my === o.id ? ' (твой ответ)' : '')), h('em', {}, o.count + ' (' + o.percent + '%)')), h('i', { w: o.percent }))))
      : h('p', { class: 'soft' }, C.texts.round_empty),
    r.total > 0 && h('p', { class: 'soft small' }, 'Всего ответили: ' + r.total + '.' + (r.tie && r.type === 'guess' ? ' ' + C.guess.tie : '')));
}

const guessWaits = () => { const r = S.features.majority && S.guess.round; return r && r.open && !r.guess ? r : null; };
const points = n => n + ' ' + plural(n, 'балл', 'балла', 'баллов');
const optText = (r, id) => r.options.find(o => o.id === id).text;
const guessPick = (r, action, text) => [
  h('div', { class: 'stack' }, r.options.map(o => h('button', { class: 'opt', 'aria-pressed': String(choice === r.id + action + o.id), 'data-k': o.id, on: () => { choice = r.id + action + o.id; draw(true); } }, o.text, choice === r.id + action + o.id && check()))),
  h('div', { class: 'stack' }, btn(text, () => act(action, { round: r.id, option: choice.slice((r.id + action).length) }, () => { choice = ''; buzz('success'); scrollTo(0, 0); }), 'main', { disabled: !choice.startsWith(r.id + action) }),
    h('p', { class: 'soft small' }, C.guess.final))];

const midnight = Date.parse('2027-01-01T00:00:00+04:00');
function clock() {
  const m = Math.ceil((midnight - S.now) / 60000);
  if (m <= 0) return 'С Новым 2027 годом!';
  const d = Math.floor(m / 1440), hrs = Math.floor(m % 1440 / 60), min = m % 60;
  return 'До Нового\u00a0года ' + (d ? d + ' ' + plural(d, 'день', 'дня', 'дней') + ' ' : '') + (hrs ? hrs + ' ч ' : '') + (d ? '' : min + ' мин');
}

// Время Батуми берём у сервера и ведём по монотонным часам: часы и пояс телефона не важны.
let sync = null;
const setSync = started => { if (S && S.now > 0) sync = { at: S.now + (performance.now() - started) / 2, mono: performance.now() }; };
const serverNow = () => sync ? sync.at + performance.now() - sync.mono : Date.now();
const secondsLeft = () => Math.max(0, Math.ceil((midnight - serverNow()) / 1000));
const digits = n => [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60].map(x => String(x).padStart(2, '0')).join(':');
// Подсказка ведущим: только та, что нужна сейчас. Сама ничего не отправляет и не закрывает.
const HINTS = [
  [900, 'Не начинайте длинные конкурсы. Идёт общая миссия? Закройте её настоящим итогом или пропустите.'],
  [600, 'Пора для досье «Архив 2026», а сразу за ним «Последняя связь перед полуночью».', ['L05', 'L06']],
  [300, 'Время речи и тоста. Приготовьте музыку, новых конкурсов не открывайте.'],
  [60, 'Проверьте оба зала и сверьте часы.'],
  [10, 'Начинайте отсчёт вслух!']];
function hintNow(n) {
  if (!n) return serverNow() < midnight + 5400000 ? [0, 'Поздравьте гостей и включите приготовленную песню. Сообщение «2027 год доставлен», почта и танцы потом, по настроению.', ['L07', 'L08']] : null;
  return HINTS.filter(x => n <= x[0]).pop() || null;
}
function fillClock(el) {
  const n = secondsLeft(), desk = el.dataset.desk, tip = desk ? hintNow(n) : null, stage = (n ? 'run' : 'done') + (tip ? tip[0] : '');
  if (el.dataset.stage !== stage) {
    el.dataset.stage = stage;
    el.classList.toggle('done', !n);
    el.replaceChildren(...(n ? [h('small', {}, 'Santa OS. Полярная связь'), h('span', {}, 'До доставки 2027 года'), h('b', { role: 'timer' }), h('small', {}, 'Время Батуми')]
      : [h('span', { class: 'year' }, '2027 успешно доставлен'), h('span', {}, 'С Новым годом, агенты!'), !desk && h('small', {}, 'Спасибо, что создавали сказку вместе.')])
      .concat(tip && h('p', {}, tip[1]), tip && tip[2] && S.features.agency && h('div', { class: 'row' }, tip[2].map(id => btn(C.host.cases.find(c => c.id === id).title, () => { panel = 'santa'; caseId = id; draw(true); }, 'slim line')))).filter(Boolean));
  }
  const b = el.querySelector('b');
  if (b && b.dataset.n !== String(n)) { b.dataset.n = n; b.setAttribute('aria-label', digits(n)); b.replaceChildren(...[...digits(n)].map(x => h('i', { class: x === ':' ? 'dots' : '' }, x))); b.classList.toggle('last', n <= 10); }
}
const clockBox = desk => { const el = h('div', { class: 'clock' }); if (desk) el.dataset.desk = '1'; fillClock(el); return el; };
setInterval(() => { if (S && C) document.querySelectorAll('.clock').forEach(fillClock); }, 250);

// Саундтрек: выбор музыки с плеером, песня, спасибо. Живёт и до открытия мероприятия, тогда вместо главного экрана.
const PLAY = '<path d="M8 5.500v13l11-6.500z" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>', STOP = '<path d="M7 7h10v10H7z" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>';
const openLink = url => { if (tg && tg.openLink) tg.openLink(url); else window.open(url, '_blank', 'noopener'); };
const link = (url, text) => h('a', { href: url, target: '_blank', rel: 'noopener', on: e => { e.preventDefault(); openLink(url); } }, text);
const early = () => S.status !== 'open';
const step = to => { trackStep = to; trackNode = null; scrollTo(0, 0); draw(true); };
const named = l => l.map(id => C.track.options.find(o => o.id === id).text).join(', ').replace(/, ([^,]*)$/, ' и $1');
const LIKE = '<path d="M12 20.500C5.500 16 3 12.500 3 9a4.700 4.700 0 0 1 9-2 4.700 4.700 0 0 1 9 2c0 3.500-2.500 7-9 11.500z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>';
function like(video) {
  const el = h('button', { class: 'like', 'aria-label': 'Нравится', on: () => act('trackLike', { song: video, on: !S.track.likes.includes(video) }, () => { paint(); buzz('success'); }) }, svg('0 0 24 24', LIKE));
  const paint = () => el.setAttribute('aria-pressed', String(S.track.likes.includes(video)));
  paint();
  return el;
}
const youtube = (video, name) => h('iframe', { src: 'https://www.youtube-nocookie.com/embed/' + video + '?autoplay=1&playsinline=1&rel=0&enablejsapi=1&origin=' + encodeURIComponent(location.origin), title: name, allow: 'autoplay; encrypted-media; fullscreen; picture-in-picture', allowfullscreen: true, referrerpolicy: 'strict-origin-when-cross-origin' });
// Этот экран строится один раз и дальше меняет себя сам: иначе каждая перерисовка обрывала бы песню.
function trackPick() {
  if (trackNode) return trackNode;
  picks = picks || (S.track.vote ? S.track.vote.picks.slice() : []);
  let on = null; // { id, at, box, button, frame, bad }
  // Плеер YouTube сам сообщает, что песня кончилась или ролик не открылся: включаем следующую. Пять отказов подряд — останавливаемся.
  addEventListener('message', e => {
    if (!on || !on.frame || e.source !== on.frame.contentWindow || !/^https:\/\/www\.youtube(-nocookie)?\.com$/.test(e.origin)) return;
    let m; try { m = JSON.parse(e.data); } catch (x) { return; }
    const state = m.event === 'onStateChange' ? m.info : m.info && m.info.playerState;
    if (state === 1) on.bad = 0;
    if (m.event === 'onError' ? ++on.bad <= 5 : state === 0) { on.at++; play(); }
  });
  const stop = () => { if (!on) return; on.box.replaceChildren(); on.button.replaceChildren(svg('0 0 24 24', PLAY)); on.button.setAttribute('aria-label', 'Послушать'); on = null; };
  const play = () => {
    const songs = C.track.options.find(o => o.id === on.id).songs, [video, name] = songs[on.at % songs.length];
    const frame = on.frame = youtube(video, name);
    frame.addEventListener('load', () => frame.contentWindow && frame.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 1, channel: 'widget' }), '*'));
    on.box.replaceChildren(h('div', { class: 'player' },
      frame,
      h('div', { class: 'song' }, h('p', {}, h('b', {}, name), h('span', { class: 'soft small', style: 'display:block' }, (on.at % songs.length + 1) + ' из ' + songs.length)), like(video)),
      h('div', { class: 'row' }, btn('Следующая', () => { on.at++; play(); }, 'slim'), btn('Открыть в YouTube', () => openLink('https://youtu.be/' + video), 'slim line'))));
  };
  const send = btn(S.track.vote ? 'Сохранить выбор' : 'Подтвердить выбор', () => act('trackVote', { picks }, () => { picks = null; buzz('success'); step(S.track.vote.song ? 'done' : 'wish'); }), 'main', { disabled: !picks.length });
  const starts = {};
  const rows = C.track.options.map(o => {
    const box = h('div', {});
    const paint = b => { const yes = picks.includes(o.id); b.setAttribute('aria-pressed', String(yes)); b.replaceChildren(h('span', {}, h('b', {}, o.text), o.years && h('small', {}, o.years)), ...(yes ? [check()] : [])); };
    const pick = h('button', { class: 'opt', on: () => {
      if (picks.includes(o.id)) picks = picks.filter(x => x !== o.id);
      else if (picks.length >= C.track.max) return toast('Можно выбрать до трёх вариантов. Сначала сними одну отметку.');
      else picks.push(o.id);
      paint(pick); send.disabled = !picks.length;
    } });
    paint(pick);
    const button = h('button', { class: 'listen', 'aria-label': 'Послушать', on: () => {
      const same = on && on.id === o.id; stop();
      if (!same) starts[o.id](0);
    } }, svg('0 0 24 24', PLAY));
    starts[o.id] = at => {
      stop(); on = { id: o.id, at, box, button, bad: 0 }; button.replaceChildren(svg('0 0 24 24', STOP)); button.setAttribute('aria-label', 'Остановить'); play();
    };
    return h('div', { class: 'stack' }, h('div', { class: 'row' }, button, pick), box);
  });
  // Поиск по всем песням плеера: нажал на найденную, она заиграла в своём жанре, там же лайк.
  const plainText = t => t.toLowerCase().replace(/ё/g, 'е'), found = h('div', { class: 'list' });
  const query = h('textarea', { rows: 1, class: 'one', maxlength: 60, enterkeyhint: 'search', placeholder: 'Например, ABBA', 'aria-label': 'Найти песню в плеере' });
  query.addEventListener('input', () => {
    const q = plainText(query.value.trim()), seen = new Set(), hits = [];
    if (q.length > 1) C.track.options.forEach(o => o.songs.forEach(([video, name], at) => { if (!seen.has(video) && plainText(name).includes(q)) { seen.add(video); hits.push({ o, name, at }); } }));
    found.replaceChildren(...(q.length > 1 && !hits.length ? [h('p', { class: 'soft' }, 'В плеере такой нет. Предложи её на следующем шаге.')] : hits.slice(0, 8).map(x => h('button', { on: () => { starts[x.o.id](x.at); on.box.scrollIntoView({ block: 'center', behavior: 'smooth' }); } }, h('span', {}, x.name, h('span', { class: 'soft small', style: 'display:block' }, x.o.text)), h('span', { class: 'tag' }, 'Включить')))));
  });
  return trackNode = h('div', { class: 'stack wide' },
    h('div', {}, S.track.vote ? backBtn('Назад', () => { picks = null; step('done'); }) : !early() && backBtn('Назад', back), picture('track'),
      h('div', { class: 'stack' }, h('p', { class: 'soft' }, C.track.title), h('h1', {}, C.track.question), h('p', { class: 'soft' }, C.track.hint + ' Кнопкой слева можно послушать примеры.'))),
    h('div', { class: 'stack' }, rows), h('div', { class: 'stack edit' }, h('label', {}, h('span', { class: 'soft small' }, 'Найти песню в плеере'), query), found), send);
}
function trackWish() {
  const when = S.now >= Date.parse('2026-12-31T05:00:00+04:00') ? 'сегодня' : 'завтра', v = S.track.vote;
  const one = (name, label, hint, max) => { const el = field(name, label, max); el.className = 'one'; el.rows = 1; el.placeholder = hint; return h('label', {}, h('span', { class: 'soft small' }, label), el); };
  const wipe = () => { draft.song = draft.link = ''; keepDraft(); };
  return [h('div', { class: 'stack wide' }, h('div', {}, backBtn('Назад', () => step('pick')), picture('music'), h('h1', {}, C.track.wish.replace('{when}', when))),
    h('div', { class: 'stack edit' }, one('song', 'Исполнитель и название', 'ABBA, Dancing Queen', 150), one('link', 'Ссылка на Spotify или YouTube, если есть', 'https://', 300)),
    h('div', { class: 'stack' }, btn('Отправить', () => {
      if (!draft.song.trim()) return toast(v.song ? 'Напиши исполнителя и название песни.' : 'Напиши исполнителя и название или нажми «Пропустить».');
      act('trackWish', { song: draft.song, link: draft.link }, () => { wipe(); buzz('success'); step('done'); });
    }, 'main'), btn(v.song ? 'Оставить как есть' : 'Пропустить', () => { wipe(); step('done'); }, 'line')))];
}
function trackPage() {
  const v = S.track.vote;
  if (!v) trackStep = 'pick';
  if (!trackStep) trackStep = 'done';
  if (trackStep === 'pick') return [trackPick()];
  if (trackStep === 'wish') return trackWish();
  return [h('div', { class: 'stack wide' }, h('div', {}, !early() && backBtn('Назад', back), picture('track'), h('h1', {}, C.track.title)), talk(C.track.done, 'joy'),
    h('div', { class: 'stack' }, h('p', {}, h('b', {}, 'Твой выбор: '), named(v.picks) + '.'), v.song && h('p', { class: 'wrap' }, h('b', {}, 'Твоя песня: '), v.song, v.link && h('br'), v.link && link(v.link, v.link))),
    h('div', { class: 'stack' }, btn('Изменить выбор', () => step('pick')), btn(v.song ? 'Изменить песню' : 'Добавить песню', () => { draft.song = v.song; draft.link = v.link; keepDraft(); step('wish'); }, 'line')),
    early() && h('div', { class: 'stack' }, h('p', { class: 'soft' }, clock().trim() + '. Игры откроются здесь же, когда мы дадим старт.'), h('p', { class: 'soft small' }, 'Твой Telegram ID: ' + S.me.id)))];
}

const deptOf = id => C.agency.depts.find(d => d.id === id);
const short = t => t.length > 90 ? t.slice(0, t.lastIndexOf(' ', 88)) + '…' : t;
const unread = () => S.features.agency && S.agency.orders[0] && S.agency.orders[0].id !== seenOrder ? S.agency.orders[0] : null;
const anyOf = l => l[Math.floor(Math.random() * l.length)];
const codeName = () => anyOf(C.agency.names.first) + ' ' + anyOf(C.agency.names.second);
const deptBars = list => { const max = Math.max(1, ...list.map(d => d.xp)); return h('div', { class: 'stack' }, list.slice().sort((a, b) => b.xp - a.xp).map(d => h('div', { class: 'bar' + (d.place === 1 && d.xp ? ' top' : '') }, h('div', {}, h('span', {}, deptOf(d.id).name), h('em', {}, d.xp + ' XP')), h('i', { w: Math.round(d.xp / max * 100) })))); };
const line = (name, label, max) => { const el = field(name, label, max); el.className = 'one'; el.rows = 1; return el; };
const missionsText = n => n + ' ' + plural(n, 'миссия', 'миссии', 'миссий');
const episode = (o, n) => kadr(o.id, o.scene, 'Выпуск ' + n + '. ' + (o.name || (o.dept ? 'Лично твоему отделу' : 'Санта на связи')), o.text, o.name && o.dept ? 'Санта твоему отделу' : 'Санта');
const finale = () => { return h('div', { class: 'comic' }, kadr('final', 'podium', 'Финал. Смена окончена.', 'Операция «Вернуть сказку» завершена. Благодарим сотрудников батумского филиала. Сезонная смена окончена. Отпуск на 365 дней, а полномочия делать маленькие чудеса остаются бессрочными!', 'Санта')); };
const caseCard = () => { const l = liveNow(); return l && hang(h('button', { class: 'call toy pink', on: () => go('case') }, h('span', {}, 'Санта на связи. Новое досье'), h('b', {}, l.title), h('i', {}, 'Открыть досье'))); };
// Выпуски вечера: сообщения Санты и итоги общих миссий по времени, новые сверху.
const feed = () => S.agency.orders.concat(S.agency.live.log).sort((a, b) => b.at - a.at);
const GAME_OF = { majority: ['guess', 'majority', 'К голосованию'], quiz: ['round', 'rounds', 'К квизу'], bingo: ['bingo', 'bingo', 'К бинго'], music: ['music', 'music', 'Заказать песню'], compass: ['compass', 'compass', 'К компасу'] };
const gameOf = l => { const g = GAME_OF[l.module]; return g && S.features[g[1]] ? g : null; };
const liveNow = () => S.features.agency && S.agency.live.active;
const freshCase = () => liveNow() && liveNow().runId !== seenCase ? liveNow() : null;
const seeCase = id => { seenCase = id; try { localStorage.setItem('artumi-case', id); } catch (e) {} };
const finds = () => { const all = C.agency.fragments, got = S.agency.live.found; return got.length > 0 && h('div', { class: 'stack' }, h('p', {}, h('b', {}, 'Открытия филиала: ' + got.length + ' из ' + all.length)), h('div', { class: 'finds' }, all.map(f => h('span', { class: got.includes(f.id) ? 'on' : '' }, f.name)))); };
const SCREENS = {
  track: trackPage,
  // Пролог: листается по два кадра, пропустить можно в любой момент.
  comic() {
    const list = C.agency.comic, pages = Math.ceil(list.length / 2), last = comicAt >= pages - 1, me = S.agency.me;
    const leave = () => { comicSeen = true; comicAt = 0; try { localStorage.setItem('artumi-comic', '1'); } catch (e) {} go(me ? 'story' : 'agency'); };
    const turn = by => { comicAt += by; scrollTo(0, 0); draw(true); };
    return [h('div', { class: 'stack wide' }, h('div', { class: 'row ends' }, backBtn('Назад', () => comicAt ? turn(-1) : back()), !last && h('button', { class: 'btn slim line back', style: 'padding:9px 18px', on: leave }, 'Пропустить')),
      h('div', { class: 'comic' }, list.slice(comicAt * 2, comicAt * 2 + 2).map(x => kadr(x.id, x.scene, x.cap, x.text, x.who, x.at))),
      h('div', { class: 'steps', 'aria-hidden': 'true' }, Array.from({ length: pages }, (_, i) => h('i', { class: i === comicAt ? 'on' : '' }))),
      btn(!last ? 'Что было дальше' : me ? 'К выпускам' : 'Подписать контракт', last ? leave : () => turn(1), 'main'))];
  },
  // Досье общей миссии. Открыто всем, контракт не нужен, раунд отсюда не запускается.
  case() {
    const l = liveNow();
    if (!l) return SCREENS.home();
    seeCase(l.runId);
    const g = gameOf(l);
    return [h('div', { class: 'stack wide' }, h('div', {}, backBtn('Назад', back), h('div', { class: 'stack' }, h('p', { class: 'soft' }, 'Санта на связи. Новое досье'), h('h1', {}, l.title))),
      h('div', { class: 'comic' }, kadr('case' + l.runId, l.scene, 'Общая миссия', l.text, 'Санта')),
      h('div', { class: 'note stack' }, h('b', {}, 'Ваша задача'), h('p', {}, l.task), h('p', { class: 'soft' }, 'Зачем: ' + l.purpose.charAt(0).toLowerCase() + l.purpose.slice(1))),
      btn(g ? g[2] : 'Понятно', () => go(g ? g[0] : 'home'), 'main'), h('p', { class: 'soft small' }, 'Участвовать можно с места. Не хочется? Просто отдыхайте.'))];
  },
  // Все выпуски вечера: каждое сообщение Санты становится кадром.
  story() {
    const G = S.agency, l = feed();
    if (!G.me && !l.length) return SCREENS.agency();
    return [h('div', { class: 'stack wide' }, h('div', {}, backBtn('Назад', () => go(G.me ? 'agency' : 'home')), h('div', { class: 'stack' }, h('h1', {}, 'Комикс вечера'), h('p', { class: 'soft' }, l.length ? 'Новые выпуски выходят, когда Санта выходит на связь.' : 'Первый выпуск появится, когда Санта выйдет на связь.'))),
      finds(), G.final && finale(), l.length > 0 && h('div', { class: 'comic' }, l.map((o, i) => episode(o, l.length - i))),
      btn('Перечитать пролог', () => { comicAt = 0; go('comic'); }, l.length ? 'line' : 'main'))];
  },
  agency() {
    const G = S.agency, A = C.agency, me = G.me;
    if (!me && !comicSeen) return SCREENS.comic();
    if (!me) {
      if (!draft.code) { draft.code = codeName(); keepDraft(); }
      const free = G.depts.filter(d => d.open);
      if (!free.some(d => d.id === dept)) dept = anyOf(free.filter(d => d.size === Math.min(...free.map(x => x.size)))).id;
      return [h('div', { class: 'stack wide' }, h('div', {}, head(A.title, A.intro, 'agency')),
        h('div', { class: 'stack edit' }, h('label', {}, h('span', { class: 'soft small' }, 'Твоё кодовое имя. Можно вписать своё'), line('code', 'Кодовое имя', 30)),
          btn('Придумать другое', () => { draft.code = codeName(); keepDraft(); draw(true); }, 'slim line')),
        h('div', { class: 'stack' }, h('span', { class: 'soft small' }, 'Твой отдел'), G.depts.map(d => h('button', { class: 'opt', disabled: !d.open, 'aria-pressed': String(dept === d.id), 'data-k': d.id, on: () => { dept = d.id; draw(true); } },
          h('span', {}, h('b', {}, deptOf(d.id).name), h('small', {}, d.open ? deptOf(d.id).motto : 'Штат укомплектован, выбери другой')), dept === d.id && check()))),
        h('div', { class: 'note stack' }, h('b', {}, 'Сезонный контракт, 31.12.2026'), h('p', {}, 'Работа: отдыхать, общаться и создавать маленькие чудеса. Срок: одна ночь. Участие добровольное.')),
        h('div', { class: 'stack' }, btn('Подписать контракт', () => act('agencyJoin', { code: draft.code, dept }, () => { draft.code = ''; keepDraft(); buzz('success'); scrollTo(0, 0); toast('Контракт подписан. Добро пожаловать в штат!'); }), 'main'),
          h('p', { class: 'soft small' }, 'Всё по желанию: миссии можно пропускать, играть необязательно. Санта пишет редко, сюда и в чат с ботом.')))];
    }
    if (G.orders[0] && G.orders[0].id !== seenOrder && !G.final) { seenOrder = G.orders[0].id; try { localStorage.setItem('artumi-order', seenOrder); } catch (e) {} }
    const F = G.final, X = A.xp, power = A.powers.find(p => p.id === me.power), n = me.n;
    const why = [['Контракт', n.join, X.join], ['Миссии', n.mission, X.mission], ['Шифры', n.code, X.code], ['Линия бинго', n.bingo, X.bingo], ['Квиз', n.quiz, X.quiz], ['Угадай большинство', n.guess, X.guess]].filter(x => x[1]);
    return [h('div', { class: 'stack wide' }, h('div', {}, head(me.code, deptOf(me.dept).name + '. ' + me.rank + '.', 'agency')),
      F && finale(), F && h('div', { class: 'note win stack' }, h('b', {}, 'Итоги операции'), h('p', {}, (F.depts.length > 1 ? 'Победили отделы: ' : 'Победил отдел: ') + F.depts.map(d => deptOf(d).name).join(', ') + '.'),
        h('p', {}, 'Лучшие агенты: ' + F.top.map(x => x.code + ' (' + x.xp + ' XP)').join(', ') + '.'), F.fav.length > 0 && h('p', {}, 'Приз симпатий: ' + F.fav.join(', ') + '.')),
      caseCard(), feed().length > 0 && !F && h('div', { class: 'comic' }, episode(feed()[0], feed().length)),
      btn('Комикс вечера', () => go('story'), 'line'),
      h('div', { class: 'row' }, h('div', { class: 'big count' }, String(me.xp)), h('p', {}, 'XP.', me.place > 0 && ' Твоё место: ' + me.place + ' из ' + G.agents + '.', S.me.host && ' Ведущие вне конкурса.', me.next && h('span', { class: 'soft' }, h('br'), 'До звания «' + me.next.name + '» ещё ' + me.next.left + '.'))),
      S.features.missions && btn(S.mission ? 'Моя миссия' : 'Получить миссию', () => go('mission'), 'main'),
      h('div', { class: 'stack' }, h('h2', {}, 'Отделы'), deptBars(G.depts)),
      me.codes < me.codesAll && h('div', { class: 'stack edit' }, h('h2', {}, 'Шифры: ' + me.codes + ' из ' + me.codesAll), h('p', { class: 'soft' }, 'В зале спрятаны секретные слова. Нашёл, впиши сюда.'),
        line('cipher', 'Секретное слово', 60), btn('Проверить', () => { if (!draft.cipher.trim()) return toast('Впиши слово.'); act('agencyCode', { text: draft.cipher }, () => { draft.cipher = ''; keepDraft(); buzz('success'); toast('Шифр принят: +' + X.code + ' XP.'); }); })),
      h('div', { class: 'stack' }, h('h2', {}, 'Суперспособность'),
        power ? h('div', { class: 'note stack' }, h('b', {}, power.name), h('p', {}, power.text)) : [h('p', { class: 'soft' }, 'Выбери одну на весь вечер. Или обойдись без неё.'), A.powers.map(p => h('button', { class: 'opt', on: () => act('agencyPower', { id: p.id }, () => buzz('success')) }, h('span', {}, h('b', {}, p.name), h('small', {}, p.text))))]),
      h('div', {}, h('h2', {}, 'Достижения'), h('div', { class: 'list' }, me.badges.map(id => { const b = A.badges.find(x => x.id === id); return h('p', {}, h('b', {}, b.name), h('br'), h('span', { class: 'soft small' }, b.text)); }))),
      h('div', {}, h('h2', {}, 'Откуда XP'), h('div', { class: 'list' }, why.map(x => h('p', {}, x[0] + ': ' + x[1] * x[2])), me.bonus > 0 && h('p', {}, 'Премия от ведущих: ' + me.bonus))),
      h('div', { class: 'stack' }, btn('Удостоверение агента', () => go('cert')),
        h('button', { class: 'switch', role: 'switch', 'aria-checked': String(!me.mute), on: () => act('agencyMute', { on: !me.mute }) }, 'Письма Санты в чат с ботом')))];
  },
  cert() {
    const me = S.agency.me;
    if (!me) return SCREENS.agency();
    return [h('div', { class: 'stack wide' }, h('div', {}, backBtn('Назад', () => go('agency')), h('div', { class: 'cert' }, h('small', {}, 'Santa Agency. Батумский филиал'), picture('agency'),
      h('b', {}, 'Удостоверение эльфа на вечер'), h('p', { class: 'big' }, me.code), h('p', {}, S.me.name + ', ' + me.rank.toLowerCase()), h('p', {}, h('b', {}, deptOf(me.dept).name), h('br'), h('small', {}, '«' + deptOf(me.dept).motto + '»')),
      h('p', {}, 'Опыт: ' + me.xp + ' XP. Миссий: ' + me.n.mission + '.'), h('small', {}, 'Сезонная смена 2026/2027. Право создавать маленькие чудеса не ограничено сроком действия контракта. Спасибо, что были рядом!'),
      h('div', { class: 'row' }, h('small', {}, 'Санта', h('br'), 'подписано варежкой'), h('small', {}, 'Николай и Саша', h('br'), '01.01.2027')))),
      h('p', { class: 'soft' }, 'Сделай скриншот на память.'))];
  },
  fav() {
    const v = S.agency.fav;
    if (!v) return SCREENS.home();
    return [h('div', { class: 'stack wide' }, h('div', {}, head('Приз симпатий', S.me.host ? 'Ведущие не голосуют, поэтому кнопки не сработают.' : 'Выбери того, кто сегодня покорил зал. До конца голосования выбор можно изменить.', 'fav')),
      h('div', { class: 'stack' }, v.list.map(x => h('button', { class: 'opt', disabled: x.mine || S.me.host, 'aria-pressed': String(v.my === x.id), 'data-k': x.id, on: () => act('favVote', { id: x.id }, () => buzz('success')) }, h('span', {}, h('b', {}, x.code), h('small', {}, x.mine ? 'Это ты' : x.name)), v.my === x.id && check()))),
      v.my && h('p', {}, 'Голос принят. Результат объявят со сцены.'))];
  },
  home() {
    const f = S.features, item = (to, name, text, tag) => h('button', { on: () => go(to) }, icon(to), h('span', {}, h('b', {}, name), h('small', {}, text)), tag && h('span', { class: 'tag' }, tag));
    const marked = S.bingo ? S.bingo.marked.filter(Boolean).length : 0, r = f.rounds && S.round, g = guessWaits(), G = S.guess, A = S.agency, host = S.me.host;
    return [hero(), h('div', { class: 'stack' }, f.agency ? h('div', {}, h('p', { class: 'soft' }, 'Новогодняя ночь в ARTUMI'), h('h1', {}, C.agency.title)) : h('h1', {}, 'Новогодняя ночь в ARTUMI'), f.agency && clockBox(), talk(!f.agency ? clock() : A.live.active ? 'Санта прислал новое досье. Поможешь?' : A.final ? 'Смена окончена. Спасибо, что были с нами!' : 'Связь в ожидании. Отдыхайте, секретные задания остаются доступны.', g || r && !r.my ? 'wink' : 'calm')),
      freshCase() && !g && !r && caseCard(),
      g && hang(h('button', { class: 'call toy pink', on: () => go('guess') }, h('span', {}, C.guess.title), h('b', {}, g.question), h('i', {}, g.my ? 'Сделать прогноз' : 'Ответить'))),
      r && hang(h('button', { class: 'call toy pink', on: () => go('round') }, h('span', {}, 'Идёт квиз'), h('b', {}, r.question), h('i', {}, r.my ? 'Изменить ответ' : 'Ответить'))),
      f.agency && A.final && hang(h('button', { class: 'call toy green', on: () => go('agency') }, h('span', {}, C.agency.title), h('b', {}, 'Итоги операции'), h('i', {}, 'Посмотреть'))),
      f.agency && A.fav && !A.fav.my && !host && hang(h('button', { class: 'call toy peach', on: () => go('fav') }, h('span', {}, 'Приз зрительских симпатий'), h('b', {}, 'Кто сегодня покорил зал?'), h('i', {}, 'Выбрать'))),
      f.agency && unread() && hang(h('button', { class: 'call toy green', on: () => go('agency') }, h('span', {}, 'Комикс вечера, новый выпуск'), h('b', {}, unread().name || short(unread().text)), h('i', {}, 'Читать'))),
      f.agency && !A.me && !A.final && !g && !r && hang(h('button', { class: 'call toy green', on: () => go('agency') }, h('span', {}, C.agency.title), h('b', {}, 'Санта ищет эльфов на этот вечер'), h('i', {}, comicSeen ? 'Подписать контракт' : 'Читать комикс'))),
      S.champion && hang(h('button', { class: 'call toy pink', on: () => go('mission') }, h('span', {}, 'Больше всех тайных миссий'), h('b', {}, S.champion.name), h('i', {}, S.champion.mine ? 'Это ты!' : missionsText(S.champion.done)))),
      h('div', { class: 'menu' },
        f.agency && (A.me || g || r || A.final) && item('agency', A.me ? A.me.code : C.agency.title, A.me ? deptOf(A.me.dept).name : 'Стать агентом Санты', A.me ? A.me.xp + ' XP' : null),
        liveNow() && (g || r || !freshCase()) && item('case', A.live.active.title, 'Общее досье от Санты', freshCase() ? 'Новое' : 'Идёт'),
        f.agency && (A.me || feed().length > 0) && item('story', 'Комикс вечера', 'Все выпуски и пролог', feed().length ? 'Выпусков: ' + feed().length : null),
        f.agency && A.fav && (A.fav.my || host) && item('fav', 'Приз симпатий', 'Кто сегодня покорил зал?', A.fav.my ? 'Голос принят' : null),
        S.track.status === 'open' && item('track', C.track.title, 'Выбери музыку для танцев', S.track.vote ? 'Голос принят' : null),
        f.bingo && item('bingo', 'Социальное бинго', f.agency ? 'Опознай гостей по приметам' : 'Найди гостей, которым подходят фразы', S.bingo && (S.bingo.won.length ? 'Бинго!' : marked + ' из 9')),
        f.missions && item('mission', 'Моя тайная миссия', S.prize && !S.champion ? 'Кто выполнит больше всех, получит награду' : f.agency ? 'Задание от Санты, никому ни слова' : 'Маленькое задание на вечер', S.mission ? 'В деле' : S.missionsDone ? 'Готово: ' + S.missionsDone : null),
        f.rounds && !r && item('round', 'Новогодний квиз', S.last ? 'Ответ на последний вопрос' : f.agency ? 'Проверка знаний филиала' : 'Общий вопрос от ведущих'),
        f.majority && !g && item('guess', C.guess.title, G.round ? (G.round.open ? 'Ждём остальных участников' : 'Скоро результат') : G.last ? 'Результат последнего раунда' : f.agency ? 'Телепатия для сотрудников' : 'Почувствуй, что выберет компания', G.rounds ? points(G.points) : null),
        f.music && item('music', 'Заказать песню', f.agency ? 'Заявка в музыкальный отдел' : 'Передадим ведущим', S.music.length ? 'Заявок: ' + S.music.length : null),
        f.wishes && item('wish', 'Тайное пожелание', f.agency ? 'Секретное письмо незнакомцу' : 'Доброе слово незнакомцу', S.wishDrawn ? 'Получено' : S.wishesOpen ? 'Открыто' : null),
        f.compass && item('compass', 'Новогодний компас', f.agency ? 'Чтобы Санта не сбился с курса' : 'Вопросы для себя и соседа'))];
  },
  bingo() {
    const b = S.bingo;
    if (!b) return [h('div', { class: 'stack wide' }, h('div', {}, head('Социальное бинго', C.texts.bingo_intro, 'bingo')), btn('Получить карточку', () => act('bingoGet'), 'main'))];
    const n = b.marked.filter(Boolean).length;
    return [h('div', { class: 'stack wide' }, h('div', {}, head('Социальное бинго', 'Отмечай клетку, когда нашёл такого человека. Нужны три в ряд, по возможности с разными людьми.', 'bingo')),
      h('div', { class: 'toy grid' }, b.cells.map((t, i) => h('button', { class: 'cell' + (b.won.includes(i) ? ' won' : ''), 'aria-pressed': String(b.marked[i]), 'data-k': 'c' + i, on: () => {
        const had = b.won.length, on = !b.marked[i];
        b.marked[i] = on; draw(true);
        act('bingoMark', { cell: i, on }, () => { if (!had && S.bingo.won.length) buzz('success'); });
      } }, svg('0 0 100 100', flat(i)), h('span', {}, soften(t))))),
      b.won.length ? talk(C.texts.bingo_win.replace(' 🎉', '!'), 'joy') : h('p', { class: 'soft' }, C.texts.bingo_progress.replace('{marked_count}', n)))];
  },
  mission() {
    const m = S.mission, B = C.texts.mission_buttons, W = S.champion, R = S.race;
    const award = W ? h('div', { class: 'note stack' }, h('p', {}, h('b', {}, W.mine ? 'Победа твоя!' : 'Больше всех миссий: ' + W.name + '.'), ' ' + missionsText(W.done) + ' за вечер.'),
        W.mine ? h('p', {}, S.prize ? 'Твоя награда: ' + S.prize + '. Подойди за ней к ведущим.' : 'Подойди к ведущим.') : S.prize && h('p', { class: 'soft' }, 'Награда: ' + S.prize))
      : S.prize && h('div', { class: 'note stack' }, h('p', {}, h('b', {}, 'Награда вечера: '), S.prize), h('p', { class: 'soft' }, 'Её получит тот, кто выполнит больше всех миссий. При равном счёте побеждает тот, кто успел раньше.'),
        R && R.place > 0 && h('p', {}, 'Выполнено: ' + S.missionsDone + '. ' + (R.place === 1 ? 'Ты впереди всех!' : 'Твоё место: ' + R.place + ' из ' + R.total + ', у лидера ' + R.best + '.')));
    return [h('div', { class: 'stack wide' }, h('div', {}, head('Тайная миссия', m ? 'Никому не говори, что это задание.' : 'Выдадим маленькое задание, чтобы легче начать разговор.', 'mission')),
      m ? [hang(h('div', { class: 'toy mission green' }, h('p', {}, m.text))),
        h('div', { class: 'stack' }, btn('Выполнено', () => act('missionDone', { id: m.id }, () => { justDone = true; buzz('success'); }), 'main'),
          h('div', { class: 'row' }, btn(B.replace, () => act('missionReplace', { id: m.id })), btn(B.skip, back, 'line')))]
        : [justDone && talk(C.texts.mission_done, 'joy'),
          btn(S.missionsDone ? B.next : B.get, () => act('missionGet', {}, () => { justDone = false; }), 'main'),
          S.missionsDone > 0 && !(S.race && !S.champion) && h('p', { class: 'soft' }, 'Выполнено за вечер: ' + S.missionsDone)], award)];
  },
  round() {
    const r = S.round;
    if (r) return [h('div', { class: 'stack wide' }, h('div', {}, head(r.question, C.texts.round_open, 'round')),
      h('div', { class: 'stack' }, r.options.map(o => h('button', { class: 'opt', 'aria-pressed': String(r.my === o.id), 'data-k': o.id, on: () => act('vote', { round: r.id, option: o.id }) }, o.text, r.my === o.id && check()))),
      r.my && h('p', {}, C.texts.vote_saved.replace('{option_text}', r.options.find(o => o.id === r.my).text)))];
    return [h('div', { class: 'stack wide' }, h('div', {}, head(S.last ? 'Результаты' : 'Новогодний квиз', S.last ? null : C.texts.no_round, 'round')), S.last && results(S.last))];
  },
  guess() {
    const G = S.guess, r = G.round, l = G.last, T = C.guess;
    const page = (title, text, ...rest) => [h('div', { class: 'stack wide' }, h('div', {}, head(title, text, 'guess')), ...rest)];
    const mine = x => h('div', { class: 'stack' }, x.my && h('p', {}, 'Твой ответ: ' + optText(x, x.my) + '.'), x.guess && h('p', {}, 'Твой прогноз: ' + optText(x, x.guess) + '.'));
    if (r && r.open && !r.my) return page(r.question, T.step1, guessPick(r, 'guessAnswer', 'Ответить'));
    if (r && r.open && !r.guess) return page(T.step2_title, T.step2, guessPick(r, 'guessPredict', 'Отправить прогноз'));
    if (r) return page(r.question, null, talk(r.open ? T.accepted : T.closed, r.open ? 'joy' : 'wink'), mine(r));
    if (!l) return page(T.title, T.intro, h('p', {}, T.wait));
    const score = G.rounds > 0 && G.place > 0 && h('p', { class: 'soft' }, 'Угадано раундов: ' + G.points + ' из ' + G.rounds + '.');
    if (l.cancelled) return page(T.cancelled, l.question, score, h('p', {}, T.wait));
    return page(G.finished ? 'Игра окончена' : 'Результат', null,
      G.finished && G.place > 0 && h('div', { class: 'note win stack' }, h('b', {}, 'У тебя ' + points(G.points)), h('p', {}, 'Это ' + G.place + '-е место. Спасибо за игру!')),
      l.my && talk(l.hit ? T.hit : l.guess ? T.miss : T.none, l.hit ? 'joy' : 'calm'),
      results(l), l.guess && h('p', {}, 'Твой прогноз: ' + optText(l, l.guess) + '.'), score);
  },
  music() {
    return [h('div', { class: 'stack wide' }, h('div', {}, head('Заказать песню', C.musicHint, 'music')),
      h('div', { class: 'stack' }, field('music', 'Исполнитель и название', C.musicMax), btn('Отправить ведущим', () => act('music', { text: draft.music }, () => { draft.music = ''; keepDraft(); buzz('success'); toast(C.texts.music_received); }), 'main')),
      S.music.length > 0 && h('div', {}, h('h2', {}, 'Твои заявки'), h('div', { class: 'list' }, S.music.slice().reverse().map(t => h('p', {}, t)))))];
  },
  wish() {
    return [h('div', { class: 'stack wide' }, h('div', {}, head('Тайное пожелание', S.wishDrawn ? 'Его написал кто-то из гостей или ведущих.' : C.texts.wish_prompt, 'wish')),
      S.wishDrawn ? hang(h('div', { class: 'toy mission pink' }, mascot('kolya', 'joy'), h('p', {}, S.wishDrawn)))
        : S.wishesOpen ? btn('Получить своё пожелание', () => act('wishDraw', {}, () => buzz('success')), 'main') : null,
      h('div', { class: 'stack' }, S.wishDrawn && h('h2', {}, 'Написать другому гостю'), field('wish', 'Твоё пожелание', C.wishMax),
        btn('Отправить пожелание', () => act('wish', { text: draft.wish }, () => { draft.wish = ''; keepDraft(); buzz('success'); toast(C.texts.wish_received); }), S.wishesOpen && !S.wishDrawn ? '' : 'main'),
        btn('Подставить готовое', () => { const l = C.presets.filter(t => t !== draft.wish); draft.wish = l[Math.floor(Math.random() * l.length)]; keepDraft(); draw(true); }, 'line')),
      S.wishSent > 0 && h('p', { class: 'soft' }, 'Отправлено: ' + S.wishSent + '. ' + (S.wishesOpen ? '' : 'Своё пожелание можно будет получить после полуночи.')))];
  },
  compass() {
    const y = year || (S.now >= midnight ? 'after_midnight' : 'before_midnight'), list = C.compass[y], i = compassAt % list.length;
    return [h('div', { class: 'stack wide' }, h('div', {}, head('Новогодний компас', C.texts.compass_intro, 'compass')),
      seg([['before_midnight', 'Уходящий год'], ['after_midnight', 'Новый год']], y, v => { year = v; compassAt = 0; }),
      hang(h('div', { class: 'toy mission' }, h('p', {}, list[i].text))), btn('Следующий вопрос', () => { compassAt++; draw(true); }, 'main'))];
  }
};
function field(name, label, max) {
  const el = h('textarea', { id: 'f-' + name, 'aria-label': label, placeholder: label, maxlength: max });
  el.value = draft[name];
  el.addEventListener('input', () => { draft[name] = el.value; keepDraft(); });
  return el;
}

// Правка карточки: набранное живёт здесь, пока ведущий не сохранит или не выйдет.
const cardOf = (kind, id) => C.host.cards.find(x => x.kind === kind).cards.find(c => c.id === id);
function openEdit(kind, id) {
  const c = cardOf(kind, id);
  edit = { kind, id, was: Object.fromEntries(c.fields.map(f => [f[0], f[1]])), values: Object.fromEntries(c.fields.map(f => [f[0], f[1]])), from: scrollY };
  sure = false; draw(true); scrollTo(0, 0);
}
function closeEdit() { const y = edit.from; edit = null; sure = false; draw(true); scrollTo(0, y); }
const editDirty = () => edit.songs ? JSON.stringify(edit.songs) !== edit.was : Object.keys(edit.values).some(k => edit.values[k] !== edit.was[k]);
const pen = (kind, id) => h('button', { class: 'pen', 'aria-label': 'Исправить', on: () => openEdit(kind, id) }, svg('0 0 24 24', '<path d="M5 19l1-4.500L16.500 4l3.500 3.500L9.500 18zM14 6.500l3.500 3.500" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'));
const pickRow = (kind, id, row) => h('div', { class: 'pick' }, row, pen(kind, id));
function openSongs(o) {
  const songs = o.songs.map(([video, name]) => ({ name, link: 'https://youtu.be/' + video }));
  edit = { id: o.id, songs, was: JSON.stringify(songs), from: scrollY };
  sure = false; draw(true); scrollTo(0, 0);
}
function songsEditor() {
  const o = C.track.options.find(x => x.id === edit.id), done = text => () => { closeEdit(); buzz('success'); toast(text); };
  let playing = null;
  const input = (song, key, label, max) => { const el = h('textarea', { rows: 1, class: 'one', maxlength: max }); el.value = song[key]; const grow = () => { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; }; requestAnimationFrame(grow); el.addEventListener('input', () => { song[key] = el.value; grow(); }); return h('label', {}, h('span', { class: 'soft small' }, label), el); };
  return h('div', { class: 'stack wide' },
    h('div', {}, backBtn(sure === 'leave' ? 'Выйти без сохранения' : 'Назад', () => {
      if (editDirty() && sure !== 'leave') { sure = 'leave'; toast('Правка не сохранена. Нажмите ещё раз, чтобы выйти без неё.'); return draw(true); }
      closeEdit();
    }), h('div', { class: 'stack' }, h('h2', {}, 'Песни: ' + o.text), h('p', { class: 'soft' }, 'Гости слушают их по порядку. Нужны название и ссылка на ролик YouTube.'))),
    h('div', { class: 'stack' }, edit.songs.length < 120 && btn('Добавить песню', () => { edit.songs.unshift({ name: '', link: '' }); draw(true); }, 'line'),
      btn('Сохранить', () => act('songsSave', { id: edit.id, songs: edit.songs }, done('Песни сохранены.')), 'main'),
      o.edited && btn(sure === 'reset' ? 'Точно вернуть исходные песни' : 'Вернуть исходные песни', () => {
        if (sure !== 'reset') { sure = 'reset'; return draw(true); }
        act('songsReset', { id: edit.id }, done('Вернули исходные песни.'));
      }, 'line')),
    edit.songs.map((song, i) => {
      const box = h('div', {});
      return h('div', { class: 'stack edit' }, input(song, 'name', 'Песня ' + (i + 1) + ', исполнитель и название', 100), input(song, 'link', 'Ссылка на YouTube', 300),
        h('div', { class: 'row' }, btn('Послушать', () => {
          const id = /(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:[^#\s]*&)?v=|shorts\/|embed\/|live\/))([\w-]{11})(?![\w-])/.exec(song.link);
          if (!id) return toast('Нужна ссылка на ролик YouTube.');
          if (playing) playing.replaceChildren();
          playing = playing === box ? null : box;
          if (playing) box.replaceChildren(h('div', { class: 'player' }, youtube(id[1], song.name)));
        }, 'slim'), edit.songs.length > 1 && btn('Убрать', () => { edit.songs.splice(i, 1); draw(true); }, 'slim line')), box);
    }));
}
function editor() {
  const c = cardOf(edit.kind, edit.id), hasOptions = c.fields.some(f => f[0].startsWith('option:'));
  let n = 0;
  const label = key => key === 'question' ? 'Вопрос' : key === 'explanation' ? 'Пояснение после ответа' : key === 'text' ? 'Текст карточки' : key === 'task' ? 'Задача для гостей'
    : 'Вариант ' + ++n + (key === 'option:' + c.right ? ', верный' : '');
  return h('div', { class: 'stack wide' },
    h('div', {}, backBtn(sure === 'leave' ? 'Выйти без сохранения' : 'Назад', () => {
      if (editDirty() && sure !== 'leave') { sure = 'leave'; toast('Правка не сохранена. Нажмите ещё раз, чтобы выйти без неё.'); return draw(true); }
      closeEdit();
    }), h('div', { class: 'stack' }, h('h2', {}, 'Исправить карточку'), h('p', { class: 'soft' }, C.host.cards.find(x => x.kind === edit.kind).name + (c.edited ? '. Текст уже исправлен.' : '')))),
    h('div', { class: 'stack edit' }, c.fields.map(([key, , max]) => {
      const el = h('textarea', { id: 'e-' + key, maxlength: max, rows: 1, class: key.startsWith('option:') ? 'one' : 'card' });
      el.value = edit.values[key];
      const grow = () => { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; };
      el.addEventListener('input', () => { edit.values[key] = el.value; grow(); });
      requestAnimationFrame(grow);
      return h('label', {}, h('span', { class: 'soft small' }, label(key)), el);
    })),
    h('div', { class: 'stack' },
      btn('Сохранить', () => act('cardSave', { kind: edit.kind, id: edit.id, values: edit.values }, () => { closeEdit(); buzz('success'); toast('Карточка исправлена.'); }), 'main'),
      c.edited && btn(sure === 'reset' ? 'Точно вернуть исходный текст' : 'Вернуть исходный текст', () => {
        if (sure !== 'reset') { sure = 'reset'; return draw(true); }
        act('cardReset', { kind: edit.kind, id: edit.id }, () => { closeEdit(); toast('Вернули исходный текст.'); });
      }, 'line'),
      hasOptions && h('p', { class: 'soft small' }, 'Если вопрос уже идёт, правка появится при следующем запуске.')));
}

const DECK_ORDER = ['operations', 'charades', 'sounds', 'telephone', 'questions', 'neighbor'];
let prizeText = null; // набранное название награды, пока его не сохранили
// Общие миссии: одна идёт, остальные ждут в каталоге.
const DESK_OF = { majority: ['guess', 'Открыть «Большинство»'], quiz: ['round', 'Открыть квиз'], music: ['music', 'Открыть песни'] };
function casesPanel() {
  const L = S.agency.live, H = S.agency.host.live, now = L.active, was = { success: 'Получилось', alternative: 'Другой способ', skipped: 'Пропущена' };
  const c = C.host.cases.find(x => x.id === (now ? H.caseId : caseId)), about = (name, text) => h('p', {}, h('span', { class: 'soft small' }, name), h('br'), text);
  const end = outcome => act('liveCaseResolve', { runId: now.runId, outcome, text: draft.result }, () => { draft.result = ''; keepDraft(); caseId = ''; buzz('success'); scrollTo(0, 0); toast(outcome === 'skipped' ? 'Миссия пропущена.' : 'Готово. Итог вышел в комиксе вечера.'); });
  const view = c && h('div', { class: 'note stack' }, h('div', {}, h('span', { class: 'soft small' }, now ? 'Идёт сейчас' : 'Общая миссия, ' + c.duration.charAt(0).toLowerCase() + c.duration.slice(1)), h('h2', {}, now ? now.title : c.title)),
    about('Гости прочитают', now ? now.text : c.text), about('Задача', now ? now.task : c.task), about('Вам: что делать', c.cue), about('Получилось, если', c.criterion), about('Другой способ', c.other),
    now ? [DESK_OF[now.module] && btn(DESK_OF[now.module][1], () => { panel = DESK_OF[now.module][0]; draw(true); scrollTo(0, 0); }, 'line'),
      h('div', { class: 'stack edit' }, field('result', 'Свой итог, если хотите. Иначе Санта ответит готовым', C.host.resultMax)),
      btn('Получилось', () => end('success'), 'main'), h('div', { class: 'row' }, btn('Другой способ', () => end('alternative'), 'slim line'), btn('Пропустить', () => end('skipped'), 'slim line'))]
    : [h('button', { class: 'switch', role: 'switch', 'aria-checked': String(orderPush), on: () => { orderPush = !orderPush; draw(true); } }, 'Прислать и в чат с ботом'),
      btn('Запустить', () => act('liveCaseStart', { caseId: c.id, push: orderPush }, r => { buzz('success'); scrollTo(0, 0); toast('Досье у гостей.' + (r.asked ? r.sent == null ? ' В чаты ещё рассылаем.' : ' В чат дошло: ' + r.sent + ' из ' + r.asked + '.' : '')); }), 'main', { disabled: S.status !== 'open' || !!H.was[c.id] && H.was[c.id] !== 'skipped' }),
      btn('Закрыть', () => { caseId = ''; draw(true); }, 'slim line')]);
  return h('div', { class: 'stack' }, view, h('div', {}, h('h2', {}, 'Общие миссии'), h('p', { class: 'soft' }, now ? 'Сначала закройте ту, что идёт.' : 'Досье увидят все гости, даже без контракта. Итог подтверждаете вы.'),
    [['L', ''], ['R', 'Запас'], ['D', 'Танцы']].map(([k, name]) => [name && h('h3', {}, name), k === 'D' && h('p', { class: 'soft small' }, 'Если люди уже танцуют, не прерывайте их.'),
      h('div', { class: 'list' }, C.host.cases.filter(x => x.id[0] === k).map(x => pickRow('live', x.id, h('button', { disabled: !!now, on: () => { caseId = x.id; draw(true); scrollTo(0, 0); } }, h('span', {}, h('b', {}, x.title), h('br'), h('span', { class: 'soft small' }, x.duration)), h('span', { class: 'tag' }, now && H.caseId === x.id ? 'Идёт' : H.was[x.id] ? was[H.was[x.id]] : 'Выбрать')))))])));
}
const PANELS = {
  santa() {
    const H = S.agency.host, sent = t => H.orders.some(o => o.text === t);
    return h('div', { class: 'stack wide' }, casesPanel(),
      h('div', { class: 'stack edit' }, h('h2', {}, 'Сообщение от Санты'), h('div', { class: 'chips in' }, [['all', 'Всем']].concat(C.agency.depts.map(d => [d.id, d.short])).map(([id, name]) => h('button', { 'aria-pressed': String(orderTo === id), on: () => { orderTo = id; draw(true); } }, name))),
        field('santa', 'Напишите сами или возьмите готовое ниже', C.host.orderMax),
        orderOf && h('button', { class: 'tag', style: 'min-height:44px;justify-self:start', on: () => { orderOf = ''; draw(true); } }, 'Картинка: ' + (C.host.orders.find(o => o.id === orderOf) || {}).name + ' ✕'),
        h('button', { class: 'switch', role: 'switch', 'aria-checked': String(orderPush), on: () => { orderPush = !orderPush; draw(true); } }, 'Прислать и в чат с ботом'),
        btn('Отправить', () => { if (!draft.santa.trim()) return toast('Напишите текст или возьмите готовый.'); act('santaSend', { text: draft.santa, to: orderTo, push: orderPush, order: orderOf }, r => { draft.santa = ''; orderOf = ''; keepDraft(); buzz('success'); scrollTo(0, 0); toast('Отправлено в игру.' + (r.asked ? r.sent == null ? ' В чаты ещё рассылаем.' : ' В чат дошло: ' + r.sent + ' из ' + r.asked + '.' : '')); }); }, 'main', { disabled: S.status !== 'open' }),
        h('p', { class: 'soft small' }, 'Гости увидят его как новый кадр комикса. Сообщение получат только те, кто подписал контракт: сейчас ' + H.agents.length + '.')),
      h('div', {}, h('h2', {}, 'Готовые события'), h('div', { class: 'list' }, C.host.orders.map(o => { const text = cardOf('order', o.id).fields[0][1]; return pickRow('order', o.id, h('button', { on: () => { draft.santa = text; orderOf = o.id; keepDraft(); draw(true); scrollTo(0, 0); } },
        h('span', {}, h('b', {}, o.name), h('br'), h('span', { class: 'small' }, text), h('br'), h('span', { class: 'soft small' }, 'В зале: ' + o.cue)), h('span', { class: 'tag' }, sent(text) ? 'Было' : 'Взять'))); }))),
      h('div', {}, h('h2', {}, 'Шифры для зала'), h('p', { class: 'soft' }, 'Напишите слова на карточках и спрячьте до прихода гостей. Каждому нашедшему +' + C.agency.xp.code + ' XP.'),
        h('div', { class: 'list' }, C.host.codes.map(c => pickRow('code', c.id, h('div', {  style: 'flex:1;padding:14px 0' }, h('b', {}, cardOf('code', c.id).fields[0][1]), h('br'), h('span', { class: 'soft small' }, c.place)))))),
      H.orders.length > 0 && h('div', {}, h('h2', {}, 'Уже отправлено'), h('div', { class: 'list' }, H.orders.slice(0, 10).map(o => h('p', {}, h('span', { class: 'soft small' }, o.to), h('br'), o.text)))));
  },
  agents() {
    const G = S.agency, H = G.host, who = H.agents.find(a => a.id === aim), unit = G.depts.find(d => d.id === aim), done = () => { buzz('success'); };
    const pick = id => { aim = aim === id ? '' : id; draw(true); scrollTo(0, 0); };
    return h('div', { class: 'stack wide' },
      who || unit ? h('div', { class: 'note stack' }, h('h2', {}, who ? who.code : deptOf(unit.id).name), h('p', {}, who ? who.name + ', ' + deptOf(who.dept).name + '. ' + who.xp + ' XP.' : unit.xp + ' XP.'),
        !G.final && h('div', { class: 'row' }, C.host.bonus.map(x => btn('+' + x, () => act('bonusAdd', { to: aim, xp: x, after: H.lastBonus }, done), 'slim main'))),
        who && h('button', { class: 'switch', role: 'switch', 'aria-checked': String(who.nominee), on: () => act('nominee', { id: who.id, on: !who.nominee }) }, 'Номинант на приз симпатий'),
        who && !G.final && h('div', { class: 'stack' }, h('span', { class: 'soft small' }, 'Перевести в отдел'), h('div', { class: 'chips in' }, C.agency.depts.map(d => h('button', { 'aria-pressed': String(who.dept === d.id), on: () => act('agentMove', { id: who.id, dept: d.id }) }, d.short)))),
        h('div', { class: 'row' }, who && btn('Другое имя', () => act('agentRename', { id: who.id }), 'slim line'), btn('Готово', () => pick(aim), 'slim line')))
        : h('p', { class: 'soft' }, 'Нажмите на отдел или агента, чтобы начислить XP. За миссии, квиз, бинго и «Большинство» XP идёт сам.'),
      h('div', {}, h('h2', {}, 'Отделы'), h('div', { class: 'list' }, G.depts.slice().sort((a, b) => b.xp - a.xp).map(d => h('button', { on: () => pick(d.id) }, h('span', {}, deptOf(d.id).name, h('br'), h('span', { class: 'soft small' }, 'Агентов: ' + d.size)), h('span', { class: 'tag' }, d.xp + ' XP'))))),
      h('div', {}, h('h2', {}, 'Агенты: ' + H.agents.length), h('div', { class: 'list' }, H.agents.map(a => h('button', { on: () => pick(a.id) }, h('span', {}, a.code, h('br'), h('span', { class: 'soft small' }, a.name + ', ' + deptOf(a.dept).short + (a.nominee ? ', номинант' : ''))), h('span', { class: 'tag' }, a.xp + ' XP'))))),
      H.bonuses.length > 0 && h('div', {}, h('h2', {}, 'Журнал начислений'), h('div', { class: 'list' }, H.bonuses.map(b => h('div', { class: 'row' }, h('p', { style: 'flex:1' }, b.to + ': +' + b.xp + (b.off ? ', отменено' : '')), !b.off && !G.final && h('button', { class: 'tag', style: 'min-height:44px', on: () => act('bonusOff', { id: b.id }) }, 'Отменить'))))));
  },
  final() {
    const G = S.agency, H = G.host, F = H.fav, open = F.status === 'open', n = H.nominations;
    const text = n.map(x => x.name + ': ' + x.who.join(', ') + ' (' + x.value + ')').concat('', G.depts.slice().sort((a, b) => a.place - b.place).map(d => d.place + '. ' + deptOf(d.id).name + ': ' + d.xp + ' XP'), '', H.agents.map(a => a.code + ' (' + a.name + '): ' + a.xp + ' XP')).join('\n');
    return h('div', { class: 'stack wide' },
      h('div', { class: 'stack' }, h('h2', {}, G.final ? 'Итоги объявлены' : 'Объявить итоги'), h('p', { class: 'soft' }, G.final ? 'Гости видят победителей, счёт заморожен.' : 'Гости увидят лучший отдел, трёх лучших агентов и приз симпатий. Счёт остановится.'),
        G.final ? btn('Вернуть игру', () => act('finalHide'), 'line') : btn(sure === 'final' ? 'Точно объявить итоги' : 'Объявить итоги гостям', () => { if (sure !== 'final') { sure = 'final'; return draw(true); } act('finalShow', {}, () => { sure = false; buzz('success'); scrollTo(0, 0); }); }, 'main', { disabled: !H.agents.length })),
      h('div', { class: 'stack' }, h('h2', {}, 'Приз зрительских симпатий'),
        F.rows.length ? h('div', { class: 'list' }, F.rows.map(r => h('p', {}, r.leader ? h('b', {}, r.code + ' (' + r.name + ')') : r.code + ' (' + r.name + ')', r.votes != null && ': ' + r.votes))) : h('p', { class: 'soft' }, 'Отметьте номинантов на вкладке «Агенты»: тех, кто пел, танцевал и рисковал репутацией. Лучше от трёх до шести.'),
        (open || F.status === 'closed') && h('p', { class: 'soft' }, 'Проголосовали: ' + F.voters + '.'),
        !G.final && F.rows.length > 1 && btn(open ? 'Завершить голосование' : F.status === 'closed' ? 'Открыть снова' : 'Начать голосование', () => act('favStatus', { status: open ? 'closed' : 'open' }), open ? 'main' : 'line', { disabled: S.status !== 'open' })),
      h('div', {}, h('h2', {}, 'Номинации'), n.length ? h('div', { class: 'list' }, n.map(x => h('p', {}, h('b', {}, x.name), h('br'), x.who.length > 4 ? 'Ничья: ' + x.who.length + ' агентов' : x.who.join(', '), h('br'), h('span', { class: 'soft small' }, x.value)))) : h('p', { class: 'soft' }, 'Появятся, когда гости подпишут контракты.')),
      h('div', { class: 'stack' }, h('h2', {}, 'Отделы'), deptBars(G.depts)),
      n.length > 0 && btn('Скопировать всю таблицу', () => (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(() => toast('Таблица скопирована.'), () => toast('Не удалось скопировать на этом телефоне.')), 'line'));
  },
  missions() {
    const W = S.champion, list = S.host.missions;
    const el = h('textarea', { rows: 1, class: 'one', maxlength: 120, placeholder: 'Например, ужин на двоих', 'aria-label': 'Награда' });
    el.value = prizeText == null ? S.prize : prizeText;
    el.addEventListener('input', () => { prizeText = el.value; });
    return h('div', { class: 'stack wide' },
      W ? h('div', { class: 'stack' }, h('p', { class: 'soft' }, 'Победитель объявлен, гости видят имя'), h('h2', {}, W.name), h('p', {}, missionsText(W.done) + ' за вечер.' + (S.prize ? ' Награда: ' + S.prize + '.' : '')),
          btn(sure === 'champion' ? 'Точно убрать объявление' : 'Убрать объявление', () => { if (sure !== 'champion') { sure = 'champion'; return draw(true); } act('championHide', {}, () => { sure = false; }); }, 'line'))
        : h('div', { class: 'stack' }, h('h2', {}, 'Награда за тайные миссии'), h('p', { class: 'soft' }, 'Её получит гость, который выполнит больше всех миссий за вечер. Ведущие в счёт не идут.'),
          list.length > 0 && btn(sure === 'champion' ? 'Точно объявить: ' + list[0].name : 'Объявить победителя', () => { if (sure !== 'champion') { sure = 'champion'; return draw(true); } act('championShow', {}, () => { sure = false; buzz('success'); scrollTo(0, 0); }); }, 'main')),
      h('div', { class: 'stack edit' }, h('label', {}, h('span', { class: 'soft small' }, 'Что получит победитель'), el),
        btn('Сохранить награду', () => act('prizeSave', { text: el.value }, () => { prizeText = null; toast(S.prize ? 'Награда сохранена, гости её видят.' : 'Награда убрана, гости о ней не узнают.'); })),
        h('p', { class: 'soft small' }, S.prize ? 'Гости видят награду на странице миссий. Чтобы скрыть её, сотрите текст и сохраните.' : 'Пока награда не вписана, гости о ней не знают. Счёт идёт всё равно.')),
      h('div', {}, h('h2', {}, 'Кто сколько выполнил'), list.length ? h('div', { class: 'list' }, list.map((x, i) => h('p', {}, (i + 1) + '. ' + x.name + ': ' + x.done))) : h('p', { class: 'soft' }, 'Пока никто не выполнил ни одной миссии.'),
        list.length > 1 && h('p', { class: 'soft small' }, 'При равном счёте выше тот, кто успел раньше.')));
  },
  track() {
    const t = S.track, open = t.status === 'open';
    return h('div', { class: 'stack wide' },
      h('div', { class: 'stack' }, h('h2', {}, open ? 'Голосование открыто' : t.status === 'closed' ? 'Голосование завершено' : C.track.title),
        h('p', { class: 'soft' }, open ? 'Гости видят его сразу, как открывают игры. Мероприятие открывать не нужно.' : t.status === 'closed' ? 'Новые голоса не принимаются.' : 'Гости выберут музыку и предложат песни до праздника. Мероприятие открывать не нужно.'),
        btn(open ? 'Завершить голосование' : t.status === 'closed' ? 'Открыть снова' : 'Начать голосование', () => act('trackStatus', { status: open ? 'closed' : 'open' }), open ? 'line' : 'main')),
      h('div', { class: 'row' }, h('div', { class: 'big count' }, String(t.voters)), h('p', {}, plural(t.voters, 'гость проголосовал', 'гостя проголосовали', 'гостей проголосовало'))),
      t.voters > 0 && h('div', { class: 'stack' }, t.rows.map(o => h('div', { class: 'bar' + (o.count && o.count === t.rows[0].count ? ' top' : '') }, h('div', {}, h('span', {}, o.text + (o.years ? ', ' + o.years : '')), h('em', {}, o.count + ' (' + o.percent + '%)')), h('i', { w: o.percent }))),
        h('p', { class: 'soft small' }, 'Процент гостей, которые выбрали эту музыку. Можно выбрать до трёх вариантов, поэтому в сумме бывает больше 100%.')),
      h('div', {}, h('h2', {}, 'Песни от гостей: ' + t.wishes.length), t.wishes.length > 0 && h('div', { class: 'list' }, t.wishes.map(w => h('div', {}, h('p', {}, w.song), w.link && h('p', { class: 'small wrap' }, link(w.link, w.link)), h('p', { class: 'soft small' }, w.name))))),
      (t.voters > 0 || t.liked.length > 0) && h('div', { class: 'stack' }, btn('Получить результаты', () => act('trackReport', {}, r => {
        report = r.sent ? '' : r.report.text;
        toast(r.sent ? 'Отчёт и две таблицы отправлены тебе в Telegram.' : r.bot ? 'Бот не может тебе написать. Открой @' + r.bot + ', нажми Start и повтори.' : 'Отчёт готов, его можно скопировать ниже.');
      }), 'main'), h('p', { class: 'soft small' }, 'Отчёт, таблица голосов и список песен для диджея придут в чат с ботом Prooloog.'),
        t.liked.length > 0 && btn('Скопировать любимые песни гостей', () => (navigator.clipboard ? navigator.clipboard.writeText(t.liked.map(x => x.name.replace(/^(Earth, Wind & Fire|[^,]*), /, '$1 — ')).join('\n')) : Promise.reject()).then(() => toast('Список скопирован.'), () => toast('Не удалось скопировать на этом телефоне.')), 'line'),
        report && h('div', { class: 'note wrap', style: 'white-space:pre-line' }, report), report && btn('Скопировать отчёт', () => (navigator.clipboard ? navigator.clipboard.writeText(report) : Promise.reject()).then(() => toast('Отчёт скопирован.'), () => toast('Не удалось скопировать на этом телефоне.')), 'line')),
      h('div', {}, h('h2', {}, 'Песни в плеере'), h('div', { class: 'list' }, C.track.options.map(o => h('button', { on: () => openSongs(o) },
        h('span', {}, o.text, h('span', { class: 'soft small', style: 'display:block' }, 'Песен: ' + o.songs.length + o.songs.map(x => { const l = t.liked.find(y => y.id === x[0]); return l ? '; ' + x[1] + ' ♥ ' + l.count : ''; }).join(''))), h('span', { class: 'tag' }, 'Изменить'))))),
      !open && (t.voters > 0 || t.liked.length > 0) && btn(sure === 'track' ? 'Точно удалить голоса, песни и лайки' : 'Удалить голоса, песни и лайки', () => { if (sure !== 'track') { sure = 'track'; return draw(true); } act('trackClear', {}, () => { sure = false; report = ''; toast('Голоса удалены.'); }); }, 'line'));
  },
  round() {
    const r = S.round, H = S.host, used = H.used;
    const list = C.host.quiz, start = id => act('roundStart', { content: id }, () => scrollTo(0, 0));
    if (r) return h('div', { class: 'stack wide' },
      h('div', { class: 'stack' }, h('p', { class: 'soft' }, 'Идёт квиз'), h('h2', {}, r.question)),
      h('div', { class: 'row' }, h('div', { class: 'big count' }, String(H.answered)), h('p', {}, plural(H.answered, 'ответ', 'ответа', 'ответов') + ', в игре ' + H.players + ' ' + plural(H.players, 'человек', 'человека', 'человек'))),
      h('div', { class: 'list' }, r.options.map(o => h('p', {}, o.text + (H.correct === o.id ? ' (верный ответ)' : '')))),
      btn(C.texts.host_buttons.close_round, () => act('roundClose', { round: r.id }, () => scrollTo(0, 0)), 'main'));
    const next = list.find(q => !used[q.id]);
    return h('div', { class: 'stack wide' },
      S.last && h('div', { class: 'stack' }, h('p', { class: 'soft' }, 'Результат, гости его тоже видят'), results(Object.assign({}, S.last, { my: null }))),
      h('div', { class: 'stack' }, next && btn('Запустить следующий вопрос', () => start(next.id), 'main', { disabled: S.status !== 'open' }),
        next && h('p', { class: 'soft small' }, 'Следующий: ' + next.question)),
      h('div', {}, h('h2', {}, 'Или выберите сами'), h('div', { class: 'list' }, list.map(q => pickRow('quiz', q.id, h('button', { disabled: S.status !== 'open', on: () => start(q.id) }, h('span', {}, q.question), h('span', { class: 'tag' }, used[q.id] ? 'Был' : 'Начать')))))));
  },
  guess() {
    const G = S.guess, H = G.host, r = G.round, list = C.host.guess, open = S.status === 'open', T = C.guess;
    const start = id => act('guessOpen', { question: id }, () => { sure = false; scrollTo(0, 0); });
    const ask = (text, yes, on) => btn(sure === text ? yes : text, () => { if (sure !== text) { sure = text; return draw(true); } sure = false; on(); }, 'line');
    const cancel = () => ask('Отменить раунд', 'Точно отменить раунд', () => act('guessCancel', { round: r.id }, () => scrollTo(0, 0)));
    const names = (title, l) => l.length > 0 && h('p', {}, h('b', {}, title + ': '), l.join(', ') + '.');
    const outcome = x => [results(x), h('div', { class: 'stack' }, names('Угадали', x.right), names('Не угадали', x.wrong), names('Без прогноза', x.none))];
    if (r && r.open) return h('div', { class: 'stack wide' },
      h('div', { class: 'stack' }, h('p', { class: 'soft' }, 'Идёт раунд'), h('h2', {}, r.question)),
      h('div', { class: 'list' }, r.options.map(o => h('p', {}, o.text))),
      h('div', { class: 'stack' }, h('p', {}, h('b', {}, 'Свой ответ: '), H.answers + ' из ' + S.host.players), h('p', {}, h('b', {}, 'Ответ и прогноз: '), H.pairs + ' из ' + S.host.players)),
      h('div', { class: 'stack' }, btn('Закрыть голосование', () => act('guessClose', { round: r.id }, () => { sure = false; scrollTo(0, 0); }), 'main'), cancel()));
    if (r) return h('div', { class: 'stack wide' },
      h('p', { class: 'soft' }, 'Голосование закрыто. Результат пока видят только ведущие.'),
      H.result.total === 1 && h('div', { class: 'note' }, h('p', {}, 'Ответил один человек. Такой раунд лучше отменить.')),
      outcome(H.result),
      h('div', { class: 'stack' }, btn('Показать результат гостям', () => act('guessPublish', { round: r.id }, () => { sure = false; scrollTo(0, 0); }), 'main'), cancel()));
    const next = list.find(q => !H.used[q.id]);
    return h('div', { class: 'stack wide' },
      !G.last && h('div', { class: 'stack' }, h('h2', {}, T.title), h('p', { class: 'soft' }, T.host_rules)),
      G.finished && h('h2', {}, 'Игра окончена'),
      G.last && G.last.cancelled && h('p', { class: 'soft' }, T.cancelled + '. Баллы не начислены.'),
      H.result && !G.finished && h('div', { class: 'stack' }, h('p', { class: 'soft' }, 'Результат показан гостям. Имена видите только вы.'), outcome(H.result)),
      h('div', { class: 'stack' }, next && btn(G.finished ? 'Начать новую игру' : G.last ? 'Следующий вопрос' : 'Начать игру', () => start(next.id), 'main', { disabled: !open }),
        next && h('p', { class: 'soft small' }, (G.last ? 'Следующий: ' : 'Первый вопрос: ') + next.question),
        G.rounds > 0 && !G.finished && ask('Завершить игру', 'Точно завершить игру', () => act('guessFinish', {}, () => scrollTo(0, 0)))),
      H.table.length > 0 && h('div', {}, h('h2', {}, 'Баллы, раундов: ' + G.rounds), h('div', { class: 'list' }, H.table.map(x => h('p', {}, x.place + '. ' + x.name + ': ' + x.points)))),
      h('div', {}, h('h2', {}, 'Или выберите сами'), h('div', { class: 'list' }, list.map(q => pickRow('majority', q.id, h('button', { disabled: !open, on: () => start(q.id) }, h('span', {}, q.question, h('br'), h('span', { class: 'soft small' }, q.category)), h('span', { class: 'tag' }, H.used[q.id] ? 'Был' : 'Начать')))))));
  },
  decks() {
    const cur = C.host.decks.find(d => d.id === deck);
    if (!cur) return h('div', { class: 'list' }, DECK_ORDER.map(id => C.host.decks.find(d => d.id === id)).map(d => h('button', { on: () => { deck = d.id; draw(true); } }, h('span', {}, h('b', {}, d.name), h('br'), h('span', { class: 'soft small' }, d.how)))));
    const text = S.host.decks[deck];
    return h('div', { class: 'stack wide' }, h('div', {}, backBtn('Все категории', () => { deck = ''; draw(true); }), h('div', { class: 'stack' }, h('h2', {}, cur.name), h('p', { class: 'soft' }, cur.how))),
      text && hang(h('div', { class: 'toy mission peach' }, h('p', {}, text))),
      h('div', { class: 'stack' }, btn(text ? 'Следующая карточка' : 'Показать карточку', () => act('deckNext', { deck }), 'main'),
        text && btn('Исправить карточку', () => openEdit(deck, S.host.deckIds[deck]), 'line')));
  },
  music() {
    const names = { new: 'Новая', reviewed: 'Просмотрена', played: 'Сыграна' }, rank = { new: 0, reviewed: 1, played: 2 };
    const l = S.host.music.slice().sort((a, b) => rank[a.status] - rank[b.status]);
    if (!l.length) return h('p', { class: 'soft' }, 'Заявок пока нет. Напомните гостям про кнопку «Заказать песню».');
    return h('div', { class: 'list' }, l.map(m => h('div', { class: 'stack' }, h('div', {}, h('b', {}, m.text), h('p', { class: 'soft small' }, m.name + '. ' + names[m.status])),
      m.status !== 'played' && h('div', { class: 'row' }, m.status === 'new' && btn('Просмотрена', () => act('musicStatus', { id: m.id, status: 'reviewed' }), 'slim line'), btn('Сыграна', () => act('musicStatus', { id: m.id, status: 'played' }), 'slim line')))));
  },
  wishes() {
    const l = S.host.wishes, wait = l.filter(w => w.status === 'new'), ok = l.filter(w => w.status === 'ok');
    return h('div', { class: 'stack wide' },
      h('div', { class: 'stack' }, h('button', { class: 'switch', role: 'switch', 'aria-checked': String(S.wishesOpen), on: () => act('wishesOpen', { on: !S.wishesOpen }) }, 'Гости могут получить пожелание'),
        h('p', { class: 'soft small' }, 'Включите после полуночи. Каждый получит одно чужое одобренное или готовое.')),
      h('div', {}, h('h2', {}, 'На проверке: ' + wait.length), h('div', { class: 'list' }, wait.map(w => h('div', { class: 'stack' }, h('p', {}, w.text),
        h('div', { class: 'row' }, btn('Одобрить', () => act('wishReview', { id: w.id, status: 'ok' }), 'slim'), btn('Отклонить', () => act('wishReview', { id: w.id, status: 'no' }), 'slim line')))))),
      h('div', { class: 'stack' }, h('h2', {}, 'Одобрено: ' + ok.length), ok.length > 0 && h('div', { class: 'list' }, ok.map(w => h('p', {}, w.text + (w.given ? ' (уже получено)' : '')))),
        btn('Скопировать для печати', () => {
          const all = ok.map(w => w.text).concat(C.presets).join('\n\n');
          (navigator.clipboard ? navigator.clipboard.writeText(all) : Promise.reject()).then(() => toast('Скопировано: одобренные и готовые пожелания.'), () => toast('Не удалось скопировать на этом телефоне.'));
        }, 'line')));
  },
  texts() {
    const s = C.host.cards.find(x => x.kind === textsOf);
    if (!s) return h('div', { class: 'stack' }, h('p', { class: 'soft' }, 'Здесь можно исправить текст любой карточки. Гости увидят правку сразу.'),
      h('div', { class: 'list' }, C.host.cards.map(x => { const n = x.cards.filter(c => c.edited).length; return h('button', { on: () => { textsOf = x.kind; draw(true); scrollTo(0, 0); } }, h('span', {}, x.name), h('span', { class: 'tag' }, n ? 'Исправлено: ' + n : String(x.cards.length))); })));
    return h('div', { class: 'stack wide' }, h('div', {}, backBtn('Все разделы', () => { textsOf = ''; draw(true); }), h('h2', {}, s.name)),
      h('div', { class: 'list' }, s.cards.map(c => pickRow(s.kind, c.id, h('button', { on: () => openEdit(s.kind, c.id) }, h('span', {}, c.fields[0][1]), c.edited && h('span', { class: 'tag' }, 'Исправлено'))))));
  },
  setup() {
    const N = { bingo: 'Социальное бинго', missions: 'Тайные миссии', rounds: 'Новогодний квиз', music: 'Заявки на песни', wishes: 'Пожелания', compass: 'Компас', majority: C.guess.title, agency: C.agency.title };
    const open = S.status === 'open', W = S.host.winners;
    return h('div', { class: 'stack wide' },
      h('div', { class: 'stack' }, h('h2', {}, open ? 'Мероприятие открыто' : S.status === 'closed' ? 'Мероприятие закрыто' : 'Мероприятие ещё не открыто'),
        h('p', { class: 'soft' }, 'В игре: ' + S.host.players),
        btn(open ? C.texts.host_buttons.close_event : C.texts.host_buttons.open_event, () => act('status', { status: open ? 'closed' : 'open' }), open ? 'line' : 'main')),
      h('div', {}, h('h2', {}, 'Собрали бинго: ' + W.length), W.length > 0 && h('div', { class: 'list' }, W.map(w => h('p', {}, w.name)))),
      h('div', {}, h('h2', {}, 'Что видят гости'), Object.keys(N).map(k => h('button', { class: 'switch', role: 'switch', 'aria-checked': String(S.features[k]), on: () => act('feature', { name: k, on: !S.features[k] }) }, N[k]))),
      !open && h('div', { class: 'stack' }, h('h2', {}, 'Удалить все данные'), h('p', { class: 'soft' }, 'После репетиции и после праздника. Удалит карточки, голоса, заявки, пожелания и агентов без возврата. Исправленные тексты карточек, песни в плеере, название награды и голосование за саундтрек останутся.'),
        btn(sure ? 'Точно удалить всё' : 'Удалить все данные', () => { if (!sure) { sure = true; return draw(true); } act('reset', {}, () => { sure = false; toast('Данные удалены.'); }); }, sure ? 'main' : 'line')));
  }
};

function draw(force) {
  const typing = document.activeElement && document.activeElement.tagName === 'TEXTAREA' && app.contains(document.activeElement);
  if (!force && (typing || edit && edit.songs && tab === 'desk')) return; // в правке песен играет плеер
  const key = S && JSON.stringify(Object.assign({}, S, { now: Math.floor(S.now / 60000) }));
  if (!force && key === lastKey) return;
  lastKey = key;
  const active = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.k : null;
  let out, bottom = [];
  if (!C) out = [h('div', { class: 'stack' }, h('h1', {}, 'Новогодняя ночь в ARTUMI'), h('p', { class: 'soft' }, fatal || 'Открываем игры…'))];
  else if (fatal) out = [h('p', {}, fatal)];
  else {
    const host = S.me.host;
    if (host) bottom.push(h('div', { class: 'tabs' }, h('div', { class: 'dock' }, [['play', 'Игры'], ['desk', 'Пульт']].map(([id, name]) =>
      h('button', { 'aria-pressed': String(tab === id), on: () => { tab = id; sure = false; draw(true); scrollTo(0, 0); } }, svg('0 0 40 40', stroke(ICON[id]).replace(/stroke="[^"]*"/, 'stroke="currentColor"')), name)))));
    if (host && tab === 'desk') {
      const waitM = S.host.music.filter(m => m.status === 'new').length, waitW = S.host.wishes.filter(w => w.status === 'new').length;
      const items = [['santa', 'Санта'], ['agents', 'Агенты'], ['track', 'Саундтрек'], ['guess', 'Большинство'], ['missions', 'Миссии'], ['round', 'Квиз'], ['decks', 'Карточки'], ['music', 'Песни' + (waitM ? ' ' + waitM : '')], ['wishes', 'Пожелания' + (waitW ? ' ' + waitW : '')], ['final', 'Итоги'], ['texts', 'Тексты'], ['setup', 'Настройки']];
      out = edit ? [edit.songs ? songsEditor() : editor()] : [h('div', { class: 'stack wide' }, h('h1', {}, 'Пульт ведущих'), clockBox(true),
        h('div', { class: 'chips' }, items.map(([id, name]) => h('button', { 'aria-pressed': String(panel === id), on: () => { panel = id; sure = false; draw(true); } }, name))),
        S.status !== 'open' && !['setup', 'texts', 'track', 'missions', 'agents', 'final'].includes(panel) && h('div', { class: 'note stack' }, h('p', {}, 'Мероприятие закрыто для гостей.'), btn(C.texts.host_buttons.open_event, () => act('status', { status: 'open' }), 'main')),
        PANELS[panel]())];
    } else if (S.status !== 'open' && S.track.status === 'open') out = trackPage();
    else if (S.status !== 'open') {
      out = [hero(), h('div', { class: 'stack' }, h('h1', {}, 'Новогодняя ночь в ARTUMI'),
        S.status === 'closed' ? talk(C.texts.event_closed, 'joy') : talk(query.get('go') === 'track' && S.track.status === 'draft' ? 'Голосование за музыку скоро начнётся. Загляни чуть позже!' : quest() ? 'Santa OS ловит сигнал с Северного полюса. Скоро начнём!' : 'Скоро начнём! Игры откроются, когда мы дадим старт.', 'calm', 'wink'), S.status === 'draft' && S.track.status === 'closed' && h('p', {}, h('b', {}, C.track.title + '. '), C.track.closed, S.track.vote && ' Твой выбор: ' + named(S.track.vote.picks) + '.'), S.status === 'draft' && (quest() ? clockBox() : h('p', { class: 'soft' }, clock())), S.status === 'draft' && h('p', { class: 'soft small' }, 'Твой Telegram ID: ' + S.me.id))];
    } else {
      const need = { mission: 'missions', round: 'rounds', wish: 'wishes', guess: 'majority', cert: 'agency', fav: 'agency', comic: 'agency', story: 'agency', case: 'agency' }[screen] || screen;
      if (screen === 'track' ? S.track.status !== 'open' : screen !== 'home' && !S.features[need]) screen = 'home';
      out = SCREENS[screen]();
      if (S.features.rounds && S.round && !S.round.my && !['home', 'round'].includes(screen)) bottom.push(btn('Ведущие задали вопрос. Ответить', () => go('round'), 'main ping'));
      else if (guessWaits() && !['home', 'guess'].includes(screen)) bottom.push(btn('Угадай большинство: ответить', () => go('guess'), 'main ping'));
      else if (!host && freshCase() && !['home', 'agency', 'case', 'comic'].includes(screen)) bottom.push(btn('Санта прислал новое досье', () => go('case'), 'main ping'));
      else if (!host && unread() && !['home', 'agency', 'story', 'comic'].includes(screen)) bottom.push(btn('Сообщение от Санты', () => go('agency'), 'main ping'));
    }
    document.body.classList.toggle('hastabs', host);
    if (tg && tg.BackButton) tg.BackButton[screen !== 'home' && !(host && tab === 'desk') && S.status === 'open' ? 'show' : 'hide']();
  }
  const chips = app.querySelector('.chips'), left = chips ? chips.scrollLeft : 0;
  if (out[0] !== trackNode) trackNode = null;
  if (!trackNode || app.firstChild !== trackNode) app.replaceChildren(...out.flat(3).filter(Boolean));
  nav.replaceChildren(...bottom);
  if (app.querySelector('.chips')) app.querySelector('.chips').scrollLeft = left;
  if (active) { const el = app.querySelector('[data-k="' + active + '"]'); if (el) el.focus({ preventScroll: true }); }
}

window.onTelegram = () => {
  const w = window.Telegram && window.Telegram.WebApp;
  if (!w || !initData) return;
  tg = w;
  try {
    tg.ready(); tg.expand();
    if (tg.isVersionAtLeast('6.1')) { tg.setHeaderColor('#04172f'); tg.setBackgroundColor('#04172f'); tg.BackButton.onClick(back); }
  } catch (e) {}
  if (C) draw(true);
};
if (window.Telegram) window.onTelegram();
document.addEventListener('visibilitychange', refresh);
window.addEventListener('online', refresh);
document.addEventListener('focusout', () => setTimeout(refresh, 200));
setInterval(refresh, 3000);
refresh();
}
</script>
</body>
</html>`;

/* ------------------------------------------------------------------ */
/* Сервер                                                              */
/* ------------------------------------------------------------------ */
function checkInitData(initData, token) {
  const crypto = require('crypto');
  const params = new URLSearchParams(String(initData || ''));
  const hash = params.get('hash') || '';
  params.delete('hash');
  const text = [...params.entries()].map(([k, v]) => k + '=' + v).sort().join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const mine = crypto.createHmac('sha256', secret).update(text).digest();
  const theirs = Buffer.from(hash, 'hex');
  if (theirs.length !== mine.length || !crypto.timingSafeEqual(mine, theirs)) return null;
  return freshUser(params);
}

// Тот же вход без токена: Telegram подписывает данные ещё и своим ключом, для проверки хватает ID бота.
// https://core.telegram.org/bots/webapps#validating-data-for-third-party-use
const TELEGRAM_KEY = 'e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d';
function checkSignature(initData, botId, publicKey) {
  const crypto = require('crypto');
  const params = new URLSearchParams(String(initData || ''));
  const signature = Buffer.from(params.get('signature') || '', 'base64url');
  if (signature.length !== 64) return null;
  params.delete('hash');
  params.delete('signature');
  const text = botId + ':WebAppData\n' + [...params.entries()].map(([k, v]) => k + '=' + v).sort().join('\n');
  // Перед самим ключом стоит постоянный заголовок формата SPKI для Ed25519.
  const key = crypto.createPublicKey({ key: Buffer.from('302a300506032b6570032100' + (publicKey || TELEGRAM_KEY), 'hex'), format: 'der', type: 'spki' });
  return crypto.verify(null, Buffer.from(text), key, signature) ? freshUser(params) : null;
}

function freshUser(params) {
  // 48 часов: гость может держать страницу открытой всю ночь.
  if (!(Date.now() / 1000 - Number(params.get('auth_date')) <= 48 * 3600)) return null;
  try { return JSON.parse(params.get('user')); } catch (e) { return null; }
}

function createHandler(options) {
  const fs = require('fs');
  const { token, botId, dev } = options;
  if (!token && !botId && !dev) throw new Error('Не задан BOT_TOKEN или BOT_ID');
  const hostIds = (options.hostIds || []).map(String);
  const file = options.dataFile || './artumi-games-data.json';

  let saved = null;
  if (fs.existsSync(file)) saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  const engine = createEngine(CONTENT, saved);
  const save = () => {
    fs.writeFileSync(file + '.tmp', JSON.stringify(engine.dump()));
    fs.renameSync(file + '.tmp', file);
  };

  const identify = body => {
    if (dev) {
      const name = String(body.as || 'Гость').slice(0, 40);
      return { id: 'dev_' + name, name, host: !!body.host };
    }
    const t = (token && checkInitData(body.init, token)) || (botId && checkSignature(body.init, botId));
    if (!t || !t.id) return null;
    return { id: String(t.id), name: String(t.first_name || 'Гость').slice(0, 40), host: hostIds.includes(String(t.id)) };
  };

  const json = (res, code, data) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };

  return function handler(req, res) {
    if (req.method === 'GET' || req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(PAGE);
    }
    if (req.method !== 'POST') return json(res, 405, { ok: false, error: 'Метод не поддерживается' });
    const chunks = [];
    let size = 0;
    req.on('data', c => { size += c.length; if (size <= 20000) chunks.push(c); });
    req.on('end', () => {
      try {
        if (size > 60000) return json(res, 413, { ok: false, error: CONTENT.texts.error });
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) { body = null; }
        if (!body || typeof body !== 'object') return json(res, 400, { ok: false, error: CONTENT.texts.error });
        const user = identify(body);
        if (!user) return json(res, 401, { ok: false, error: 'Открой игры кнопкой в боте ARTUMI.' });
        const { out, changed } = engine.call(user, String(body.action), body.payload);
        if (changed) save();
        delete out.push; // этот сервер в чаты не пишет: гости видят сообщения Санты в игре
        json(res, 200, out);
      } catch (e) {
        console.error(e);
        json(res, 500, { ok: false, error: CONTENT.texts.error });
      }
    });
  };
}

module.exports = { createHandler, createEngine, checkInitData, checkSignature, CONTENT, PAGE };

if (require.main === module) {
  const { BOT_TOKEN, BOT_ID, HOST_IDS, PORT, DATA_FILE, DEV } = process.env;
  const dev = DEV === '1' && !BOT_TOKEN && !BOT_ID; // с настоящим ботом тестовый вход не включится
  if (!BOT_TOKEN && !BOT_ID && !dev) {
    console.error('Задайте BOT_TOKEN (или BOT_ID) и HOST_IDS. Для проверки без Telegram: DEV=1 node artumi-games.js');
    process.exit(1);
  }
  const hostIds = (HOST_IDS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!dev && !hostIds.length) console.warn('HOST_IDS пуст: пульт ведущего никому не будет виден.');
  const port = Number(PORT) || 3000;
  require('http').createServer(createHandler({ token: BOT_TOKEN, botId: BOT_ID, hostIds, dataFile: DATA_FILE, dev }))
    .listen(port, () => console.log('Игры ARTUMI запущены, порт ' + port + (dev ? ' (тестовый вход)' : '')));
}
