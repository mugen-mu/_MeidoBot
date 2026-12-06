// Остаток зарядной станции от ПК (Teiden): POST /power/<ключ записи>/pc, строка в «Света нет», пороги 30/20/10, «нет данных от ПК».
import { beforeEach, describe, expect, it } from "vitest";
import { setMeta } from "../src/db/repo.ts";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { PC_STALE_MS, parsePcBody } from "../src/pcReport.ts";
import { handlePower } from "../src/power.ts";
import { MINUTE } from "../src/time/tz.ts";
import { kyiv } from "./helpers.ts";
import { CH_REMIND, OWNER, World } from "./world.ts";

const KEY = "0123456789abcdef0123456789abcdef"; // ключ телефона
const READ = "fedcba9876543210fedcba9876543210";
const WRITE = "aaaabbbbccccddddeeeeffff00001111";
const T0 = kyiv(2026, 11, 7, 17, 42); // «света нет с 17:42»

let w: World;
beforeEach(async () => {
  w = new World();
  await w.seed();
  await w.repo().exec([setMeta("power_key", KEY), setMeta("power_read_key", READ), setMeta("pc_write_key", WRITE)]);
});

const deps = (now: number) => ({ repo: w.repo(), api: w.discord, now, ownerId: OWNER });
const signal = (state: "on" | "off", now: number) => handlePower(new Request(`https://meido.example.workers.dev/power/${KEY}/${state}`), deps(now));
const body = (percent: number, over: Record<string, unknown> = {}) => JSON.stringify({ v: 1, percent, etaMin: 160, watts: 185, profile: "station", outageSince: T0, ts: 1, ...over });
const send = (now: number, text: string, key = WRITE, init: RequestInit = { method: "POST" }) =>
  handlePower(new Request(`https://meido.example.workers.dev/power/${key}/pc`, { ...init, body: init.method === "POST" ? text : undefined }), deps(now));
const meta = async () => (await w.repo().loadConfig()).meta;
const remind = () => w.discord.posted.filter((p) => p.channel === CH_REMIND);
const texts = () => remind().map((p) => String(p.body.content));

/** свет пропал в T0, бот сообщил «Света нет» (cron на второй минуте) */
async function outage(): Promise<void> {
  await signal("off", T0);
  await w.run(T0 + 2 * MINUTE);
}

describe("адрес записи: ключи, метод, тело", () => {
  it("неверный ключ, ключ датчика, ключ чтения, нет ключа записи — 401; ничего не запоминается", async () => {
    for (const k of ["wrong", WRITE.slice(0, -1), KEY, READ]) {
      const r = await send(T0, body(50), k);
      expect(r.status).toBe(401);
      expect(await r.text()).toBe("unauthorized");
    }
    const fresh = new World();
    await fresh.seed();
    const r = await handlePower(new Request(`https://x.dev/power/${WRITE}/pc`, { method: "POST", body: body(50) }), { repo: fresh.repo(), api: fresh.discord, now: T0, ownerId: OWNER });
    expect(r.status).toBe(401);
    expect((await meta()).get("pc_report")).toBeUndefined();
  });

  it("ключ записи не открывает /on, /off и /state", async () => {
    for (const p of ["off", "on", "state"]) {
      const r = await handlePower(new Request(`https://x.dev/power/${WRITE}/${p}`), deps(T0));
      expect(r.status).toBe(401);
    }
  });

  it("только POST (GET и другие — 405, после проверки ключа); робот предпросмотра — 403", async () => {
    expect((await send(T0, "", WRITE, { method: "GET" })).status).toBe(405);
    expect((await send(T0, "", WRITE, { method: "PUT" })).status).toBe(405);
    expect((await send(T0, "", "bad", { method: "GET" })).status).toBe(401);
    const bot = await handlePower(new Request(`https://x.dev/power/${WRITE}/pc`, { method: "POST", body: body(50), headers: { "user-agent": "Slackbot-LinkExpanding 1.0" } }), deps(T0));
    expect(bot.status).toBe(403);
  });

  it("неверное тело — 400, слишком большое — 413", async () => {
    for (const bad of [
      "",
      "not json",
      "[]",
      body(50, { v: 2 }),
      body(-1),
      body(101),
      body(50, { percent: "50" }),
      body(50, { etaMin: -5 }),
      body(50, { etaMin: "x" }),
      body(50, { watts: -1 }),
      body(50, { profile: "Station!" }),
      body(50, { profile: 5 }),
      body(50, { percent: "" }),
      body(50, { percent: true }),
    ])
      expect((await send(T0, bad)).status, bad).toBe(400);
    expect((await send(T0, body(50, { pad: "x".repeat(3000) }))).status).toBe(413);
    expect((await meta()).get("pc_report")).toBeUndefined();
  });

  it("принимает отчёт без etaMin и watts (null); лишние поля игнорируются; ответ 200 json с now", async () => {
    const r = await send(T0, JSON.stringify({ v: 1, percent: 58.4, profile: "station", extra: 1 }));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("application/json");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ ok: true, now: T0 });
    expect(parsePcBody(JSON.stringify({ v: 1, percent: 58.4, profile: "station" }), 5)).toEqual({ percent: 58.4, etaMin: null, watts: null, profile: "station", rx: 5 });
  });
});

