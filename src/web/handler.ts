// Сайт-трекер: маршруты /site/*. Без входа отдаётся только форма пароля; всё остальное — после проверки куки устройства.
//   GET  /site              форма пароля или страница со списком
//   POST /site/login        пароль (форма) → кука устройства → переход на /site
//   POST /site/logout       забыть это устройство
//   GET  /site/api/list     аниме и чтение (JSON)
//   POST /site/api/anime/N  и /site/api/reading/N — отметка (JSON {op, …}), ответ — свежая карточка
//   GET  /site/api/tasks    дела (открытые и замороженные); POST /site/api/tasks — добавить дело
//   POST /site/api/task/N   действие над делом по номеру срабатывания: done, snooze, edit, delete, stop, unfreeze
//   GET  /site/api/settings настройки бота (сводки, тишина, отъезд, свет, вода, газ, дождь и погода); POST — записать один раздел (`settings.ts`)
// Пароль лежит только в секрете Cloudflare `SITE_PASSWORD`; без него сайта нет (404).
import type { Repo } from "../db/repo.ts";
import { appPage, loginPage, pageCsp } from "./page.ts";
import { ATTEMPT_INTERVAL_MS, SITE_COOKIE, attemptLogin, cookieHeader, deviceKnown, forgetDevice, readCookie } from "./auth.ts";
import { applyAnime, applyReading, loadAll } from "./data.ts";
import { applySettings, settingsPayload } from "./settings.ts";
import { addTask, applyTask, loadTasks } from "./tasks.ts";

export interface SiteCtx {
  repo: Repo;
  now: number;
  /** секрет SITE_PASSWORD; нет — сайт выключен */
  password: string | undefined;
  /** id хозяина бота (OWNER_ID): для настроения горничной при «Готово»; нет — берётся записанный в базе */
  ownerId?: string;
}

const BASE_HEADERS: Record<string, string> = {
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
};

const json = (body: unknown, status = 200): Response => Response.json(body, { status, headers: BASE_HEADERS });
const NOT_FOUND = (): Response => new Response("not found", { status: 404, headers: BASE_HEADERS });

function html(render: (nonce: string) => string, status = 200, extra: Record<string, string> = {}): Response {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  return new Response(render(nonce), { status, headers: { ...BASE_HEADERS, "content-type": "text/html; charset=utf-8", "content-security-policy": pageCsp(nonce), ...extra } });
}

/** Вкладки страницы: ссылка от бота может вести на любую («/site#tasks»), вход возвращает на неё. */
const TABS = ["tasks", "anime", "manga", "ranobe", "settings"];

const minutes = (ms: number): number => Math.max(1, Math.ceil(ms / 60_000));
const plural = (n: number): string => (n % 10 === 1 && n % 100 !== 11 ? "минуту" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "минуты" : "минут");

/** Запрос с чужого сайта (заголовок Origin не наш) не принимаем: защита от подделки действий поверх куки. */
const foreignOrigin = (request: Request, url: URL): boolean => {
  const o = request.headers.get("origin");
  return o !== null && o !== url.origin;
};

export async function handleSite(request: Request, c: SiteCtx): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  // секрет из одних пробелов — это «пароля нет»: иначе пустой ввод подошёл бы
  const secret = c.password?.trim();
  if (!secret) return NOT_FOUND();
  const secure = url.protocol === "https:";
  const token = readCookie(request.headers.get("cookie"), SITE_COOKIE);
  const post = request.method === "POST";

  if (path === "/site/login") {
    if (!post || foreignOrigin(request, url)) return NOT_FOUND();
    let input = "";
    let tab = "";
    try {
      const form = await request.formData();
      input = String(form.get("password") ?? "");
      tab = String(form.get("tab") ?? "");
    } catch {
      return html((n) => loginPage(n, "Не получилось прочитать форму. Попробуйте ещё раз."), 400);
    }
    if (input.length > 200) return html((n) => loginPage(n, "Пароль не подошёл."), 401);
    const r = await attemptLogin(c.repo, secret, input, c.now);
    if (r.ok) return new Response(null, { status: 303, headers: { ...BASE_HEADERS, location: TABS.includes(tab) ? `/site#${tab}` : "/site", "set-cookie": cookieHeader(r.token, secure) } });
    if (r.reason === "locked") {
      const m = minutes(r.retryMs);
      return html((n) => loginPage(n, `Слишком много попыток. Подождите ${m} ${plural(m)}.`), 429, { "retry-after": String(Math.ceil(r.retryMs / 1000)) });
    }
    const msg = r.left > 0 ? `Пароль не подошёл. Осталось попыток: ${r.left}.` : `Пароль не подошёл. Попыток больше нет: следующая — через ${ATTEMPT_INTERVAL_MS / 60_000} минут.`;
    return html((n) => loginPage(n, msg), 401);
  }

  const known = await deviceKnown(c.repo, secret, token, c.now);

  if (path === "/site/logout") {
    if (!post || foreignOrigin(request, url)) return NOT_FOUND();
    if (known) await forgetDevice(c.repo, secret, token);
    return new Response(null, { status: 303, headers: { ...BASE_HEADERS, location: "/site", "set-cookie": cookieHeader(null, secure) } });
  }

  if (path === "/site") {
    if (request.method !== "GET" && request.method !== "HEAD") return NOT_FOUND();
    return known ? html(appPage) : html((n) => loginPage(n));
  }

  if (!path.startsWith("/site/api/")) return NOT_FOUND();
  if (!known) return json({ error: "Нужно войти." }, 401);

  const { settings, meta } = await c.repo.loadConfig();

  if (path === "/site/api/list") {
    if (request.method !== "GET") return NOT_FOUND();
    return json(await loadAll(c.repo, c.now, settings.tz));
  }
  if (path === "/site/api/tasks" && request.method === "GET") return json(await loadTasks(c.repo, c.now, settings.tz));
  if (path === "/site/api/settings" && request.method === "GET") return json(settingsPayload(settings, c.now));

  const m = /^\/site\/api\/(anime|reading|task)\/(\d{1,9})$/.exec(path);
  const isAdd = path === "/site/api/tasks";
  const isSettings = path === "/site/api/settings";
  if ((!m && !isAdd && !isSettings) || !post) return NOT_FOUND();
  if (foreignOrigin(request, url) || !(request.headers.get("content-type") ?? "").includes("application/json")) return json({ error: "Запрос не принят." }, 403);
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(await request.text());
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("не объект");
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "Не поняла запрос." }, 400);
  }
  if (isSettings) {
    const r = await applySettings({ repo: c.repo, now: c.now, settings }, body);
    return "error" in r ? json(r, 400) : json(r);
  }
  const tctx = { repo: c.repo, now: c.now, settings, ownerId: meta.get("owner_id") ?? c.ownerId ?? null };
  if (isAdd) {
    const r = await addTask(tctx, body);
    return "error" in r ? json(r, 400) : json(r);
  }
  const id = Number(m![2]);
  if (m![1] === "task") {
    const r = await applyTask(tctx, id, body);
    if (r === null) return json({ error: "Это дело уже закрыто или удалено." }, 404);
    return "error" in r ? json(r, 400) : json(r);
  }
  const res = m![1] === "anime" ? await applyAnime(c.repo, id, body, c.now, settings.tz) : await applyReading(c.repo, id, body, c.now);
  if (res === null) return json({ error: "Этого тайтла уже нет." }, 404);
  if ("error" in res) return json(res, 400);
  return json({ item: res });
}
