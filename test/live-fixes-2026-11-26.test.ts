// Правки по живой проверке 2026-11-26 (скриншоты Ihor, «неудобно с ней пользоваться»):
//  • перенос ещё не сработавшего повторяющегося дела не обрывает ряд ни одним путём («/snooze», кнопки, окно);
//  • «Отмени дела #43, #34 …» отменяет по номерам, а не становится делом;
//  • «Отмени» ответом на своё сообщение отменяет дело, которое бот сделал из него; голое «отмени» делом не записывается;
//  • о делах без срока бот сам не напоминает (сводки, итог недели).
import { beforeEach, describe, expect, it } from "vitest";
import { parseNumberCommand } from "../src/bulk.ts";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { summaryText, weeklyText } from "../src/discord/ui.ts";
import { CANCEL_NO_TARGET, isBareCancel } from "../src/reply.ts";
import { MINUTE } from "../src/time/tz.ts";
import { NOW, TZ, kyiv } from "./helpers.ts";
import { CH_BOT, OWNER, World } from "./world.ts";

let w: World;
let pending: Promise<unknown>[];
let seq = 0;

type R = { type: number; data?: any };
async function call(i: Partial<Interaction>, now = NOW): Promise<R> {
  const r = await handleInteraction(
    { id: String(++seq), token: "tok", application_id: "app1", guild_id: "g1", channel_id: "c-other", member: { user: { id: OWNER } }, type: 2, ...i } as Interaction,
    { repo: w.repo(), api: w.discord, now, env: {}, defer: (p) => void pending.push(p) },
  );
  await Promise.all(pending.splice(0));
  return r as R;
}
const cmd = (name: string, options: Record<string, unknown> = {}) =>
  call({ type: 2, data: { name, type: 1, options: Object.entries(options).map(([n, value]) => ({ name: n, value })) } });
const click = (custom_id: string) => call({ type: 3, data: { custom_id }, message: { id: "m1" } });
const submit = (custom_id: string, fields: Record<string, string>) =>
  call({ type: 5, data: { custom_id, components: Object.entries(fields).map(([id, value]) => ({ type: 18, component: { type: 4, custom_id: id, value } })) } });

beforeEach(async () => {
  w = new World();
  pending = [];
  await w.seed({ today: true, intake: true, settings: { summary_morning: "off", summary_evening: "off", weekly: "off" } });
  await w.run(NOW);
});

const mains = (itemId: number) => w.d1.q<{ state: string }>("SELECT state FROM occurrences WHERE item_id = ? AND kind = 'main' ORDER BY id", itemId).map((o) => o.state);

describe("перенос ещё не начавшегося повторяющегося дела не обрывает ряд", () => {
  it("/snooze: сегодняшняя запись отложена, следующее повторение создано сразу", async () => {
    const r = await w.create("каждый день в 10:00 выпить воду");
    expect(mains(r.itemId)).toEqual(["planned"]);
    await cmd("snooze", { id: r.itemId, when: "завтра 18:00" });
    expect(mains(r.itemId)).toEqual(["snoozed", "planned"]);
  });

  it("кнопка «Отложить» (snz:…:15): то же", async () => {
    const r = await w.create("каждый день в 10:00 выпить воду");
    await click(`snz:${r.occId}:15`);
    expect(mains(r.itemId)).toEqual(["snoozed", "planned"]);
  });

  it("окно «Отложить на…» (m_snz): то же; повтор операции ничего не дублирует", async () => {
    const r = await w.create("каждый день в 10:00 выпить воду");
    await submit(`m_snz:${r.occId}`, { text: "завтра 18:00" });
    expect(mains(r.itemId)).toEqual(["snoozed", "planned"]);
    await cmd("snooze", { id: r.itemId, when: "завтра 19:00" });
    expect(mains(r.itemId)).toEqual(["snoozed", "planned"]); // уже snoozed: добавки нет, лишних записей нет
  });

  it("обычное дело без повтора: ничего лишнего не создаётся", async () => {
    const r = await w.create("завтра в 10 купить хлеб");
    await cmd("snooze", { id: r.itemId, when: "завтра 18:00" });
    expect(mains(r.itemId)).toEqual(["snoozed"]);
  });
});

