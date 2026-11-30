// Сайт-трекер (/site): вход по паролю, запоминание устройства, защита от подбора, чтение и запись тех же данных, что у бота.
// Пароль в тестах — выдуманный; настоящий лежит только в секрете Cloudflare.
import { Script } from "node:vm";
import { beforeEach, describe, expect, it } from "vitest";
import { type Anime, STATUS_LABEL as ANIME_LABEL } from "../src/anime/core.ts";
import { handleAnimeButton } from "../src/anime/handlers.ts";
import { animeListMessage } from "../src/anime/ui.ts";
import { handleAnimeAsk } from "../src/anime/handlers.ts";
import { parseAnimeDid } from "../src/anime/mark.ts";
import { type Reading } from "../src/reading/core.ts";
import { handleReadAsk } from "../src/reading/handlers.ts";
import { ATTEMPT_INTERVAL_MS, MAX_ATTEMPTS, MAX_DEVICES, SITE_COOKIE, cleanPassword, passwordMatches } from "../src/web/auth.ts";
import { type SiteCtx, handleSite } from "../src/web/handler.ts";
import { MINUTE } from "../src/time/tz.ts";
import { kyiv } from "./helpers.ts";
import { World } from "./world.ts";

const PW = String.raw`те/\ст 7`; // с косой и обратной косой, как у настоящего пароля (двух знаков), но другой
const ORIGIN = "https://meido.test";
const T0 = kyiv(2026, 11, 29, 12, 0);

let w: World;

const ctx = (now: number, password: string | null = PW): SiteCtx => ({ repo: w.repo(1000), now, password: password ?? undefined });
const req = (path: string, init: RequestInit & { cookie?: string; json?: unknown; form?: Record<string, string>; origin?: string | null } = {}): Request => {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("cookie", `${SITE_COOKIE}=${init.cookie}`);
  if (init.origin !== null && init.method === "POST") headers.set("origin", init.origin ?? ORIGIN);
  let body: BodyInit | undefined;
  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.json);
  } else if (init.form) {
    headers.set("content-type", "application/x-www-form-urlencoded");
    body = new URLSearchParams(init.form).toString();
  }
  return new Request(`${ORIGIN}${path}`, { method: init.method ?? "GET", headers, body });
};
const login = (password: string, now: number, password2?: string) => handleSite(req("/site/login", { method: "POST", form: { password } }), ctx(now, password2 ?? PW));
const tokenOf = (res: Response): string => /meido_dev=([0-9a-f]{64})/.exec(res.headers.getSetCookie()[0] ?? "")?.[1] ?? "";
/** Войти и вернуть куку устройства. */
async function enter(now = T0, pw = PW): Promise<string> {
  const r = await login(pw, now, pw);
  expect(r.status).toBe(303);
  return tokenOf(r);
}
const api = (path: string, cookie: string, now: number, init: { json?: unknown } = {}) =>
  handleSite(req(path, { cookie, method: init.json === undefined ? "GET" : "POST", json: init.json }), ctx(now));

