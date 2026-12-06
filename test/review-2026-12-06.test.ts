// Ревью 2026-12-06: тесты на найденные ошибки (docs/REVIEW-2026-12-06.md). Все данные выдуманные, сети и настоящих ключей нет.
import { beforeEach, describe, expect, it } from "vitest";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { detectSecret } from "../src/secrets.ts";
import { type Recipe, nextOccurrence, startSeries } from "../src/recur.ts";
import { parseInput } from "../src/time/parse.ts";
import { MINUTE, wallOf } from "../src/time/tz.ts";
import worker, { type Env, INTERACTION_BODY_MAX } from "../src/worker.ts";
import { canon } from "../src/anime/tgReleases.ts";
import { decode } from "../src/water.ts";
import { FakeD1 } from "./d1shim.ts";
import { NOW, TZ, kyiv } from "./helpers.ts";
import { CH_BOT, OWNER, World } from "./world.ts";

const P = (text: string, now = NOW) => parseInput(text, { now, tz: TZ });

describe("F1: огромные числа во фразах не роняют разбор", () => {
  it("«через N дней/лет/минут» за пределами разумного — не исключение, срока нет (черновик «когда?»)", () => {
    for (const t of ["через 99999999999 дней позвонить", "через 99999999999999999999999 минут позвонить", "через 9999999999999999 минут позвонить", "через 99999999 недель позвонить", "через 1000000 месяцев позвонить"]) {
      const p = P(t);
      expect(p.due, t).toBeNull();
      expect(p.title, t).not.toBe("");
    }
  });

  it("«через 3 дня», «через 2 года» работают как раньше", () => {
    expect(P("через 3 дня позвонить").due).toBe(kyiv(2026, 11, 10, 12, 0));
    expect(P("через 2 года позвонить").due).toBe(kyiv(2028, 11, 7, 12, 0));
  });

  it("«заранее за 99999999999 дней» не даёт срок «заранее», который нельзя посчитать", () => {
    const p = P("завтра в 10 позвонить заранее за 99999999999 дней");
    expect(p.leadDays).toEqual([]);
    expect(P("завтра в 10 позвонить заранее за 3 дня").leadDays).toEqual([3]);
  });

  it("«каждые 999999999999 минут» — не повтор (а не срок за пределами календаря)", () => {
    const p = P("каждые 999999999999 минут плита");
    expect(p.recipe).toBeNull();
    expect(p.due === null || Number.isFinite(wallOf(p.due, TZ).y)).toBe(true);
  });

  it("обычные интервалы целы: «каждые 20 минут», «раз в 2 недели»", () => {
    expect(P("каждые 20 минут плита").recipe?.interval).toBe(20);
    expect(P("раз в 2 недели позвонить").recipe).toMatchObject({ freq: "weeks", interval: 2 });
  });
});

describe("F1: сообщение, на котором падает разбор, не блокирует приём", () => {
  let w: World;
  beforeEach(async () => {
    w = new World();
    await w.seed({ intake: true, settings: { summary_morning: "off", summary_evening: "off", weekly: "off" } });
  });

  it("плохое сообщение пропускается, следующее за ним записывается, указатель двигается", async () => {
    await w.run(NOW);
    w.discord.say(CH_BOT, OWNER, "через 99999999999 дней позвонить заранее за 99999999999 дней");
    w.discord.say(CH_BOT, OWNER, "завтра в 10 купить хлеб");
    const lastIncoming = w.discord.seq;
    await w.run(NOW + MINUTE);
    expect(w.d1.q<{ title: string }>("SELECT title FROM items").map((r) => r.title)).toContain("Купить хлеб");
    const before = w.d1.q("SELECT 1 FROM items").length;
    await w.run(NOW + 2 * MINUTE); // то же сообщение второй раз не берётся
    expect(w.d1.q("SELECT 1 FROM items").length).toBe(before);
    expect(w.d1.q<{ value: string }>("SELECT value FROM meta WHERE key = ?", `intake_last:${CH_BOT}`)[0].value).toBe(String(lastIncoming));
  });
});

describe("F2: распознавание секретов", () => {
  it("номер карты с числом сразу до или после (CVV, сумма) не пропускается", () => {
    expect(detectSecret("карта 4242 4242 4242 4242 123").kind).toBe("card");
    expect(detectSecret("оплатить 500 4242424242424242").kind).toBe("card");
    expect(detectSecret("4242 4242 4242 4242 12/26 123").kind).toBe("card");
  });

  it("ложных срабатываний не прибавилось: телефон, дата, перечень чисел, ИНН", () => {
    for (const t of ["позвонить 380501234567", "купить 1 2 3 4 5 6 7 8 9 10", "заплатить 1500 грн 2026 11 07", "ИНН 1234567890123 проверить", "забрать 4 посылки 12 ноября"]) {
      expect(detectSecret(t).secret, t).toBe(false);
    }
  });

  it("пароль после длинного тире (en dash) и после «：» не пропускается", () => {
    expect(detectSecret("пароль – Qw3rty!x7").kind).toBe("keyword");
    expect(detectSecret("пароль：Qw3rty!x7").kind).toBe("keyword");
    expect(detectSecret("password – hunter2024x").secret).toBe(true);
  });
});

