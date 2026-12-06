// Правка самого повтора в окне «Изменить» бота (поле «Повтор»): все дела выдуманные.
// Главное: серия идёт по новому правилу, а созданные и пропущенные повторения не стираются и не дублируются.
import { beforeEach, describe, expect, it } from "vitest";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { changeWhenOps, dropRepeatOps } from "../src/service.ts";
import { describeRecipe } from "../src/time/format.ts";
import { normalizeEvery, parseWhenRepeat } from "../src/time/parse.ts";
import { MINUTE } from "../src/time/tz.ts";
import { kyiv } from "./helpers.ts";
import { OWNER, World } from "./world.ts";

type R = { type: number; data?: any };

const T = kyiv(2026, 11, 30, 9, 0); // понедельник, 09:00
const min = (n: number): number => T + n * MINUTE;

let w: World;
let seq = 0;

async function call(i: Partial<Interaction>, now: number): Promise<R> {
  const pending: Promise<unknown>[] = [];
  const r = await handleInteraction(
    { id: String(++seq), token: "tok", application_id: "app1", guild_id: "g1", channel_id: "c-other", member: { user: { id: OWNER } }, type: 2, ...i } as Interaction,
    { repo: w.repo(), api: w.discord, now, env: {}, defer: (p) => void pending.push(p) },
  );
  await Promise.all(pending);
  return r as R;
}
const click = (custom_id: string, now: number) => call({ type: 3, data: { custom_id }, message: { id: "m1" } }, now);
/** Окно «Изменить» отправлено: заполнены только названные поля (остальные «не менять»). */
const submit = (occId: number, fields: Record<string, string | string[]>, now: number) =>
  call(
    {
      type: 5,
      data: {
        custom_id: `m_edit:${occId}`,
        components: Object.entries({ ladder: ["keep"], plain: ["keep"], nums: "", ...fields }).map(([id, v]) => ({
          type: 18,
          component: Array.isArray(v) ? { type: 3, custom_id: id, values: v } : { type: 4, custom_id: id, value: v },
        })),
      },
    },
    now,
  );

const mains = (itemId: number) => w.d1.q<any>("SELECT id, state, due_at, closed_reason FROM occurrences WHERE item_id = ? AND kind = 'main' ORDER BY id", itemId);
const planned = (itemId: number) => mains(itemId).filter((o) => o.state === "planned");
const rule = (itemId: number) => w.d1.q<any>("SELECT recipe FROM rules WHERE item_id = ?", itemId).map((r) => JSON.parse(r.recipe));
const fields = (m: R): Map<string, string> => new Map(m.data.components.map((l: any) => [l.component.custom_id, l.component.value ?? ""]));

beforeEach(async () => {
  w = new World();
  await w.seed({ intake: true, settings: { summary_morning: "off", summary_evening: "off", weekly: "off" } });
});

describe("окно «Изменить»: поле «Повтор»", () => {
  it("у повторяющегося дела есть «Повтор» с текущим правилом и нет «Когда»; у обычного наоборот; у таймера ни того, ни другого; полей не больше пяти", async () => {
    const rep = await w.create("каждый день в 10:00 полить цветы", T);
    const m = await click(`edit:${rep.occId}`, T);
    expect(m.type).toBe(9);
    const f = fields(m);
    expect(f.get("repeat")).toBe("каждый день в 10:00");
    expect(f.has("when")).toBe(false);
    expect(m.data.components.length).toBeLessThanOrEqual(5);
    expect(m.data.components.find((l: any) => l.component.custom_id === "repeat").component.required).toBe(false);

    const one = await w.create("завтра в 10:00 позвонить в банк", T);
    const f1 = fields(await click(`edit:${one.occId}`, T));
    expect(f1.has("when")).toBe(true);
    expect(f1.has("repeat")).toBe(false);
    expect((await click(`edit:${one.occId}`, T)).data.components.length).toBeLessThanOrEqual(5);

    const timer = await w.create("каждые 30 минут разминка до 12:00", T);
    const ft = fields(await click(`edit:${timer.occId}`, T));
    expect(ft.has("repeat")).toBe(false);
    expect(ft.has("when")).toBe(false);
  });

  it("то же окно открывается из списка (кнопка «ed»)", async () => {
    const rep = await w.create("по пн и ср в 10:30 разобрать почту", T);
    const m = await click(`mn:ed:${rep.occId}:a:0`, T);
    expect(m.type).toBe(9);
    expect(fields(m).get("repeat")).toBe("по понедельникам и средам в 10:30");
  });
});

