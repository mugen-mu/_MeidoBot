import { beforeEach, describe, expect, it } from "vitest";
import { checkSchedule, fetchYasno, groupInputValue, groupsFor, isNewScheme, lightGroupLabel, lightLines, lightSpec, nowLine, parseGroupInput, parseYasno, publishedFor, tomorrowDigest } from "../src/light.ts";
import { lastKnownLightLines, lightLastOf } from "../src/sources.ts";
import { setSetting } from "../src/db/repo.ts";
import { kyiv } from "./helpers.ts";
import { World } from "./world.ts";

type Slot = [number, number, "Definite" | "NotPlanned"];
const day = (date: string, status: string, slots: Slot[]) => ({
  date: `${date}T00:00:00+02:00`,
  status,
  slots: slots.map(([start, end, type]) => ({ start, end, type })),
});
// График группы 3 на 07.11.2026 с сайта: 06:30–14:00 и 17:00–21:00 (форма данных Yasno).
const G3: Slot[] = [[0, 390, "NotPlanned"], [390, 840, "Definite"], [840, 1020, "NotPlanned"], [1020, 1260, "Definite"], [1260, 1440, "NotPlanned"]];
const WAIT: Slot[] = [[0, 1440, "NotPlanned"]];
const yasno = (tomorrow: { status: string; slots: Slot[] } = { status: "WaitingForSchedule", slots: WAIT }) => ({
  "3.1": { today: day("2026-11-07", "ScheduleApplies", G3), tomorrow: day("2026-11-08", tomorrow.status, tomorrow.slots) },
  "3.2": { today: day("2026-11-07", "ScheduleApplies", G3), tomorrow: day("2026-11-08", tomorrow.status, tomorrow.slots) },
  "4.1": { today: day("2026-11-07", "ScheduleApplies", [[390, 630, "Definite"]]), tomorrow: day("2026-11-08", "WaitingForSchedule", WAIT) },
});

