// Reply на ответ слэш-команды (/remind, /every): можно ли ответить «готово / на час / отмени».
// Итог разбора 2026-12-06: ответ команды виден всем (значит, Reply возможен) только в канале «бот» и в личке; в остальных местах он
// «видимый только вам» (flags 64), а на такие сообщения Discord Reply не даёт вообще. Id сообщения бот не запрашивает: в тексте «Записано …» и
// «когда напомнить?» стоит «#N» — по нему `handleReply` находит дело (ноль лишних запросов к Discord).
import { beforeEach, describe, expect, it } from "vitest";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { MINUTE } from "../src/time/tz.ts";
import { NOW, kyiv } from "./helpers.ts";
import { CH_BOT, OWNER, World } from "./world.ts";

type R = { type: number; data?: any };

let w: World;
let seq = 0;

async function slash(name: string, text: string, channel: string): Promise<R> {
  const pending: Promise<unknown>[] = [];
  const r = await handleInteraction(
    {
      id: String(++seq),
      token: "tok",
      application_id: "app1",
      guild_id: "g1",
      channel_id: channel,
      member: { user: { id: OWNER } },
      type: 2,
      data: { name, type: 1, options: [{ name: "text", value: text }] },
    } as Interaction,
    { repo: w.repo(), api: w.discord, now: NOW, env: {}, defer: (p) => void pending.push(p) },
  );
  await Promise.all(pending);
  return r as R;
}

beforeEach(async () => {
  w = new World();
  await w.seed({ intake: true, settings: { summary_morning: "off", summary_evening: "off", weekly: "off" } });
});

describe("/remind: где ответ можно «ответить» (Reply)", () => {
  it("в канале «бот» ответ виден всем и содержит «#N»; в другом канале он «только вам» — Reply там невозможен", async () => {
    const pub = await slash("remind", "завтра в 10 позвонить маме", CH_BOT);
    expect(pub.type).toBe(4);
    expect(pub.data.flags).toBeUndefined();
    expect(pub.data.content).toMatch(/· #\d+/);
    const priv = await slash("remind", "завтра в 11 купить хлеб", "c-other");
    expect(priv.data.flags).toBe(64);
  });

  it("«отмени» ответом на «Записано» от /remind в канале «бот» отменяет дело (без нового дела «Отмени»)", async () => {
    const pub = await slash("remind", "завтра в 10 позвонить маме", CH_BOT);
    await w.run(NOW);
    w.discord.say(CH_BOT, OWNER, "отмени", { ref: "slash-msg-1", refText: pub.data.content, at: NOW + MINUTE });
    await w.run(NOW + 2 * MINUTE);
    expect(await w.repo().openMain(10)).toHaveLength(0);
    expect(w.discord.live(CH_BOT).at(-1)!.body.content).toContain("Отменено: **Позвонить маме**");
  });

  it("«завтра 10:30» ответом на «Записано» от /every (повторяющееся дело переносится, серия остаётся)", async () => {
    const pub = await slash("every", "каждый день в 9 таблетки", CH_BOT);
    expect(pub.data.content).toMatch(/· #\d+/);
    await w.run(NOW);
    w.discord.say(CH_BOT, OWNER, "завтра 10:30", { ref: "slash-msg-2", refText: pub.data.content, at: NOW + MINUTE });
    await w.run(NOW + 2 * MINUTE);
    // «Отложить» повторяющегося дела не обрывает серию: откладывается текущее, следующее повторение остаётся
    const open = await w.repo().openMain(10);
    expect(open.map((o) => o.state).sort()).toEqual(["planned", "snoozed"]);
    expect(open.find((o) => o.state === "snoozed")!.next_fire_at).toBe(kyiv(2026, 11, 8, 10, 30));
  });

  it("без срока (/remind «подумать про отпуск»): «когда напомнить? · #N», ответ «завтра 10:30» назначает время", async () => {
    const pub = await slash("remind", "подумать про отпуск", CH_BOT);
    expect(pub.data.content).toMatch(/когда напомнить\?.* · #\d+/);
    await w.run(NOW);
    w.discord.say(CH_BOT, OWNER, "завтра 10:30", { ref: "slash-msg-3", refText: pub.data.content, at: NOW + MINUTE });
    await w.run(NOW + 2 * MINUTE);
    const open = await w.repo().openMain(10);
    expect(open).toHaveLength(1);
    expect(open[0].state).toBe("planned");
  });
});

describe("Reply на сообщение дела, которое уже закрыто", () => {
  it("«готово» ответом на «Записано … · #N» закрытого дела не заводит новое дело «Готово»", async () => {
    const pub = await slash("remind", "завтра в 10 позвонить маме", CH_BOT);
    await w.run(NOW);
    w.discord.say(CH_BOT, OWNER, "отмени", { ref: "slash-msg-5", refText: pub.data.content, at: NOW + MINUTE });
    await w.run(NOW + 2 * MINUTE);
    w.discord.say(CH_BOT, OWNER, "готово", { ref: "slash-msg-5", refText: pub.data.content, at: NOW + 3 * MINUTE });
    await w.run(NOW + 4 * MINUTE);
    expect(await w.repo().openMain(10)).toHaveLength(0);
    expect(w.discord.live(CH_BOT).at(-1)!.body.content).toBe("Это дело уже закрыто.");
  });

  it("обычный текст в ответ на сообщение закрытого дела — по-прежнему новое дело", async () => {
    const pub = await slash("remind", "завтра в 10 позвонить маме", CH_BOT);
    await w.run(NOW);
    w.discord.say(CH_BOT, OWNER, "отмени", { ref: "slash-msg-6", refText: pub.data.content, at: NOW + MINUTE });
    await w.run(NOW + 2 * MINUTE);
    w.discord.say(CH_BOT, OWNER, "купить хлеб", { ref: "slash-msg-6", refText: pub.data.content, at: NOW + 3 * MINUTE });
    await w.run(NOW + 4 * MINUTE);
    expect((await w.repo().openMain(10)).map((o) => o.title)).toEqual(["Купить хлеб"]);
  });
});