describe("смена правила повтора", () => {
  it("повторение ещё не началось: оно переезжает на ближайшее время по новому правилу, ряд один и идёт по новому правилу", async () => {
    const a = await w.create("каждый день в 15:00 полить цветы", T); // сегодня в 15:00
    const r = await submit(a.occId, { title: "Полить цветы", repeat: "по будням в 11:30" }, min(1));
    expect(r.data.content).toContain("Повтор: по будням в 11:30");
    expect(rule(a.itemId)).toHaveLength(1);
    expect(rule(a.itemId)[0]).toMatchObject({ freq: "weeks", weekdays: [1, 2, 3, 4, 5] });
    expect(mains(a.itemId)).toHaveLength(1); // не дубль, а та же запись
    expect(mains(a.itemId)[0]).toMatchObject({ id: a.occId, state: "planned", due_at: kyiv(2026, 11, 30, 11, 30) });
    // дальше cron ведёт ряд по новому правилу
    await w.run(kyiv(2026, 11, 30, 11, 30));
    expect(w.occ(a.occId).state).toBe("fired");
    expect(planned(a.itemId).map((o) => o.due_at)).toEqual([kyiv(2026, 12, 1, 11, 30)]);
  });

  it("повторение уже сработало: оно остаётся и закрывается как обычно, старое «следующее» закрыто, новое одно и по новому правилу", async () => {
    const a = await w.create("каждый день в 10:00 полить цветы", T);
    await w.run(kyiv(2026, 11, 30, 10, 0));
    expect(mains(a.itemId).map((o) => o.state)).toEqual(["fired", "planned"]);
    const oldNext = planned(a.itemId)[0];
    expect(oldNext.due_at).toBe(kyiv(2026, 12, 1, 10, 0));

    const now = kyiv(2026, 11, 30, 10, 5);
    const r = await submit(a.occId, { title: "Полить цветы", repeat: "по пн и ср в 10:30" }, now);
    expect(r.data.content).toContain("Повтор: по понедельникам и средам в 10:30");
    expect(r.data.content).toContain("Следующее повторение:");
    const rows = mains(a.itemId);
    expect(rows.find((o) => o.id === a.occId)).toMatchObject({ state: "fired", due_at: kyiv(2026, 11, 30, 10, 0) }); // открытое не потеряно и не тронуто
    expect(rows.find((o) => o.id === oldNext.id)).toMatchObject({ state: "cancelled", closed_reason: "edit" });
    expect(planned(a.itemId).map((o) => o.due_at)).toEqual([kyiv(2026, 11, 30, 10, 30)]); // новая запись по новому правилу
    expect(rows.filter((o) => ["planned", "fired", "overdue", "snoozed"].includes(o.state))).toHaveLength(2);

    // «Готово» на открытом закрывает именно его; новое срабатывание придёт в 10:30 и поведёт ряд дальше (среда)
    await click(`done:${a.occId}`, kyiv(2026, 11, 30, 10, 6));
    expect(w.occ(a.occId).state).toBe("done");
    await w.run(kyiv(2026, 11, 30, 10, 30));
    expect(planned(a.itemId).map((o) => o.due_at)).toEqual([kyiv(2026, 12, 2, 10, 30)]);
  });

  it("пропущенные записи остаются как были, правка закрывает только ещё не сработавшее", async () => {
    const a = await w.create("каждый день в 10:00 принять таблетки", T);
    await w.run(kyiv(2026, 11, 30, 10, 0)); // сработало
    await w.run(kyiv(2026, 11, 30, 14, 0)); // дошло до «висит»
    await w.run(kyiv(2026, 12, 1, 10, 0));
    await w.run(kyiv(2026, 12, 1, 15, 0));
    const before = mains(a.itemId);
    const missed = before.filter((o) => o.state === "overdue" || o.state === "fired");
    expect(missed.length).toBeGreaterThanOrEqual(2);
    const now = kyiv(2026, 12, 1, 15, 5);
    const target = missed[missed.length - 1];
    await submit(target.id, { title: "Принять таблетки", repeat: "каждый день в 21:00" }, now);
    const after = mains(a.itemId);
    for (const m of missed) expect(after.find((o) => o.id === m.id)).toMatchObject({ state: m.state, due_at: m.due_at }); // не стёрты и не пересозданы
    expect(after.filter((o) => o.state === "cancelled")).toHaveLength(before.filter((o) => o.state === "planned").length);
    expect(planned(a.itemId).map((o) => o.due_at)).toEqual([kyiv(2026, 12, 1, 21, 0)]);
    expect(after.length).toBe(before.length + 1); // одна новая запись
  });

  it("новое правило даёт то же время, что и старое «следующее»: одна запись, не две", async () => {
    const a = await w.create("каждый день в 10:00 полить цветы", T);
    await w.run(kyiv(2026, 11, 30, 10, 0)); // следующее: вторник 10:00
    await submit(a.occId, { title: "Полить цветы", repeat: "по будням в 10:00" }, kyiv(2026, 11, 30, 10, 5));
    // «по будням в 10:00» от понедельника 10:05 — вторник 10:00: то же время, что у закрытой записи
    const sameTime = mains(a.itemId).filter((o) => o.due_at === kyiv(2026, 12, 1, 10, 0));
    expect(sameTime.filter((o) => o.state === "planned")).toHaveLength(1);
    expect(sameTime.filter((o) => o.state === "cancelled")).toHaveLength(1);
    // и cron её не потеряет и не продублирует
    await w.run(kyiv(2026, 12, 1, 10, 0));
    expect(mains(a.itemId).filter((o) => o.due_at === kyiv(2026, 12, 1, 10, 0) && o.state === "fired")).toHaveLength(1);
    expect(planned(a.itemId).map((o) => o.due_at)).toEqual([kyiv(2026, 12, 2, 10, 0)]);
  });

  it("граница месяца: «31-го» -> «15-го»; следующий месяц и год считаются верно", async () => {
    const a = await w.create("каждый месяц 31-го в 20:00 оплатить интернет", T); // в ноябре — 30-го
    expect(mains(a.itemId)[0].due_at).toBe(kyiv(2026, 11, 30, 20, 0));
    await w.run(kyiv(2026, 11, 30, 20, 0));
    expect(planned(a.itemId).map((o) => o.due_at)).toEqual([kyiv(2026, 12, 31, 20, 0)]);
    await submit(a.occId, { title: "Оплатить интернет", repeat: "каждый месяц 15-го в 12:00" }, kyiv(2026, 11, 30, 20, 5));
    expect(planned(a.itemId).map((o) => o.due_at)).toEqual([kyiv(2026, 12, 15, 12, 0)]);
    await w.run(kyiv(2026, 12, 15, 12, 0));
    expect(planned(a.itemId).map((o) => o.due_at)).toEqual([kyiv(2027, 1, 15, 12, 0)]);
  });

  it("граница пояса: перевод часов в Киеве (28 марта 2027) не сдвигает местное время", async () => {
    const t0 = kyiv(2027, 3, 26, 9, 0); // пятница
    const a = await w.create("каждый день в 7:00 проверить насос", t0);
    await w.run(kyiv(2027, 3, 27, 7, 0)); // суббота, сработало; следующее — воскресенье
    expect(planned(a.itemId).map((o) => o.due_at)).toEqual([kyiv(2027, 3, 28, 7, 0)]);
    await submit(a.occId, { title: "Проверить насос", repeat: "по будням в 8:30" }, kyiv(2027, 3, 27, 7, 5));
    expect(planned(a.itemId).map((o) => o.due_at)).toEqual([kyiv(2027, 3, 29, 8, 30)]); // понедельник, уже летнее время
    expect(planned(a.itemId)[0].due_at).toBe(Date.UTC(2027, 2, 29, 5, 30)); // 08:30 по UTC+3
  });

  it("«заранее» из нового текста заменяет прежнее; без него прежнее остаётся", async () => {
    const a = await w.create("каждый месяц 20-го оплатить ФОП заранее за 3 дня", T);
    const leads = () => w.d1.q<any>("SELECT state, lead_days, due_at FROM occurrences WHERE item_id = ? AND kind = 'lead' ORDER BY id", a.itemId);
    expect(leads().map((l) => l.state)).toEqual(["planned"]);
    await submit(a.occId, { title: "Оплатить ФОП", repeat: "каждый месяц 25-го" }, min(1));
    expect(leads().map((l) => `${l.state}:${l.lead_days}`)).toEqual(["cancelled:3", "planned:3"]); // «за 3 дня» осталось, но от нового срока
    expect(leads()[1].due_at).toBe(w.occ(a.occId).due_at);
    await submit(a.occId, { title: "Оплатить ФОП", repeat: "каждый месяц 26-го заранее за 2 дня" }, min(2));
    expect(leads().filter((l) => l.state === "planned").map((l) => l.lead_days)).toEqual([2]);
  });

  it("то же правило, другим словом: «раз в 2 недели»; текст как в окне не считается правкой", async () => {
    const a = await w.create("каждый день в 10:00 полить цветы", T);
    const snapshot = () => JSON.stringify([mains(a.itemId), w.d1.q("SELECT * FROM rules")]);
    const s0 = snapshot();
    await submit(a.occId, { title: "Полить цветы", repeat: "каждый день в 10:00" }, min(1));
    expect(snapshot()).toBe(s0); // без правки правила ничего не пересчитывается
    await submit(a.occId, { title: "Полить цветы", repeat: "раз в 2 недели" }, min(2));
    expect(rule(a.itemId)[0]).toMatchObject({ freq: "weeks", interval: 2 });
    expect(planned(a.itemId)).toHaveLength(1);
  });
});