describe("график света: разбор и подписи", () => {
  it("слоты склеиваются, мусор пропускается, «Definite» = света не будет", () => {
    const data = parseYasno({
      ...yasno(),
      "5.1": { today: day("2026-11-07", "ScheduleApplies", [[600, 900, "Definite"], [900, 1050, "Definite"]]), tomorrow: day("2026-11-08", "WaitingForSchedule", WAIT) },
      bad: { today: 1 },
    });
    expect(data["3.1"].today.off).toEqual([{ start: 390, end: 840 }, { start: 1020, end: 1260 }]);
    expect(data["5.1"].today.off).toEqual([{ start: 600, end: 1050 }]);
    expect("bad" in data).toBe(false);
    expect(parseYasno(null)).toEqual({});
  });

  it("группа «3» (как и «3.1», «3.2») -> обе подгруппы 3.1 и 3.2 разом; одинаковые графики — одна строка с обоими именами", () => {
    const data = parseYasno(yasno());
    expect(groupsFor("3", data)).toEqual(["3.1", "3.2"]);
    expect(groupsFor("3.2", data)).toEqual(["3.1", "3.2"]);
    expect(groupsFor("3.1", data)).toEqual(["3.1", "3.2"]);
    expect(lightLines("today", "3", data, "2026-11-07")).toEqual(["Свет сегодня (группы 3.1 и 3.2): света не будет 06:30–14:00, 17:00–21:00."]);
  });

  it("завтра ещё не опубликовано; опубликовано — показываем; нет отключений", () => {
    expect(lightLines("tomorrow", "3", parseYasno(yasno()), "2026-11-08")).toEqual(["Свет завтра (группы 3.1 и 3.2): график ещё не опубликован."]);
    const pub = parseYasno(yasno({ status: "ScheduleApplies", slots: [[0, 180, "Definite"], [180, 1440, "NotPlanned"]] }));
    expect(lightLines("tomorrow", "3", pub, "2026-11-08")[0]).toBe("Свет завтра (группы 3.1 и 3.2): света не будет 00:00–03:00.");
    const none = parseYasno(yasno({ status: "ScheduleApplies", slots: WAIT }));
    expect(lightLines("tomorrow", "3", none, "2026-11-08")[0]).toContain("отключений нет");
  });

  it("статус Yasno NoOutages (15.11.2026: у всех групп «отключений нет»): это известный график, а не «не опубликован»", () => {
    const raw = { "3.1": { today: day("2026-11-07", "NoOutages", WAIT), tomorrow: day("2026-11-08", "WaitingForSchedule", WAIT) } };
    const data = parseYasno(raw);
    expect(lightLines("today", "3.1", data, "2026-11-07")).toEqual(["Свет сегодня (группа 3.1): отключений нет."]);
    expect(lightLines("tomorrow", "3.1", data, "2026-11-08")).toEqual(["Свет завтра (группа 3.1): график ещё не опубликован."]);
    expect(publishedFor("today", "3.1", data, "2026-11-07")).toBe(true); // иначе бот весь день ждал бы «публикации» графика
    expect(publishedFor("tomorrow", "3.1", data, "2026-11-08")).toBe(false);
    expect(nowLine(kyiv(2026, 11, 7, 12, 0), "3.1", data, "Europe/Kyiv")).toBe("Сейчас по графику свет есть, сегодня отключений нет.");
    expect(checkSchedule(kyiv(2026, 11, 7, 12, 0), "3.1", data, "Europe/Kyiv").verdict).toBe("no");
  });

  it("статус EmergencyShutdowns: графики не действуют — вердикт «emergency», строка света это объясняет", () => {
    const raw = { "3.1": { today: day("2026-11-07", "EmergencyShutdowns", WAIT), tomorrow: day("2026-11-08", "WaitingForSchedule", WAIT) } };
    const data = parseYasno(raw);
    expect(checkSchedule(kyiv(2026, 11, 7, 12, 0), "3.1", data, "Europe/Kyiv").verdict).toBe("emergency");
    expect(lightLines("today", "3.1", data, "2026-11-07")[0]).toContain("аварийные отключения");
    expect(publishedFor("today", "3.1", data, "2026-11-07")).toBe(false);
  });

  it("подгруппы с разными графиками: по строке на каждую, ни одна не выпадает (подсказка «выберите свою» убрана: проверяются обе)", () => {
    const raw = yasno();
    raw["3.2"] = { today: day("2026-11-07", "ScheduleApplies", [[600, 660, "Definite"]]), tomorrow: raw["3.2"].tomorrow };
    const expected = ["Свет сегодня (группа 3.1): света не будет 06:30–14:00, 17:00–21:00.", "Свет сегодня (группа 3.2): света не будет 10:00–11:00."];
    expect(lightLines("today", "3", parseYasno(raw), "2026-11-07")).toEqual(expected);
    expect(lightLines("today", "3.2", parseYasno(raw), "2026-11-07")).toEqual(expected); // подгруппа в настройке не сужает
    expect(lightLines("today", "3.1", parseYasno(raw), "2026-11-07")).toEqual(expected);
  });

  it("нет такой группы и устаревшая дата", () => {
    const data = parseYasno(yasno());
    expect(lightLines("today", "6", data, "2026-11-07")[0]).toContain("не найдена");
    expect(lightLines("today", "3", data, "2026-11-09")[0]).toContain("ещё не опубликован");
  });

  it("parseGroupInput: новые номера 1–18, прежние имена с известным соответствием, остальное — ошибка", () => {
    const ok = (t: string) => (parseGroupInput(t) as { value: string }).value;
    expect([ok("16"), ok(" 15, 16, 18 "), ok("18 16 15"), ok("группы 15 и 18"), ok("3.1, 3.2, 16"), ok("16,16")]).toEqual(["g16", "g15,16,18", "g15,16,18", "g15,18", "g15,16,18", "g16"]);
    for (const bad of ["", "0", "19", "abc", "4.2", "3.3", "15, x"]) expect(parseGroupInput(bad)).toHaveProperty("error");
    expect((parseGroupInput("4.2") as { error: string }).error).toContain("не знаю");
  });

  it("lightSpec и поле ввода: список номеров и прежняя запись «3» (= 15 и 18)", () => {
    expect(lightSpec("g16")).toEqual({ ids: ["16"], legacy: [], explicit: true });
    expect(lightSpec("g18,15,16")).toEqual({ ids: ["15", "16", "18"], legacy: ["3.1", "3.2"], explicit: true });
    expect(lightSpec("3")).toEqual({ ids: ["15", "18"], legacy: ["3.1", "3.2"], explicit: false });
    expect(lightSpec("g99").ids).toEqual([]); // мусор в записи — пусто, а не чужой график
    expect([groupInputValue("3"), groupInputValue("g15,16,18"), groupInputValue(null)]).toEqual(["15, 18", "15, 16, 18", ""]);
    expect([lightGroupLabel("3"), lightGroupLabel("g16"), lightGroupLabel("g15,16,18")]).toEqual(["группа 3 (3.1 и 3.2)", "группа 16", "группы 15 (3.1), 16 и 18 (3.2)"]);
  });

  it("fetchYasno: успех, не 200, сбой сети — null", async () => {
    const ok = (async () => Response.json(yasno())) as unknown as typeof fetch;
    expect(Object.keys((await fetchYasno(ok))!)).toEqual(["3.1", "3.2", "4.1"]);
    expect(await fetchYasno((async () => new Response("x", { status: 503 })) as unknown as typeof fetch)).toBeNull();
    expect(
      await fetchYasno((async () => {
        throw new Error("сеть");
      }) as unknown as typeof fetch),
    ).toBeNull();
    expect(await fetchYasno((async () => Response.json({})) as unknown as typeof fetch)).toBeNull();
  });

  it("fetchYasno: первая попытка сорвалась, вторая прошла — данные есть", async () => {
    let n = 0;
    const flaky = (async () => (++n === 1 ? new Response("x", { status: 503 }) : Response.json(yasno()))) as unknown as typeof fetch;
    expect(Object.keys((await fetchYasno(flaky, 0))!)).toEqual(["3.1", "3.2", "4.1"]);
    expect(n).toBe(2);
  });
});

