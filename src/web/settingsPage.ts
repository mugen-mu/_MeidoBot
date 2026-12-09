// Вкладка «⚙ Настройки» страницы сайта: стили и скрипт отдельным куском, который `page.ts` вставляет внутрь общего скрипта страницы
// (там уже есть `el`, `add`, `btn`, `api`, `toast`, `render`, `ui`). Данные — `GET /site/api/settings`, запись — `POST /site/api/settings`
// по одному разделу за раз (`web/settings.ts`). В этом файле нет обратных кавычек и `${`: он вставляется в строку-шаблон.

export const SETTINGS_CSS = String.raw`
.tab.gear{flex:none;width:52px;font-size:20px;padding:0}
.sh{margin:0 0 4px;font-size:16px;font-weight:700}
.sg{margin:22px 4px 8px;font-size:13px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}
.srow{display:flex;align-items:center;gap:8px;margin-top:8px}
.srow .opt{flex:1 1 auto}
.srow input[type=time],.srow select,.stext{min-height:44px;padding:0 10px;border:1px solid var(--line);border-radius:10px;background:var(--bg)}
.srow input[type=time]{width:112px;flex:none}
.srow select{flex:1 1 auto;min-width:0}
.srow input:disabled,.srow select:disabled{opacity:.45}
.srow .slab{flex:1 1 0;min-width:0}
.srow input[type=number]{width:96px;flex:none;min-height:44px;padding:0 10px;border:1px solid var(--line);border-radius:10px;background:var(--bg)}
.srow .range{flex:none;font-size:12px;color:var(--muted)}
.stext{width:100%;margin-top:8px}
.shint{margin:4px 0 0;color:var(--muted);font-size:13px}
.savebar{display:flex;gap:8px;align-items:center;margin-top:12px}
.savebar .go{flex:none}
.gnums{display:grid;grid-template-columns:repeat(6,1fr);gap:6px;margin-top:8px}
.gnum{min-height:48px;border:1px solid var(--line);border-radius:10px;background:var(--card);font-weight:600;line-height:1.1}
.gnum small{display:block;font-weight:400;font-size:11px;color:var(--muted)}
.gnum.on{background:var(--accent);border-color:var(--accent);color:var(--accent-t)}
.gnum.on small{color:var(--accent-t);opacity:.85}
.now{margin:6px 0 0;font-size:14px}
`;

