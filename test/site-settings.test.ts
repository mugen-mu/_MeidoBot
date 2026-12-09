// Настройки на сайте (/site, вкладка «⚙»): те же настройки, что окна `/settings` в Discord, те же проверки значений.
// Главное: ошибка ввода ничего не записывает; записанное на сайте бот читает так же, как записанное в Discord; без входа — ничего.
import { beforeEach, describe, expect, it } from "vitest";
import { setMeta, setSetting } from "../src/db/repo.ts";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { readSettings } from "../src/settings.ts";
import { SITE_COOKIE } from "../src/web/auth.ts";
import { type SiteCtx, handleSite } from "../src/web/handler.ts";
import { settingsView } from "../src/web/settings.ts";
import { DAY } from "../src/time/tz.ts";
import { kyiv } from "./helpers.ts";
import { OWNER, World } from "./world.ts";

const PW = "парол 1";
const ORIGIN = "https://meido.test";
const T = kyiv(2026, 12, 7, 12, 0);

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
const call = (method: string, json?: unknown, headers: Record<string, string> = {}, now = T) =>
  handleSite(
    new Request(`${ORIGIN}/site/api/settings`, {
      method,
      headers: { cookie: `${SITE_COOKIE}=${cookie}`, ...(method === "POST" ? { origin: ORIGIN, "content-type": "application/json" } : {}), ...headers },
      body: json === undefined ? undefined : JSON.stringify(json),
    }),
    ctx(now),
  );
const view = async (now = T) => ((await (await call("GET", undefined, {}, now)).json()) as any).settings;
const save = async (body: unknown, now = T) => {
  const r = await call("POST", body, {}, now);
  return { status: r.status, ...((await r.json()) as any) };
};
const raw = (key: string): string | undefined => w.d1.q<{ value: string }>("SELECT value FROM settings WHERE key = ?", key)[0]?.value;
const metaRaw = (key: string): string | undefined => w.d1.q<{ value: string }>("SELECT value FROM meta WHERE key = ?", key)[0]?.value;
const allSettings = () => JSON.stringify(w.d1.q<any>("SELECT key, value FROM settings ORDER BY key"));

beforeEach(async () => {
  w = new World();
  await w.seed({ intake: true, settings: { summary_morning: "08:00", summary_evening: "20:00", weekly: "off" } });
  cookie = await enter();
});

describe("настройки на сайте: вход обязателен", () => {
  it("без куки чтение и запись — 401, ничего не меняется; чужой Origin и не JSON — 403", async () => {
    const before = allSettings();
    const noCookie = (m: string, j?: unknown) =>
      handleSite(new Request(`${ORIGIN}/site/api/settings`, { method: m, headers: m === "POST" ? { origin: ORIGIN, "content-type": "application/json" } : {}, body: j === undefined ? undefined : JSON.stringify(j) }), ctx(T));
    expect((await noCookie("GET")).status).toBe(401);
    expect((await noCookie("POST", { section: "light", ids: [16] })).status).toBe(401);
    expect((await call("POST", { section: "light", ids: [16] }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await call("POST", { section: "light", ids: [16] }, { "content-type": "text/plain" })).status).toBe(403);
    expect(allSettings()).toBe(before);
  });

  it("другие методы — 404; страница знает вкладку «⚙», вход возвращает на /site#settings", async () => {
    expect((await call("DELETE")).status).toBe(404);
    const login = await handleSite(
      new Request(`${ORIGIN}/site/login`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: ORIGIN }, body: new URLSearchParams({ password: PW, tab: "settings" }).toString() }),
      ctx(T),
    );
    expect(login.headers.get("location")).toBe("/site#settings");
    const html = await (await handleSite(new Request(`${ORIGIN}/site`, { headers: { cookie: `${SITE_COOKIE}=${cookie}` } }), ctx(T))).text();
    expect(html).toContain("/site/api/settings");
    expect(html).toContain('["settings", "⚙"]');
  });
});

