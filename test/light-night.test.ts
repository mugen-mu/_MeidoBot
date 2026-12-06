// «График света» ночью и днём: за какой день отвечает бот и когда «завтра» ещё не опубликован.
// Разбор 2026-12-06 (NEXT-STEPS п. 45, «ночью отвечает «ещё не опубликован»»). Данные — как живой ответ Yasno 2026-12-06:
// ключи новой нумерации «15.1» (3.1) и «18.1» (3.2), у дня дата с «T00:00:00+02:00», завтрашний день до публикации — `WaitingForSchedule`.
import { describe, expect, it } from "vitest";
import { lightFullText, lightLines, nowLine, parseYasno, publishedFor } from "../src/light.ts";
import { kyiv } from "./helpers.ts";

type Slot = [number, number, "Definite" | "NotPlanned"];
const day = (date: string, status: string, slots: Slot[]) => ({
  date: `${date}T00:00:00+02:00`,
  status,
  slots: slots.map(([start, end, type]) => ({ start, end, type })),
});
const WAIT: Slot[] = [[0, 1440, "NotPlanned"]];
/** Слоты «света не будет» ([start, end] в минутах) -> полный список слотов суток, как отдаёт Yasno. */
function slots(off: [number, number][]): Slot[] {
  const out: Slot[] = [];
  let at = 0;
  for (const [s, e] of off) {
    if (s > at) out.push([at, s, "NotPlanned"]);
    out.push([s, e, "Definite"]);
    at = e;
  }
  if (at < 1440) out.push([at, 1440, "NotPlanned"]);
  return out;
}
// 06.12.2026 (как в живом ответе): 3.1 -> группа 15, 3.2 -> группа 18.
const G15_0612 = slots([[180, 330], [540, 810], [900, 1170], [1260, 1410]]);
const G18_0612 = slots([[0, 90], [300, 450], [660, 930], [1020, 1200], [1380, 1440]]);
const G15_0712 = slots([[60, 210], [600, 900]]);
const G18_0712 = slots([[120, 270], [660, 960]]);

const TZ = "Europe/Kyiv";
const HINT = "Yasno выкладывает завтрашний график вечером";

/** Что отдаёт Yasno: сегодня и завтра для обеих подгрупп. */
const yasno = (today: [string, string, Slot[], Slot[]], tomorrow: [string, string, Slot[], Slot[]]) =>
  parseYasno({
    "15.1": { today: day(today[0], today[1], today[2]), tomorrow: day(tomorrow[0], tomorrow[1], tomorrow[2]) },
    "18.1": { today: day(today[0], today[1], today[3]), tomorrow: day(tomorrow[0], tomorrow[1], tomorrow[3]) },
    "1.1": { today: day(today[0], today[1], WAIT), tomorrow: day(tomorrow[0], tomorrow[1], WAIT) },
  });
/** Обычный вечер-ночь-день до публикации завтрашнего: сегодня есть, завтра ждёт. */
const beforeEvening = () => yasno(["2026-12-06", "ScheduleApplies", G15_0612, G18_0612], ["2026-12-07", "WaitingForSchedule", WAIT, WAIT]);

