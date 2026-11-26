// Правки по живой проверке 2026-11-26 (скриншоты Ihor, «неудобно с ней пользоваться»):
//  • перенос ещё не сработавшего повторяющегося дела не обрывает ряд ни одним путём («/snooze», кнопки, окно);
//  • «Отмени дела #43, #34 …» отменяет по номерам, а не становится делом;
//  • «Отмени» ответом на своё сообщение отменяет дело, которое бот сделал из него; голое «отмени» делом не записывается;
//  • о делах без срока бот сам не напоминает (сводки, итог недели).
import { beforeEach, describe, expect, it } from "vitest";
import { parseNumberCommand } from "../src/bulk.ts";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { summaryText, weeklyText } from "../src/discord/ui.ts";
import { CANCEL_NO_TARGET, isBareCancel, matchByTitle, moveNoItem, parseMoveTargeted } from "../src/reply.ts";
import { effectiveMood } from "../src/personality/day.ts";
import { MOOD_COLOR, PERSONA_COLOR, cardColor, maidEmbed, spriteCard } from "../src/personality/look.ts";
import { poolFor } from "../src/personality/speech.ts";
import type { Situation } from "../src/personality/phrases.ts";
import type { Voice } from "../src/personality/persona.ts";
import { moodReport } from "../src/personality/report.ts";
import { readSettings } from "../src/settings.ts";
import { MINUTE } from "../src/time/tz.ts";
import { MOOD_CONFIG } from "../src/personality/config.ts";
import { initialState } from "../src/personality/moodEngine.ts";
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

// NOW — суббота 7 ноября 2026, 12:00 по Киеву
const ctx = { at: NOW, tz: TZ, defaultTime: 9 * 60, morningTime: 9 * 60, eveningTime: 19 * 60 };

describe("перенос по номеру и названию: разбор фразы", () => {
  it("«перенеси #12 на завтра», «перенеси дело #12 на пятницу в 18:00», «отложи №7 на вечер»", () => {
    expect(parseMoveTargeted("перенеси #12 на завтра", ctx)).toEqual({ target: { id: 12 }, action: { kind: "move", due: kyiv(2026, 11, 8, 9, 0) } });
    expect(parseMoveTargeted("Перенеси дело #12 на пятницу в 18:00", ctx)).toEqual({ target: { id: 12 }, action: { kind: "move", due: kyiv(2026, 11, 13, 18, 0) } });
    expect(parseMoveTargeted("отложи №7 на вечер", ctx)).toEqual({ target: { id: 7 }, action: { kind: "move", due: kyiv(2026, 11, 7, 19, 0) } });
    expect(parseMoveTargeted("бот, перенеси напоминание #3 на час", ctx)).toEqual({ target: { id: 3 }, action: { kind: "move", due: NOW + 60 * MINUTE } });
  });

  it("«перенеси встречу на пятницу», «перенеси встречу с врачом на завтра»: название отделяется от времени", () => {
    expect(parseMoveTargeted("перенеси встречу на пятницу", ctx)).toEqual({ target: { text: "встречу" }, action: { kind: "move", due: kyiv(2026, 11, 13, 9, 0) } });
    expect(parseMoveTargeted("перенеси встречу с врачом на завтра", ctx)).toEqual({ target: { text: "встречу с врачом" }, action: { kind: "move", due: kyiv(2026, 11, 8, 9, 0) } });
    expect(parseMoveTargeted("отложи оплату интернета до вечера", ctx)).toEqual({ target: { text: "оплату интернета" }, action: { kind: "move", due: kyiv(2026, 11, 7, 19, 0) } });
  });

  it("не она: без названия, без времени, время в прошлом даёт «past», лишние слова после времени", () => {
    expect(parseMoveTargeted("перенеси на завтра", ctx)).toBeNull(); // это старая фраза «перенеси на завтра»
    expect(parseMoveTargeted("перенеси это на завтра", ctx)).toBeNull();
    expect(parseMoveTargeted("перенеси файл на диск D", ctx)).toBeNull();
    expect(parseMoveTargeted("отложи деньги на отпуск", ctx)).toBeNull();
    expect(parseMoveTargeted("перенеси встречу", ctx)).toBeNull();
    expect(parseMoveTargeted("перенеси #12", ctx)).toBeNull();
    expect(parseMoveTargeted("перенеси #12 на завтра и купить хлеб", ctx)).toBeNull();
    expect(parseMoveTargeted("перенеси #12 на 8:00", ctx)).toEqual({ target: { id: 12 }, action: { kind: "move", due: kyiv(2026, 11, 8, 8, 0) } }); // 8:00 сегодня уже прошло — берём завтра, как у старой фразы
  });

  it("matchByTitle: окончания не мешают, лишние слова в названии дела — тоже, повторяющееся дело один раз", () => {
    const occs = [
      { item_id: 1, title: "Встреча с врачом" },
      { item_id: 2, title: "Купить хлеб" },
      { item_id: 1, title: "Встреча с врачом" },
      { item_id: 3, title: "Встреча команды" },
    ];
    expect(matchByTitle(occs, "встречу с врачом").map((o) => o.item_id)).toEqual([1]);
    expect(matchByTitle(occs, "встречу").map((o) => o.item_id)).toEqual([1, 3]);
    expect(matchByTitle(occs, "хлеба").map((o) => o.item_id)).toEqual([2]);
    expect(matchByTitle(occs, "диск").map((o) => o.item_id)).toEqual([]);
  });
});