describe("настройки на сайте: чтение", () => {
  it("значения как у бота; прежняя запись света «3» — группы 15 и 18, помечена как прежняя", async () => {
    await w.repo().exec([setSetting("light", "3"), setSetting("water", "Чечелівськ"), setSetting("quiet_enabled", "1")]);
    const s = await view();
    expect(s.summ).toEqual({ morning: "08:00", evening: "20:00", weekly: null, tz: "Europe/Kyiv" });
    expect(s.quiet).toEqual({ on: true, from: "23:00", to: "07:00" });
    expect(s.away).toMatchObject({ until: 0, text: null, maxDays: 90 });
    expect(s.light).toMatchObject({ ids: [15, 18], legacy: true, count: 18 });
    expect(s.light.names).toMatchObject({ "15": "3.1", "18": "3.2" });
    expect(s.water).toBe("чечелівськ");
    const p = (await (await call("GET")).json()) as any;
    expect(p.weekdays).toHaveLength(7);
    expect(p.rainModes.map((m: any) => m.value)).toEqual(["off", "on", "early"]);
  });
});

describe("настройки на сайте: запись по разделам", () => {
  it("сводки: время, итоги недели, часовой пояс — бот читает то же, что записали окна Discord", async () => {
    const r = await save({ section: "summ", morning: "07:30", evening: "", weekly: { dow: 6, at: "10:00" }, tz: "Europe/Kyiv" });
    expect(r.status).toBe(200);
    expect(r.settings.summ).toEqual({ morning: "07:30", evening: null, weekly: { dow: 6, at: "10:00" }, tz: "Europe/Kyiv" });
    expect([raw("summary_morning"), raw("summary_evening"), raw("weekly")]).toEqual(["07:30", "off", "6@10:00"]);
    // то же окно в Discord даёт те же записи
    const site = allSettings();
    await w.repo().exec([setSetting("summary_morning", "08:00"), setSetting("summary_evening", "20:00"), setSetting("weekly", "off")]);
    const pending: Promise<unknown>[] = [];
    const fields = { morning: "07:30", evening: "выкл", weekly: "суббота 10:00", tz: "Europe/Kyiv" };
    await handleInteraction(
      { id: "1", token: "t", application_id: "a", guild_id: "g", channel_id: "c", member: { user: { id: OWNER } }, type: 5, data: { custom_id: "m_summ:mn:m", components: Object.entries(fields).map(([id, value]) => ({ type: 18, component: { type: 4, custom_id: id, value } })) } } as Interaction,
      { repo: w.repo(), api: w.discord, now: T, env: {}, defer: (p) => void pending.push(p) },
    );
    await Promise.all(pending);
    expect(allSettings()).toBe(site);
  });

  it("сводки: неверное время, день недели или пояс — ошибка, ничего не записано", async () => {
    const before = allSettings();
    for (const bad of [
      { morning: "25:99", evening: "", weekly: null },
      { morning: "08:00", evening: "вечер", weekly: null },
      { morning: "08:00", evening: "", weekly: { dow: 9, at: "10:00" } },
      { morning: "08:00", evening: "", weekly: { dow: 6, at: "" } },
      { morning: "08:00", evening: "", weekly: null, tz: "Mars/Base" },
      { morning: 8, evening: "", weekly: null },
      { evening: "", weekly: null },
    ]) {
      const r = await save({ section: "summ", ...bad });
      expect(r.status).toBe(400);
      expect(typeof r.error).toBe("string");
    }
    expect(allSettings()).toBe(before);
  });

  it("тихие часы: включить, время; кривое время — ничего не меняется", async () => {
    const r = await save({ section: "quiet", on: true, from: "22:30", to: "06:45" });
    expect(r.settings.quiet).toEqual({ on: true, from: "22:30", to: "06:45" });
    expect(await w.settings()).toMatchObject({ quietEnabled: true, quietFrom: 22 * 60 + 30, quietTo: 6 * 60 + 45 });
    const before = allSettings();
    expect((await save({ section: "quiet", on: false, from: "ночью", to: "07:00" })).status).toBe(400);
    expect(allSettings()).toBe(before);
    expect((await save({ section: "quiet", on: false, from: "22:30", to: "06:45" })).settings.quiet.on).toBe(false);
  });

  it("отъезд: на N дней, «я вернулся» (0), не больше 90, только число", async () => {
    const r = await save({ section: "away", days: 3 });
    expect(r.settings.away.until).toBe(T + 3 * DAY);
    expect(r.settings.away.text).toEqual(expect.any(String));
    expect((await w.settings()).awayUntil).toBe(T + 3 * DAY);
    expect((await save({ section: "away", days: 0 })).settings.away).toMatchObject({ until: 0, text: null });
    expect((await w.settings()).awayUntil).toBe(0);
    for (const days of [91, -1, 1.5, "3", null]) expect((await save({ section: "away", days })).status).toBe(400);
    expect((await w.settings()).awayUntil).toBe(0);
  });

  it("свет: отмеченные номера пишутся списком; пусто — выкл; чужое число или не число — ошибка", async () => {
    expect((await save({ section: "light", ids: [18, 16, 15, 16] })).settings.light).toMatchObject({ ids: [15, 16, 18], legacy: false });
    expect(raw("light")).toBe("g15,16,18");
    expect((await w.settings()).lightGroup).toBe("g15,16,18");
    expect((await save({ section: "light", ids: [16] })).settings.light.ids).toEqual([16]);
    const before = allSettings();
    for (const ids of [[19], [0], [1.5], ["16"], "16", null, Array.from({ length: 19 }, (_, i) => i + 1)]) expect((await save({ section: "light", ids })).status).toBe(400);
    expect(allSettings()).toBe(before);
    expect((await save({ section: "light", ids: [] })).settings.light.ids).toEqual([]);
    expect((await w.settings()).lightGroup).toBeNull();
  });

  it("вода и газ: слова записываются, прежние объявления забываются и чтение идёт заново; пусто — выкл; короткие слова — ошибка", async () => {
    await w.repo().exec([setMeta("water_state", "{}"), setMeta("water_outbox", "[]")]);
    const r = await save({ section: "water", words: "Чечелівськ, Могилевськ" });
    expect(r.settings.water).toBe("чечелівськ, могилевськ");
    expect((await w.settings()).waterWords).toEqual(["чечелівськ", "могилевськ"]);
    expect([metaRaw("water_state"), metaRaw("water_outbox"), metaRaw("water_next")]).toEqual([undefined, undefined, "0"]);
    const g = await save({ section: "gas", words: "Героїв 35" });
    expect(g.settings.gas).toBe("героїв 35");
    expect(metaRaw("gas_next")).toBe("0");
    const before = allSettings();
    expect((await save({ section: "water", words: "аб, в" })).status).toBe(400);
    expect((await save({ section: "gas", words: 5 })).status).toBe(400);
    expect(allSettings()).toBe(before);
    expect((await save({ section: "water", words: "" })).settings.water).toBe("");
    expect((await w.settings()).waterWords).toEqual([]);
  });

  it("дождь и погода: режим, прогноз, предупреждения; неизвестный режим — ошибка", async () => {
    const r = await save({ section: "weather", rain: "early", forecast: false, warn: true });
    expect(r.settings.weather).toEqual({ rain: "early", forecast: false, warn: true });
    expect(await w.settings()).toMatchObject({ rainOn: true, rainEarly: true, weatherOn: false, weatherWarn: true });
    expect((await save({ section: "weather", rain: "off", forecast: true, warn: false })).settings.weather).toEqual({ rain: "off", forecast: true, warn: false });
    const before = allSettings();
    expect((await save({ section: "weather", rain: "ливень", forecast: true, warn: true })).status).toBe(400);
    expect((await save({ section: "weather", rain: "on", forecast: "да", warn: true })).status).toBe(400);
    expect(allSettings()).toBe(before);
  });

  it("неизвестный раздел и то, что остаётся в Discord (каналы, личка, приём): ошибка, ничего не меняется", async () => {
    const before = allSettings();
    for (const section of ["channels", "ch_remind", "ch_bot", "dm", "intake", "default_time", "", undefined]) expect((await save({ section, value: "x" })).status).toBe(400);
    expect(allSettings()).toBe(before);
  });
});

