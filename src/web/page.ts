// Страницы сайта-трекера: форма пароля и сам список (аниме, манга, ранобэ). Всё в одном месте, без внешних файлов и библиотек:
// отдаёт Worker, и только после входа (`handler.ts`). Скрипт и стили — с одноразовой меткой (nonce) в заголовке защиты (CSP).
// Тексты на странице подставляются через textContent (не innerHTML): названия тайтлов из базы не могут стать кодом.

import { SETTINGS_CSS, SETTINGS_JS } from "./settingsPage.ts";

const BASE_CSS = String.raw`
/* Стандартный стиль (решение Ihor 2026-12-01): палитры Akari Paper (светлая) и Ember (тёмная), выбор по теме устройства.
   Имена здесь: card = panel, chip = sel, line = border, accent-t = accent-on, accent-x = accent-text, ok-x = ok-text, bad = danger. */
:root{color-scheme:light dark;--bg:#F6F4EE;--card:#FFFFFF;--chip:#EBE7DC;--line:#DCD7CA;--text:#26231D;--muted:#6B655A;--accent:#C2410C;--accent-t:#FFFFFF;--accent-x:#A5370A;--ok:#15803D;--ok-t:#FFFFFF;--ok-x:#166534;--warn:#92580A;--bad:#B91C1C;--bad-t:#FFFFFF}
@media (prefers-color-scheme:dark){:root{--bg:#1A1A1A;--card:#232323;--chip:#2E2E2E;--line:#353535;--text:#F4F4F5;--muted:#A1A1AA;--accent:#FF6B57;--accent-t:#1A1A1A;--accent-x:#FF6B57;--ok:#4ADE80;--ok-t:#1A1A1A;--ok-x:#4ADE80;--warn:#FFC857;--bad:#F87171;--bad-t:#1A1A1A}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
button,input{font:inherit;color:inherit}
button{touch-action:manipulation;cursor:pointer}
`;

const APP_CSS = String.raw`
.top{position:sticky;top:0;z-index:5;background:var(--bg);padding:10px 12px 8px;border-bottom:1px solid var(--line)}
.wrap{max-width:720px;margin:0 auto}
h1{margin:0 0 8px;font-size:18px;font-weight:700}
.tabs{display:flex;gap:6px}
.tab{flex:1;min-height:44px;border:1px solid var(--line);border-radius:12px;background:var(--card);font-weight:600}
.tab.on{background:var(--accent);border-color:var(--accent);color:var(--accent-t)}
.tab small{opacity:.75;font-weight:400;margin-left:4px}
main{padding:10px 12px 28px}
.chips{display:flex;gap:6px;overflow-x:auto;padding-bottom:8px;scrollbar-width:none}
.chips::-webkit-scrollbar{display:none}
.chip{flex:none;min-height:40px;padding:0 14px;border:1px solid var(--line);border-radius:20px;background:var(--card)}
.chip.on{background:var(--chip);border-color:var(--accent);font-weight:600}
.chip small{color:var(--muted);margin-left:4px}
#q{width:100%;min-height:44px;margin:2px 0 10px;padding:0 14px;border:1px solid var(--line);border-radius:12px;background:var(--card)}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px;margin-bottom:10px}
.card.busy{opacity:.6}
.head{display:flex;gap:10px;align-items:flex-start;cursor:pointer}
.titles{flex:1;min-width:0}
.title{font-weight:600;overflow-wrap:anywhere}
.orig{color:var(--muted);font-size:13px;overflow-wrap:anywhere}
.st{flex:none;font-size:12px;padding:2px 8px;border-radius:10px;background:var(--chip);color:var(--muted)}
.st-watching,.st-reading{color:var(--accent-x)}
.st-done{color:var(--ok-x)}
.st-dropped{color:var(--bad)}
.st-waiting{color:var(--warn)}
.line{margin-top:4px;color:var(--muted);font-size:14px}
.quick{display:flex;gap:8px;align-items:stretch;margin-top:10px}
.count{flex:1;display:flex;align-items:center;justify-content:center;font-weight:600;text-align:center;min-width:0}
.step,.plus,.go{min-height:48px;border:1px solid var(--line);border-radius:12px;background:var(--chip);font-weight:700}
.step{width:56px;font-size:22px}
.plus{flex:1.4;background:var(--accent);border-color:var(--accent);color:var(--accent-t);font-size:17px}
.plus.wide{flex:1}
.go{padding:0 16px;background:var(--accent);border-color:var(--accent);color:var(--accent-t)}
button:disabled{opacity:.4;cursor:default}
.more{margin-top:12px;padding-top:10px;border-top:1px dashed var(--line)}
.lab{margin:10px 0 6px;font-size:13px;color:var(--muted)}
.lab:first-child{margin-top:0}
.grid{display:flex;flex-wrap:wrap;gap:6px}
.ep{width:44px;min-height:40px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
.ep.on{background:var(--ok);border-color:var(--ok);color:var(--ok-t)}
.ep.fresh{border-color:var(--accent);border-width:2px}
.num{display:flex;gap:8px}
.num input{flex:1;min-width:0;min-height:44px;padding:0 12px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
.row{display:flex;flex-wrap:wrap;gap:6px}
.opt{flex:1 1 auto;min-height:44px;padding:0 12px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
.opt.on{background:var(--accent);border-color:var(--accent);color:var(--accent-t);font-weight:600}
.src{display:inline-block;margin-top:10px;color:var(--accent-x);font-size:14px}
.empty{padding:28px 8px;text-align:center;color:var(--muted)}
.showmore{display:block;width:100%;min-height:46px;border:1px solid var(--line);border-radius:12px;background:var(--card);margin:4px 0 12px}
footer{padding:0 12px 28px;text-align:center}
.link{border:0;background:none;color:var(--muted);text-decoration:underline;font-size:14px;min-height:40px}
#toast{position:fixed;left:12px;right:12px;bottom:16px;max-width:520px;margin:0 auto;padding:12px 14px;border-radius:12px;background:var(--text);color:var(--bg);text-align:center;opacity:0;pointer-events:none;transition:opacity .2s}
#toast.show{opacity:1}
.addbtn{display:block;width:100%;min-height:48px;margin:0 0 10px;border:1px dashed var(--accent);border-radius:12px;background:none;color:var(--accent-x);font-weight:600}
.form{background:var(--card);border:1px solid var(--accent);border-radius:14px;padding:12px;margin-bottom:10px}
.form input[type=text],.form select,.edit input[type=text]{width:100%;min-height:46px;margin-bottom:8px;padding:0 12px;border:1px solid var(--line);border-radius:10px;background:var(--bg)}
.plus.ok{background:var(--ok);border-color:var(--ok);color:var(--ok-t)}
.plus.alt{background:var(--chip);border-color:var(--line);color:var(--text);flex:1}
.st-hot{color:var(--bad)}
.st-snoozed{color:var(--warn)}
.st-draft{color:var(--muted)}
.opt.danger{border-color:var(--bad);color:var(--bad)}
.opt.danger.on{background:var(--bad);color:var(--bad-t)}
.hint{margin:0 0 8px;color:var(--muted);font-size:13px}
${SETTINGS_CSS}`;