describe("F3: «Итоги недели» в окне настроек не принимает слова вроде «constructor»", () => {
  let w: World;
  const submit = async (value: string) =>
    (await handleInteraction(
      { id: "1", type: 5, token: "t", application_id: "a", member: { user: { id: OWNER } }, data: { custom_id: "m_summ:mn:s", components: [{ type: 18, component: { type: 4, custom_id: "weekly", value } }] } } as Interaction,
      { repo: w.repo(), api: w.discord, now: NOW, env: {}, defer: () => undefined },
    )) as { type: number; data: { content?: string; flags?: number } };
  beforeEach(async () => {
    w = new World();
    await w.seed({ today: true, intake: true });
  });

  it("мусорное слово — отказ простыми словами, настройка не записывается", async () => {
    for (const bad of ["constructor 19:00", "__proto__ 19:00", "toString 19:00", "hasOwnProperty 20:00"]) {
      const r = await submit(bad);
      expect(r.data.flags, bad).toBe(64);
      expect(r.data.content, bad).toContain("Итоги недели");
    }
    expect(w.d1.q("SELECT value FROM settings WHERE key = 'weekly'")).toEqual([]);
  });

  it("«воскресенье 19:00» принимается", async () => {
    const r = await submit("воскресенье 19:00");
    expect(r.type).toBe(7);
    expect(w.d1.q("SELECT value FROM settings WHERE key = 'weekly'")).toEqual([{ value: "7@19:00" }]);
  });
});

describe("F4: «каждый месяц в 9:00» — это время, а не 9-е число", () => {
  it("время после «в» остаётся временем; число месяца — только с «-го», «числа» или без «в»", () => {
    const a = P("каждый месяц в 9:00 оплатить");
    expect(a.recipe).toMatchObject({ freq: "months", at: { h: 9, mi: 0 } });
    expect(a.recipe?.monthDay).toBeUndefined();
    expect(a.title).toBe("Оплатить");
    const b = P("каждый месяц в 10:30 платить");
    expect(b.recipe?.at).toEqual({ h: 10, mi: 30 });
    expect(b.title).toBe("Платить");
    const c = P("каждый месяц в 9 утра оплатить");
    expect(c.recipe?.at).toEqual({ h: 9, mi: 0 });
    expect(c.recipe?.monthDay).toBeUndefined();
  });

  it("прежние формы не сломаны", () => {
    expect(P("каждый месяц 20-го оплатить ФОП").recipe).toMatchObject({ monthDay: 20 });
    expect(P("каждый месяц 15 оплатить").recipe).toMatchObject({ monthDay: 15 });
    expect(P("каждый месяц на 5 оплатить").recipe).toMatchObject({ monthDay: 5 });
    expect(P("каждый месяц в 15-го числа оплатить").recipe).toMatchObject({ monthDay: 15 });
    expect(P("ежемесячно 7 оплатить в 18:30").recipe).toMatchObject({ monthDay: 7, at: { h: 18, mi: 30 } });
  });
});

describe("F5: «каждый месяц» / «каждый год», заведённые 29-31 числа, не уезжают на 28-е", () => {
  const seq = (r: Recipe, from: number, n: number): string[] => {
    const out: string[] = [];
    let t = from;
    for (let i = 0; i < n; i++) {
      const next = nextOccurrence(r, t, TZ);
      if (next === null) break;
      const w = wallOf(next, TZ);
      out.push(`${w.y}-${w.mo}-${w.d}`);
      t = next;
    }
    return out;
  };

  it("31 января вечером «каждый месяц» (время уже прошло): 28 февраля, потом 31 марта, 30 апреля, 31 мая", () => {
    const p = P("каждый месяц оплатить", kyiv(2026, 1, 31, 20, 0));
    expect(wallOf(p.due!, TZ)).toMatchObject({ mo: 2, d: 28 });
    expect(seq(p.recipe!, p.due!, 3)).toEqual(["2026-3-31", "2026-4-30", "2026-5-31"]);
  });

  it("«каждый квартал» от 31 января (первое — 28 февраля): дальше 31 мая и 31 августа", () => {
    const p = P("каждый квартал оплатить", kyiv(2026, 1, 31, 20, 0));
    expect(seq(p.recipe!, p.due!, 2)).toEqual(["2026-5-31", "2026-8-31"]);
  });

  it("«каждый год» от 29 февраля 2028 вечером: 28 февраля 2029 и далее, 29 февраля 2032", () => {
    const p = P("каждый год оплатить", kyiv(2028, 2, 29, 20, 0));
    expect(wallOf(p.due!, TZ)).toMatchObject({ y: 2029, mo: 2, d: 28 });
    expect(seq(p.recipe!, p.due!, 4)).toEqual(["2030-2-28", "2031-2-28", "2032-2-29", "2033-2-28"]);
  });

  it("startSeries: рецепт «каждый месяц» без числа получает число заведения только когда оно больше 28", () => {
    const draft = { freq: "months" as const, interval: 1, at: { h: 9, mi: 0 } };
    expect(startSeries(draft, kyiv(2026, 5, 15, 20, 0), TZ)!.recipe.monthDay).toBeUndefined();
    expect(startSeries(draft, kyiv(2026, 1, 31, 20, 0), TZ)!.recipe.monthDay).toBe(31);
  });
});