// С 28.11.2026 Yasno отдаёт 18 групп «1.1»…«18.1» (новая нумерация ДТЕК). Хозяйские 3.1 и 3.2 — это 15 и 18; ключ «3.1» теперь чужая группа 3.
// Часы — настоящие данные Yasno на 28.11.2026.
describe("новая нумерация Yasno: 3.1 и 3.2 хозяина — группы 15 и 18, проверяются разом", () => {
  const off = (...r: [number, number][]): Slot[] => r.map(([a, b]) => [a, b, "Definite"]);
  const wait = day("2026-11-29", "WaitingForSchedule", WAIT);
  const g = (slots: Slot[], tomorrow = wait) => ({ today: day("2026-11-28", "ScheduleApplies", slots), tomorrow });
  const raw = () => ({
    "1.1": g(off([420, 630], [960, 1170])),
    "3.1": g(off([0, 90], [420, 630], [960, 1350])), // новая группа 3: чужая
    "15.1": g(off([60, 450], [600, 990], [1140, 1440])), // 3.1 хозяина
    "18.1": g(off([0, 90], [240, 630], [780, 1170], [1320, 1440])), // 3.2 хозяина
  });
  const at = (h: number, mi = 0) => kyiv(2026, 11, 28, h, mi);

  it("группы хозяина — 15.1 и 18.1 при любой записи в настройке; чужой «3.1» не берётся", () => {
    const data = parseYasno(raw());
    for (const setting of ["3", "3.1", "3.2"]) expect(groupsFor(setting, data)).toEqual(["15.1", "18.1"]);
    // известного соответствия нет — не выдумываем: группа не найдена, а не чужой график
    expect(groupsFor("6", data)).toEqual([]);
    expect(lightLines("today", "6", data, "2026-11-28")[0]).toContain("не найдена");
  });

  it("сводка: обе подгруппы под прежними именами; разные графики — две строки, одинаковые — одна", () => {
    const data = parseYasno(raw());
    expect(lightLines("today", "3", data, "2026-11-28")).toEqual([
      "Свет сегодня (группа 3.1): света не будет 01:00–07:30, 10:00–16:30, 19:00–24:00.",
      "Свет сегодня (группа 3.2): света не будет 00:00–01:30, 04:00–10:30, 13:00–19:30, 22:00–24:00.",
    ]);
    expect(lightLines("tomorrow", "3", data, "2026-11-29")).toEqual(["Свет завтра (группы 3.1 и 3.2): график ещё не опубликован."]);
    const alike = parseYasno({ ...raw(), "18.1": g(off([60, 450], [600, 990], [1140, 1440])) });
    expect(lightLines("today", "3", alike, "2026-11-28")).toEqual(["Свет сегодня (группы 3.1 и 3.2): света не будет 01:00–07:30, 10:00–16:30, 19:00–24:00."]);
  });

  it("в данных нет одной из подгрупп — показываем найденную, а не молчим", () => {
    const { "18.1": _drop, ...only15 } = raw();
    expect(lightLines("today", "3", parseYasno(only15), "2026-11-28")).toEqual(["Свет сегодня (группа 3.1): света не будет 01:00–07:30, 10:00–16:30, 19:00–24:00."]);
  });

  it("сверка «по графику»: смотрит обе подгруппы, разбивка по каждой; чужая группа 3 не мешает", () => {
    const data = parseYasno(raw());
    // 08:00: у 3.1 (группа 15) отключения нет, у 3.2 (группа 18) идёт 04:00–10:30; у чужой группы 3 в это время 07:00–10:30 — не должна влиять
    const r = checkSchedule(at(8), "3", data, "Europe/Kyiv");
    expect(r.verdict).toBe("mixed");
    expect(r.parts).toEqual([
      { name: "3.1", verdict: "no" },
      { name: "3.2", verdict: "yes", range: "04:00–10:30" },
    ]);
    // 00:30: у 3.1 первое отключение только с 01:00 (с допуском 15 минут — с 00:45), у 3.2 идёт 00:00–01:30
    expect(checkSchedule(at(0, 30), "3", data, "Europe/Kyiv").verdict).toBe("mixed");
    // 16:40: у 3.1 дневное отключение кончилось в 16:30, у 3.2 идёт 13:00–19:30
    expect(checkSchedule(at(16, 40), "3", data, "Europe/Kyiv").verdict).toBe("mixed");
    // обе в отключении одновременно с одним и тем же интервалом — не «mixed»
    const alike = parseYasno({ ...raw(), "18.1": g(off([60, 450], [600, 990], [1140, 1440])) });
    expect(checkSchedule(at(8), "3", alike, "Europe/Kyiv").verdict).toBe("no");
    expect(checkSchedule(at(5), "3", alike, "Europe/Kyiv")).toEqual({ verdict: "yes", range: "01:00–07:30" });
  });

  it("«Сейчас по графику»: подгруппы разошлись — фраза на каждую, совпали — одна", () => {
    const data = parseYasno(raw());
    expect(nowLine(at(8), "3", data, "Europe/Kyiv")).toBe("Сейчас по графику: 3.1 — свет есть, ближайшее отключение в 10:00; 3.2 — света нет, включат около 10:30.");
    const alike = parseYasno({ ...raw(), "18.1": g(off([60, 450], [600, 990], [1140, 1440])) });
    expect(nowLine(at(8), "3", alike, "Europe/Kyiv")).toBe("Сейчас по графику свет есть, ближайшее отключение в 10:00.");
  });

  it("сообщение «на завтра» и «опубликован»: обе подгруппы; ждём, пока опубликованы обе", () => {
    const pub = day("2026-11-29", "ScheduleApplies", off([0, 180]));
    const pub2 = day("2026-11-29", "ScheduleApplies", off([600, 900]));
    const one = parseYasno({ ...raw(), "15.1": { today: raw()["15.1"].today, tomorrow: pub } });
    expect(publishedFor("tomorrow", "3", one, "2026-11-29")).toBe(false); // 18.1 ещё не вышла
    const both = parseYasno({ ...raw(), "15.1": { today: raw()["15.1"].today, tomorrow: pub }, "18.1": { today: raw()["18.1"].today, tomorrow: pub2 } });
    expect(publishedFor("tomorrow", "3", both, "2026-11-29")).toBe(true);
    expect(tomorrowDigest("3", both, "2026-11-29", "хозяин").split("\n").slice(1)).toEqual(["Группа 3.1: света не будет 00:00–03:00.", "Группа 3.2: света не будет 10:00–15:00."]);
  });

  it("свои группы списком номеров («15, 16, 18» -> g15,16,18): 16 добавляется, имена — номер и прежнее имя в скобках", () => {
    const data = parseYasno({ ...raw(), "16.1": g(off([240, 450], [600, 630], [780, 1170], [1320, 1440])) });
    expect(groupsFor("g15,16,18", data)).toEqual(["15.1", "16.1", "18.1"]);
    expect(groupsFor("g16", data)).toEqual(["16.1"]);
    expect(groupsFor("g17", data)).toEqual([]); // в данных нет — не выдумываем и чужой график не берём
    expect(groupsFor("3", data)).toEqual(["15.1", "18.1"]); // прежняя запись не изменилась: 16 в неё не входит
    expect(lightLines("today", "g16", data, "2026-11-28")).toEqual(["Свет сегодня (группа 16): света не будет 04:00–07:30, 10:00–10:30, 13:00–19:30, 22:00–24:00."]);
    expect(lightLines("today", "g15,16,18", data, "2026-11-28")).toEqual([
      "Свет сегодня (группа 15 (3.1)): света не будет 01:00–07:30, 10:00–16:30, 19:00–24:00.",
      "Свет сегодня (группа 16): света не будет 04:00–07:30, 10:00–10:30, 13:00–19:30, 22:00–24:00.",
      "Свет сегодня (группа 18 (3.2)): света не будет 00:00–01:30, 04:00–10:30, 13:00–19:30, 22:00–24:00.",
    ]);
    expect(lightLines("tomorrow", "g15,16,18", data, "2026-11-29")).toEqual(["Свет завтра (группы 15 (3.1), 16 и 18 (3.2)): график ещё не опубликован."]);
    expect(lightLines("today", "g17", data, "2026-11-28")[0]).toBe("График света: группа 17 не найдена (проверьте номер в /settings).");
    // «Сейчас» и сверка при «Света нет» называют каждую группу; новая группа 3 («3.1» в данных) при выборе «g3» не называется «3.1»
    expect(nowLine(at(5), "g16", data, "Europe/Kyiv")).toBe("Сейчас по графику света нет, включат около 07:30.");
    const r = checkSchedule(at(3), "g15,16", data, "Europe/Kyiv");
    expect(r.parts?.map((p) => `${p.name}:${p.verdict}`)).toEqual(["15 (3.1):yes", "16:no"]); // в 03:00 у 15 идёт 01:00–07:30, у 16 отключение с 04:00 (допуск 15 минут ещё не наступил)
    expect(lightLines("today", "g3", data, "2026-11-28")[0]).toBe("Свет сегодня (группа 3): света не будет 00:00–01:30, 07:00–10:30, 16:00–22:30.");
    expect(tomorrowDigest("g16", parseYasno({ ...raw(), "16.1": { today: raw()["15.1"].today, tomorrow: day("2026-11-29", "ScheduleApplies", off([0, 180])) } }), "2026-11-29", "хозяин").split("\n")[1]).toBe("Света не будет 00:00–03:00.");
  });

  it("запомненное (на случай молчания Yasno) хранит ровно 15.1 и 18.1 и читается тем же видом", () => {
    const data = parseYasno(raw());
    const last = lightLastOf(data, "3", at(9));
    expect(Object.keys(last.data)).toEqual(["15.1", "18.1"]);
    expect(lastKnownLightLines(last, "today", "3", "2026-11-28")).toEqual(lightLines("today", "3", data, "2026-11-28"));
  });

  it("если Yasno вернётся к прежним ключам 3.1 и 3.2 — читаются они", () => {
    const old = parseYasno(yasno());
    expect(isNewScheme(old)).toBe(false);
    expect(isNewScheme(parseYasno(raw()))).toBe(true);
    expect(groupsFor("3", old)).toEqual(["3.1", "3.2"]);
  });
});