describe("«Отмени дела #…» отменяет по номерам", () => {
  it.each([
    ["Отмени дела #43, #34, #45, #46, #50, #51, #52, #14", [43, 34, 45, 46, 50, 51, 52, 14]],
    ["отмени дело #5", [5]],
    ["удали задачи #7 и #8", [7, 8]],
    ["отмени напоминания #1, #2", [1, 2]],
    ["Отмени №15, #17", null],
    ["отмени № #15", [15]],
    ["бот, отмени дела #3 #4.", [3, 4]],
  ])("«%s»", (text, ids) => {
    const r = parseNumberCommand(text as string);
    if (ids === null) expect(r).toBeNull();
    else expect(r).toEqual({ action: expect.stringMatching(/cancel|delete/), ids });
  });

  it.each(["отмени дела", "отмени дела 43", "отмени дела встречу #5", "отмени дела #1 #2 #3 #4 #5 #6 #7 #8 #9 #10 #11 #12 #13"])("«%s» — не команда по номерам", (text) => {
    expect(parseNumberCommand(text)).toBeNull();
  });

  it("в канале «бот»: два дела отменены, нового дела нет", async () => {
    const a = await w.create("завтра в 10 купить хлеб");
    const b = await w.create("завтра в 11 позвонить маме");
    w.discord.say(CH_BOT, OWNER, `Отмени дела #${a.itemId}, #${b.itemId}`);
    await w.run(NOW + MINUTE);
    expect(mains(a.itemId)).toEqual(["cancelled"]);
    expect(mains(b.itemId)).toEqual(["cancelled"]);
    expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(2);
    expect(String(w.discord.live(CH_BOT)[0].body.content)).toContain("Отменено: 2");
  });
});