describe("строка «ПК на станции» в сообщении «Света нет»", () => {
  it("света есть или не было сигнала: отчёт запоминается, в Discord ничего не уходит", async () => {
    expect((await send(T0, body(20))).status).toBe(200);
    expect(JSON.parse((await meta()).get("pc_report") as string)).toMatchObject({ percent: 20, profile: "station", rx: T0 });
    await signal("on", T0 + MINUTE);
    await send(T0 + 2 * MINUTE, body(10));
    expect(w.discord.posted).toHaveLength(0);
    expect(w.discord.edits).toHaveLength(0);
  });

  it("отчёт после «Света нет»: то же сообщение правится, упоминание не пингует второй раз; раз в 10 минут, не чаще", async () => {
    await outage();
    expect(texts()).toEqual([`<@${OWNER}> Света нет с 17:42`]);
    const id = remind()[0].id;

    await send(T0 + 3 * MINUTE, body(58));
    expect(w.discord.edits).toHaveLength(1);
    expect(w.discord.edits[0]).toMatchObject({ channel: CH_REMIND, id });
    expect(w.discord.edits[0].body.content).toBe(`<@${OWNER}> Света нет с 17:42\nПК на станции: 58 %, хватит до ~20:25`);
    expect(w.discord.edits[0].body.allowed_mentions).toEqual({ parse: [] });
    // правка меняет только текст: цветная карточка «Свет отключили» остаётся на месте (в правке поля embeds нет — Discord его не трогает)
    expect(remind()[0].body.embeds).toHaveLength(1);
    expect(w.discord.edits[0].body.embeds).toBeUndefined();

    await send(T0 + 5 * MINUTE, body(57)); // слишком рано
    await send(T0 + 12 * MINUTE, body(56)); // 9 минут после правки
    expect(w.discord.edits).toHaveLength(1);
    await send(T0 + 14 * MINUTE, body(55, { etaMin: 120 })); // 11 минут после правки
    expect(w.discord.edits).toHaveLength(2);
    expect(w.discord.edits[1].body.content).toBe(`<@${OWNER}> Света нет с 17:42\nПК на станции: 55 %, хватит до ~19:56`);
    expect(remind()).toHaveLength(1); // ни одного нового сообщения
  });

  it("отчёт пришёл раньше, чем ушло «Света нет»: строка уже в самом сообщении, правки нет", async () => {
    await signal("off", T0);
    await send(T0 + 20_000, body(61, { etaMin: 100 }));
    await w.run(T0 + 2 * MINUTE);
    expect(texts()).toEqual([`<@${OWNER}> Света нет с 17:42\nПК на станции: 61 %, хватит до ~19:22`]);
    await send(T0 + 3 * MINUTE, body(60));
    expect(w.discord.edits).toHaveLength(0);
    await send(T0 + 13 * MINUTE, body(59));
    expect(w.discord.edits).toHaveLength(1);
  });

  it("ПК не на станции (профиль grid): строка не появляется", async () => {
    await outage();
    await send(T0 + 3 * MINUTE, body(80, { profile: "grid" }));
    expect(w.discord.edits).toHaveLength(0);
    expect(remind()).toHaveLength(1);
  });

  it("лестница Teiden: eco и survival тоже «на станции»; название профиля в строке; пороги и «нет данных» работают", async () => {
    await outage();
    await send(T0 + 3 * MINUTE, body(58)); // station
    expect(w.discord.edits[0].body.content).toBe(`<@${OWNER}> Света нет с 17:42
ПК на станции: 58 %, хватит до ~20:25`);
    await send(T0 + 14 * MINUTE, body(18, { profile: "eco", etaMin: 40 }));
    expect(texts()[1]).toContain("Станция разряжается: осталось около 18 %"); // порог 20 (и 30)
    expect(w.discord.edits[1].body.content).toBe(`<@${OWNER}> Света нет с 17:42
ПК на станции (Eco): 18 %, хватит до ~18:36`);
    await send(T0 + 15 * MINUTE, body(9, { profile: "survival", etaMin: 15 }));
    expect(texts()[2]).toContain("Станция почти разряжена: осталось около 9 %");
    await w.run(T0 + 15 * MINUTE + PC_STALE_MS + MINUTE); // survival замолчал
    expect(w.discord.edits.at(-1)?.body.content).toBe(`<@${OWNER}> Света нет с 17:42
ПК на станции: нет данных от ПК с 17:57`);
    expect((await meta()).get("pc_nodata")).toBe("1");
  });

  it("etaMin неизвестен: строка без «хватит до»", async () => {
    await outage();
    await send(T0 + 3 * MINUTE, body(58, { etaMin: null }));
    expect(w.discord.edits[0].body.content).toBe(`<@${OWNER}> Света нет с 17:42\nПК на станции: 58 %`);
  });
});