describe("график света в сводках", () => {
  let w: World;
  beforeEach(async () => {
    w = new World();
    await w.seed({ settings: { weekly: "off" } });
    w.light = yasno();
  });
  const texts = () => w.discord.posted.map((p) => p.body.content ?? "");

  it("по умолчанию выключен: в сводке света нет, к Yasno не ходим", async () => {
    await w.run(kyiv(2026, 11, 7, 8, 0));
    expect(texts()[0]).toContain("Сводка на сегодня");
    expect(texts()[0]).not.toContain("Свет");
    expect(w.lightFetches).toBe(0);
  });

  it("утром — график на сегодня, вечером — на завтра; один запрос на сводку", async () => {
    await w.repo().exec([setSetting("light", "3")]);
    const morning = await w.run(kyiv(2026, 11, 7, 8, 0));
    expect(texts()[0]).toContain("Свет сегодня (группы 3.1 и 3.2): света не будет 06:30–14:00, 17:00–21:00.");
    expect(w.lightFetches).toBe(1);
    expect(morning.subrequests).toBeLessThanOrEqual(50);
    await w.run(kyiv(2026, 11, 7, 20, 0));
    const evening = texts().find((t) => t.includes("Вечерняя сводка"))!;
    expect(evening).toContain("Свет завтра (группы 3.1 и 3.2): график ещё не опубликован.");
    expect(w.lightFetches).toBe(2);
  });

  it("Yasno не отвечает: сводка всё равно приходит, с пометкой", async () => {
    await w.repo().exec([setSetting("light", "3")]);
    w.light = null;
    await w.run(kyiv(2026, 11, 7, 8, 0));
    expect(texts()[0]).toContain("Сводка на сегодня");
    expect(texts()[0]).toContain("не удалось получить данные");
    expect(texts()[0]).toContain("Проверю ещё раз через 30 минут");
  });

  it("Yasno не ответил в сводке: через полчаса перепроверка и отдельное сообщение с графиком, потом тишина", async () => {
    await w.repo().exec([setSetting("light", "3")]);
    w.light = null;
    await w.run(kyiv(2026, 11, 7, 8, 0));
    const before = texts().length;
    await w.run(kyiv(2026, 11, 7, 8, 10)); // рано: полчаса не прошло
    expect(texts().length).toBe(before);
    w.light = yasno();
    await w.run(kyiv(2026, 11, 7, 8, 31));
    const last = texts()[texts().length - 1];
    expect(last).toContain("Yasno снова отвечает.");
    expect(last).toContain("Свет сегодня (группы 3.1 и 3.2): света не будет 06:30–14:00, 17:00–21:00.");
    const n = texts().length;
    await w.run(kyiv(2026, 11, 7, 9, 5));
    expect(texts().length).toBe(n);
  });

  it("Yasno долго молчит: сначала раз в полчаса, потом раз в час, без «сдаюсь»; когда ответит — сообщение с графиком", async () => {
    await w.repo().exec([setSetting("light", "3")]);
    w.light = null;
    await w.run(kyiv(2026, 11, 7, 8, 0));
    const f0 = w.lightFetches;
    await w.run(kyiv(2026, 11, 7, 8, 31)); // 1-я проверка
    await w.run(kyiv(2026, 11, 7, 9, 2)); // 2-я
    await w.run(kyiv(2026, 11, 7, 9, 33)); // 3-я, дальше раз в час
    const f3 = w.lightFetches;
    expect(f3 - f0).toBe(6); // 3 проверки по 2 попытки
    await w.run(kyiv(2026, 11, 7, 10, 5)); // полчаса прошло, но теперь интервал час
    expect(w.lightFetches).toBe(f3);
    await w.run(kyiv(2026, 11, 7, 10, 34));
    expect(w.lightFetches - f3).toBe(2);
    expect(texts().filter((t) => t.includes("больше не проверяю")).length).toBe(0);
    w.light = yasno();
    await w.run(kyiv(2026, 11, 7, 11, 35));
    expect(texts()[texts().length - 1]).toContain("Yasno снова отвечает.");
  });

  it("утром график на сегодня не опубликован: бот следит и пишет отдельно, когда появится; один раз", async () => {
    await w.repo().exec([setSetting("light", "3")]);
    const waiting = { "3.1": { today: day("2026-11-07", "WaitingForSchedule", WAIT), tomorrow: day("2026-11-08", "WaitingForSchedule", WAIT) } };
    w.light = waiting;
    await w.run(kyiv(2026, 11, 7, 8, 0));
    expect(texts()[0]).toContain("график ещё не опубликован");
    const n = texts().length;
    await w.run(kyiv(2026, 11, 7, 8, 15)); // график всё ещё не вышел: тихо
    expect(texts().length).toBe(n);
    w.light = yasno();
    await w.run(kyiv(2026, 11, 7, 8, 20)); // не «пятая» минута десятка: ещё не проверяет
    expect(texts().length).toBe(n);
    await w.run(kyiv(2026, 11, 7, 8, 25));
    const last = texts()[texts().length - 1];
    expect(last).toContain("на сегодня");
    expect(last).toContain("Света не будет 06:30–14:00, 17:00–21:00.");
    const m = texts().length;
    await w.run(kyiv(2026, 11, 7, 8, 35));
    await w.run(kyiv(2026, 11, 7, 11, 5));
    expect(texts().length).toBe(m);
  });

  it("утром график уже опубликован: слежки нет, второго сообщения нет", async () => {
    await w.repo().exec([setSetting("light", "3")]);
    await w.run(kyiv(2026, 11, 7, 8, 0));
    const n = texts().length;
    await w.run(kyiv(2026, 11, 7, 8, 25));
    await w.run(kyiv(2026, 11, 7, 9, 5));
    expect(texts().length).toBe(n);
  });

  it("«аварийные отключения» Yasno: понятный текст вместо сырого статуса", () => {
    const d = { today: day("2026-11-07", "EmergencyShutdowns", []), tomorrow: day("2026-11-08", "EmergencyShutdowns", []) };
    const data = parseYasno({ "3.1": d });
    expect(lightLines("today", "3.1", data, "2026-11-07")[0]).toContain("«аварийные отключения» без часов");
    expect(lightLines("today", "3.1", data, "2026-11-07")[0]).not.toContain("EmergencyShutdowns");
  });
});
