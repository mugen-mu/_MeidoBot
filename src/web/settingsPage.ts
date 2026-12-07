// Вкладка «⚙ Настройки» страницы сайта: стили и скрипт отдельным куском, который `page.ts` вставляет внутрь общего скрипта страницы
// (там уже есть `el`, `add`, `btn`, `api`, `toast`, `render`, `ui`). Данные — `GET /site/api/settings`, запись — `POST /site/api/settings`
// по одному разделу за раз (`web/settings.ts`). В этом файле нет обратных кавычек и `${`: он вставляется в строку-шаблон.

export const SETTINGS_CSS = String.raw`
.tab.gear{flex:none;width:52px;font-size:20px;padding:0}
.sh{margin:0 0 4px;font-size:16px;font-weight:700}
.srow{display:flex;align-items:center;gap:8px;margin-top:8px}
.srow .opt{flex:1 1 auto}
.srow input[type=time],.srow select,.stext{min-height:44px;padding:0 10px;border:1px solid var(--line);border-radius:10px;background:var(--bg)}
.srow input[type=time]{width:112px;flex:none}
.srow select{flex:1 1 auto;min-width:0}
.srow input:disabled,.srow select:disabled{opacity:.45}
.stext{width:100%;margin-top:8px}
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
  var sdata = null; // ответ сервера: { settings, weekdays, rainModes, hints }
  var sd = {};      // черновики карточек: введённое не пропадает, пока не нажато «Сохранить»

  function draftsFrom(s) {
    return {
      summ: { morning: s.summ.morning, evening: s.summ.evening, weekly: s.summ.weekly ? { dow: s.summ.weekly.dow, at: s.summ.weekly.at } : null, tz: s.summ.tz },
      quiet: { on: s.quiet.on, from: s.quiet.from, to: s.quiet.to },
      away: { days: "" },
      light: { ids: s.light.ids.slice() },
      water: { words: s.water },
      gas: { words: s.gas }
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

  function summCard(S) {
    var d = sd.summ;
    var c = scard("Сводки", "Утренняя — график на сегодня и дела, вечерняя — на завтра. Выключено — сводки не приходят.");
    add(c, timeRow("Утренняя сводка", d, "morning", "08:00"), timeRow("Вечерняя сводка", d, "evening", "20:00"));
    var wrow = el("div", "srow");
    var wsel = document.createElement("select");
    sdata.weekdays.forEach(function (w) { wsel.appendChild(new Option(w.name, String(w.n))); });
    wsel.value = String(d.weekly ? d.weekly.dow : 7);
    wsel.disabled = !d.weekly;
    wsel.addEventListener("change", function () { d.weekly.dow = parseInt(wsel.value, 10); });
    var wt = timeInput(d.weekly ? d.weekly.at : "19:00", function (v) { d.weekly.at = v; });
    wt.disabled = !d.weekly;
    add(wrow, wsel, wt);
    add(c, add(el("div", "srow"), toggle("Итоги недели", !!d.weekly, function () { d.weekly = d.weekly ? null : { dow: 7, at: "19:00" }; render(); })), wrow, el("div", "lab", "Часовой пояс"), textBox(d.tz, "Europe/Kyiv", function (v) { d.tz = v; }, save));
    function save() {
      if (d.morning === "" || d.evening === "" || (d.weekly && !d.weekly.at)) { toast("Впишите время или выключите сводку."); return; }
      saveSection("summ", { morning: d.morning || "", evening: d.evening || "", weekly: d.weekly, tz: d.tz });
    }
    c.appendChild(saveBar(save));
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
    var c = scard("Я в отъезде", "Пока вы в отъезде, бот молчит; когда вернётесь, придёт одна сводка.");
    add(c, el("p", "now", a.text ? "Сейчас бот молчит. Снова заговорит: " + a.text + "." : "Сейчас вы не в отъезде."));
    var row = el("div", "row");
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

  function renderSettings() {
    var list = $("list");
    list.textContent = "";
    $("more").textContent = "";
    $("chips").textContent = "";
    if (!sdata) { list.textContent = "Загружаю…"; return; }
    var S = sdata.settings;
    add(list, summCard(S), quietCard(), awayCard(S), lightCard(S),
      wordsCard("water", "Вода: слова места", sdata.hints.water),
      wordsCard("gas", "Газ: слова адреса", sdata.hints.gas),
      weatherCard(S),
      el("p", "hint", "Каналы, личка, характер бота и остальное — по-прежнему в Discord: /settings."));
  }
`;
