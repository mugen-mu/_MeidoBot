// Страницы сайта-трекера: форма пароля и сам список (аниме, манга, ранобэ). Всё в одном месте, без внешних файлов и библиотек:
// отдаёт Worker, и только после входа (`handler.ts`). Скрипт и стили — с одноразовой меткой (nonce) в заголовке защиты (CSP).
// Тексты на странице подставляются через textContent (не innerHTML): названия тайтлов из базы не могут стать кодом.

const BASE_CSS = String.raw`
:root{--bg:#f4f3f7;--card:#fff;--text:#201d27;--muted:#6d6879;--line:#e3e0ea;--accent:#5b5bd6;--accent-t:#fff;--ok:#2f9e63;--warn:#cf7a1f;--bad:#cf4a4a;--chip:#eceaf3}
@media (prefers-color-scheme:dark){:root{--bg:#14121a;--card:#1e1b27;--text:#eceaf2;--muted:#a19cb0;--line:#332f3f;--accent:#8b8bf0;--accent-t:#14121a;--ok:#4fc58a;--warn:#e8a45a;--bad:#ea7878;--chip:#2a2636}}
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
.st-watching,.st-reading{color:var(--accent)}
.st-done{color:var(--ok)}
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
.ep.on{background:var(--ok);border-color:var(--ok);color:#fff}
.ep.fresh{border-color:var(--accent);border-width:2px}
.num{display:flex;gap:8px}
.num input{flex:1;min-width:0;min-height:44px;padding:0 12px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
.row{display:flex;flex-wrap:wrap;gap:6px}
.opt{flex:1 1 auto;min-height:44px;padding:0 12px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
.opt.on{background:var(--accent);border-color:var(--accent);color:var(--accent-t);font-weight:600}
.src{display:inline-block;margin-top:10px;color:var(--accent);font-size:14px}
.empty{padding:28px 8px;text-align:center;color:var(--muted)}
.showmore{display:block;width:100%;min-height:46px;border:1px solid var(--line);border-radius:12px;background:var(--card);margin:4px 0 12px}
footer{padding:0 12px 28px;text-align:center}
.link{border:0;background:none;color:var(--muted);text-decoration:underline;font-size:14px;min-height:40px}
#toast{position:fixed;left:12px;right:12px;bottom:16px;max-width:520px;margin:0 auto;padding:12px 14px;border-radius:12px;background:var(--text);color:var(--bg);text-align:center;opacity:0;pointer-events:none;transition:opacity .2s}
#toast.show{opacity:1}
`;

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
  var TABS = [["anime", "Аниме"], ["manga", "Манга"], ["ranobe", "Ранобэ"]];
  var PAGE = 60;
  var data = { anime: [], reading: [] };
  var ui = { tab: "anime", status: { anime: "watching", manga: "reading", ranobe: "reading" }, q: "", open: null, limit: PAGE };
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

  function saveUi() { try { localStorage.setItem("meido_ui", JSON.stringify({ tab: ui.tab, status: ui.status })); } catch (e) { /* без запоминания */ } }
  function restoreUi() {
    try {
      var s = JSON.parse(localStorage.getItem("meido_ui") || "null");
      if (s && s.status && ["anime", "manga", "ranobe"].indexOf(s.tab) >= 0) {
        ui.tab = s.tab;
        for (var k in ui.status) if (typeof s.status[k] === "string") ui.status[k] = s.status[k];
      }
    } catch (e) { /* нет сохранённого */ }
  }

  // ---------- данные ----------
  function tabItems() {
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

  // ---------- вид ----------
  function renderTabs() {
    var box = $("tabs");
    box.textContent = "";
    TABS.forEach(function (t) {
      var n = t[0] === "anime" ? data.anime.length : data.reading.filter(function (r) { return r.kind === t[0]; }).length;
      var b = btn(t[1], "tab" + (ui.tab === t[0] ? " on" : ""), function () {
        ui.tab = t[0]; ui.open = null; ui.limit = PAGE; saveUi(); render();
      });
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
    var items = tabItems();
    renderTabs();
    renderChips(items);
    var list = $("list");
    var more = $("more");
    list.textContent = "";
    more.textContent = "";
    var shown = items.filter(matches);
    if (!shown.length) {
      list.appendChild(el("div", "empty", ui.q ? "Ничего не нашла по этому запросу." : "Здесь пока пусто."));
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
    api("GET", "/site/api/list").then(function (res) {
      data = res;
      render();
    }).catch(function (e) {
      $("list").textContent = "";
      $("list").appendChild(el("div", "empty", e.message));
    });
  }
  start();
})();
`;

const LOGIN_JS = String.raw`
(function () {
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
  return `${HEAD(nonce, "Мэйдо — вход", LOGIN_CSS)}<body><form method="post" action="/site/login" autocomplete="on">
<h1>Мэйдо</h1><p>Введите пароль. На этом устройстве я запомню вас, и в следующий раз спрашивать не буду.</p>
<label class="f" for="pw">Пароль</label>
<input id="pw" name="password" type="password" autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck="false" required autofocus>
<label class="show"><input id="show" type="checkbox"> Показать пароль</label>
<button class="go" type="submit">Войти</button>${error ? `<div class="err" role="alert">${esc(error)}</div>` : ""}
</form><script nonce="${nonce}">${LOGIN_JS}</script></body></html>`;
}

/** Сам список: данные приходят отдельным запросом (`/site/api/list`), поэтому в самой странице личного нет. */
export function appPage(nonce: string): string {
  return `${HEAD(nonce, "Мэйдо — список", APP_CSS)}<body>
<header class="top"><div class="wrap"><h1>Мэйдо · мой список</h1><nav id="tabs" class="tabs" aria-label="Раздел"></nav></div></header>
<main class="wrap"><div id="chips" class="chips" aria-label="Статус"></div><input id="q" type="search" placeholder="Поиск по названию" autocomplete="off"><div id="list"></div><div id="more"></div></main>
<footer><form method="post" action="/site/logout"><button class="link" type="submit">Выйти на этом устройстве</button></form></footer>
<div id="toast" role="status" aria-live="polite"></div>
<script nonce="${nonce}">${APP_JS}</script></body></html>`;
}