const LOGIN_CSS = String.raw`
body{display:flex;min-height:100vh;align-items:center;justify-content:center;padding:16px}
form{width:100%;max-width:360px;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:22px}
h1{margin:0 0 4px;font-size:20px}
p{margin:0 0 14px;color:var(--muted);font-size:14px}
label.f{display:block;font-size:13px;color:var(--muted);margin-bottom:6px}
input[type=password],input[type=text]{width:100%;min-height:48px;padding:0 12px;border:1px solid var(--line);border-radius:10px;background:var(--bg)}
.show{display:flex;align-items:center;gap:8px;margin:10px 0 14px;font-size:14px;color:var(--muted)}
.show input{width:20px;height:20px}
button.go{width:100%;min-height:48px;border:1px solid var(--accent);border-radius:12px;background:var(--accent);color:var(--accent-t);font-weight:700}
.err{margin:12px 0 0;color:var(--bad);font-size:14px}
`;

const APP_JS = String.raw`
(function () {
  "use strict";
  var ANIME_ST = [["watching", "Смотрю"], ["planned", "В планах"], ["done", "Просмотрено"], ["dropped", "Бросил"]];
  var READ_ST = [["reading", "Читаю"], ["waiting", "Жду продолжения"], ["planned", "В планах"], ["done", "Дочитал"], ["dropped", "Бросил"]];
  var LIKES = [[2, "🔥", "В восторге"], [1, "❤", "Понравилось"], [-1, "😐", "Так себе"], [-2, "👎", "Не зашло"]];
  var LIKE_ICON = { "2": "🔥", "1": "❤", "-1": "😐", "-2": "👎" };
  var TABS = [["tasks", "Дела"], ["anime", "Аниме"], ["manga", "Манга"], ["ranobe", "Ранобэ"], ["settings", "⚙"]];
  var TASK_FILTERS = [["hot", "Висит"], ["today", "Сегодня"], ["week", "Неделя"], ["none", "Без срока"], ["all", "Все"], ["frozen", "Заморожено"]];
  // что сказать в пустом списке (вкладка видна, только если в ней что-то есть, но подсказка нужна, например, после удаления последней записи)
  var EMPTY_HINT = { anime: "Напишите боту в Discord, например: «смотрю Блич».", manga: "Напишите боту в Discord, например: «бот читаю мангу Берсерк».", ranobe: "Напишите боту в Discord, например: «бот читаю ранобэ Overlord»." };
  var PAGE = 60;
  var data = { anime: [], reading: [], tasks: null, listLoaded: false };
  var ui = { tab: "tasks", status: { anime: "watching", manga: "reading", ranobe: "reading" }, q: "", open: null, limit: PAGE, tf: null, adding: false, snooze: null, confirm: null };
  var chain = {};
  var toastTimer = 0;

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function add(parent) {
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]);
    return parent;
  }
  function btn(label, cls, fn, disabled) {
    var b = el("button", cls, label);
    b.type = "button";
    if (disabled) b.disabled = true;
    b.addEventListener("click", function (ev) { ev.stopPropagation(); fn(); });
    return b;
  }
  function labelOf(list, code) {
    for (var i = 0; i < list.length; i++) if (list[i][0] === code) return list[i][1];
    return code;
  }

  function toast(msg) {
    var t = $("toast");
    t.textContent = msg;
    t.className = "show";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = ""; }, 2600);
  }

  function api(method, path, body) {
    return fetch(path, {
      method: method,
      credentials: "same-origin",
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) {
      if (r.status === 401) { location.reload(); throw new Error("Нужно войти заново."); }
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(j.error || "Не получилось сохранить. Попробуйте ещё раз.");
        return j;
      });
    }, function () { throw new Error("Нет связи. Попробуйте ещё раз."); });
  }

  function saveUi() { try { localStorage.setItem("meido_ui", JSON.stringify({ tab: ui.tab, status: ui.status, tf: ui.tf })); } catch (e) { /* без запоминания */ } }
  function restoreUi() {
    try {
      var s = JSON.parse(localStorage.getItem("meido_ui") || "null");
      if (s && s.status && ["tasks", "anime", "manga", "ranobe", "settings"].indexOf(s.tab) >= 0) {
        ui.tab = s.tab;
        for (var k in ui.status) if (typeof s.status[k] === "string") ui.status[k] = s.status[k];
        if (typeof s.tf === "string") ui.tf = s.tf;
      }
    } catch (e) { /* нет сохранённого */ }
    // ссылка от бота может вести сразу на нужную вкладку: /site#tasks
    var h = (location.hash || "").replace("#", "");
    if (["tasks", "anime", "manga", "ranobe", "settings"].indexOf(h) >= 0) ui.tab = h;
  }

  // ---------- данные ----------
  function tabItems() {
    if (ui.tab === "tasks") return [];
    if (ui.tab === "anime") return data.anime;
    return data.reading.filter(function (r) { return r.kind === ui.tab; });
  }
  function statuses() { return ui.tab === "anime" ? ANIME_ST : READ_ST; }
  function replaceItem(kind, item) {
    var arr = kind === "anime" ? data.anime : data.reading;
    for (var i = 0; i < arr.length; i++) if (arr[i].id === item.id) { arr[i] = item; return; }
  }

  // Действия по одному тайтлу идут строго по очереди: два быстрых нажатия «+1» — это +2, а не потерянное нажатие.
  function act(kind, item, body) {
    var key = kind + item.id;
    var prev = chain[key] || Promise.resolve();
    var before = item.status;
    chain[key] = prev.then(function () {
      return api("POST", "/site/api/" + kind + "/" + item.id, body).then(function (res) {
        replaceItem(kind, res.item);
        if (res.item.status !== before && !ui.q) {
          var list = kind === "anime" ? ANIME_ST : READ_ST;
          toast("«" + res.item.title + "» → " + labelOf(list, res.item.status));
        }
        render();
      });
    }).catch(function (e) { toast(e.message); render(); });
  }

  // ---------- общие куски карточки ----------
  function ratingRow(kind, item) {
    var row = el("div", "row");
    LIKES.forEach(function (l) {
      var b = btn(l[1] + " " + l[2], "opt" + (item.liked === l[0] ? " on" : ""), function () {
        act(kind, item, { op: "liked", value: item.liked === l[0] ? 0 : l[0] });
      });
      b.setAttribute("aria-pressed", item.liked === l[0] ? "true" : "false");
      row.appendChild(b);
    });
    return row;
  }
  function statusRow(kind, item, list) {
    var row = el("div", "row");
    list.forEach(function (s) {
      var on = item.status === s[0];
      var b = btn(s[1], "opt" + (on ? " on" : ""), function () { act(kind, item, { op: "status", value: s[0] }); }, on);
      row.appendChild(b);
    });
    return row;
  }
  function numberRow(initial, unitWord, send) {
    var row = el("div", "num");
    var input = el("input");
    input.type = "number";
    input.inputMode = "numeric";
    input.min = "0";
    input.max = "9999";
    input.value = initial === null ? "" : String(initial);
    input.setAttribute("aria-label", unitWord);
    function go() {
      var n = parseInt(input.value, 10);
      if (isNaN(n) || n < 0 || n > 9999) { toast("Впишите число от 0 до 9999."); return; }
      send(n);
    }
    input.addEventListener("keydown", function (ev) { if (ev.key === "Enter") go(); });
    input.addEventListener("click", function (ev) { ev.stopPropagation(); });
    add(row, input, btn("Записать", "go", go));
    return row;
  }
  function head(kind, item, list) {
    var h = el("div", "head");
    var t = el("div", "titles");
    var icon = item.liked ? LIKE_ICON[String(item.liked)] + " " : "";
    add(t, el("div", "title", icon + item.title), item.orig ? el("div", "orig", item.orig) : null);
    add(h, t, el("span", "st st-" + item.status, labelOf(list, item.status)));
    h.addEventListener("click", function () {
      var key = kind + item.id;
      ui.open = ui.open === key ? null : key;
      render();
    });
    return h;
  }

  // ---------- аниме ----------
  function animeCard(a) {
    var c = el("article", "card");
    add(c, head("anime", a, ANIME_ST), el("div", "line", a.line));
    var cap = a.episodes !== null && a.watched >= a.episodes;
    if (a.status === "watching") {
      add(c, add(el("div", "quick"),
        btn("−", "step", function () { act("anime", a, { op: "ep", delta: -1 }); }, a.watched <= 0),
        el("div", "count", "серия " + a.watched + (a.episodes ? "/" + a.episodes : "")),
        btn("+1 серия", "plus", function () { act("anime", a, { op: "ep", delta: 1 }); }, cap)));
    } else if (a.status === "planned") {
      add(c, add(el("div", "quick"), btn("▶ Начать: серия 1", "plus wide", function () { act("anime", a, { op: "ep", to: 1 }); })));
    }
    if (ui.open === "anime" + a.id) {
      var more = el("div", "more");
      if (a.status === "watching" || a.status === "planned") {
        var total = a.episodes || a.aired;
        if (total >= 1 && total <= 52) {
          add(more, el("div", "lab", "Серии (нажмите на номер — отметить до него; ещё раз — снять)"));
          var grid = el("div", "grid");
          for (var k = 1; k <= total; k++) {
            (function (n) {
              var cls = "ep" + (n <= a.watched ? " on" : n <= a.aired ? " fresh" : "");
              grid.appendChild(btn(String(n), cls, function () { act("anime", a, { op: "ep", to: n === a.watched ? n - 1 : n }); }));
            })(k);
          }
          add(more, grid);
        }
        add(more, el("div", "lab", "Или впишите номер серии"), numberRow(a.watched, "Номер серии", function (n) { act("anime", a, { op: "ep", to: n }); }));
      }
      add(more, el("div", "lab", "Оценка"), ratingRow("anime", a), el("div", "lab", "Статус"), statusRow("anime", a, ANIME_ST));
      c.appendChild(more);
    }
    return c;
  }

  // ---------- чтение ----------
  function readCard(r) {
    var c = el("article", "card");
    var word = r.unit === "ch" ? "глава" : "том";
    add(c, head("read", r, READ_ST), el("div", "line", r.line));
    if (r.status === "reading" || r.status === "waiting") {
      add(c, add(el("div", "quick"),
        btn("−", "step", function () { act("reading", r, { op: "read", delta: -1 }); }, !r.read),
        el("div", "count", word + " " + (r.read === null ? "—" : r.read) + (r.avail ? "/" + r.avail : "")),
        btn("+1 " + word, "plus", function () { act("reading", r, { op: "read", delta: 1 }); }, r.total !== null && r.read !== null && r.read >= r.total)));
    } else if (r.status === "planned") {
      add(c, add(el("div", "quick"), btn("▶ Начать: " + word + " 1", "plus wide", function () { act("reading", r, { op: "read", to: 1 }); })));
    }
    if (ui.open === "read" + r.id) {
      var more = el("div", "more");
      add(more, el("div", "lab", "Считаю"));
      var units = el("div", "row");
      [["ch", "Главами"], ["vol", "Томами"]].forEach(function (u) {
        units.appendChild(btn(u[1], "opt" + (r.unit === u[0] ? " on" : ""), function () { act("reading", r, { op: "unit", value: u[0] }); }, r.unit === u[0]));
      });
      add(more, units, el("div", "lab", "Впишите, до какой " + word + " дочитали"), numberRow(r.read, "Прочитано", function (n) { act("reading", r, { op: "read", to: n }); }));
      add(more, el("div", "lab", "Оценка"), ratingRow("reading", r), el("div", "lab", "Статус"), statusRow("reading", r, READ_ST));
      if (r.url) {
        var a = el("a", "src", "Читать ↗");
        a.href = r.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        more.appendChild(a);
      }
      c.appendChild(more);
    }
    return c;
  }

  // ---------- дела ----------
  var tchain = {};
  function tasksReady() { return !!data.tasks; }
  function taskIn(t, f) {
    if (f === "hot") return t.hot;
    if (f === "today") return t.today;
    if (f === "week") return t.week;
    if (f === "none") return t.state === "draft";
    return true;
  }
  function taskCount(f) {
    if (!tasksReady()) return 0;
    if (f === "frozen") return data.tasks.frozen.length;
    return data.tasks.open.filter(function (t) { return taskIn(t, f); }).length;
  }
  // что показать первым: если что-то висит — это, иначе сегодняшнее, иначе всё
  function defaultFilter() {
    if (taskCount("hot")) return "hot";
    if (taskCount("today")) return "today";
    return "all";
  }
  function curFilter() { return ui.tf || defaultFilter(); }
  function taskRows() {
    var q = ui.q.trim().toLowerCase();
    if (q) {
      return data.tasks.open.concat(data.tasks.frozen).filter(function (t) { return t.title.toLowerCase().indexOf(q) >= 0; });
    }
    var f = curFilter();
    var rows = f === "frozen" ? data.tasks.frozen.slice() : data.tasks.open.filter(function (t) { return taskIn(t, f); });
    if (f === "today" || f === "week") rows.sort(function (a, b) { return (a.at || 0) - (b.at || 0); });
    return rows;
  }
  function loadTasks() {
    return api("GET", "/site/api/tasks").then(function (res) { data.tasks = res; render(); });
  }
  // Действия над одним делом идут по очереди; ответ сервера — свежая карточка или «дела больше нет в списке».
  function tact(t, body, doneText) {
    var key = "t" + t.id;
    var prev = tchain[key] || Promise.resolve();
    tchain[key] = prev.then(function () {
      return api("POST", "/site/api/task/" + t.id, body).then(function (res) {
        var arrs = [data.tasks.open, data.tasks.frozen];
        for (var a = 0; a < arrs.length; a++) {
          for (var i = 0; i < arrs[a].length; i++) {
            if (arrs[a][i].id === t.id) { if (res.removed) arrs[a].splice(i, 1); break; }
          }
        }
        if (res.task) { // карточка могла перейти между «открытыми» и «замороженными»
          data.tasks.open = data.tasks.open.filter(function (x) { return x.id !== t.id; });
          data.tasks.frozen = data.tasks.frozen.filter(function (x) { return x.id !== t.id; });
          (res.task.frozen ? data.tasks.frozen : data.tasks.open).push(res.task);
          return loadTasks().then(function () { if (doneText) toast(doneText); }); // порядок как у бота — с сервера
        }
        if (doneText) toast(doneText);
        render();
      });
    }).catch(function (e) {
      toast(e.message);
      if (/уже закрыто|нет в списке/.test(e.message)) loadTasks();
      else render();
    });
  }

  function taskLine(t) {
    var parts = [];
    if (t.frozen) parts.push("заморожено" + (t.when ? " (срок был: " + t.when + ")" : ""));
    else if (t.state === "draft") parts.push("без срока");
    else parts.push((t.status ? t.status + ": " : "") + (t.when || ""));
    if (t.repeat) parts.push("↻ " + t.repeat);
    return parts.join(" · ");
  }
  function taskBadge(t) {
    if (t.frozen) return ["заморожено", "st st-draft"];
    if (t.hot) return [t.status, "st st-hot"];
    if (t.state === "snoozed") return ["отложено", "st st-snoozed"];
    if (t.state === "draft") return ["без срока", "st st-draft"];
    return null;
  }
  function snoozePanel(t) {
    var box = el("div", "more");
    add(box, el("div", "lab", t.state === "draft" ? "Когда напомнить?" : "Отложить до…"));
    var row = el("div", "row");
    data.tasks.quick.forEach(function (q) {
      row.appendChild(btn(q.label, "opt", function () { ui.snooze = null; tact(t, { op: "snooze", quick: q.key }, "Отложено: " + t.title); }));
    });
    add(box, row, el("div", "lab", "Или своя фраза: «завтра 10:30», «через 2 часа»"));
    var input = el("input");
    input.type = "text";
    input.placeholder = "завтра 10:30";
    function go() {
      var v = input.value.trim();
      if (!v) { toast("Впишите время или выберите вариант."); return; }
      ui.snooze = null;
      tact(t, { op: "snooze", when: v }, "Отложено: " + t.title);
    }
    input.addEventListener("keydown", function (ev) { if (ev.key === "Enter") go(); });
    var nr = el("div", "num");
    add(nr, input, btn("Отложить", "go", go));
    box.appendChild(nr);
    return box;
  }
  function editPanel(t) {
    var box = el("div", "more edit");
    var title = el("input");
    title.type = "text";
    title.value = t.title;
    title.maxLength = 200;
    add(box, el("div", "lab", "Название"), title);
    var when = null;
    if (t.timer) {
      add(box, el("p", "hint", "У таймера («каждые N минут») можно поменять только название."));
    } else {
      when = el("input");
      when.type = "text";
      when.placeholder = t.repeat ? "каждый день в 22:00 или «без повтора»" : "завтра 10:30 или «каждый день в 23:00»";
      add(box, el("div", "lab", t.repeat ? "Повтор (сейчас: " + t.repeat + ")" : "Срок" + (t.when ? " (сейчас: " + t.when + ")" : "")), when);
    }
    function save() {
      var body = { op: "edit", title: title.value };
      if (when && when.value.trim()) body.when = when.value.trim();
      tact(t, body, "Сохранено");
    }
    title.addEventListener("keydown", function (ev) { if (ev.key === "Enter") save(); });
    if (when) when.addEventListener("keydown", function (ev) { if (ev.key === "Enter") save(); });
    add(box, btn("Сохранить", "go", save));
    var danger = el("div", "row");
    var key = "d" + t.id;
    var asking = ui.confirm === key;
    add(danger, btn(asking ? "Точно удалить" + (t.repeat ? " весь повтор" : "") + "?" : "🗑 Удалить", "opt danger" + (asking ? " on" : ""), function () {
      if (asking) { ui.confirm = null; tact(t, { op: "delete" }, "Удалено: " + t.title); return; }
      ui.confirm = key;
      render();
      setTimeout(function () { if (ui.confirm === key) { ui.confirm = null; render(); } }, 4000);
    }));
    if (t.repeat || t.timer) add(danger, btn("⛔ Остановить повтор", "opt", function () { tact(t, { op: "stop" }, "Повтор остановлен: " + t.title); }));
    add(box, el("div", "lab", " "), danger);
    return box;
  }
  function taskCard(t) {
    var c = el("article", "card");
    var h = el("div", "head");
    var tt = el("div", "titles");
    add(tt, el("div", "title", (t.timer ? "⏱ " : "") + t.title));
    var b = taskBadge(t);
    add(h, tt, b ? el("span", b[1], b[0]) : null);
    var key = "task" + t.id;
    h.addEventListener("click", function () { ui.open = ui.open === key ? null : key; ui.snooze = null; render(); });
    add(c, h, el("div", "line", taskLine(t)));
    var q = el("div", "quick");
    if (t.frozen) {
      add(q, btn("↩ Вернуть", "plus", function () { tact(t, { op: "unfreeze" }, "Вернула: " + t.title); }));
    } else {
      add(q, btn("✅ Готово", "plus ok", function () { tact(t, { op: "done" }, "Готово: " + t.title); }),
        btn(t.state === "draft" ? "⏰ Срок" : "⏰ Отложить", "plus alt", function () { ui.snooze = ui.snooze === t.id ? null : t.id; render(); }));
    }
    c.appendChild(q);
    if (ui.snooze === t.id && !t.frozen) c.appendChild(snoozePanel(t));
    if (ui.open === key) {
      if (t.frozen) {
        var f = el("div", "more");
        var dk = "d" + t.id;
        var asking = ui.confirm === dk;
        add(f, btn(asking ? "Точно удалить?" : "🗑 Удалить", "opt danger" + (asking ? " on" : ""), function () {
          if (asking) { ui.confirm = null; tact(t, { op: "delete" }, "Удалено: " + t.title); return; }
          ui.confirm = dk; render();
          setTimeout(function () { if (ui.confirm === dk) { ui.confirm = null; render(); } }, 4000);
        }));
        c.appendChild(f);
      } else c.appendChild(editPanel(t));
    }
    return c;
  }
  function addForm() {
    var f = el("div", "form");
    var what = el("input");
    what.type = "text";
    what.placeholder = "Что нужно сделать (можно со сроком: «завтра в 10 купить хлеб»)";
    what.maxLength = 400;
    var when = el("input");
    when.type = "text";
    when.placeholder = "Когда (можно не писать): завтра в 10:00";
    var rep = document.createElement("select");
    rep.appendChild(new Option("Не повторять", "none"));
    data.tasks.repeat.forEach(function (r) { rep.appendChild(new Option(r.label, r.value)); });
    function go() {
      if (!what.value.trim()) { toast("Напишите, что нужно сделать."); return; }
      var body = { what: what.value, when: when.value, repeat: rep.value };
      api("POST", "/site/api/tasks", body).then(function (res) {
        toast((res.draft ? "Записано без срока: " : "Записано: ") + res.task.title);
        ui.adding = false;
        ui.q = "";
        $("q").value = "";
        ui.tf = res.task.state === "draft" ? "none" : res.task.today ? "today" : res.task.week ? "week" : "all";
        saveUi();
        return loadTasks();
      }).catch(function (e) { toast(e.message); });
    }
    what.addEventListener("keydown", function (ev) { if (ev.key === "Enter") go(); });
    add(f, what, when, rep, btn("Добавить", "go", go));
    setTimeout(function () { what.focus(); }, 0);
    return f;
  }
  function renderTasks() {
    var list = $("list");
    var more = $("more");
    var chips = $("chips");
    list.textContent = "";
    more.textContent = "";
    chips.textContent = "";
    if (!tasksReady()) { list.textContent = "Загружаю…"; return; }
    var cur = curFilter();
    TASK_FILTERS.forEach(function (f) {
      var n = taskCount(f[0]);
      if (f[0] === "frozen" && !n && cur !== "frozen") return;
      var b = btn(f[1], "chip" + (cur === f[0] && !ui.q ? " on" : ""), function () { ui.tf = f[0]; ui.open = null; ui.snooze = null; saveUi(); render(); });
      b.appendChild(el("small", "", String(n)));
      chips.appendChild(b);
    });
    var top = btn(ui.adding ? "Закрыть" : "＋ Добавить дело", "addbtn", function () { ui.adding = !ui.adding; render(); });
    list.appendChild(top);
    if (ui.adding) list.appendChild(addForm());
    var rows = taskRows();
    if (!rows.length) {
      list.appendChild(el("div", "empty", ui.q ? "Ничего не нашла по этому запросу." : cur === "hot" ? "Ничего не висит." : cur === "today" ? "На сегодня дел нет." : cur === "week" ? "На неделю дел нет." : cur === "none" ? "Дел без срока нет." : cur === "frozen" ? "Замороженных дел нет." : "Открытых дел нет. Нажмите «＋ Добавить дело» или напишите боту в Discord: «завтра в 10 купить хлеб»."));
      return;
    }
    rows.slice(0, ui.limit).forEach(function (t) { list.appendChild(taskCard(t)); });
    if (rows.length > ui.limit) more.appendChild(btn("Показать ещё (" + (rows.length - ui.limit) + ")", "showmore", function () { ui.limit += PAGE; render(); }));
  }

${SETTINGS_JS}
  // ---------- вид ----------
  // Аниме, манга и ранобэ показываем, когда в них есть записи (решение 2026-12-09); пока список грузится, видна только открытая сейчас вкладка.
  function readCount(kind) { return kind === "anime" ? data.anime.length : data.reading.filter(function (r) { return r.kind === kind; }).length; }
  function tabVisible(key) {
    if (key === "tasks" || key === "settings") return true;
    return data.listLoaded ? readCount(key) > 0 : ui.tab === key;
  }
  function renderTabs() {
    var box = $("tabs");
    box.textContent = "";
    TABS.forEach(function (t) {
      if (!tabVisible(t[0])) return;
      var n = t[0] === "settings" ? "" : t[0] === "tasks" ? (tasksReady() ? data.tasks.open.length : "") : !data.listLoaded ? "" : t[0] === "anime" ? data.anime.length : data.reading.filter(function (r) { return r.kind === t[0]; }).length;
      var b = btn(t[1], "tab" + (t[0] === "settings" ? " gear" : "") + (ui.tab === t[0] ? " on" : ""), function () {
        ui.tab = t[0]; ui.open = null; ui.snooze = null; ui.limit = PAGE; saveUi(); render();
        if (t[0] === "settings" && !sdata) loadSettings().catch(function (e) { toast(e.message); });
      });
      if (t[0] === "settings") b.setAttribute("aria-label", "Настройки");
      b.appendChild(el("small", "", String(n)));
      box.appendChild(b);
    });
  }
  function renderChips(items) {
    var box = $("chips");
    box.textContent = "";
    statuses().forEach(function (s) {
      var n = items.filter(function (x) { return x.status === s[0]; }).length;
      var b = btn(s[1], "chip" + (ui.status[ui.tab] === s[0] && !ui.q ? " on" : ""), function () {
        ui.status[ui.tab] = s[0]; ui.open = null; ui.limit = PAGE; saveUi(); render();
      });
      b.appendChild(el("small", "", String(n)));
      box.appendChild(b);
    });
  }
  function matches(x) {
    var q = ui.q.trim().toLowerCase();
    if (!q) return x.status === ui.status[ui.tab];
    return x.title.toLowerCase().indexOf(q) >= 0 || (x.orig || "").toLowerCase().indexOf(q) >= 0;
  }
  function render() {
    if (!tabVisible(ui.tab)) { ui.tab = "tasks"; ui.open = null; saveUi(); }
    renderTabs();
    var settingsTab = ui.tab === "settings";
    $("q").style.display = settingsTab ? "none" : "";
    $("chips").style.display = settingsTab ? "none" : "";
    if (settingsTab) { renderSettings(); return; }
    if (ui.tab === "tasks") { renderTasks(); return; }
    if (!data.listLoaded) { $("chips").textContent = ""; $("list").textContent = "Загружаю…"; $("more").textContent = ""; return; }
    var items = tabItems();
    renderChips(items);
    var list = $("list");
    var more = $("more");
    list.textContent = "";
    more.textContent = "";
    var shown = items.filter(matches);
    if (!shown.length) {
      list.appendChild(el("div", "empty", ui.q ? "Ничего не нашла по этому запросу." : items.length ? "В этом статусе пока пусто. Выберите другой статус сверху." : "Здесь пока пусто. " + EMPTY_HINT[ui.tab]));
      return;
    }
    shown.slice(0, ui.limit).forEach(function (x) { list.appendChild(ui.tab === "anime" ? animeCard(x) : readCard(x)); });
    if (shown.length > ui.limit) {
      more.appendChild(btn("Показать ещё (" + (shown.length - ui.limit) + ")", "showmore", function () { ui.limit += PAGE; render(); }));
    }
  }

  function start() {
    restoreUi();
    $("q").addEventListener("input", function () { ui.q = this.value; ui.limit = PAGE; render(); });
    $("list").textContent = "Загружаю…";
    api("GET", "/site/api/tasks").then(function (res) { data.tasks = res; render(); }).catch(function (e) {
      if (ui.tab === "tasks") { $("list").textContent = ""; $("list").appendChild(el("div", "empty", e.message)); }
    });
    if (ui.tab === "settings") loadSettings().catch(function (e) { $("list").textContent = ""; $("list").appendChild(el("div", "empty", e.message)); });
    api("GET", "/site/api/list").then(function (res) {
      data.anime = res.anime;
      data.reading = res.reading;
      data.listLoaded = true;
      render();
    }).catch(function (e) {
      if (ui.tab !== "tasks") { $("list").textContent = ""; $("list").appendChild(el("div", "empty", e.message)); }
    });
  }
  start();
})();
`;