/** Окно Discord (`m_xxx`) с теми же полями, что у страницы, — чтобы сравнить записанное с обеих сторон. */
async function discordModal(tag: string, fields: Record<string, string>): Promise<void> {
  const pending: Promise<unknown>[] = [];
  await handleInteraction(
    { id: "1", token: "t", application_id: "a", guild_id: "g", channel_id: "c", member: { user: { id: OWNER } }, type: 5, data: { custom_id: `${tag}:mn:a`, components: Object.entries(fields).map(([id, value]) => ({ type: 18, component: { type: 4, custom_id: id, value } })) } } as Interaction,
    { repo: w.repo(), api: w.discord, now: T, env: {}, defer: (p) => void pending.push(p) },
  );
  await Promise.all(pending);
}

describe("настройки на сайте: остальные настройки — чтение по умолчанию", () => {
  it("у нового владельца все новые поля — стартовые значения бота", async () => {
    // стартовые значения бота — по пустой базе (проверочный мир выключает часть из них: test/world.ts)
    const s = settingsView(readSettings([]), T) as any;
    const p = (await (await call("GET")).json()) as any;
    expect(s.away.dayOffHours).toBe(4);
    expect(s.words).toEqual({ morning: "09:00", evening: "19:00" });
    expect(s.ladder).toMatchObject({ preset: "standard", custom: "" });
    expect(s.thresholds).toMatchObject({ heat: 35, frost: -15, wind: 60, rain: 15 });
    expect(s.thresholds.ranges.heat).toEqual([20, 55]);
    expect(s.character).toEqual({ character: "maid", mood: true, live: true, dayVoice: true });
    expect(s.style).toEqual({ level: 2, script: "cyrillic", sfx: "kana", honorifics: true, kaomoji: "auto", hints: false });
    expect(s.digests).toEqual({ animePick: "12:00", reading: { dow: 6, at: "11:00" }, weeklyCopy: true });
    expect(s.misc).toEqual({ llm: false, recent: false, sound: false });
    expect(p.ladderPresets.map((x: any) => x.value)).toEqual(["soft", "standard", "strong"]);
    expect(p.ladderPresets[1]).toMatchObject({ label: "Стандартно", steps: "0 10 20 40" });
  });
});