export const SETTINGS_JS = String.raw`
  // ---------- настройки ----------
  var sdata = null; // ответ сервера: { settings, weekdays, rainModes, hints, ladderPresets }
  var moreOpen = false; // раскрыто ли «Ещё настройки»
  var sd = {};      // черновики карточек: введённое не пропадает, пока не нажато «Сохранить»

  function draftsFrom(s) {
    return {
      summ: { morning: s.summ.morning, evening: s.summ.evening, weekly: s.summ.weekly ? { dow: s.summ.weekly.dow, at: s.summ.weekly.at } : null, tz: s.summ.tz },
      quiet: { on: s.quiet.on, from: s.quiet.from, to: s.quiet.to },
      away: { days: "" },
      words: { morning: s.words.morning, evening: s.words.evening },
      ladder: { custom: s.ladder.custom },
      light: { ids: s.light.ids.slice() },
      water: { words: s.water },
      gas: { words: s.gas },
      thresholds: { heat: String(s.thresholds.heat), frost: String(s.thresholds.frost), wind: String(s.thresholds.wind), rain: String(s.thresholds.rain) },
      digests: { animePick: s.digests.animePick, reading: s.digests.reading ? { dow: s.digests.reading.dow, at: s.digests.reading.at } : null, weeklyCopy: s.digests.weeklyCopy }
    };
  }
  function loadSettings() {
    return api("GET", "/site/api/settings").then(function (res) {
      sdata = res;
      sd = draftsFrom(res.settings);
      render();
    });
  }
  // Один раздел за раз: ответ сервера — свежие настройки; черновик перечитывается только у сохранённого раздела.
  function saveSection(name, body, doneText) {
    body.section = name;
    return api("POST", "/site/api/settings", body).then(function (res) {
      sdata = res;
      var fresh = draftsFrom(res.settings);
      if (fresh[name]) sd[name] = fresh[name];
      toast(doneText || "Сохранено");
      render();
    }).catch(function (e) { toast(e.message); });
  }
  // Сразу сохранить раздел, где поля страницы совпадают с телом запроса: текущие значения с сервера и одно изменение.
  function quick(name, patch, doneText) {
    var body = {};
    var cur = sdata.settings[name];
    Object.keys(cur).forEach(function (k) { body[k] = cur[k]; });
    Object.keys(patch).forEach(function (k) { body[k] = patch[k]; });
    return saveSection(name, body, doneText);
  }

  function scard(title, hint) {
    var c = el("section", "card");
    add(c, el("h2", "sh", title), hint ? el("p", "hint", hint) : null);
    return c;
  }
  function timeInput(value, set) {
    var i = el("input");
    i.type = "time";
    i.value = value || "";
    i.addEventListener("input", function () { set(i.value); });
    return i;
  }
  function toggle(label, on, fn) {
    var b = btn(label + (on ? ": вкл" : ": выкл"), "opt" + (on ? " on" : ""), fn);
    b.setAttribute("aria-pressed", on ? "true" : "false");
    return b;
  }
  // переключатель с пояснением под ним; сохраняется сразу
  function toggleRow(c, label, on, hint, fn) {
    add(c, add(el("div", "srow"), toggle(label, on, fn)));
    if (hint) add(c, el("p", "shint", hint));
  }
  // выбор из списка пар [значение, подпись]; сохраняется сразу
  function selectRow(c, label, options, value, onChange) {
    var sel = document.createElement("select");
    options.forEach(function (o) { sel.appendChild(new Option(o[1], String(o[0]))); });
    sel.value = String(value);
    sel.addEventListener("change", function () { onChange(sel.value); });
    add(c, el("div", "lab", label), add(el("div", "srow"), sel));
  }
  function saveBar(fn, label) { return add(el("div", "savebar"), btn(label || "Сохранить", "go", fn)); }
  function textBox(value, placeholder, set, onEnter) {
    var i = el("input", "stext");
    i.type = "text";
    i.value = value;
    i.placeholder = placeholder;
    i.autocomplete = "off";
    i.addEventListener("input", function () { set(i.value); });
    i.addEventListener("keydown", function (ev) { if (ev.key === "Enter") onEnter(); });
    return i;
  }
  // строка «включено + время»: выключено — время не нужно и не отправляется
  function timeRow(label, d, key, fallback) {
    var on = d[key] !== null;
    var row = el("div", "srow");
    var inp = timeInput(d[key] || fallback, function (v) { d[key] = v; });
    inp.disabled = !on;
    add(row, toggle(label, on, function () { d[key] = on ? null : fallback; render(); }), inp);
    return row;
  }
  // «включено + день недели + время»; d[key] — null (выкл) или { dow, at }
  function dowRow(label, d, key, dow, at) {
    var on = !!d[key];
    var wrap = el("div", "");
    var sel = document.createElement("select");
    sdata.weekdays.forEach(function (w) { sel.appendChild(new Option(w.name, String(w.n))); });
    sel.value = String(on ? d[key].dow : dow);
    sel.disabled = !on;
    sel.addEventListener("change", function () { d[key].dow = parseInt(sel.value, 10); });
    var t = timeInput(on ? d[key].at : at, function (v) { d[key].at = v; });
    t.disabled = !on;
    add(wrap, add(el("div", "srow"), toggle(label, on, function () { d[key] = on ? null : { dow: dow, at: at }; render(); })), add(el("div", "srow"), sel, t));
    return wrap;
  }

  function summCard(S) {
    var d = sd.summ;
    var c = scard("Сводки", "Утренняя — график на сегодня и дела, вечерняя — на завтра. Выключено — сводки не приходят.");
    add(c, timeRow("Утренняя сводка", d, "morning", "08:00"), timeRow("Вечерняя сводка", d, "evening", "20:00"), dowRow("Итоги недели", d, "weekly", 7, "19:00"), el("div", "lab", "Часовой пояс"), textBox(d.tz, "Europe/Kyiv", function (v) { d.tz = v; }, save));
    function save() {
      if (d.morning === "" || d.evening === "" || (d.weekly && !d.weekly.at)) { toast("Впишите время или выключите сводку."); return; }
      saveSection("summ", { morning: d.morning || "", evening: d.evening || "", weekly: d.weekly, tz: d.tz });
    }
    c.appendChild(saveBar(save));
    return c;
  }

  function dayWordsCard(S) {
    var d = sd.words;
    var c = scard("«Утром» и «вечером» в делах", "Во что бот превращает слова, когда вы пишете дело словами: «завтра утром», «сегодня вечером». Пусто — время по умолчанию.");
    add(c, add(el("div", "srow"), el("span", "slab", "Утром"), timeInput(d.morning, function (v) { d.morning = v; })), add(el("div", "srow"), el("span", "slab", "Вечером"), timeInput(d.evening, function (v) { d.evening = v; })));
    var bar = el("div", "savebar");
    add(bar, btn("Сохранить", "go", function () { saveSection("words", { morning: d.morning || "", evening: d.evening || "" }); }), btn("По умолчанию", "opt", function () { saveSection("words", { morning: "", evening: "" }, "Время по умолчанию"); }));
    c.appendChild(bar);
    return c;
  }

  function ladderCard(S) {
    var L = S.ladder;
    var d = sd.ladder;
    var c = scard("Как часто напоминать", "Как бот повторяет напоминание, пока вы не нажали «Готово». Сейчас: " + L.label + ". Для одного дела можно поменять в его карточке.");
    var row = el("div", "row");
    sdata.ladderPresets.forEach(function (p) {
      row.appendChild(btn(p.label, "opt" + (L.preset === p.value ? " on" : ""), function () { saveSection("ladder", { preset: p.value }, "Напоминать: " + p.label.toLowerCase()); }));
    });
    add(c, row, el("p", "shint", "Минуты от срока: " + sdata.ladderPresets.map(function (p) { return p.label.toLowerCase() + " — " + p.steps; }).join("; ") + "."));
    function save() { saveSection("ladder", { custom: d.custom }, "Свои числа сохранены"); }
    add(c, el("div", "lab", "Или свои числа (минуты от срока через пробел)"), textBox(d.custom, "0 10 20 40", function (v) { d.custom = v; }, save), saveBar(save));
    return c;
  }

  function quietCard() {
    var d = sd.quiet;
    var c = scard("Тишина", "В тихие часы бот не напоминает, а копит до утра.");
    var row = el("div", "srow");
    add(row, toggle("Тихие часы", d.on, function () { d.on = !d.on; render(); }));
    add(c, row);
    var t = el("div", "srow");
    add(t, el("span", "", "с"), timeInput(d.from, function (v) { d.from = v; }), el("span", "", "до"), timeInput(d.to, function (v) { d.to = v; }));
    add(c, t);
    c.appendChild(saveBar(function () {
      if (!d.from || !d.to) { toast("Впишите оба времени."); return; }
      saveSection("quiet", { on: d.on, from: d.from, to: d.to });
    }));
    return c;
  }

  function awayCard(S) {
    var a = S.away;
    var c = scard("Я в отъезде", "Пока вы в отъезде, бот молчит; когда вернётесь, придёт одна сводка. «Выходной» — то же молчание на несколько часов.");
    add(c, el("p", "now", a.text ? "Сейчас бот молчит. Снова заговорит: " + a.text + "." : "Сейчас вы не в отъезде."));
    var row = el("div", "row");
    row.appendChild(btn("Выходной на " + a.dayOffHours + " ч", "opt", function () { saveSection("away", { hours: a.dayOffHours }, "Выходной на " + a.dayOffHours + " ч"); }));
    [[3, "3 дня"], [7, "Неделя"], [14, "2 недели"]].forEach(function (q) {
      row.appendChild(btn(q[1], "opt", function () { saveSection("away", { days: q[0] }, "Отъезд на " + q[1].toLowerCase()); }));
    });
    if (a.until) row.appendChild(btn("Я вернулся", "opt on", function () { saveSection("away", { days: 0 }, "Отъезд выключен"); }));
    add(c, row, el("div", "lab", "Или своё число дней (до " + a.maxDays + ")"));
    var num = el("div", "num");
    var inp = el("input");
    inp.type = "number";
    inp.inputMode = "numeric";
    inp.min = "1";
    inp.max = String(a.maxDays);
    inp.value = sd.away.days;
    inp.addEventListener("input", function () { sd.away.days = inp.value; });
    function go() {
      var n = parseInt(inp.value, 10);
      if (isNaN(n) || n < 1 || n > a.maxDays) { toast("Впишите число дней от 1 до " + a.maxDays + "."); return; }
      sd.away.days = "";
      saveSection("away", { days: n }, "Отъезд на " + n + " дн.");
    }
    inp.addEventListener("keydown", function (ev) { if (ev.key === "Enter") go(); });
    add(num, inp, btn("Записать", "go", go));
    c.appendChild(num);
    return c;
  }

  function lightCard(S) {
    var L = S.light;
    var d = sd.light;
    var c = scard("Свет: группы ДТЕК", "Отметьте номера групп с сайта ДТЕК (новая нумерация, 1–" + L.count + "): бот покажет график и посты канала аварийной службы по каждой. Ничего не отмечено — свет выключен.");
    if (L.legacy) add(c, el("p", "hint", "Сейчас записано по-старому: " + L.label + ". После «Сохранить» будет списком номеров."));
    var grid = el("div", "gnums");
    for (var n = 1; n <= L.count; n++) {
      (function (num) {
        var on = d.ids.indexOf(num) >= 0;
        var b = btn(String(num), "gnum" + (on ? " on" : ""), function () {
          var at = d.ids.indexOf(num);
          if (at >= 0) d.ids.splice(at, 1); else d.ids.push(num);
          d.ids.sort(function (x, y) { return x - y; });
          render();
        });
        b.setAttribute("aria-pressed", on ? "true" : "false");
        if (L.names[String(num)]) b.appendChild(el("small", "", L.names[String(num)]));
        grid.appendChild(b);
      })(n);
    }
    add(c, grid, saveBar(function () { saveSection("light", { ids: d.ids }, d.ids.length ? "Группы света сохранены" : "Свет выключен"); }));
    return c;
  }

  function wordsCard(key, title, hint) {
    var d = sd[key];
    var c = scard(title, hint);
    function save() { saveSection(key, { words: d.words }, d.words.trim() ? "Сохранено" : "Выключено"); }
    add(c, textBox(d.words, key === "water" ? "Чечелівськ, Могилевськ" : "Героїв 35, Козака Мамая", function (v) { d.words = v; }, save), saveBar(save));
    return c;
  }

  function weatherCard(S) {
    var W = S.weather;
    var c = scard("Дождь и погода", "Переключатели сохраняются сразу.");
    add(c, el("div", "lab", "Дождь в Днепре"));
    var row = el("div", "row");
    sdata.rainModes.forEach(function (m) {
      var on = W.rain === m.value;
      row.appendChild(btn(m.label, "opt" + (on ? " on" : ""), function () { saveSection("weather", { rain: m.value, forecast: W.forecast, warn: W.warn }, "Дождь: " + m.label); }));
    });
    add(c, row);
    var r2 = el("div", "srow");
    add(r2, toggle("Прогноз в утренней сводке", W.forecast, function () { saveSection("weather", { rain: W.rain, forecast: !W.forecast, warn: W.warn }); }));
    var r3 = el("div", "srow");
    add(r3, toggle("Предупреждения о жаре, морозе, ветре, грозе", W.warn, function () { saveSection("weather", { rain: W.rain, forecast: W.forecast, warn: !W.warn }); }));
    add(c, r2, r3);
    return c;
  }

  function thresholdsCard(S) {
    var R = S.thresholds.ranges;
    var d = sd.thresholds;
    var c = scard("Пороги предупреждений", "С какого значения бот предупреждает о погоде (гроза — всегда). Пустое поле — стартовое значение.");
    [["heat", "Жара от, °C"], ["frost", "Мороз от, °C"], ["wind", "Порывы ветра от, км/ч"], ["rain", "Осадки от, мм за день"]].forEach(function (f) {
      var inp = el("input");
      inp.type = "number";
      inp.step = "any";
      inp.value = d[f[0]];
      inp.addEventListener("input", function () { d[f[0]] = inp.value; });
      add(c, add(el("div", "srow"), el("span", "slab", f[1]), inp, el("span", "range", R[f[0]][0] + "…" + R[f[0]][1])));
    });
    var bar = el("div", "savebar");
    add(bar, btn("Сохранить", "go", function () { saveSection("thresholds", { heat: d.heat, frost: d.frost, wind: d.wind, rain: d.rain }); }), btn("Стартовые", "opt", function () { saveSection("thresholds", { heat: "", frost: "", wind: "", rain: "" }, "Пороги по умолчанию"); }));
    c.appendChild(bar);
    return c;
  }

  function characterCard(S) {
    var C = S.character;
    var c = scard("Характер", "Переключатели сохраняются сразу. Стиль речи работает, пока включено настроение.");
    var row = el("div", "row");
    [["maid", "Уставшая горничная"], ["neutral", "Нейтральный"]].forEach(function (o) {
      row.appendChild(btn(o[1], "opt" + (C.character === o[0] ? " on" : ""), function () { quick("character", { character: o[0] }, "Характер: " + o[1].toLowerCase()); }));
    });
    add(c, el("div", "lab", "Характер бота"), row);
    toggleRow(c, "Настроение горничной", C.mood, "Меняется от того, как вы закрываете дела.", function () { quick("character", { mood: !C.mood }); });
    toggleRow(c, "Живые реплики через модель", C.live, "Хару сочиняет фразу под настроение; если модель молчит или лимит кончился, говорит готовыми.", function () { quick("character", { live: !C.live }); });
    toggleRow(c, "Образы дня", C.dayVoice, "Раз в сутки Хару бывает озорной, чопорной, бодрой, ворчливой или мягкой. Выкл — всегда говорит настроением.", function () { quick("character", { dayVoice: !C.dayVoice }); });
    return c;
  }

  function styleCard(S) {
    var T = S.style;
    var c = scard("Стиль речи", "Сколько в речи Хару аниме. Сохраняется сразу.");
    selectRow(c, "Сколько в речи аниме", [[0, "0 — обычный русский"], [1, "1 — лёгкие вставки"], [2, "2 — фансаб-стиль"], [3, "3 — полный отаку"]], T.level, function (v) { quick("style", { level: parseInt(v, 10) }); });
    selectRow(c, "Как писать японские слова", [["cyrillic", "Кириллицей (ара-ара)"], ["latin", "Латиницей (ara ara)"], ["mixed", "Вперемешку"]], T.script, function (v) { quick("style", { script: v }); });
    selectRow(c, "Манга-звуки", [["kana", "Кана"], ["cyrillic", "Кириллицей"], ["off", "Выкл"]], T.sfx, function (v) { quick("style", { sfx: v }); });
    selectRow(c, "Каомодзи", [["auto", "Только на уровне 3"], ["on", "Всегда"], ["off", "Выкл"]], T.kaomoji, function (v) { quick("style", { kaomoji: v }); });
    toggleRow(c, "Обращения", T.honorifics, "Обращения по настроению (-сама), заикание.", function () { quick("style", { honorifics: !T.honorifics }); });
    toggleRow(c, "Подсказки перевода", T.hints, "Японские слова с переводом в скобках (первые два раза у нового слова).", function () { quick("style", { hints: !T.hints }); });
    return c;
  }

  function digestsCard(S) {
    var d = sd.digests;
    var c = scard("Подборки и копия", "Подборка аниме, сообщение про чтение и копия дел. Не в тихие часы, в отъезде не шлются.");
    add(c, timeRow("Подборка аниме", d, "animePick", "12:00"), el("p", "shint", "По субботам: что вышло и не посмотрено, из «В планах», новинки сезона, похожее на любимое и сюрприз."));
    add(c, dowRow("Чтение (манга и ранобэ)", d, "reading", 6, "11:00"), el("p", "shint", "Что вышло и накопилось по тому, что вы читаете."));
    toggleRow(c, "Копия дел по воскресеньям", d.weeklyCopy, "Утром бот сам присылает в личку файл с делами. Нажмите «Сохранить», чтобы применить.", function () { d.weeklyCopy = !d.weeklyCopy; render(); });
    c.appendChild(saveBar(function () {
      if (d.animePick === "" || (d.reading && !d.reading.at)) { toast("Впишите время или выключите."); return; }
      saveSection("digests", { animePick: d.animePick || "", reading: d.reading, weeklyCopy: d.weeklyCopy });
    }));
    return c;
  }

  function miscCard(S) {
    var M = S.misc;
    var c = scard("Модель, недавние дела, звук", "Переключатели сохраняются сразу.");
    toggleRow(c, "Понимание моделью", M.llm, "Если бот не понял время, он спросит языковую модель; такую запись стоит проверить. Расходует бесплатную норму; когда она на исходе, бот обходится без неё.", function () { quick("misc", { llm: !M.llm }); });
    toggleRow(c, "Недавние дела в «Добавить»", M.recent, "Три последних дела кнопками, чтобы повторить в два касания.", function () { quick("misc", { recent: !M.recent }); });
    toggleRow(c, "Звук для всего", M.sound, "Выкл — упоминание (звук) только у настоящих напоминаний; вкл — и у сводок, подтверждений и реплик Хару.", function () { quick("misc", { sound: !M.sound }); });
    return c;
  }

  function renderSettings() {
    var list = $("list");
    list.textContent = "";
    $("more").textContent = "";
    $("chips").textContent = "";
    if (!sdata) { list.textContent = "Загружаю…"; return; }
    var S = sdata.settings;
    // «Основное» — четыре карточки, которые нужны почти всем; остальные десять — под «Ещё» (решение 2026-12-09). Раскрытое запоминается до закрытия страницы.
    var main = [summCard(S), ladderCard(S), quietCard(), awayCard(S)];
    var groups = [
      ["Напоминания", [dayWordsCard(S)]],
      ["Свет и погода", [lightCard(S), wordsCard("water", "Вода: слова места", sdata.hints.water), wordsCard("gas", "Газ: слова адреса", sdata.hints.gas), weatherCard(S), thresholdsCard(S)]],
      ["Хару", [characterCard(S), styleCard(S)]],
      ["Раз в неделю", [digestsCard(S)]],
      ["Прочее", [miscCard(S)]]
    ];
    var extra = 0;
    groups.forEach(function (g) { extra += g[1].length; });
    add(list, el("h3", "sg", "Основное"));
    main.forEach(function (card) { list.appendChild(card); });
    list.appendChild(btn((moreOpen ? "Скрыть остальное" : "Ещё настройки (" + extra + ")"), "opt" + (moreOpen ? " on" : ""), function () { moreOpen = !moreOpen; render(); }));
    if (moreOpen) {
      groups.forEach(function (g) {
        add(list, el("h3", "sg", g[0]));
        g[1].forEach(function (card) { list.appendChild(card); });
      });
    }
    add(list, el("p", "hint", "В Discord (/settings) остались только тишина, личка, ссылки для телефона, слова Хару и сброс настроения."));
  }
`;