const LOGIN_JS = String.raw`
(function () {
  var tab = document.getElementById("tab");
  if (tab) tab.value = (location.hash || "").replace("#", "").slice(0, 12);
  var box = document.getElementById("show");
  var input = document.getElementById("pw");
  if (box && input) box.addEventListener("change", function () { input.type = box.checked ? "text" : "password"; });
})();
`;

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const HEAD = (nonce: string, title: string, css: string): string =>
  `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="light dark"><link rel="icon" href="data:,"><title>${esc(title)}</title><style nonce="${nonce}">${BASE_CSS}${css}</style></head>`;

/** Заголовок защиты страницы: скрипты и стили только с меткой этой страницы, запросы только к себе. */
export const pageCsp = (nonce: string): string =>
  `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; img-src data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;

/** Форма пароля: единственное, что видит тот, кто не входил. `error` — готовый текст («Неверный пароль…»). */
export function loginPage(nonce: string, error?: string): string {
  return `${HEAD(nonce, "Meido — вход", LOGIN_CSS)}<body><form method="post" action="/site/login" autocomplete="on"><input type="hidden" name="tab" id="tab" value="">
<h1>Meido</h1><p>Введите пароль. На этом устройстве я запомню вас, и в следующий раз спрашивать не буду.</p>
<label class="f" for="pw">Пароль</label>
<input id="pw" name="password" type="password" autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck="false" required autofocus>
<label class="show"><input id="show" type="checkbox"> Показать пароль</label>
<button class="go" type="submit">Войти</button>${error ? `<div class="err" role="alert">${esc(error)}</div>` : ""}
</form><script nonce="${nonce}">${LOGIN_JS}</script></body></html>`;
}

/** Сам список: данные приходят отдельным запросом (`/site/api/list`), поэтому в самой странице личного нет. */
export function appPage(nonce: string): string {
  return `${HEAD(nonce, "Meido — дела и списки", APP_CSS)}<body>
<header class="top"><div class="wrap"><h1>Meido</h1><nav id="tabs" class="tabs" aria-label="Раздел"></nav></div></header>
<main class="wrap"><div id="chips" class="chips" aria-label="Статус"></div><input id="q" type="search" placeholder="Поиск по названию" enterkeyhint="search" autocomplete="off"><div id="list"></div><div id="more"></div></main>
<footer><form method="post" action="/site/logout"><button class="link" type="submit">Выйти на этом устройстве</button></form></footer>
<div id="toast" role="status" aria-live="polite"></div>
<script nonce="${nonce}">${APP_JS}</script></body></html>`;
}