describe("настройки на сайте: остальные настройки — запись", () => {
  it("выходной на N часов: как /quiet; от 1 до 24, только число", async () => {
    const r = await save({ section: "away", hours: 4 });
    expect(r.settings.away.until).toBe(T + 4 * 60 * 60 * 1000);
    expect((await w.settings()).awayUntil).toBe(T + 4 * 60 * 60 * 1000);
    expect((await save({ section: "away", days: 0 })).settings.away.until).toBe(0);
    const before = allSettings();
    for (const hours of [0, 25, -1, 1.5, "4", null]) expect((await save({ section: "away", hours })).status).toBe(400);
    expect(allSettings()).toBe(before);
  });

  it("«утром» и «вечером»: то же, что окно Discord; пусто — по умолчанию; кривое время ничего не пишет", async () => {
    const r = await save({ section: "words", morning: "7:30", evening: "" });
    expect(r.settings.words).toEqual({ morning: "07:30", evening: "19:00" });
    expect([raw("time_morning"), raw("time_evening")]).toEqual(["07:30", ""]);
    const site = allSettings();
    await w.repo().exec([setSetting("time_morning", ""), setSetting("time_evening", "20:00")]);
    await discordModal("m_dw", { morning: "7:30", evening: "" });
    expect(allSettings()).toBe(site);
    const before = allSettings();
    for (const bad of [{ morning: "утро", evening: "" }, { morning: "", evening: "25:00" }, { morning: 7, evening: "" }, { evening: "" }]) expect((await save({ section: "words", ...bad })).status).toBe(400);
    expect(allSettings()).toBe(before);
  });

  it("как часто напоминать: вариант или свои числа (как окно Discord), лишнее — ошибка", async () => {
    expect((await save({ section: "ladder", preset: "strong" })).settings.ladder).toMatchObject({ preset: "strong", custom: "" });
    expect(raw("default_ladder")).toBe('{"preset":"strong"}');
    expect((await w.settings()).defaultLadder).toEqual({ preset: "strong" });
    const r = await save({ section: "ladder", custom: "20, 10 5" });
    expect(r.settings.ladder).toMatchObject({ preset: null, custom: "0 5 10 20" });
    expect(r.settings.ladder.label).toContain("0, 5, 10, 20");
    const site = allSettings();
    await w.repo().exec([setSetting("default_ladder", '{"preset":"soft"}')]);
    await discordModal("m_ladn", { nums: "20, 10 5" });
    expect(allSettings()).toBe(site);
    const before = allSettings();
    for (const bad of [{ preset: "extreme" }, { custom: "abc" }, { custom: "" }, { custom: "0 2000" }, { custom: 5 }, {}]) expect((await save({ section: "ladder", ...bad })).status).toBe(400);
    expect(allSettings()).toBe(before);
  });

  it("пороги погоды: четыре числа как в окне Discord; пустое — стартовое; вне предела или не число — ошибка", async () => {
    const r = await save({ section: "thresholds", heat: "38", frost: "-20", wind: 70, rain: "20" });
    expect(r.settings.thresholds).toMatchObject({ heat: 38, frost: -20, wind: 70, rain: 20 });
    expect(raw("weather_th")).toBe("38 -20 70 20");
    const site = allSettings();
    await w.repo().exec([setSetting("weather_th", "30 -10 50 10")]);
    await discordModal("m_wth", { heat: "38", frost: "-20", wind: "70", rain: "20" });
    expect(allSettings()).toBe(site);
    expect((await save({ section: "thresholds", heat: "", frost: "", wind: "", rain: "" })).settings.thresholds).toMatchObject({ heat: 35, frost: -15, wind: 60, rain: 15 });
    const before = allSettings();
    for (const bad of [{ heat: "100" }, { frost: "5" }, { wind: "abc" }, { rain: "1" }, { heat: null }, { heat: undefined }]) {
      expect((await save({ section: "thresholds", heat: "35", frost: "-15", wind: "60", rain: "15", ...bad })).status).toBe(400);
    }
    expect(allSettings()).toBe(before);
  });

  it("характер: вид, настроение, живые реплики, образы дня; бот читает записанное; непонятное — ошибка", async () => {
    const r = await save({ section: "character", character: "neutral", mood: false, live: false, dayVoice: false });
    expect(r.settings.character).toEqual({ character: "neutral", mood: false, live: false, dayVoice: false });
    expect(await w.settings()).toMatchObject({ character: "neutral", moodOn: false, liveOn: false, dayVoiceOn: false });
    expect((await save({ section: "character", character: "maid", mood: true, live: true, dayVoice: true })).settings.character.character).toBe("maid");
    const before = allSettings();
    for (const bad of [{ character: "robot" }, { mood: "yes" }, { live: 1 }, { dayVoice: null }, { character: undefined }]) {
      expect((await save({ section: "character", character: "maid", mood: true, live: true, dayVoice: true, ...bad })).status).toBe(400);
    }
    expect(allSettings()).toBe(before);
  });

  it("стиль речи: уровень, письмо, манга-звуки, каомодзи, обращения, подсказки; непонятное — ошибка", async () => {
    const style = { level: 3, script: "mixed", sfx: "cyrillic", honorifics: false, kaomoji: "on", hints: true };
    expect((await save({ section: "style", ...style })).settings.style).toEqual(style);
    expect((await w.settings()).style).toEqual(style);
    const before = allSettings();
    for (const bad of [{ level: 4 }, { level: "2" }, { script: "klingon" }, { sfx: "loud" }, { kaomoji: "always" }, { honorifics: "yes" }, { hints: null }, { level: undefined }]) {
      expect((await save({ section: "style", ...style, ...bad })).status).toBe(400);
    }
    expect(allSettings()).toBe(before);
  });

  it("раз в неделю: подборка аниме, чтение (как окно Discord), копия дел; выкл; кривое — ошибка", async () => {
    const r = await save({ section: "digests", animePick: "18:00", reading: { dow: 7, at: "10:30" }, weeklyCopy: false });
    expect(r.settings.digests).toEqual({ animePick: "18:00", reading: { dow: 7, at: "10:30" }, weeklyCopy: false });
    expect([raw("anime_pick"), raw("reading"), raw("weekly_copy")]).toEqual(["18:00", "7@10:30", "off"]);
    expect(await w.settings()).toMatchObject({ animePick: 18 * 60, reading: { dow: 7, at: 10 * 60 + 30 }, weeklyCopy: false });
    const site = allSettings();
    await w.repo().exec([setSetting("reading", "6@11:00")]);
    await discordModal("m_read", { when: "воскресенье 10:30" });
    expect(raw("reading")).toBe("7@10:30");
    expect(allSettings()).toBe(site);
    const off = await save({ section: "digests", animePick: "", reading: null, weeklyCopy: true });
    expect(off.settings.digests).toEqual({ animePick: null, reading: null, weeklyCopy: true });
    expect([raw("anime_pick"), raw("reading"), raw("weekly_copy")]).toEqual(["off", "off", "on"]);
    const before = allSettings();
    const ok = { animePick: "12:00", reading: { dow: 6, at: "11:00" }, weeklyCopy: true };
    for (const bad of [{ animePick: "25:00" }, { animePick: 12 }, { animePick: undefined }, { reading: { dow: 8, at: "11:00" } }, { reading: { dow: 6, at: "" } }, { reading: "суббота" }, { weeklyCopy: "да" }]) {
      expect((await save({ section: "digests", ...ok, ...bad })).status).toBe(400);
    }
    expect(allSettings()).toBe(before);
  });

  it("прочее: понимание моделью, недавние дела, звук для всего; не логические значения — ошибка", async () => {
    expect((await save({ section: "misc", llm: true, recent: true, sound: true })).settings.misc).toEqual({ llm: true, recent: true, sound: true });
    expect(await w.settings()).toMatchObject({ llmOn: true, recentOn: true, soundAll: true });
    const before = allSettings();
    for (const bad of [{ llm: "1" }, { recent: 1 }, { sound: null }, { llm: undefined }]) expect((await save({ section: "misc", llm: true, recent: true, sound: true, ...bad })).status).toBe(400);
    expect(allSettings()).toBe(before);
  });
});

describe("настройки на сайте: страница", () => {
  it("в странице есть карточки новых разделов и пометка о том, что осталось в Discord", async () => {
    const html = await (await handleSite(new Request(`${ORIGIN}/site`, { headers: { cookie: `${SITE_COOKIE}=${cookie}` } }), ctx(T))).text();
    for (const mark of ["dayWordsCard", "ladderCard", "thresholdsCard", "characterCard", "styleCard", "digestsCard", "miscCard", "Выходной на ", "Ещё настройки", "Основное"]) expect(html).toContain(mark);
  });
});