describe("перенос по номеру и названию: в канале «бот»", () => {
  const last = () => String(w.discord.live(CH_BOT).at(-1)!.body.content);

  it("«перенеси #N на завтра»: именно это дело, без ответа и без «последнего напоминания»", async () => {
    const a = await w.create("завтра в 10 купить хлеб");
    const b = await w.create("завтра в 11 позвонить маме");
    w.discord.say(CH_BOT, OWNER, `перенеси #${a.itemId} на пятницу в 18:00`, { at: NOW + 5 * MINUTE });
    await w.run(NOW + 6 * MINUTE);
    expect(w.occ(a.occId).next_fire_at).toBe(kyiv(2026, 11, 13, 18, 0));
    expect(w.occ(a.occId).state).toBe("snoozed");
    expect(w.occ(b.occId).state).toBe("planned");
    expect(last()).toContain("Перенесла «Купить хлеб»");
    expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(2); // новое дело не создано
  });

  it("«перенеси #99 на завтра»: честно «не нашла», дела нет", async () => {
    w.discord.say(CH_BOT, OWNER, "перенеси #99 на завтра", { at: NOW + 5 * MINUTE });
    await w.run(NOW + 6 * MINUTE);
    expect(last()).toBe(moveNoItem(99));
    expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(0);
  });

  it("«перенеси встречу на пятницу»: одно подходящее дело переносится", async () => {
    const a = await w.create("завтра в 10 встреча с врачом");
    await w.create("завтра в 11 позвонить маме");
    w.discord.say(CH_BOT, OWNER, "перенеси встречу на пятницу", { at: NOW + 5 * MINUTE });
    await w.run(NOW + 6 * MINUTE);
    expect(w.occ(a.occId).next_fire_at).toBe(kyiv(2026, 11, 13, 9, 0));
    expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(2);
  });

  it("подходящих несколько: ничего не переносим, просим номер", async () => {
    const a = await w.create("завтра в 10 встреча с врачом");
    const b = await w.create("завтра в 11 встреча команды");
    w.discord.say(CH_BOT, OWNER, "перенеси встречу на пятницу", { at: NOW + 5 * MINUTE });
    await w.run(NOW + 6 * MINUTE);
    expect(w.occ(a.occId).state).toBe("planned");
    expect(w.occ(b.occId).state).toBe("planned");
    expect(last()).toContain(`#${a.itemId} Встреча с врачом`);
    expect(last()).toContain(`#${b.itemId} Встреча команды`);
    expect(last()).toContain("перенеси #номер");
    expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(2);
  });

  it("такого дела нет: фраза остаётся обычным делом, как раньше", async () => {
    await w.create("завтра в 11 позвонить маме");
    w.discord.say(CH_BOT, OWNER, "перенеси встречу на пятницу", { at: NOW + 5 * MINUTE });
    await w.run(NOW + 6 * MINUTE);
    const titles = w.d1.q<{ title: string }>("SELECT title FROM items ORDER BY id").map((x) => x.title);
    expect(titles).toHaveLength(2);
    expect(titles[1].toLowerCase()).toContain("перенеси встречу"); // время «на пятницу» ушло в срок, название — как написано
  });

  it("повторяющееся дело по названию: переносится только эта запись, ряд жив", async () => {
    const a = await w.create("каждый день в 10:00 выпить воду");
    w.discord.say(CH_BOT, OWNER, "перенеси воду на завтра в 18:00", { at: NOW + 5 * MINUTE });
    await w.run(NOW + 6 * MINUTE);
    expect(mains(a.itemId)).toEqual(["snoozed", "planned"]);
  });
});