describe("упоминания: название дела с @everyone и ролью никого не пингует нигде", () => {
  it("за сутки работы cron (напоминания, лестница, сводки) каждое сообщение бота несёт allowed_mentions без everyone и ролей", async () => {
    const w = new World();
    await w.seed({ today: true, intake: true });
    const start = kyiv(2026, 11, 7, 7, 0);
    await w.create("сегодня в 9:30 @everyone <@&555> @here позвонить <@777>", start);
    await w.create("каждый день в 10:00 @everyone зарядка", start);
    for (let t = start; t < start + 15 * 60 * MINUTE; t += MINUTE) await w.run(t);
    const bodies = [...w.discord.posted.map((p) => p.body), ...w.discord.edits.map((e) => e.body)];
    expect(bodies.length).toBeGreaterThan(3);
    for (const b of bodies) {
      const am = b.allowed_mentions;
      expect(am, JSON.stringify(b).slice(0, 120)).toBeDefined();
      expect(am!.parse ?? []).not.toContain("everyone");
      expect(am!.parse ?? []).not.toContain("roles");
      expect(am!.users ?? [OWNER]).toEqual([OWNER]);
    }
  });
});

describe("F7: очень длинный вставленный текст не делает напоминание, которое Discord не примет", () => {
  it("название ужимается, целый текст остаётся в пояснении; «Записано» и напоминание короче 2000 знаков", async () => {
    const w = new World();
    await w.seed({ today: true, intake: true, settings: { summary_morning: "off", summary_evening: "off", weekly: "off" } });
    const long = `завтра в 10 ${"очень длинное слово ".repeat(190)}`; // около 3800 знаков
    await w.run(NOW);
    w.discord.say(CH_BOT, OWNER, long);
    await w.run(NOW + MINUTE);
    const item = w.d1.q<{ title: string; body: string | null }>("SELECT title, body FROM items")[0];
    expect(item.title.length).toBeLessThanOrEqual(300);
    expect(item.body ?? "").toContain("очень длинное слово очень длинное слово");
    const confirm = w.discord.live(CH_BOT)[0].body.content!;
    expect(confirm.length).toBeLessThan(2000);
    // само напоминание
    const fireAt = kyiv(2026, 11, 8, 10, 0);
    await w.run(fireAt);
    const sent = w.discord.posted.filter((p) => p.channel === "100");
    expect(sent.length).toBeGreaterThan(0);
    for (const p of sent) expect((p.body.content ?? "").length).toBeLessThan(2000);
  });

  it("короткие названия не меняются", async () => {
    const w = new World();
    await w.seed({ today: true });
    await w.create("завтра в 10 купить хлеб");
    expect(w.d1.q("SELECT title, body FROM items")).toEqual([{ title: "Купить хлеб", body: null }]);
  });
});

describe("F8: /interactions не читает огромное тело до проверки подписи", () => {
  const env = { DB: new FakeD1().asD1, DISCORD_PUBLIC_KEY: "00".repeat(32), DISCORD_BOT_TOKEN: "t", OWNER_ID: OWNER } as unknown as Env;
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext;
  const req = (body: string, headers: Record<string, string> = {}) =>
    new Request("https://meido.example/interactions", { method: "POST", body, headers: { "x-signature-ed25519": "00".repeat(64), "x-signature-timestamp": "1", ...headers } });

  it("заявленный размер больше предела — 413; настоящая неподписанная мелочь — по-прежнему 401", async () => {
    expect((await worker.fetch(req("{}", { "content-length": String(INTERACTION_BODY_MAX + 1) }), env, ctx)).status).toBe(413);
    expect((await worker.fetch(req("x".repeat(INTERACTION_BODY_MAX + 1)), env, ctx)).status).toBe(413);
    expect((await worker.fetch(req('{"type":1}'), env, ctx)).status).toBe(401);
  });
});

describe("F6: слова из чужих лент не находят свойства Object.prototype", () => {
  it("«&constructor;» в ленте остаётся как есть", () => {
    expect(decode("a &constructor; b &amp; c &toString; d")).toBe("a &constructor; b & c &toString; d");
  });

  it("название, оканчивающееся словом «constructor», не получает «номер сезона» из прототипа", () => {
    const c = canon("Gundam Constructor");
    expect(c.season).toBeNull();
    expect(c.stems.join(" ")).toContain("const");
    expect(canon("Фрирен III").season).toBe(3);
  });
});