describe("пороги 30 / 20 / 10 %", () => {
  it("каждый порог — одно отдельное сообщение с упоминанием за отключение; выше порога — тишина", async () => {
    await outage();
    await send(T0 + 3 * MINUTE, body(40));
    await send(T0 + 4 * MINUTE, body(31));
    expect(remind()).toHaveLength(1);

    await send(T0 + 5 * MINUTE, body(30, { etaMin: 60 }));
    expect(remind()).toHaveLength(2);
    expect(texts()[1]).toBe(`<@${OWNER}> Станция разряжается: осталось около 30 %, ПК хватит до ~18:47`);
    expect(remind()[1].body.allowed_mentions).toEqual({ users: [OWNER] });
    await send(T0 + 6 * MINUTE, body(29));
    await send(T0 + 7 * MINUTE, body(25));
    expect(remind()).toHaveLength(2); // тот же порог второй раз не пишется

    await send(T0 + 8 * MINUTE, body(19));
    expect(texts()[2]).toContain("осталось около 19 %");
    await send(T0 + 9 * MINUTE, body(9));
    expect(texts()[3]).toContain("Станция почти разряжена: осталось около 9 %");
    await send(T0 + 10 * MINUTE, body(3));
    expect(remind()).toHaveLength(4);
    expect(remind().every((p) => p.channel === CH_REMIND)).toBe(true);
  });

  it("первый отчёт сразу ниже нескольких порогов (18 %): одно сообщение, а не три; выше-порог 30 тоже закрыт", async () => {
    await outage();
    await send(T0 + 3 * MINUTE, body(18));
    expect(remind()).toHaveLength(2);
    await send(T0 + 4 * MINUTE, body(17));
    await send(T0 + 5 * MINUTE, body(12));
    expect(remind()).toHaveLength(2);
    await send(T0 + 6 * MINUTE, body(8));
    expect(remind()).toHaveLength(3);
  });

  it("новое отключение: пороги считаются заново", async () => {
    await outage();
    await send(T0 + 3 * MINUTE, body(25));
    expect(remind()).toHaveLength(2);
    await signal("on", T0 + 30 * MINUTE);
    const T1 = T0 + 3 * 60 * MINUTE;
    await signal("off", T1);
    await w.run(T1 + 2 * MINUTE);
    await send(T1 + 3 * MINUTE, body(25));
    expect(texts().filter((t) => t.includes("Станция разряжается"))).toHaveLength(2);
  });

  it("не удалось отправить в Discord: 502, порог не отмечен — следующий отчёт отправит", async () => {
    await outage();
    w.discord.failPost = { status: 500, times: 1 };
    const r = await send(T0 + 3 * MINUTE, body(25));
    expect(r.status).toBe(502);
    expect(remind()).toHaveLength(1);
    expect((await meta()).get("pc_report")).toContain('"percent":25');
    expect((await send(T0 + 4 * MINUTE, body(24))).status).toBe(200);
    expect(remind()).toHaveLength(2);
  });
});