describe("выключение повтора", () => {
  for (const text of ["", "не повторять", "Без повтора"]) {
    it(`«${text || "пусто"}»: правило снято, открытое остаётся, следующее закрыто, серия дальше не идёт`, async () => {
      const a = await w.create("каждый день в 10:00 полить цветы", T);
      await w.run(kyiv(2026, 11, 30, 10, 0));
      expect(planned(a.itemId)).toHaveLength(1);
      const r = await submit(a.occId, { title: "Полить цветы", repeat: text }, kyiv(2026, 11, 30, 10, 5));
      expect(r.data.content).toContain("Повтор выключен");
      expect(r.data.content).not.toContain("Повтор:");
      expect(rule(a.itemId)).toHaveLength(0);
      expect(w.occ(a.occId).state).toBe("fired"); // открытое повторение не потеряно
      expect(planned(a.itemId)).toHaveLength(0);
      // закрывается обычным образом, новых записей нет ни сразу, ни через дни
      await click(`done:${a.occId}`, kyiv(2026, 11, 30, 10, 6));
      expect(w.occ(a.occId).state).toBe("done");
      const count = mains(a.itemId).length;
      await w.run(kyiv(2026, 12, 1, 10, 0));
      await w.run(kyiv(2026, 12, 3, 10, 0));
      expect(mains(a.itemId)).toHaveLength(count);
      expect(w.d1.q<any>("SELECT state FROM occurrences WHERE id = ?", a.occId)[0].state).toBe("done");
    });
  }

  it("ещё не сработавшее: остаётся единственным запланированным делом, повторов нет", async () => {
    const a = await w.create("каждый день в 15:00 полить цветы", T);
    await submit(a.occId, { title: "Полить цветы", repeat: "" }, min(1));
    expect(rule(a.itemId)).toHaveLength(0);
    expect(mains(a.itemId)).toEqual([expect.objectContaining({ id: a.occId, state: "planned", due_at: kyiv(2026, 11, 30, 15, 0) })]);
    await w.run(kyiv(2026, 11, 30, 15, 0));
    expect(mains(a.itemId)).toHaveLength(1);
    expect(w.occ(a.occId).state).toBe("fired");
  });

  it("после выключения у дела уже нет повтора: окно показывает «Когда», а не «Повтор»", async () => {
    const a = await w.create("каждый день в 15:00 полить цветы", T);
    await submit(a.occId, { title: "Полить цветы", repeat: "не повторять" }, min(1));
    const f = fields(await click(`edit:${a.occId}`, min(2)));
    expect(f.has("repeat")).toBe(false);
    expect(f.has("when")).toBe(true);
  });

  it("то же через сайт: «без повтора» закрывает уже созданное следующее повторение", async () => {
    const a = await w.create("каждый день в 10:00 полить цветы", T);
    await w.run(kyiv(2026, 11, 30, 10, 0));
    const occ = (await w.repo().getOcc(a.occId))!;
    await w.repo().exec(dropRepeatOps(occ, kyiv(2026, 11, 30, 10, 5)));
    expect(rule(a.itemId)).toHaveLength(0);
    expect(planned(a.itemId)).toHaveLength(0);
    expect(w.occ(a.occId).state).toBe("fired");
  });
});