describe("«график света» ночью и днём: за какой день отвечает бот", () => {
  it("02:00: график ТЕКУЩИХ суток показан, «сейчас по графику» есть; «завтра» ещё нет, и бот честно говорит, что оно появится вечером", () => {
    const lines = lightFullText(kyiv(2026, 12, 6, 2, 0), TZ, "3", beforeEvening()).split("\n");
    expect(lines).toHaveLength(4);
    // сегодня: группы разошлись — по строке на каждую, с часами (не «не опубликован»)
    expect(lines[0]).toBe("Свет сегодня (группа 3.1): света не будет 03:00–05:30, 09:00–13:30, 15:00–19:30, 21:00–23:30.");
    expect(lines[1]).toBe("Свет сегодня (группа 3.2): света не будет 00:00–01:30, 05:00–07:30, 11:00–15:30, 17:00–20:00, 23:00–24:00.");
    // 02:00 — по 3.2 отключение 00:00–01:30 уже закончилось, а по 3.1 ещё не началось
    expect(lines[2]).toBe("Сейчас по графику: 3.1 — свет есть, ближайшее отключение в 03:00; 3.2 — свет есть, ближайшее отключение в 05:00.");
    expect(lines[3]).toBe(`Свет завтра (группы 3.1 и 3.2): график ещё не опубликован (${HINT}).`);
  });

  it("14:00 и 19:59: то же самое — сегодня с часами, завтра ждёт вечера", () => {
    for (const [h, m] of [[14, 0], [19, 59]] as const) {
      const text = lightFullText(kyiv(2026, 12, 6, h, m), TZ, "3", beforeEvening());
      expect(text).toContain("Свет сегодня (группа 3.1): света не будет 03:00–05:30");
      expect(text).toContain(`Свет завтра (группы 3.1 и 3.2): график ещё не опубликован (${HINT}).`);
      expect(text.split("\n").filter((l) => l.startsWith("Свет сегодня"))).toHaveLength(2);
    }
    // 14:00: по 3.2 идёт отключение 11:00–15:30
    expect(lightFullText(kyiv(2026, 12, 6, 14, 0), TZ, "3", beforeEvening())).toContain("3.2 — света нет, включат около 15:30");
  });

  it("21:00 после публикации: «завтра» с часами, подсказки про вечер нет", () => {
    const pub = yasno(["2026-12-06", "ScheduleApplies", G15_0612, G18_0612], ["2026-12-07", "ScheduleApplies", G15_0712, G18_0712]);
    const text = lightFullText(kyiv(2026, 12, 6, 21, 0), TZ, "3", pub);
    expect(text).toContain("Свет завтра (группа 3.1): света не будет 01:00–03:30, 10:00–15:00.");
    expect(text).toContain("Свет завтра (группа 3.2): света не будет 02:00–04:30, 11:00–16:00.");
    expect(text).not.toContain(HINT);
  });

  it("если «сегодня» Yasno ещё не опубликовал (утро после поздней публикации), про «вечером» не пишем: это про завтрашний день", () => {
    const data = yasno(["2026-12-07", "WaitingForSchedule", WAIT, WAIT], ["2026-12-08", "WaitingForSchedule", WAIT, WAIT]);
    const text = lightFullText(kyiv(2026, 12, 7, 6, 0), TZ, "3", data);
    expect(text.split("\n")[0]).toBe("Свет сегодня (группы 3.1 и 3.2): график ещё не опубликован.");
    expect(text).toContain(`Свет завтра (группы 3.1 и 3.2): график ещё не опубликован (${HINT}).`);
  });

  it("запасной случай: после полуночи Yasno ещё не переключил «сегодня» — берём вчерашнее «завтра» по дате, а не пишем «не опубликован»", () => {
    // 00:30 06.12: в ответе «today» всё ещё 05.12, а график на 06.12 лежит в «tomorrow»
    const lag = yasno(["2026-12-05", "ScheduleApplies", G15_0712, G18_0712], ["2026-12-06", "ScheduleApplies", G15_0612, G18_0612]);
    const now = kyiv(2026, 12, 6, 0, 30);
    const lines = lightFullText(now, TZ, "3", lag).split("\n");
    expect(lines[0]).toBe("Свет сегодня (группа 3.1): света не будет 03:00–05:30, 09:00–13:30, 15:00–19:30, 21:00–23:30.");
    expect(lines[1]).toContain("Свет сегодня (группа 3.2): света не будет 00:00–01:30");
    expect(lines[2]).toBe("Сейчас по графику: 3.1 — свет есть, ближайшее отключение в 03:00; 3.2 — света нет, включат около 01:30.");
    // «завтра» (07.12) в таком ответе нет вовсе
    expect(lines[3]).toBe(`Свет завтра (группы 3.1 и 3.2): график ещё не опубликован (${HINT}).`);
    expect(publishedFor("today", "3", lag, "2026-12-06")).toBe(true);
    expect(nowLine(now, "3", lag, TZ)).toContain("3.2 — света нет");
  });

  it("lightLines без подсказки остаётся прежним (сводки утром и вечером не меняются)", () => {
    expect(lightLines("tomorrow", "3", beforeEvening(), "2026-12-07")).toEqual(["Свет завтра (группы 3.1 и 3.2): график ещё не опубликован."]);
  });
});