describe("«Отмени» без номера", () => {
  it("isBareCancel: только голый глагол", () => {
    for (const t of ["Отмени", "отмени", "отмена", "Отмени!", "отменить", "удали", "бот, отмени", "Хару отмени"]) expect(isBareCancel(t), t).toBe(true);
    for (const t of ["отмени встречу", "отмени #5", "отмени дела #1", "отменить подписку", "не надо", "готово", ""]) expect(isBareCancel(t), t).toBe(false);
  });

  it("ответом на своё сообщение отменяет дело, которое бот сделал из него; кнопки под ответом бота убираются", async () => {
    const mine = w.discord.say(CH_BOT, OWNER, "Позвонить в налоговую", { at: NOW + 5 * MINUTE });
    await w.run(NOW + 6 * MINUTE);
    expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(1);
    const botMsg = w.discord.live(CH_BOT).at(-1)!;
    expect(String(botMsg.body.content)).toContain("Позвонить в налоговую");
    w.discord.say(CH_BOT, OWNER, "Отмени", { ref: mine.id, refText: "Позвонить в налоговую", refOwn: true, at: NOW + 7 * MINUTE });
    await w.run(NOW + 8 * MINUTE);
    const [item] = w.d1.q<{ id: number }>("SELECT id FROM items");
    expect(mains(item.id)).toEqual(["cancelled"]);
    expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(1); // «Отмени» новым делом не стало
    expect(w.d1.q<{ archived_at: number | null }>("SELECT archived_at FROM items")[0].archived_at).not.toBeNull();
    expect(w.discord.edits.some((e) => e.id === botMsg.id && String(e.body.content).startsWith("Отменено:"))).toBe(true);
    expect(w.discord.edits.some((e) => e.id === mine.id)).toBe(false); // чужое сообщение (своё же) не правим
    expect(String(w.discord.live(CH_BOT).at(-1)!.body.content)).toContain("Отменено: **Позвонить в налоговую**");
  });

  it("ответ на своё сообщение обычным текстом («купить хлеб») — новое дело, а не «не поняла»", async () => {
    const mine = w.discord.say(CH_BOT, OWNER, "Позвонить в налоговую", { at: NOW + 5 * MINUTE });
    await w.run(NOW + 6 * MINUTE);
    w.discord.say(CH_BOT, OWNER, "Купить хлеб", { ref: mine.id, refText: "Позвонить в налоговую", refOwn: true, at: NOW + 7 * MINUTE });
    await w.run(NOW + 8 * MINUTE);
    expect(w.d1.q<{ title: string }>("SELECT title FROM items ORDER BY id").map((x) => x.title)).toEqual(["Позвонить в налоговую", "Купить хлеб"]);
  });

  it("ответ «отмени» на своё сообщение, из которого дела не было: подсказка, а не новое дело «Отмени»", async () => {
    // сообщение, на которое ответили, давно в канале: дела из него нет (в базе пусто)
    w.discord.say(CH_BOT, OWNER, "Отмени", { ref: "42", refText: "Какое-то давнее сообщение", refOwn: true, at: NOW + 6 * MINUTE });
    await w.run(NOW + 7 * MINUTE);
    expect(w.d1.q<{ title: string }>("SELECT title FROM items").map((x) => x.title)).not.toContain("Отмени");
    expect(String(w.discord.live(CH_BOT).at(-1)!.body.content)).toBe(CANCEL_NO_TARGET);
  });

  it("голое «Отмени» без ответа: подсказка, делом не записывается", async () => {
    w.discord.say(CH_BOT, OWNER, "Отмени", { at: NOW + 5 * MINUTE });
    await w.run(NOW + 6 * MINUTE);
    expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(0);
    expect(String(w.discord.live(CH_BOT).at(-1)!.body.content)).toBe(CANCEL_NO_TARGET);
  });

  it("чужой человек своим «Отмени» ничего не отменяет", async () => {
    const mine = w.discord.say(CH_BOT, OWNER, "Позвонить в налоговую", { at: NOW + 5 * MINUTE });
    await w.run(NOW + 6 * MINUTE);
    w.discord.say(CH_BOT, "555", "Отмени", { ref: mine.id, refText: "Позвонить в налоговую", refOwn: true, at: NOW + 7 * MINUTE });
    await w.run(NOW + 8 * MINUTE);
    const [item] = w.d1.q<{ id: number }>("SELECT id FROM items");
    expect(mains(item.id)).not.toEqual(["cancelled"]);
  });
});

describe("о делах без срока бот сам не напоминает", () => {
  it("утренняя и вечерняя сводки не упоминают «Без срока»", async () => {
    await w.create("почитать про Rust"); // без времени: черновик
    const list = await w.repo().openMain(100);
    expect(list.map((o) => o.state)).toContain("draft");
    const at = kyiv(2026, 11, 9, 8, 0);
    for (const kind of ["morning", "evening", "return"] as const) {
      expect(summaryText(kind, { items: list, now: at, tz: TZ, ownerId: OWNER }), kind).not.toMatch(/без срока/i);
    }
  });

  it("итог недели не считает и не перечисляет дела без срока", async () => {
    await w.create("почитать про Rust");
    await w.create("завтра в 10 купить хлеб");
    const list = await w.repo().openMain(100);
    const text = weeklyText({ doneCount: 0, items: list, now: NOW, tz: TZ, ownerId: OWNER });
    expect(text).not.toMatch(/без срока/i);
    expect(text).not.toContain("Почитать про Rust");
    expect(text).toContain("Открыто: 1,"); // только дело со сроком
  });

  it("сами дела без срока остаются в /list: по просьбе они видны", async () => {
    await w.create("почитать про Rust");
    const r = await cmd("list");
    expect(r.data.content).toContain("Почитать про Rust — без срока");
  });
});