describe("сайт (общие операции)", () => {
  it("смена срока и повтора у уже сработавшего повторяющегося дела не оставляет двух будущих повторений", async () => {
    const a = await w.create("каждый день в 10:00 полить цветы", T);
    await w.run(kyiv(2026, 11, 30, 10, 0));
    expect(planned(a.itemId)).toHaveLength(1); // следующее по старому правилу
    const occ = (await w.repo().getOcc(a.occId))!;
    const p = parseWhenRepeat("каждый день в 21:00", { now: kyiv(2026, 11, 30, 10, 5), tz: "Europe/Kyiv" })!;
    await w.repo().exec(changeWhenOps(occ, { due: p.due!, recipe: p.recipe, leadDays: [] }, "Europe/Kyiv", kyiv(2026, 11, 30, 10, 5)));
    expect(planned(a.itemId).map((o) => o.due_at)).toEqual([kyiv(2026, 11, 30, 21, 0)]); // одно, по новому сроку
  });
});

describe("не разобрали — дело не меняется", () => {
  for (const [text, part] of [
    ["абракадабра", "Не поняла повтор"],
    ["завтра в 10", "Не поняла повтор"], // одно время — не повтор
    ["каждые 20 минут", "каждые N минут"],
    ["каждый день до 08:00", "уже закончился"],
  ] as const) {
    it(`«${text}»: простое сообщение, ничего не записано`, async () => {
      const a = await w.create("каждый день в 10:00 полить цветы", T);
      await w.run(kyiv(2026, 11, 30, 10, 0));
      const snap = () => JSON.stringify([mains(a.itemId), w.d1.q("SELECT * FROM rules"), w.d1.q("SELECT title FROM items")]);
      const s0 = snap();
      const r = await submit(a.occId, { title: "Другое название", repeat: text }, kyiv(2026, 11, 30, 10, 5));
      expect(r.data.content).toContain(part);
      expect(snap()).toBe(s0); // даже новое название не записано: окно отклонено целиком
    });
  }

  it("правило не меняется и в других ошибках окна; секрет в названии по-прежнему отказ", async () => {
    const a = await w.create("каждый день в 10:00 полить цветы", T);
    const r = await submit(a.occId, { title: "пароль: Qw3rty!x7", repeat: "по будням" }, min(1));
    expect(r.data.content).toContain("Bitwarden");
    expect(rule(a.itemId)[0]).toMatchObject({ freq: "days" });
  });
});