const addAnime = (o: Partial<Record<string, unknown>> = {}): number => {
  const v = { mal_id: 1000 + w.d1.q("SELECT 1 FROM anime").length, title_ru: "Фрирен", title_orig: "Frieren", status: "watching", watched: 2, liked: 0, episodes: 12, src_status: "RELEASING", aired_ep: 5, added_at: T0, updated_at: T0, ...o };
  const keys = Object.keys(v);
  w.d1.sqlite.prepare(`INSERT INTO anime (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...(Object.values(v) as never[]));
  return Number(w.d1.q<{ id: number }>("SELECT MAX(id) AS id FROM anime")[0].id);
};
const addReading = (o: Partial<Record<string, unknown>> = {}): number => {
  const v = { mal_id: 5000 + w.d1.q("SELECT 1 FROM reading").length, kind: "manga", title_ru: "Кауру", status: "reading", unit: "ch", read_ch: 120, ru_ch: 149, src_ch: 150, src_status: "ongoing", added_at: T0, updated_at: T0, ...o };
  const keys = Object.keys(v);
  w.d1.sqlite.prepare(`INSERT INTO reading (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...(Object.values(v) as never[]));
  return Number(w.d1.q<{ id: number }>("SELECT MAX(id) AS id FROM reading")[0].id);
};
const animeRow = (id: number) => w.d1.q<Anime>("SELECT * FROM anime WHERE id = ?", id)[0];
const readRow = (id: number) => w.d1.q<Reading>("SELECT * FROM reading WHERE id = ?", id)[0];

beforeEach(async () => {
  w = new World();
  await w.seed({});
});

describe("сайт: без пароля в секрете его нет", () => {
  it("все адреса /site отвечают 404", async () => {
    for (const p of ["/site", "/site/login", "/site/api/list"]) {
      const r = await handleSite(req(p), ctx(T0, null));
      expect(r.status).toBe(404);
    }
    expect((await handleSite(req("/site"), ctx(T0, "   "))).status).toBe(404);
  });
});

describe("сайт: без входа отдаётся только форма пароля", () => {
  it("страница — форма; ни данных, ни скриптов списка; заголовки защиты", async () => {
    addAnime({ title_ru: "Секретное название" });
    const r = await handleSite(req("/site"), ctx(T0));
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain('name="password"');
    expect(html).not.toContain("Секретное название");
    expect(html).not.toContain("/site/api/list");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("x-frame-options")).toBe("DENY");
    expect(r.headers.get("content-security-policy")).toMatch(/default-src 'none'.*script-src 'nonce-[^']+'/);
    // у каждого ответа своя одноразовая метка
    const r2 = await handleSite(req("/site"), ctx(T0));
    expect(r2.headers.get("content-security-policy")).not.toBe(r.headers.get("content-security-policy"));
  });

  it("API без куки и с чужой кукой — 401, ничего не отдаёт; чужие адреса — 404", async () => {
    addAnime({ title_ru: "Секретное название" });
    for (const cookie of ["", "0".repeat(64), "ne-klyuch", "G".repeat(64)]) {
      const r = await api("/site/api/list", cookie, T0);
      expect(r.status).toBe(401);
      expect(await r.text()).not.toContain("Секретное название");
    }
    const post = await handleSite(req("/site/api/anime/1", { method: "POST", json: { op: "liked", value: 2 } }), ctx(T0));
    expect(post.status).toBe(401);
    expect((await handleSite(req("/site/unknown"), ctx(T0))).status).toBe(404);
  });
});