describe("«нет данных от ПК» и возвращение света", () => {
  it("отчётов нет больше 15 минут: строка «нет данных от ПК с …» один раз, старые цифры не остаются; новый отчёт возвращает цифры сразу", async () => {
    await outage();
    await send(T0 + 3 * MINUTE, body(58));
    await w.run(T0 + 3 * MINUTE + PC_STALE_MS); // ровно 15 минут: ещё рано
    expect(w.discord.edits).toHaveLength(1);
    await w.run(T0 + 3 * MINUTE + PC_STALE_MS + MINUTE);
    expect(w.discord.edits).toHaveLength(2);
    expect(w.discord.edits[1].body.content).toBe(`<@${OWNER}> Света нет с 17:42\nПК на станции: нет данных от ПК с 17:45`);
    expect(String(w.discord.edits[1].body.content)).not.toContain("58");
    await w.run(T0 + 3 * MINUTE + PC_STALE_MS + 2 * MINUTE);
    expect(w.discord.edits).toHaveLength(2); // не чаще одного раза

    await send(T0 + 25 * MINUTE, body(40));
    expect(w.discord.edits).toHaveLength(3);
    expect(w.discord.edits[2].body.content).toContain("ПК на станции: 40 %");
  });

  it("ПК вообще ничего не присылал: строка не появляется и «нет данных» не пишется", async () => {
    await outage();
    await w.run(T0 + 40 * MINUTE);
    expect(w.discord.edits).toHaveLength(0);
    expect(texts()).toEqual([`<@${OWNER}> Света нет с 17:42`]);
  });

  it("отчёт после возвращения света (до получаса): итог дописан в то же сообщение один раз; позже — нет", async () => {
    await outage();
    await send(T0 + 3 * MINUTE, body(58));
    await signal("on", T0 + 20 * MINUTE);
    await send(T0 + 21 * MINUTE, body(52, { profile: "grid", etaMin: null }));
    expect(w.discord.edits).toHaveLength(2);
    expect(w.discord.edits[1].body.content).toBe(`<@${OWNER}> Света нет с 17:42\nПК работал от станции, осталось около 52 %`);
    await send(T0 + 22 * MINUTE, body(51, { profile: "grid" }));
    expect(w.discord.edits).toHaveLength(2);
    expect(w.discord.posted.filter((p) => p.channel === CH_REMIND).map((p) => String(p.body.content)).some((t) => t.includes("Станция"))).toBe(false);
  });

  it("отчёт через час после света ничего не правит", async () => {
    await outage();
    await signal("on", T0 + 20 * MINUTE);
    await send(T0 + 90 * MINUTE, body(52, { profile: "grid" }));
    expect(w.discord.edits).toHaveLength(0);
  });
});

describe("команда со ссылками: ключ записи", () => {
  async function power(reset = false) {
    return (await handleInteraction(
      { id: "1", token: "t", application_id: "app", guild_id: "g", channel_id: "c", member: { user: { id: OWNER } }, type: 2, data: { name: "power", type: 1, options: reset ? [{ name: "reset", value: true }] : [] } } as unknown as Interaction,
      { repo: w.repo(), api: w.discord, now: T0, env: { origin: "https://meido.example.workers.dev" }, defer: () => undefined },
    )) as { data: { content: string; flags?: number } };
  }

  it("создаётся при первом показе, у уже настроенного датчика ключи телефона и чтения не меняются; адрес только хозяину", async () => {
    const fresh = new World();
    await fresh.seed();
    w = fresh;
    await w.repo().exec([setMeta("power_key", KEY), setMeta("power_read_key", READ)]); // 0.1.1: ключа записи ещё нет
    const a = await power();
    expect(a.data.flags).toBe(68);
    const m = await meta();
    expect(m.get("power_key")).toBe(KEY);
    expect(m.get("power_read_key")).toBe(READ);
    const wk = m.get("pc_write_key") as string;
    expect(wk).toMatch(/^[0-9a-f]{32}$/);
    expect(new Set([KEY, READ, wk]).size).toBe(3);
    expect(a.data.content).toContain(`https://meido.example.workers.dev/power/${wk}/pc`);
    await power();
    expect((await meta()).get("pc_write_key")).toBe(wk);
  });

  it("«Новый ключ» меняет все три: старый адрес записи — 401", async () => {
    await power(true);
    const m = await meta();
    expect(m.get("pc_write_key")).not.toBe(WRITE);
    expect((await send(T0, body(50))).status).toBe(401);
    expect((await send(T0, body(50), m.get("pc_write_key") as string)).status).toBe(200);
  });
});

describe("ключ записи не попадает в журнал и сообщения", () => {
  it("ни в события, ни в сообщения канала", async () => {
    await outage();
    await send(T0 + 3 * MINUTE, body(25));
    await w.run(T0 + 30 * MINUTE);
    expect(JSON.stringify(w.d1.q("SELECT detail FROM events"))).not.toContain(WRITE);
    expect(JSON.stringify(w.discord.posted)).not.toContain(WRITE);
    expect(JSON.stringify(w.discord.edits)).not.toContain(WRITE);
  });
});
