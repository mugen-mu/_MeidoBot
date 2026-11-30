// Дела на сайте (/site, вкладка «Дела»): те же дела, что видит бот, те же действия и те же правила проекта.
// Главное: дело, созданное или изменённое на сайте, в cron ведёт себя так же, как созданное в Discord.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { freezeOps } from "../src/service.ts";
import { SITE_COOKIE } from "../src/web/auth.ts";
import { type SiteCtx, handleSite } from "../src/web/handler.ts";
import { MINUTE } from "../src/time/tz.ts";
import { kyiv } from "./helpers.ts";
import { CH_REMIND, OWNER, World } from "./world.ts";

const PW = String.raw`те/\ст 7`;
const ORIGIN = "https://meido.test";
const T = kyiv(2026, 11, 30, 9, 0); // понедельник, 09:00
const min = (n: number): number => T + n * MINUTE;

let w: World;
let cookie = "";

const ctx = (now: number): SiteCtx => ({ repo: w.repo(1000), now, password: PW });
async function enter(): Promise<string> {
  const r = await handleSite(
    new Request(`${ORIGIN}/site/login`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: ORIGIN }, body: new URLSearchParams({ password: PW }).toString() }),
    ctx(T),
  );
  return /meido_dev=([0-9a-f]{64})/.exec(r.headers.getSetCookie()[0] ?? "")?.[1] ?? "";
}
const call = (method: string, path: string, now: number, json?: unknown, headers: Record<string, string> = {}) =>
  handleSite(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { cookie: `${SITE_COOKIE}=${cookie}`, ...(method === "POST" ? { origin: ORIGIN, "content-type": "application/json" } : {}), ...headers },
      body: json === undefined ? undefined : JSON.stringify(json),
    }),
    ctx(now),
  );
const tasks = async (now: number) => (await (await call("GET", "/site/api/tasks", now)).json()) as { open: any[]; frozen: any[]; quick: any[]; repeat: any[] };
const add = async (body: unknown, now: number) => {
  const r = await call("POST", "/site/api/tasks", now, body);
  return { status: r.status, ...((await r.json()) as any) };
};
const act = async (occId: number, body: unknown, now: number) => {
  const r = await call("POST", `/site/api/task/${occId}`, now, body);
  return { status: r.status, ...((await r.json()) as any) };
};
const occRow = (id: number) => w.occ(id) as any;
const items = () => w.d1.q<any>("SELECT * FROM items ORDER BY id");
const openIds = () => w.d1.q<{ id: number }>("SELECT id FROM occurrences WHERE kind = 'main' AND state IN ('draft','planned','fired','snoozed','overdue') ORDER BY id").map((r) => r.id);

/** Нажатие кнопки в Discord (для сравнения с сайтом). */
async function press(customId: string, now: number): Promise<void> {
  const pending: Promise<unknown>[] = [];
  await handleInteraction(
    { id: "1", token: "t", application_id: "a", guild_id: "g", channel_id: "c", member: { user: { id: OWNER } }, type: 3, message: { id: "m" }, data: { custom_id: customId } } as Interaction,
    { repo: w.repo(), api: w.discord, now, env: {}, defer: (p) => void pending.push(p) },
  );
  await Promise.all(pending);
}

beforeEach(async () => {
  w = new World();
  await w.seed({ intake: true, settings: { summary_morning: "off", summary_evening: "off", weekly: "off" } });
  cookie = await enter();
});
afterEach(() => vi.restoreAllMocks());