describe("сайт: вход, запоминание устройства", () => {
  it("верный пароль (с косой и обратной косой) — переход на /site и кука устройства; страница со списком", async () => {
    const r = await login(PW, T0);
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("/site");
    const cookie = r.headers.getSetCookie()[0];
    expect(cookie).toMatch(/^meido_dev=[0-9a-f]{64}; Path=\/site; HttpOnly; SameSite=Strict; Secure; Max-Age=31536000$/);
    const page = await handleSite(req("/site", { cookie: tokenOf(r) }), ctx(T0 + MINUTE));
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("/site/api/list");
    expect(html).not.toContain(PW);
  });

  it("ссылка от бота ведёт на нужную вкладку: вход возвращает на /site#вкладка; чужое значение — просто /site", async () => {
    const withTab = (tab: string) => handleSite(req("/site/login", { method: "POST", form: { password: PW, tab } }), ctx(T0));
    expect((await withTab("tasks")).headers.get("location")).toBe("/site#tasks");
    expect((await withTab("anime")).headers.get("location")).toBe("/site#anime");
    expect((await withTab("https://evil.example")).headers.get("location")).toBe("/site");
    expect((await withTab("")).headers.get("location")).toBe("/site");
    const html = await (await handleSite(req("/site"), ctx(T0))).text();
    expect(html).toContain('name="tab"'); // форма пароля сама подставляет вкладку из адреса
  });

  it("на http (локально) кука без Secure", async () => {
    const r = await handleSite(new Request("http://localhost:8787/site/login", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://localhost:8787" }, body: new URLSearchParams({ password: PW }).toString() }), ctx(T0));
    expect(r.status).toBe(303);
    expect(r.headers.getSetCookie()[0]).not.toContain("Secure");
  });

  it("в базе нет ни пароля, ни ключа устройства — только хэш; новое устройство — новый ключ", async () => {
    const a = await enter();
    const b = await enter(T0 + MINUTE);
    expect(a).not.toBe(b);
    const dump = JSON.stringify(w.d1.q("SELECT key, value FROM meta"));
    expect(dump).not.toContain(PW);
    expect(dump).not.toContain(a);
    expect(dump).not.toContain(b);
    expect(w.d1.q("SELECT key FROM meta WHERE key LIKE 'site_dev:%'")).toHaveLength(2);
    expect(await (await api("/site/api/list", a, T0 + 2 * MINUTE)).status).toBe(200);
    expect(await (await api("/site/api/list", b, T0 + 2 * MINUTE)).status).toBe(200);
  });

  it("устройство помнится год, потом нужно войти снова", async () => {
    const t = await enter();
    expect((await api("/site/api/list", t, T0 + 364 * 24 * 60 * MINUTE)).status).toBe(200);
    expect((await api("/site/api/list", t, T0 + 366 * 24 * 60 * MINUTE)).status).toBe(401);
  });

  it("смена пароля выписывает все устройства", async () => {
    const t = await enter();
    expect((await api("/site/api/list", t, T0 + MINUTE)).status).toBe(200);
    const changed = await handleSite(req("/site/api/list", { cookie: t }), { repo: w.repo(1000), now: T0 + MINUTE, password: "другой пароль" });
    expect(changed.status).toBe(401);
  });

  it("«Выйти»: устройство забыто, кука стёрта", async () => {
    const t = await enter();
    const out = await handleSite(req("/site/logout", { method: "POST", cookie: t }), ctx(T0 + MINUTE));
    expect(out.status).toBe(303);
    expect(out.headers.getSetCookie()[0]).toContain("Max-Age=0");
    expect((await api("/site/api/list", t, T0 + 2 * MINUTE)).status).toBe(401);
    expect(w.d1.q("SELECT key FROM meta WHERE key LIKE 'site_dev:%'")).toHaveLength(0);
  });

  it("помним не больше десяти устройств: самые старые вытесняются", async () => {
    const tokens: string[] = [];
    for (let i = 0; i < MAX_DEVICES + 2; i++) tokens.push(await enter(T0 + i * MINUTE));
    expect(w.d1.q("SELECT key FROM meta WHERE key LIKE 'site_dev:%'")).toHaveLength(MAX_DEVICES);
    const now = T0 + 30 * MINUTE;
    expect((await api("/site/api/list", tokens[0], now)).status).toBe(401);
    expect((await api("/site/api/list", tokens[1], now)).status).toBe(401);
    expect((await api("/site/api/list", tokens[2], now)).status).toBe(200);
    expect((await api("/site/api/list", tokens[MAX_DEVICES + 1], now)).status).toBe(200);
  });

  it("вход и выход с чужого сайта (Origin не наш) не принимаются", async () => {
    const r = await handleSite(req("/site/login", { method: "POST", form: { password: PW }, origin: "https://evil.example" }), ctx(T0));
    expect(r.status).toBe(404);
    expect(r.headers.getSetCookie()).toHaveLength(0);
    const t = await enter();
    const out = await handleSite(req("/site/logout", { method: "POST", cookie: t, origin: "https://evil.example" }), ctx(T0 + MINUTE));
    expect(out.status).toBe(404);
    expect((await api("/site/api/list", t, T0 + 2 * MINUTE)).status).toBe(200);
  });

  it("пробелы и перевод строки по краям (секрет, заданный через stdin) не мешают", async () => {
    expect(cleanPassword(" а \n")).toBe("а");
    expect(await passwordMatches("секрет", "секрет\r\n")).toBe(true);
    expect(await passwordMatches("секрет", "секреТ")).toBe(false);
    expect(await passwordMatches("", "секрет")).toBe(false);
    const r = await login(PW, T0, `${PW}\n`);
    expect(r.status).toBe(303);
  });
});

describe("сайт: защита от подбора", () => {
  it("неверный пароль: сообщение с числом оставшихся попыток", async () => {
    const r = await login("не тот", T0);
    expect(r.status).toBe(401);
    expect(await r.text()).toContain(`Осталось попыток: ${MAX_ATTEMPTS - 1}`);
    expect(r.headers.getSetCookie()).toHaveLength(0);
  });

  it("пять неверных подряд — пауза 15 минут, даже верный пароль не пускает", async () => {
    for (let i = 0; i < MAX_ATTEMPTS; i++) expect((await login("не тот", T0 + i * 1000)).status).toBe(401);
    const locked = await login(PW, T0 + 6000);
    expect(locked.status).toBe(429);
    expect(await locked.text()).toContain("Подождите");
    expect(Number(locked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(locked.headers.getSetCookie()).toHaveLength(0);
    expect((await login(PW, T0 + 10 * MINUTE)).status).toBe(429);
  });

  it("после паузы — одна попытка: неверная снова закрывает на 15 минут, верная пускает", async () => {
    for (let i = 0; i < MAX_ATTEMPTS; i++) await login("не тот", T0);
    const later = T0 + ATTEMPT_INTERVAL_MS + 1000;
    expect((await login("не тот", later)).status).toBe(401);
    expect((await login(PW, later + 1000)).status).toBe(429);
    expect((await login(PW, later + ATTEMPT_INTERVAL_MS + 2000)).status).toBe(303);
  });

  it("верный пароль обнуляет счёт: снова пять попыток", async () => {
    for (let i = 0; i < MAX_ATTEMPTS - 1; i++) await login("не тот", T0);
    expect((await login(PW, T0 + 1000)).status).toBe(303);
    for (let i = 0; i < MAX_ATTEMPTS; i++) expect((await login("не тот", T0 + 2000)).status).toBe(401);
    expect((await login("не тот", T0 + 3000)).status).toBe(429);
  });

  it("одновременные запросы не обходят предел: пускают не больше пяти проверок пароля", async () => {
    const rs = await Promise.all(Array.from({ length: 40 }, () => login("не тот", T0)));
    expect(rs.filter((r) => r.status === 401)).toHaveLength(MAX_ATTEMPTS);
    expect(rs.filter((r) => r.status === 429)).toHaveLength(40 - MAX_ATTEMPTS);
  });

  it("заблокированный вход не мешает уже запомненному устройству", async () => {
    const t = await enter();
    for (let i = 0; i < MAX_ATTEMPTS + 2; i++) await login("не тот", T0 + MINUTE);
    expect((await api("/site/api/list", t, T0 + 2 * MINUTE)).status).toBe(200);
  });

  it("слишком длинный пароль отклоняется, не считаясь подбором паролей длиннее", async () => {
    expect((await login("а".repeat(500), T0)).status).toBe(401);
  });
});

describe("сайт: чтение списков", () => {
  it("аниме по статусам (как у бота), чтение — со строкой-итогом; личное — только за кукой", async () => {
    addAnime({ title_ru: "Смотрю-1", status: "watching", watched: 3, episodes: 12, aired_ep: 5, liked: 1 });
    addAnime({ title_ru: "Готово-1", status: "done", watched: 0, episodes: 24, liked: 2 });
    addAnime({ title_ru: "Планы-1", status: "planned", watched: 0 });
    addReading({ title_ru: "Манга-1" });
    addReading({ title_ru: "Ранобэ-1", kind: "ranobe", unit: "vol", read_ch: null, read_vol: 5, ru_ch: null, ru_vol: 8, src_vol: 9 });
    const t = await enter();
    const r = await api("/site/api/list", t, T0 + MINUTE);
    expect(r.headers.get("cache-control")).toBe("no-store");
    const j = (await r.json()) as { anime: any[]; reading: any[] };
    expect(j.anime.map((a) => a.title)).toEqual(["Смотрю-1", "Планы-1", "Готово-1"]);
    expect(j.anime[0]).toMatchObject({ status: "watching", watched: 3, episodes: 12, aired: 5, liked: 1 });
    expect(j.anime[0].line).toContain("серия 3");
    expect(j.anime[2]).toMatchObject({ liked: 2, watched: 0 });
    expect(j.reading.map((x) => x.title).sort()).toEqual(["Манга-1", "Ранобэ-1"]);
    expect(j.reading.find((x) => x.title === "Манга-1")).toMatchObject({ kind: "manga", unit: "ch", read: 120, avail: 149 });
    expect(j.reading.find((x) => x.title === "Манга-1").line).toContain("глава 120 из 149");
    expect(j.reading.find((x) => x.title === "Ранобэ-1")).toMatchObject({ kind: "ranobe", unit: "vol", read: 5, avail: 8 });
  });

  it("ссылка «читать» только https", async () => {
    addReading({ title_ru: "А", src_url: "https://example.com/x" });
    addReading({ title_ru: "Б", src_url: "javascript:alert(1)" });
    const t = await enter();
    const j = (await (await api("/site/api/list", t, T0 + MINUTE)).json()) as { reading: any[] };
    expect(j.reading.find((x) => x.title === "А").url).toBe("https://example.com/x");
    expect(j.reading.find((x) => x.title === "Б").url).toBeNull();
  });
});

describe("сайт: отметки аниме — те же правила, что у кнопок бота", () => {
  const botCtx = (now: number) => ({ repo: w.repo(1000), now, tz: "Europe/Kyiv", character: "neutral" as const, fetchFn: fetch });
  const site = async (id: number, body: unknown, now = T0 + MINUTE) => api(`/site/api/anime/${id}`, await enter(), now, { json: body });

  it("«+1 серия» на сайте и кнопка «Серия +1» в Discord дают одну и ту же запись", async () => {
    const a = addAnime();
    const b = addAnime({ title_ru: "Фрирен-копия", mal_id: 7777 });
    const r = await site(a, { op: "ep", delta: 1 });
    expect(r.status).toBe(200);
    expect(((await r.json()) as any).item.watched).toBe(3);
    await handleAnimeButton(botCtx(T0 + MINUTE), ["an", "ep", String(b), "w", "0"]);
    const x = animeRow(a);
    const y = animeRow(b);
    expect({ watched: x.watched, status: x.status, last: x.last_move_at, upd: x.updated_at }).toEqual({ watched: y.watched, status: y.status, last: y.last_move_at, upd: y.updated_at });
  });

  it("серия: точное число, минус, не ниже нуля и не выше числа серий; запись видна боту", async () => {
    const id = addAnime({ watched: 1, episodes: 12 });
    const t = await enter();
    const post = (body: unknown) => api(`/site/api/anime/${id}`, t, T0 + MINUTE, { json: body });
    expect(((await (await post({ op: "ep", to: 7 })).json()) as any).item.watched).toBe(7);
    expect(animeRow(id).watched).toBe(7);
    expect(((await (await post({ op: "ep", delta: -50 })).json()) as any).item.watched).toBe(0);
    expect(((await (await post({ op: "ep", to: 99 })).json()) as any).item.watched).toBe(12);
    expect((await post({ op: "ep", to: -1 })).status).toBe(400);
    expect((await post({ op: "ep", to: 1.5 })).status).toBe(400);
    expect((await post({ op: "ep" })).status).toBe(400);
    expect((await post({ op: "ep", to: "5" })).status).toBe(400);
    expect(animeRow(id).watched).toBe(12);
  });

  it("досмотрел законченный тайтл — «Просмотрено» (как у бота); у идущего статус остаётся", async () => {
    const fin = addAnime({ watched: 11, episodes: 12, src_status: "FINISHED" });
    const run = addAnime({ watched: 11, episodes: 12, src_status: "RELEASING", mal_id: 8001 });
    const t = await enter();
    const a = (await (await api(`/site/api/anime/${fin}`, t, T0 + MINUTE, { json: { op: "ep", delta: 1 } })).json()) as any;
    expect(a.item).toMatchObject({ status: "done", watched: 12 });
    const b = (await (await api(`/site/api/anime/${run}`, t, T0 + MINUTE, { json: { op: "ep", delta: 1 } })).json()) as any;
    expect(b.item).toMatchObject({ status: "watching", watched: 12 });
  });

  it("серия у «В планах» и «Бросил» — начал смотреть; у «Просмотрено» статус не трогаем", async () => {
    const plan = addAnime({ status: "planned", watched: 0 });
    const drop = addAnime({ status: "dropped", watched: 3, mal_id: 8002 });
    const done = addAnime({ status: "done", watched: 12, mal_id: 8003 });
    const t = await enter();
    const post = async (id: number, body: unknown) => ((await (await api(`/site/api/anime/${id}`, t, T0 + MINUTE, { json: body })).json()) as any).item;
    expect(await post(plan, { op: "ep", to: 1 })).toMatchObject({ status: "watching", watched: 1 });
    expect(await post(drop, { op: "ep", delta: 1 })).toMatchObject({ status: "watching", watched: 4 });
    expect(await post(done, { op: "ep", to: 12 })).toMatchObject({ status: "done", watched: 12 });
    expect(await post(plan, { op: "ep", to: 0 })).toMatchObject({ status: "watching", watched: 0 });
  });

  it("статус: «Просмотрено» отмечает все серии (как кнопка бота); остальные — только статус", async () => {
    const a = addAnime({ watched: 3, episodes: 12 });
    const b = addAnime({ watched: 3, episodes: 12, mal_id: 9001 });
    const t = await enter();
    const r = (await (await api(`/site/api/anime/${a}`, t, T0 + MINUTE, { json: { op: "status", value: "done" } })).json()) as any;
    expect(r.item).toMatchObject({ status: "done", watched: 12 });
    await handleAnimeButton(botCtx(T0 + MINUTE), ["an", "st", String(b), "d", "w", "0"]);
    expect(animeRow(b)).toMatchObject({ status: "done", watched: 12 });
    const c = (await (await api(`/site/api/anime/${a}`, t, T0 + MINUTE, { json: { op: "status", value: "dropped" } })).json()) as any;
    expect(c.item).toMatchObject({ status: "dropped", watched: 12 });
    expect((await api(`/site/api/anime/${a}`, t, T0 + MINUTE, { json: { op: "status", value: "gone" } })).status).toBe(400);
  });

  it("оценка: в восторге, понравилось, так себе, не зашло и снять; другое число — отказ", async () => {
    const id = addAnime();
    const t = await enter();
    for (const v of [2, 1, -1, -2, 0]) {
      const r = (await (await api(`/site/api/anime/${id}`, t, T0 + MINUTE, { json: { op: "liked", value: v } })).json()) as any;
      expect(r.item.liked).toBe(v);
      expect(animeRow(id).liked).toBe(v);
    }
    for (const v of [3, -3, 1.5, "1", null]) expect((await api(`/site/api/anime/${id}`, t, T0 + MINUTE, { json: { op: "liked", value: v } })).status).toBe(400);
    expect(animeRow(id).liked).toBe(0);
  });

  it("отметка на сайте снимает паузу утренних вопросов, как нажатие в Discord; оценка не трогает", async () => {
    const id = addAnime();
    w.d1.sqlite.exec("INSERT INTO meta (key, value) VALUES ('anime_unanswered','3'), ('anime_ask_off','1'), ('anime_ask_wait','1')");
    const t = await enter();
    await api(`/site/api/anime/${id}`, t, T0 + MINUTE, { json: { op: "liked", value: 1 } });
    expect(w.d1.q("SELECT value FROM meta WHERE key = 'anime_unanswered'")[0]).toEqual({ value: "3" });
    await api(`/site/api/anime/${id}`, t, T0 + MINUTE, { json: { op: "ep", delta: 1 } });
    expect(w.d1.q("SELECT value FROM meta WHERE key = 'anime_unanswered'")[0]).toEqual({ value: "0" });
    expect(w.d1.q("SELECT key FROM meta WHERE key IN ('anime_ask_off','anime_ask_wait')")).toHaveLength(0);
  });

  it("плохие запросы: чужой тайтл — 404, не JSON — 400, без заголовка JSON и с чужого сайта — 403, список вместо объекта — 400", async () => {
    const id = addAnime();
    const t = await enter();
    expect((await api("/site/api/anime/9999", t, T0 + MINUTE, { json: { op: "liked", value: 1 } })).status).toBe(404);
    const raw = (body: string, headers: Record<string, string> = { "content-type": "application/json" }, origin: string = ORIGIN) =>
      handleSite(new Request(`${ORIGIN}/site/api/anime/${id}`, { method: "POST", headers: { cookie: `${SITE_COOKIE}=${t}`, origin, ...headers }, body }), ctx(T0 + MINUTE));
    expect((await raw("{не json")).status).toBe(400);
    expect((await raw("[1]")).status).toBe(400);
    expect((await raw('{"op":"liked","value":1}', { "content-type": "text/plain" })).status).toBe(403);
    expect((await raw('{"op":"liked","value":1}', undefined, "https://evil.example")).status).toBe(403);
    expect(animeRow(id).liked).toBe(0);
    expect((await handleSite(req("/site/api/anime/abc", { cookie: t, method: "POST", json: {} }), ctx(T0))).status).toBe(404);
  });

  it("сайт ничего не заводит и не удаляет: число строк и номера MAL те же, дублей нет", async () => {
    const id = addAnime();
    addAnime({ mal_id: 4242 });
    const before = w.d1.q<{ mal_id: number }>("SELECT mal_id FROM anime ORDER BY mal_id");
    const t = await enter();
    for (const body of [{ op: "ep", delta: 1 }, { op: "liked", value: 2 }, { op: "status", value: "done" }, { op: "ep", to: 3 }]) {
      await api(`/site/api/anime/${id}`, t, T0 + MINUTE, { json: body });
    }
    expect(w.d1.q("SELECT mal_id FROM anime ORDER BY mal_id")).toEqual(before);
  });
});

describe("сайт: отметки чтения — те же правила, что у фраз бота", () => {
  const site = async (id: number, body: unknown) => api(`/site/api/reading/${id}`, await enter(), T0 + MINUTE, { json: body });

  it("«+1 глава»: прочитанное растёт, единица и метка «в чтении есть тайтлы» записаны", async () => {
    const id = addReading({ read_ch: 120, src_status: "ongoing", src_ch: 160 });
    const r = (await (await site(id, { op: "read", delta: 1 })).json()) as any;
    expect(r.item).toMatchObject({ read: 121, unit: "ch", status: "reading" });
    expect(readRow(id)).toMatchObject({ read_ch: 121, unit: "ch", status: "reading" });
    expect(w.d1.q("SELECT value FROM meta WHERE key = 'reading_on'")).toEqual([{ value: "1" }]);
  });

  it("догнал вышедшее у идущего — «Жду продолжения», дочитал законченное — «Дочитал» (statusAfterRead бота)", async () => {
    const ongoing = addReading({ read_ch: 149, src_ch: 150, src_status: "ongoing" });
    const finished = addReading({ read_ch: 79, src_ch: 80, src_status: "finished", total_ch: 80, mal_id: 6001 });
    expect(((await (await site(ongoing, { op: "read", delta: 1 })).json()) as any).item.status).toBe("waiting");
    expect(((await (await site(finished, { op: "read", delta: 1 })).json()) as any).item.status).toBe("done");
    // откат назад возвращает «Читаю»
    expect(((await (await site(finished, { op: "read", delta: -1 })).json()) as any).item.status).toBe("reading");
  });

  it("точное число, потолок по «всего», том у ранобэ, «минус» у непочатого — без изменений", async () => {
    const m = addReading({ read_ch: 10, total_ch: 20, src_status: "finished", src_ch: 20 });
    expect(((await (await site(m, { op: "read", to: 99 })).json()) as any).item.read).toBe(20);
    const n = addReading({ kind: "ranobe", unit: "vol", read_ch: null, read_vol: null, mal_id: 6002, src_vol: 9, ru_vol: 8 });
    const before = readRow(n);
    expect(((await (await site(n, { op: "read", delta: -1 })).json()) as any).item.read).toBeNull();
    expect(readRow(n).updated_at).toBe(before.updated_at);
    const after = (await (await site(n, { op: "read", delta: 1 })).json()) as any;
    expect(after.item).toMatchObject({ read: 1, unit: "vol", status: "reading" });
    expect(readRow(n)).toMatchObject({ read_vol: 1, read_ch: null });
  });

  it("«В планах» → первая глава: начал читать; «единица», «статус» и «оценка»", async () => {
    const id = addReading({ status: "planned", read_ch: null });
    expect(((await (await site(id, { op: "read", to: 1 })).json()) as any).item).toMatchObject({ status: "reading", read: 1 });
    expect(((await (await site(id, { op: "unit", value: "vol" })).json()) as any).item).toMatchObject({ unit: "vol", read: null });
    expect(((await (await site(id, { op: "status", value: "dropped" })).json()) as any).item.status).toBe("dropped");
    expect(((await (await site(id, { op: "liked", value: 2 })).json()) as any).item.liked).toBe(2);
    expect(readRow(id)).toMatchObject({ status: "dropped", unit: "vol", liked: 2 });
    for (const bad of [{ op: "unit", value: "page" }, { op: "status", value: "x" }, { op: "liked", value: 5 }, { op: "read" }, { op: "read", to: -3 }, { op: "nope" }]) {
      expect((await site(id, bad)).status).toBe(400);
    }
  });

  it("чтение не заводит новых строк, номера MAL те же", async () => {
    const id = addReading();
    const before = w.d1.q("SELECT mal_id FROM reading ORDER BY id");
    await site(id, { op: "read", delta: 1 });
    await site(id, { op: "status", value: "done" });
    expect(w.d1.q("SELECT mal_id FROM reading ORDER BY id")).toEqual(before);
  });
});

describe("сайт и бот видят одни и те же данные", () => {
  const botCtx = (now: number) => ({ repo: w.repo(1000), now, tz: "Europe/Kyiv", character: "neutral" as const, fetchFn: fetch });

  it("отметка с сайта — в экранах и ответах бота (/аниме, «смотрел ли я», счётчики статусов, чтение)", async () => {
    const id = addAnime({ title_ru: "Фрирен", status: "planned", watched: 0, aired_ep: 12, episodes: 12, src_status: "FINISHED" });
    const rid = addReading({ title_ru: "Кауру", read_ch: 10 });
    const t = await enter();
    await api(`/site/api/anime/${id}`, t, T0 + MINUTE, { json: { op: "ep", to: 4 } });
    await api(`/site/api/anime/${id}`, t, T0 + MINUTE, { json: { op: "liked", value: 2 } });
    await api(`/site/api/reading/${rid}`, t, T0 + MINUTE, { json: { op: "read", to: 77 } });
    // экран «Смотрю» у бота
    const list = animeListMessage((await w.repo(1000).all<Anime>("SELECT * FROM anime")), "watching", 0, T0 + MINUTE, "Europe/Kyiv", "neutral");
    expect(list.content).toContain("Фрирен");
    expect(list.content).toContain("серия 4");
    expect(list.content).toContain("🔥");
    const buttons = (list.components ?? []).flatMap((r) => r.components.map((c) => ("label" in c ? c.label : "")));
    expect(buttons).toContain(`${ANIME_LABEL.watching} 1`);
    expect(buttons).toContain(`${ANIME_LABEL.planned} 0`);
    // вопрос «смотрел ли я Фрирен»
    const did = parseAnimeDid("смотрел ли я Фрирен")!;
    expect(did).not.toBeNull();
    const answer = await handleAnimeAsk(botCtx(T0 + MINUTE), did);
    expect(answer?.content).toContain("серия 4");
    expect(answer?.content).toContain("в восторге");
    // чтение: «какая глава Кауру»
    const where = await handleReadAsk({ ...botCtx(T0 + MINUTE) }, { kind: "where", query: "Кауру" });
    expect(where.content).toContain("77");
  });

  it("отметка из Discord (кнопка бота) — на сайте", async () => {
    const id = addAnime({ watched: 2, episodes: 12 });
    await handleAnimeButton(botCtx(T0 + MINUTE), ["an", "ep", String(id), "w", "0"]);
    await handleAnimeButton(botCtx(T0 + MINUTE), ["an", "lk", String(id), "1", "w", "0"]);
    const t = await enter();
    const j = (await (await api("/site/api/list", t, T0 + 2 * MINUTE)).json()) as any;
    expect(j.anime[0]).toMatchObject({ watched: 3, liked: 1 });
  });
});

describe("сайт: страницы и Worker", () => {
  it("скрипты страниц — корректный JavaScript, без ссылок на внешние адреса; метка в заголовке совпадает с меткой в странице", async () => {
    const t = await enter();
    for (const r of [await handleSite(req("/site"), ctx(T0)), await handleSite(req("/site", { cookie: t }), ctx(T0 + MINUTE))]) {
      const html = await r.text();
      const nonce = /'nonce-([^']+)'/.exec(r.headers.get("content-security-policy") ?? "")?.[1];
      expect(nonce).toBeTruthy();
      const scripts = [...html.matchAll(/<script nonce="([^"]+)">([\s\S]*?)<\/script>/g)];
      expect(scripts).toHaveLength(1);
      expect(scripts[0][1]).toBe(nonce);
      expect(() => new Script(scripts[0][2])).not.toThrow();
      expect(html).not.toMatch(/https?:\/\/(?!localhost)/); // ни внешних скриптов, ни шрифтов
      expect(html).not.toContain("innerHTML");
    }
  });

  it("Worker отдаёт /site, а /power и «/» работают как раньше", async () => {
    const worker = (await import("../src/worker.ts")).default;
    const env = { DB: w.d1.asD1, DISCORD_PUBLIC_KEY: "", DISCORD_BOT_TOKEN: "x", SITE_PASSWORD: PW } as any;
    const ectx = { waitUntil: () => {} } as any;
    const page = await worker.fetch(new Request(`${ORIGIN}/site`), env, ectx);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('name="password"');
    expect((await worker.fetch(new Request(`${ORIGIN}/site/api/list`), env, ectx)).status).toBe(401);
    expect((await worker.fetch(new Request(`${ORIGIN}/site`), { ...env, SITE_PASSWORD: undefined }, ectx)).status).toBe(404);
    expect((await worker.fetch(new Request(`${ORIGIN}/`), env, ectx)).status).toBe(200);
    expect((await worker.fetch(new Request(`${ORIGIN}/nothing`), env, ectx)).status).toBe(404);
    expect((await worker.fetch(new Request(`${ORIGIN}/power/неверный/on`), env, ectx)).status).not.toBe(200);
  });
});