describe("разбор текста повтора в поле «Повтор»", () => {
  const opts = { now: T, tz: "Europe/Kyiv" };
  const recipeOf = (text: string) => parseWhenRepeat(normalizeEvery(text), opts)?.recipe;

  it("сокращения дней недели: «по пн и ср в 10:30», «по вт, чт», «каждый пт»", () => {
    expect(recipeOf("по пн и ср в 10:30")).toMatchObject({ freq: "weeks", weekdays: [1, 3], at: { h: 10, mi: 30 } });
    expect(recipeOf("по вт, чт")).toMatchObject({ freq: "weeks", weekdays: [2, 4] });
    expect(recipeOf("по сб и вс в 11:00")).toMatchObject({ weekdays: [6, 7] });
    expect(recipeOf("каждый пт в 18:00")).toMatchObject({ freq: "weeks", weekdays: [5], interval: 1 });
    expect(recipeOf("по понедельникам и средам в 10:30")).toMatchObject({ weekdays: [1, 3] }); // прежняя запись работает
  });

  it("то, что бот показывает в поле, он же и понимает обратно (правит человек только время или слово)", () => {
    for (const phrase of ["каждый день в 10:00", "по будням в 8:30", "по выходным в 11:00", "по пн и ср в 10:30", "каждую пятницу в 18:00", "раз в 2 недели", "каждый месяц 15-го в 12:00", "каждый месяц в последний день в 20:00", "каждый квартал", "каждые 3 дня в 7:00"]) {
      const r = recipeOf(phrase);
      expect(r, phrase).toBeTruthy();
      const shown = describeRecipe(r!, "Europe/Kyiv");
      const back = recipeOf(shown);
      expect(back, `${phrase} -> ${shown}`).toBeTruthy();
      const core = (x: any) => ({ freq: x.freq, interval: x.interval, at: x.at, weekdays: x.weekdays, monthDay: x.monthDay });
      expect(core(back), shown).toEqual(core(r));
    }
  });
});