describe("дела на сайте: вход обязателен", () => {
  it("без куки список, добавление и действия — 401; чужой Origin и не JSON — 403", async () => {
    const { occId } = await w.create("завтра в 10 купить хлеб", T);
    const noCookie = (m: string, p: string, j?: unknown) =>
      handleSite(new Request(`${ORIGIN}${p}`, { method: m, headers: m === "POST" ? { origin: ORIGIN, "content-type": "application/json" } : {}, body: j === undefined ? undefined : JSON.stringify(j) }), ctx(T));
    expect((await noCookie("GET", "/site/api/tasks")).status).toBe(401);
    expect((await noCookie("POST", "/site/api/tasks", { what: "x" })).status).toBe(401);
    expect((await noCookie("POST", `/site/api/task/${occId}`, { op: "done" })).status).toBe(401);
    expect(occRow(occId).state).toBe("planned");
    expect((await call("POST", `/site/api/task/${occId}`, T, { op: "done" }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await call("POST", `/site/api/task/${occId}`, T, { op: "done" }, { "content-type": "text/plain" })).status).toBe(403);
    expect(occRow(occId).state).toBe("planned");
  });
});

describe("дела на сайте: список — те же дела, что у бота", () => {
  it("висит, сегодня, неделя, без срока, повтор, замороженное — по правилам меню бота", async () => {
    const a = await w.create("сегодня в 9:30 позвонить в банк", T - 60 * MINUTE); // к 09:00 уже «висит» после срабатывания
    await w.run(min(31)); // срок 09:30 прошёл: дело сработало
    const b = await w.create("сегодня в 18:00 забрать посылку", T);
    const c = await w.create("в пятницу в 10:00 встреча", T);
    const d = await w.create("позвонить маме", T); // без срока
    const e = await w.create("каждый день в 23:00 выпить таблетки", T);
    const f = await w.create("через 2 недели записаться к врачу", T);
    const t = await tasks(min(32));
    const byTitle = (title: string) => t.open.find((x) => x.title === title)!;
    expect(t.open.map((x) => x.id).sort()).toEqual(openIds().sort());
    expect(byTitle("Позвонить в банк")).toMatchObject({ id: a.occId, hot: true, state: "fired", today: false, week: false });
    expect(byTitle("Забрать посылку")).toMatchObject({ id: b.occId, hot: false, today: true, week: true, status: "" });
    expect(byTitle("Встреча")).toMatchObject({ id: c.occId, today: false, week: true });
    expect(byTitle("Позвонить маме")).toMatchObject({ id: d.occId, state: "draft", status: "без срока", when: null, today: false, week: false });
    expect(byTitle("Выпить таблетки")).toMatchObject({ id: e.occId, today: true, repeat: expect.stringContaining("каждый день") });
    expect(byTitle("Записаться к врачу")).toMatchObject({ id: f.occId, today: false, week: false });
    expect(t.frozen).toEqual([]);
    expect(t.quick.map((q) => q.key)).toContain("h1");
    expect(t.repeat.map((r) => r.value)).toContain("day");
  });

  it("замороженные — отдельно; откладывание видно по состоянию и времени", async () => {
    const a = await w.create("завтра в 10 старое дело", T);
    const b = await w.create("завтра в 11 другое дело", T);
    await w.repo().exec(freezeOps(await w.repo().getOcc(a.occId) as any, min(5)));
    await act(b.occId, { op: "snooze", quick: "h3" }, min(6));
    const t = await tasks(min(7));
    expect(t.frozen.map((x) => x.id)).toEqual([a.occId]);
    expect(t.frozen[0]).toMatchObject({ frozen: true, state: "frozen" });
    expect(t.open.map((x) => x.id)).toEqual([b.occId]);
    expect(t.open[0]).toMatchObject({ state: "snoozed", status: "отложено до" });
  });
});

describe("дела на сайте: добавление — тот же приём, что в Discord", () => {
  it("«завтра в 10 купить хлеб» даёт те же записи, что /remind: дело, срок, состояние", async () => {
    const viaDiscord = await w.create("завтра в 10 купить хлеб", T);
    const r = await add({ what: "завтра в 10 купить хлеб" }, T);
    expect(r.status).toBe(200);
    expect(r.draft).toBe(false);
    expect(r.task).toMatchObject({ title: "Купить хлеб", state: "planned", hot: false });
    const [x, y] = items();
    expect({ ...x, id: 0, created_at: 0, source: "" }).toEqual({ ...y, id: 0, created_at: 0, source: "" });
    expect(y.source).toBe("menu");
    const o1 = occRow(viaDiscord.occId);
    const o2 = occRow(r.task.id);
    for (const k of ["kind", "due_at", "base_at", "state", "fire_count", "next_fire_at", "snooze_count"]) expect(o2[k]).toBe(o1[k]);
  });

  it("поля как в окне «Добавить дело»: что, когда, повтор; без срока — дело «без срока»", async () => {
    const a = await add({ what: "выпить таблетки", when: "в 23:00", repeat: "day" }, T);
    expect(a.status).toBe(200);
    expect(a.task).toMatchObject({ title: "Выпить таблетки", state: "planned", repeat: expect.stringContaining("каждый день") });
    expect(w.d1.q("SELECT 1 FROM rules")).toHaveLength(1);
    const b = await add({ what: "позвонить маме" }, T);
    expect(b.task).toMatchObject({ state: "draft", status: "без срока", when: null });
    expect(b.draft).toBe(true);
  });

  it("пустое, слишком длинное, «похожее на пароль/карту», повтор без повтора — отказ, ничего не записано", async () => {
    expect((await add({ what: "   " }, T)).status).toBe(400);
    expect((await add({ what: "а".repeat(500) }, T)).status).toBe(400);
    const card = await add({ what: "оплатить картой 4111 1111 1111 1111" }, T);
    expect(card).toMatchObject({ status: 400, error: expect.stringContaining("менеджере паролей") });
    const keyword = await add({ what: "пароль от банка: Qwerty123" }, T);
    expect(keyword.status).toBe(400);
    expect((await add({ what: "купить хлеб", repeat: "day" }, T)).status).toBe(200); // повтор без времени — «каждый день» от сегодняшнего времени
    expect(items().map((i) => i.title)).toEqual(["Купить хлеб"]);
  });

  it("текст дел не попадает в журнал Worker (console) и в events", async () => {
    const spies = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
    const created = await add({ what: "завтра в 10 секретная затея про подарок" }, T);
    const occId = created.task.id as number;
    await act(occId, { op: "edit", title: "Тайный подарок" }, T);
    await act(occId, { op: "snooze", quick: "h1" }, T);
    await act(occId, { op: "done" }, T);
    for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toMatch(/подарок|затея/i);
    expect(JSON.stringify(w.d1.q("SELECT * FROM events"))).not.toMatch(/подарок|затея/i);
  });
});

describe("дела на сайте: «Готово»", () => {
  it("закрывает дело как кнопка Discord: те же поля срабатывания и события; из списка уходит", async () => {
    const a = await w.create("через 5 минут разобрать почту", T);
    const b = await w.create("через 5 минут разобрать письма", T);
    await w.run(min(5));
    const r = await act(a.occId, { op: "done" }, min(6));
    expect(r).toMatchObject({ status: 200, removed: true });
    await press(`done:${b.occId}`, min(6));
    for (const k of ["state", "closed_at", "closed_reason", "next_fire_at", "lock_token"]) expect(occRow(a.occId)[k]).toBe(occRow(b.occId)[k]);
    expect(occRow(a.occId)).toMatchObject({ state: "done", closed_reason: "done", next_fire_at: null });
    expect((await tasks(min(7))).open).toEqual([]);
  });

  it("после «Готово» бот больше не напоминает; повторное «Готово» и несуществующее дело — 404", async () => {
    const a = await w.create("через 5 минут разобрать почту", T);
    await w.run(min(5));
    await act(a.occId, { op: "done" }, min(6));
    const before = w.discord.posted.length;
    await w.run(min(60));
    await w.run(min(200));
    expect(w.discord.posted.length).toBe(before);
    expect((await act(a.occId, { op: "done" }, min(7))).status).toBe(404);
    expect((await act(99999, { op: "done" }, min(7))).status).toBe(404);
  });

  it("повторяющееся: «Готово» закрывает только это повторение, следующее приходит по ряду (каждое — отдельная запись)", async () => {
    const a = await add({ what: "выпить таблетки", when: "в 9:30", repeat: "day" }, T);
    await w.run(min(31)); // сработало: создано следующее повторение
    expect(w.d1.q("SELECT 1 FROM occurrences WHERE kind='main'")).toHaveLength(2);
    await act(a.task.id, { op: "done" }, min(32));
    const rows = w.d1.q<any>("SELECT id, state, due_at FROM occurrences WHERE kind='main' ORDER BY id");
    expect(rows.map((r) => r.state)).toEqual(["done", "planned"]);
    expect(rows[1].due_at).toBe(kyiv(2026, 12, 1, 9, 30));
  });

  it("настроение горничной: при включённом — «Готово» с сайта учитывается (как в Discord), при выключенном — нет", async () => {
    const off = await w.create("через 5 минут дело раз", T);
    await act(off.occId, { op: "done" }, min(6));
    expect(w.d1.q("SELECT 1 FROM mood_state")).toHaveLength(0);
    await w.repo().exec([{ sql: "INSERT INTO settings (key, value) VALUES ('mood_on','1') ON CONFLICT(key) DO UPDATE SET value = excluded.value", params: [] }]);
    const on = await w.create("через 5 минут дело два", T);
    await act(on.occId, { op: "done" }, min(7));
    expect(w.d1.q("SELECT 1 FROM mood_state")).toHaveLength(1);
  });
});

describe("дела на сайте: «Отложить» не закрывает дело", () => {
  it("быстрый вариант: состояние «отложено», срок сдвинут, лестница заново от него; всё как у кнопки Discord", async () => {
    const a = await w.create("через 5 минут разобрать почту", T);
    const b = await w.create("через 5 минут разобрать письма", T);
    await w.run(min(5));
    const r = await act(a.occId, { op: "snooze", quick: "h1" }, min(6));
    expect(r).toMatchObject({ status: 200, task: { state: "snoozed", status: "отложено до", hot: false } });
    await press(`mn:sz:${b.occId}:h1:a:0`, min(6));
    for (const k of ["state", "base_at", "next_fire_at", "fire_count", "snooze_count"]) expect(occRow(a.occId)[k]).toBe(occRow(b.occId)[k]);
    expect(occRow(a.occId)).toMatchObject({ state: "snoozed", next_fire_at: min(66), fire_count: 0, snooze_count: 1 });
    expect((await tasks(min(7))).open.map((x) => x.id)).toEqual([a.occId, b.occId]); // дело на месте
  });

  it("своя фраза («завтра 10:30»); не поняли и прошлое — отказ без изменений; пусто — отказ", async () => {
    const a = await w.create("через 5 минут разобрать почту", T);
    const ok = await act(a.occId, { op: "snooze", when: "завтра 10:30" }, min(1));
    expect(ok.task).toMatchObject({ state: "snoozed" });
    expect(occRow(a.occId).next_fire_at).toBe(kyiv(2026, 12, 1, 10, 30));
    const before = occRow(a.occId);
    for (const body of [{ op: "snooze", when: "когда-нибудь" }, { op: "snooze", when: "вчера в 10" }, { op: "snooze" }, { op: "snooze", quick: "нет" }]) {
      expect((await act(a.occId, body, min(2))).status).toBe(400);
    }
    expect(occRow(a.occId)).toEqual(before);
  });

  it("дело без срока получает срок (как «На…» в Discord); повторяющееся откладывается, не обрывая ряд", async () => {
    const d = await w.create("позвонить маме", T);
    expect((await act(d.occId, { op: "snooze", quick: "tom" }, min(1))).task).toMatchObject({ state: "planned" });
    expect(occRow(d.occId)).toMatchObject({ state: "planned", due_at: kyiv(2026, 12, 1, 9, 0) });
    const r = await w.create("каждый день в 12:00 разминка", T);
    await act(r.occId, { op: "snooze", quick: "h3" }, min(1)); // ещё не сработавшее повторение: следующее создаётся сразу
    const rows = w.d1.q<any>("SELECT state, due_at FROM occurrences WHERE item_id = ? AND kind = 'main' ORDER BY id", r.itemId);
    expect(rows.map((x) => x.state)).toEqual(["snoozed", "planned"]);
    expect(rows[1].due_at).toBe(kyiv(2026, 12, 1, 12, 0));
  });

  it("в cron: отложенное напоминает в новое время, не раньше", async () => {
    const a = await w.create("через 5 минут разобрать почту", T);
    await w.run(min(5));
    await act(a.occId, { op: "snooze", quick: "h1" }, min(6));
    const n = w.discord.posted.length;
    await w.run(min(30));
    expect(w.discord.posted.length).toBe(n);
    await w.run(min(66));
    expect(w.discord.posted.length).toBe(n + 1);
    expect(occRow(a.occId).state).toBe("fired");
  });
});

describe("дела на сайте: «Изменить»", () => {
  it("название: меняется у дела; пусто, длинное и «похожее на пароль» — отказ", async () => {
    const a = await w.create("завтра в 10 купить хлеб", T);
    expect((await act(a.occId, { op: "edit", title: "Купить хлеб и молоко" }, min(1))).task).toMatchObject({ title: "Купить хлеб и молоко" });
    expect(items()[0].title).toBe("Купить хлеб и молоко");
    for (const title of ["", "  ", "а".repeat(201), "пароль от банка: Qwerty123"]) expect((await act(a.occId, { op: "edit", title }, min(2))).status).toBe(400);
    expect(items()[0].title).toBe("Купить хлеб и молоко");
  });

  it("срок обычного дела: как в окне «Изменить» Discord (черновик становится запланированным, лестница с нуля); прошлое и непонятное — отказ", async () => {
    const a = await w.create("позвонить маме", T);
    const r = await act(a.occId, { op: "edit", when: "завтра в 18:30" }, min(1));
    expect(r.task).toMatchObject({ state: "planned" });
    expect(occRow(a.occId)).toMatchObject({ state: "planned", due_at: kyiv(2026, 12, 1, 18, 30), fire_count: 0 });
    expect((await act(a.occId, { op: "edit", when: "вчера в 10" }, min(2))).status).toBe(400);
    expect((await act(a.occId, { op: "edit", when: "как-нибудь потом" }, min(2))).status).toBe(400);
    expect(occRow(a.occId).due_at).toBe(kyiv(2026, 12, 1, 18, 30));
  });

  it("повтор: у обычного дела появляется, у повторяющегося заменяется, «без повтора» снимает; ряд идёт по новому правилу", async () => {
    const a = await w.create("завтра в 10 полить цветы", T);
    expect(w.d1.q("SELECT 1 FROM rules")).toHaveLength(0);
    const set = await act(a.occId, { op: "edit", when: "каждый день в 20:00" }, min(1));
    expect(set.task).toMatchObject({ repeat: expect.stringContaining("каждый день") });
    expect(w.d1.q("SELECT 1 FROM rules")).toHaveLength(1);
    expect(occRow(a.occId).due_at).toBe(kyiv(2026, 11, 30, 20, 0));
    const repl = await act(a.occId, { op: "edit", when: "каждую неделю в понедельник в 8:00" }, min(2));
    expect(repl.status).toBe(200);
    expect(w.d1.q<any>("SELECT recipe FROM rules")).toHaveLength(1);
    expect(JSON.parse(w.d1.q<any>("SELECT recipe FROM rules")[0].recipe)).toMatchObject({ freq: "weeks" });
    // у повторяющегося одно «завтра 10:30» — это перенос одного срабатывания: для него «Отложить»
    expect((await act(a.occId, { op: "edit", when: "завтра в 10:30" }, min(3))).status).toBe(400);
    expect((await act(a.occId, { op: "edit", when: "каждые 20 минут" }, min(3))).status).toBe(400); // таймер так не создаётся
    const off = await act(a.occId, { op: "edit", when: "без повтора" }, min(4));
    expect(off.task).toMatchObject({ repeat: null });
    expect(w.d1.q("SELECT 1 FROM rules")).toHaveLength(0);
    expect((await act(a.occId, { op: "edit", when: "без повтора" }, min(5))).status).toBe(400); // и так нет
    expect(occRow(a.occId).state).toBe("planned"); // дело осталось
  });

  it("в cron: после смены повтора дело срабатывает в новое время, а следующее повторение — по новому правилу", async () => {
    const a = await w.create("завтра в 10 полить цветы", T);
    await act(a.occId, { op: "edit", when: "каждый день в 11:00" }, min(1)); // сегодня в 11:00, дальше каждый день
    const n = w.discord.posted.length;
    await w.run(kyiv(2026, 11, 30, 10, 30)); // по старому сроку/правилу тут ничего быть не должно
    expect(w.discord.posted.length).toBe(n);
    await w.run(kyiv(2026, 11, 30, 11, 0));
    expect(w.discord.posted.length).toBe(n + 1);
    expect(w.discord.live(CH_REMIND)[0].body.content).toContain("Полить цветы");
    const next = w.d1.q<any>("SELECT state, due_at FROM occurrences WHERE item_id = ? AND kind = 'main' ORDER BY id", a.itemId);
    expect(next.map((x) => x.state)).toEqual(["fired", "planned"]);
    expect(next[1].due_at).toBe(kyiv(2026, 12, 1, 11, 0));
  });

  it("«заранее»: при смене повтора старые предупреждения закрываются, новые считаются от нового срока", async () => {
    const a = await w.create("каждый месяц 20-го оплатить ФОП заранее за 3 дня", T);
    const before = w.d1.q<any>("SELECT state, lead_days FROM occurrences WHERE item_id = ? AND kind = 'lead'", a.itemId);
    expect(before).toHaveLength(1);
    const r = await act(a.occId, { op: "edit", when: "каждый месяц 25-го заранее за 2 дня" }, min(1));
    expect(r.status).toBe(200);
    const leads = w.d1.q<any>("SELECT state, lead_days, due_at FROM occurrences WHERE item_id = ? AND kind = 'lead' ORDER BY id", a.itemId);
    expect(leads.map((l) => l.state)).toEqual(["cancelled", "planned"]);
    expect(leads[1].lead_days).toBe(2);
    expect(leads[1].due_at).toBe(occRow(a.occId).due_at);
  });

  it("таймер: меняется только название", async () => {
    const t = await w.create("каждые 30 минут разминка до 12:00", T);
    expect((await act(t.occId, { op: "edit", when: "завтра в 10" }, min(1))).status).toBe(400);
    expect((await act(t.occId, { op: "edit", title: "Растяжка" }, min(1))).task).toMatchObject({ title: "Растяжка", timer: true });
  });

  it("дело, изменённое на сайте, ведёт себя в cron так же, как созданное сразу с этим сроком", async () => {
    const viaWeb = await w.create("через 5 минут разобрать почту", T);
    await act(viaWeb.occId, { op: "edit", when: "через 20 минут" }, T);
    const viaDiscord = await w.create("через 20 минут разобрать письма", T);
    const seen: Record<string, string[]> = { почту: [], письма: [] };
    for (const m of [10, 20, 30, 40, 60, 80, 140]) {
      const before = w.discord.posted.length;
      await w.run(min(m));
      for (const p of w.discord.posted.slice(before)) {
        const norm = String(p.body.content).replace(/почту|письма/, "ДЕЛО").replace(/#\d+/g, "#N");
        const ids = (p.body.components?.[0]?.components ?? []).map((c) => String(c.custom_id).replace(/\d+/, "N"));
        seen[/почту/.test(String(p.body.content)) ? "почту" : "письма"].push(`${m}|${norm}|${ids.join(",")}`);
      }
    }
    expect(seen["почту"].length).toBeGreaterThan(2);
    expect(seen["почту"]).toEqual(seen["письма"]);
    for (const k of ["state", "fire_count", "next_fire_at", "snooze_count"]) expect(occRow(viaWeb.occId)[k]).toBe(occRow(viaDiscord.occId)[k]);
  });

  it("дело, добавленное на сайте, в cron проходит ту же лестницу, что добавленное в Discord (0, +10, +20, +40, «висит»)", async () => {
    await w.create("через 5 минут разобрать почту", T);
    const r = await add({ what: "через 5 минут разобрать письма" }, T);
    expect(r.status).toBe(200);
    const seq: Record<string, string[]> = { почту: [], письма: [] };
    for (const m of [5, 15, 25, 45, 125]) {
      const before = w.discord.posted.length;
      await w.run(min(m));
      for (const p of w.discord.posted.slice(before)) {
        seq[/почту/.test(String(p.body.content)) ? "почту" : "письма"].push(`${m}|${String(p.body.content).replace(/почту|письма/, "ДЕЛО").replace(/#\d+/g, "#N")}|${(p.body.components?.[0]?.components ?? []).map((c) => String(c.custom_id).replace(/\d+/, "N")).join(",")}`);
      }
    }
    expect(seq["почту"]).toHaveLength(5);
    expect(seq["почту"]).toEqual(seq["письма"]);
    expect(w.d1.q<any>("SELECT state FROM occurrences ORDER BY id").map((o) => o.state)).toEqual(["overdue", "overdue"]);
  });
});

describe("дела на сайте: удалить, остановить повтор, вернуть замороженное", () => {
  it("«Удалить» убирает дело целиком (как Discord): срабатывания закрыты, дело в архиве, из списка ушло, cron молчит", async () => {
    const a = await w.create("через 5 минут разобрать почту", T);
    const b = await w.create("через 5 минут разобрать письма", T);
    expect(await act(a.occId, { op: "delete" }, min(1))).toMatchObject({ status: 200, removed: true });
    await press(`mn:dy:${b.itemId}:a:0`, min(1));
    for (const k of ["state", "closed_reason", "next_fire_at"]) expect(occRow(a.occId)[k]).toBe(occRow(b.occId)[k]);
    expect(occRow(a.occId)).toMatchObject({ state: "cancelled", closed_reason: "delete" });
    expect(items().every((i) => i.archived_at !== null)).toBe(true);
    expect((await tasks(min(2))).open).toEqual([]);
    await w.run(min(10));
    expect(w.discord.posted).toHaveLength(0);
    expect((await act(a.occId, { op: "delete" }, min(3))).status).toBe(404);
  });

  it("повторяющееся: «Удалить» — вся серия; «Остановить повтор» — тоже, но только у повторяющегося", async () => {
    const r = await w.create("каждый день в 12:00 разминка", T);
    const once = await w.create("завтра в 10 купить хлеб", T);
    expect((await act(once.occId, { op: "stop" }, min(1))).status).toBe(400);
    expect(occRow(once.occId).state).toBe("planned");
    expect(await act(r.occId, { op: "stop" }, min(1))).toMatchObject({ status: 200, removed: true });
    expect(w.d1.q<any>("SELECT state, closed_reason FROM occurrences WHERE item_id = ?", r.itemId).every((o) => o.state === "cancelled" && o.closed_reason === "stop")).toBe(true);
    await w.run(kyiv(2026, 11, 30, 12, 30));
    expect(w.discord.posted).toHaveLength(0);
  });

  it("замороженное возвращается («Вернуть», как в Discord): снова «висит» как было; удалить замороженное тоже можно", async () => {
    const a = await w.create("завтра в 10 старое дело", T);
    const b = await w.create("завтра в 11 другое дело", T);
    for (const x of [a, b]) await w.repo().exec(freezeOps((await w.repo().getOcc(x.occId)) as any, min(5)));
    const r = await act(a.occId, { op: "unfreeze" }, min(6));
    expect(r).toMatchObject({ status: 200, task: { state: "overdue", hot: true, frozen: false } });
    await press(`mn:fv:${b.occId}:z:0`, min(6));
    for (const k of ["state", "closed_at", "closed_reason", "next_fire_at"]) expect(occRow(a.occId)[k]).toBe(occRow(b.occId)[k]);
    expect(occRow(a.occId)).toMatchObject({ state: "overdue", closed_reason: null });
    expect((await act(a.occId, { op: "unfreeze" }, min(7))).status).toBe(404); // уже не заморожено
    const c = await w.create("завтра в 12 третье дело", T);
    await w.repo().exec(freezeOps((await w.repo().getOcc(c.occId)) as any, min(8)));
    expect(await act(c.occId, { op: "delete" }, min(9))).toMatchObject({ removed: true });
    expect((await tasks(min(10))).frozen).toEqual([]);
  });

  it("лишнее: неизвестное действие — 400; срабатывание «заранее» как дело не показывается и не меняется", async () => {
    const a = await w.create("каждый месяц 20-го оплатить ФОП заранее за 3 дня", T);
    expect((await act(a.occId, { op: "fly" }, min(1))).status).toBe(400);
    const lead = w.d1.q<{ id: number }>("SELECT id FROM occurrences WHERE kind = 'lead'")[0].id;
    expect((await act(lead, { op: "done" }, min(1))).status).toBe(404);
    expect((await tasks(min(2))).open.map((x) => x.id)).toEqual([a.occId]);
  });
});