describe("образы дня: выключатель и цвет карточки", () => {
  const has = (m: Voice, sit: Situation) => poolFor(m, sit).length > 0;
  const days = Array.from({ length: 60 }, (_, i) => `2026-11-${String((i % 28) + 1).padStart(2, "0")}-${i}`).map((_, i) => `2026-${i < 30 ? "10" : "11"}-${String((i % 28) + 1).padStart(2, "0")}`);

  it("по умолчанию образы дня включены; настройка day_voice = 0 выключает", () => {
    expect(readSettings([]).dayVoiceOn).toBe(true);
    expect(readSettings([{ key: "day_voice", value: "1" }]).dayVoiceOn).toBe(true);
    expect(readSettings([{ key: "day_voice", value: "0" }]).dayVoiceOn).toBe(false);
  });

  it("выключено: спокойная Хару всегда говорит настроением, никаких образов; включено: образы бывают", () => {
    const sits = ["reminder", "done", "greeting", "summary_morning"] as const;
    let tinted = 0;
    for (const d of days) {
      for (const sit of sits) {
        for (const mood of ["tired", "proud"] as const) {
          expect(effectiveMood({ mood, situation: sit, dayKey: d, itemId: 3, dayTint: false, has }), `${mood} ${sit} ${d}`).toBe(mood);
          if (effectiveMood({ mood, situation: sit, dayKey: d, itemId: 3, has }) !== mood) tinted++;
        }
      }
    }
    expect(tinted).toBeGreaterThan(20); // с включённым выключателем образы работают, как раньше
  });

  it("выключено: яндере на пропуске остаётся (это не образ дня, а настроение от пропусков)", () => {
    expect(effectiveMood({ mood: "yandere", situation: "missed", dayKey: days[0], itemId: 1, dayTint: false, has })).toBe("yandere");
    expect(effectiveMood({ mood: "yandere", situation: "reminder", dayKey: days[0], itemId: 1, dayTint: false, has })).toBe("tsundere");
  });

  it("цвет карточки: у образа дня свой, у настроения — прежний; голос важнее настроения движка", () => {
    expect(cardColor("tired")).toBe(MOOD_COLOR.tired);
    expect(cardColor("tired", "tired")).toBe(MOOD_COLOR.tired);
    expect(cardColor("tired", "tsundere")).toBe(MOOD_COLOR.tsundere); // ворчливый день: полоска ворчливой, а не усталой
    expect(cardColor("tired", "playful")).toBe(PERSONA_COLOR.playful);
    expect(cardColor("proud", "prim")).toBe(PERSONA_COLOR.prim);
    expect(cardColor("tired", "bright")).toBe(PERSONA_COLOR.bright);
    expect(new Set(Object.values(PERSONA_COLOR)).size).toBe(3);
    expect(Object.values(PERSONA_COLOR).some((c) => (Object.values(MOOD_COLOR) as number[]).includes(c))).toBe(false); // цвета образов не путаются с настроениями
  });

  it("maidEmbed и spriteCard красятся голосом; без голоса — по настроению, как раньше", () => {
    expect(maidEmbed({ mood: "tired", text: "а" }).color).toBe(MOOD_COLOR.tired);
    expect(maidEmbed({ mood: "tired", voice: "bright", text: "а" }).color).toBe(PERSONA_COLOR.bright);
    const origin = "https://meido.example.workers.dev";
    const card = spriteCard({ mood: "tired", voice: "playful", origin, sprite: true })!;
    expect(card[0].color).toBe(PERSONA_COLOR.playful);
    expect(card[0].thumbnail?.url).toBe(`${origin}/sprites/proud.jpg`); // у образов своих спрайтов нет: берём спрайт «гордой»
    expect(spriteCard({ mood: "tired", origin, sprite: true })![0].color).toBe(MOOD_COLOR.tired);
    expect(spriteCard({ mood: "tired", voice: "tsundere", origin, sprite: true })![0].thumbnail?.url).toBe(`${origin}/sprites/tsundere.jpg`);
  });

  it("/mood: при выключенных образах дня вместо «Образ дня» — строка про выключение", () => {
    const state = initialState(NOW, MOOD_CONFIG);
    expect(moodReport({ state, enabled: true, dayVoice: "playful" })).toContain("Образ дня:");
    const off = moodReport({ state, enabled: true, dayVoiceOff: true });
    expect(off).not.toContain("Образ дня:");
    expect(off).toContain("Образы дня выключены");
  });

  it("кнопка «Образы дня» в «Стиль речи» переключает настройку и остаётся на том же экране", async () => {
    const before = await click("mn:s:s");
    expect(JSON.stringify(before.data)).toContain("mn:tg:dv:s");
    expect(JSON.stringify(before.data)).toContain("Образы дня: вкл");
    const r = await click("mn:tg:dv:s");
    expect(w.d1.q("SELECT value FROM settings WHERE key = 'day_voice'")).toEqual([{ value: "0" }]);
    expect(JSON.stringify(r.data)).toContain("Образы дня: выкл");
    await click("mn:tg:dv:s");
    expect(w.d1.q("SELECT value FROM settings WHERE key = 'day_voice'")).toEqual([{ value: "1" }]);
  });

  it("в «Характер» на виду кнопок не прибавилось (правило кнопок): тумблер спрятан в «Стиль речи»", async () => {
    const r = await click("mn:s:c");
    expect(JSON.stringify(r.data)).not.toContain("mn:tg:dv");
  });
});
