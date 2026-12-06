// Пульс телефона (/power/<ключ датчика>/ping, поле seen у /state) и отчёт ПК без процента (percent необязателен).
import { beforeEach, describe, expect, it } from "vitest";
import { setMeta } from "../src/db/repo.ts";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { parsePcBody, pcFinalLine, pcLine, readPcReport } from "../src/pcReport.ts";
import { handlePower, readPowerSeen } from "../src/power.ts";
import { MINUTE } from "../src/time/tz.ts";
import { kyiv } from "./helpers.ts";
import { CH_REMIND, OWNER, World } from "./world.ts";

const KEY = "0123456789abcdef0123456789abcdef"; // ключ датчика
const READ = "fedcba9876543210fedcba9876543210";
const WRITE = "aaaabbbbccccddddeeeeffff00001111";
const T0 = kyiv(2026, 11, 7, 17, 42);

let w: World;
beforeEach(async () => {
  w = new World();
  await w.seed();
  await w.repo().exec([setMeta("power_key", KEY), setMeta("power_read_key", READ), setMeta("pc_write_key", WRITE)]);
});

const deps = (now: number) => ({ repo: w.repo(), api: w.discord, now, ownerId: OWNER });
const call = (path: string, now: number, init?: RequestInit) => handlePower(new Request(`https://meido.example.workers.dev/power/${path}`, init), deps(now));
const meta = async () => (await w.repo().loadConfig()).meta;
const state = async (now: number) => (await call(`${READ}/state`, now)).json() as Promise<{ state: string | null; since: number; now: number; seen: number | null }>;
const remind = () => w.discord.posted.filter((p) => p.channel === CH_REMIND);

describe("пульс телефона: /power/<ключ датчика>/ping", () => {
  it("запоминает время по часам сервера, отвечает коротким ok, ничего не объявляет и не пишет в журнал событий", async () => {
    const events = w.d1.q("SELECT id FROM events").length;
    const r = await call(`${KEY}/ping`, T0);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("ok");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(readPowerSeen(await meta())).toBe(T0);
    await call(`${KEY}/ping`, T0 + 15 * MINUTE, { method: "POST" });
    expect(readPowerSeen(await meta())).toBe(T0 + 15 * MINUTE);
    expect(w.d1.q("SELECT id FROM events").length).toBe(events);
    expect(w.discord.posted).toHaveLength(0);
    expect(w.discord.edits).toHaveLength(0);
  });

  it("не меняет состояние света: ни state, ни since, ни power_announced", async () => {
    await call(`${KEY}/off`, T0);
    const keep = (m: Map<string, string>) => ["power_state", "power_since", "power_announced"].map((k) => m.get(k));
    const before = keep(await meta());
    await call(`${KEY}/ping`, T0 + 5 * MINUTE);
    expect(keep(await meta())).toEqual(before);
    await w.run(T0 + 2 * MINUTE);
    const posted = remind().length;
    await call(`${KEY}/ping`, T0 + 30 * MINUTE);
    expect(remind()).toHaveLength(posted);
  });

  it("неверный ключ, ключ чтения и ключ записи — 401, время не запоминается; ключа датчика в базе нет — 401", async () => {
    for (const k of ["wrong", KEY.slice(0, -1), READ, WRITE]) {
      const r = await call(`${k}/ping`, T0);
      expect(r.status).toBe(401);
      expect(await r.text()).toBe("unauthorized");
    }
    expect(readPowerSeen(await meta())).toBeNull();
    const fresh = new World();
    await fresh.seed();
    const r = await handlePower(new Request(`https://x.dev/power/${KEY}/ping`), { repo: fresh.repo(), api: fresh.discord, now: T0, ownerId: OWNER });
    expect(r.status).toBe(401);
  });

  it("чужой метод — 405, робот предпросмотра ссылок — 403 (время не запоминается), лишний сегмент пути — 404", async () => {
    expect((await call(`${KEY}/ping`, T0, { method: "PUT" })).status).toBe(405);
    expect((await call(`${KEY}/ping`, T0, { headers: { "user-agent": "Slackbot-LinkExpanding 1.0" } })).status).toBe(403);
    expect((await call(`${KEY}/ping/x`, T0)).status).toBe(404);
    expect(readPowerSeen(await meta())).toBeNull();
  });

  it("сигналы /off и /on тоже обновляют power_seen, в том числе повторные и проигнорированные", async () => {
    await call(`${KEY}/off`, T0);
    expect(readPowerSeen(await meta())).toBe(T0);
    expect(await (await call(`${KEY}/off`, T0 + 3 * MINUTE)).text()).toBe("ignored");
    expect(readPowerSeen(await meta())).toBe(T0 + 3 * MINUTE);
    await call(`${KEY}/on`, T0 + 10 * MINUTE);
    expect(readPowerSeen(await meta())).toBe(T0 + 10 * MINUTE);
  });

  it("неверный ключ у /off не обновляет power_seen", async () => {
    await call(`wrong/off`, T0);
    expect(readPowerSeen(await meta())).toBeNull();
  });

  it("ключ датчика не попадает в журнал событий и в мету под чужими ключами", async () => {
    await call(`${KEY}/ping`, T0);
    await call(`${KEY}/off`, T0 + MINUTE);
    const dump = JSON.stringify(w.d1.q("SELECT * FROM events")) + JSON.stringify(w.d1.q("SELECT key, value FROM meta WHERE key LIKE 'power_s%'"));
    expect(dump).not.toContain(KEY);
  });
});

describe("/state: поле seen", () => {
  it("до первого сигнала — null, старые поля на месте; после ping — время; /off и /on тоже его двигают", async () => {
    expect(await state(T0)).toEqual({ state: null, since: 0, now: T0, seen: null });
    await call(`${KEY}/ping`, T0 + MINUTE);
    expect(await state(T0 + 2 * MINUTE)).toEqual({ state: null, since: 0, now: T0 + 2 * MINUTE, seen: T0 + MINUTE });
    await call(`${KEY}/off`, T0 + 3 * MINUTE);
    expect(await state(T0 + 4 * MINUTE)).toEqual({ state: "off", since: T0 + 3 * MINUTE, now: T0 + 4 * MINUTE, seen: T0 + 3 * MINUTE });
    await call(`${KEY}/ping`, T0 + 20 * MINUTE);
    const s = await state(T0 + 21 * MINUTE);
    expect([s.state, s.since, s.seen]).toEqual(["off", T0 + 3 * MINUTE, T0 + 20 * MINUTE]);
  });

  it("чтение seen ничего не меняет", async () => {
    await call(`${KEY}/ping`, T0);
    const before = JSON.stringify(w.d1.q("SELECT key, value FROM meta ORDER BY key"));
    for (let i = 0; i < 3; i++) await state(T0 + 5 * MINUTE);
    expect(JSON.stringify(w.d1.q("SELECT key, value FROM meta ORDER BY key"))).toBe(before);
  });
});

describe("отчёт ПК без процента", () => {
  const body = (over: Record<string, unknown>) => JSON.stringify({ v: 1, etaMin: 160, watts: 185, profile: "station", outageSince: T0, ts: 1, ...over });
  const send = (now: number, text: string) => call(`${WRITE}/pc`, now, { method: "POST", body: text });
  const outage = async () => {
    await call(`${KEY}/off`, T0);
    await w.run(T0 + 2 * MINUTE);
  };

  it("parsePcBody: нет поля или null — percent null; число — как раньше; не число и вне 0–100 — 400", () => {
    expect(parsePcBody(JSON.stringify({ v: 1, profile: "eco" }), 5)).toEqual({ percent: null, etaMin: null, watts: null, profile: "eco", rx: 5 });
    expect(parsePcBody(JSON.stringify({ v: 1, percent: null, etaMin: 30, profile: "eco" }), 5)).toEqual({ percent: null, etaMin: 30, watts: null, profile: "eco", rx: 5 });
    expect(parsePcBody(JSON.stringify({ v: 1, percent: 42, profile: "eco" }), 5)?.percent).toBe(42);
    for (const bad of ["50", "", true, -1, 101, {}, []]) expect(parsePcBody(JSON.stringify({ v: 1, percent: bad, profile: "eco" }), 5), String(bad)).toBeNull();
  });

  it("строки: без процента — без цифр заряда; с процентом — как раньше", () => {
    const base = { etaMin: null, watts: null, profile: "eco", rx: T0 };
    expect(pcLine({ ...base, percent: null }, "Europe/Kyiv")).toBe("ПК на станции (Eco)");
    expect(pcLine({ ...base, percent: null, profile: "station", etaMin: 160 }, "Europe/Kyiv")).toBe("ПК на станции: хватит до ~20:22");
    expect(pcLine({ ...base, percent: 18 }, "Europe/Kyiv")).toBe("ПК на станции (Eco): 18 %");
    expect(pcFinalLine({ ...base, percent: null })).toBe("ПК работал от станции");
    expect(pcFinalLine({ ...base, percent: 52 })).toBe("ПК работал от станции, осталось около 52 %");
  });

  it("запоминается как есть (percent null), читается обратно", async () => {
    expect((await send(T0, body({}))).status).toBe(200);
    expect(readPcReport(await meta())).toEqual({ percent: null, etaMin: 160, watts: 185, profile: "station", rx: T0 });
  });

  it("в «Света нет» правится строка без цифр, отдельных сообщений про пороги нет, даже при «0»-подобных данных", async () => {
    await outage();
    await send(T0 + 3 * MINUTE, body({ profile: "eco", etaMin: null }));
    expect(w.discord.edits).toHaveLength(1);
    expect(w.discord.edits[0].body.content).toBe(`<@${OWNER}> Света нет с 17:42\nПК на станции (Eco)`);
    await send(T0 + 20 * MINUTE, body({ profile: "survival", etaMin: null }));
    await send(T0 + 40 * MINUTE, body({ profile: "survival", etaMin: null }));
    expect(remind()).toHaveLength(1); // только исходное «Света нет»
    expect((await meta()).get("pc_alerts") ?? "").toBe("");
  });

  it("отчёт без процента раньше «Света нет» попадает прямо в сообщение", async () => {
    await call(`${KEY}/off`, T0);
    await send(T0 + 20_000, body({ etaMin: 100 }));
    await w.run(T0 + 2 * MINUTE);
    expect(remind().map((p) => String(p.body.content))).toEqual([`<@${OWNER}> Света нет с 17:42\nПК на станции: хватит до ~19:22`]);
  });

  it("после возвращения света итог без цифры; после смены на процент всё работает как раньше", async () => {
    await outage();
    await send(T0 + 3 * MINUTE, body({}));
    await call(`${KEY}/on`, T0 + 10 * MINUTE);
    await send(T0 + 11 * MINUTE, body({ profile: "grid" }));
    expect(String(w.discord.edits.at(-1)?.body.content)).toMatch(/\nПК работал от станции$/);
  });

  it("«нет данных от ПК» по давности отчётов работает и для отчёта без процента", async () => {
    await outage();
    await send(T0 + 3 * MINUTE, body({}));
    await w.run(T0 + 3 * MINUTE + 16 * MINUTE);
    expect(String(w.discord.edits.at(-1)?.body.content)).toContain("нет данных от ПК с 17:45");
  });

  it("старый формат с процентом работает как раньше: строка с цифрами и порог 30 %", async () => {
    await outage();
    await send(T0 + 3 * MINUTE, body({ percent: 28 }));
    expect(w.discord.edits[0].body.content).toBe(`<@${OWNER}> Света нет с 17:42\nПК на станции: 28 %, хватит до ~20:25`);
    expect(remind()).toHaveLength(2);
    expect(String(remind()[1].body.content)).toContain("осталось около 28 %");
  });
});

describe("адрес отчёта ПК «стёрт» (meta pc_report_off=1): запасной путь до выбора владельца", () => {
  const send = (now: number, key = WRITE) => call(`${key}/pc`, now, { method: "POST", body: JSON.stringify({ v: 1, percent: 50, profile: "station" }) });
  const power = async (reset = false) =>
    (await handleInteraction(
      { id: "1", token: "t", application_id: "app", guild_id: "g", channel_id: "c", member: { user: { id: OWNER } }, type: 2, data: { name: "power", type: 1, options: reset ? [{ name: "reset", value: true }] : [] } } as unknown as Interaction,
      { repo: w.repo(), api: w.discord, now: T0, env: { origin: "https://meido.example.workers.dev" }, defer: () => undefined },
    )) as { data: { content: string } };

  it("по умолчанию флага нет: адрес работает, ссылка в /power есть", async () => {
    expect((await send(T0)).status).toBe(200);
    expect((await power()).data.content).toContain(`/power/${WRITE}/pc`);
  });

  it("с флагом: /pc отвечает 404 даже с верным ключом, отчёт не запоминается; ссылки в /power нет и ключ записи не создаётся заново, даже после «Нового ключа»", async () => {
    await w.repo().exec([setMeta("pc_report_off", "1")]);
    const r = await send(T0);
    expect(r.status).toBe(404);
    expect((await meta()).get("pc_report")).toBeUndefined();
    expect((await power()).data.content).not.toContain("/pc");
    await w.repo().exec([{ sql: "DELETE FROM meta WHERE key = 'pc_write_key'", params: [] }]);
    const a = await power();
    expect(a.data.content).not.toContain("/pc");
    expect((await meta()).get("pc_write_key")).toBeUndefined();
    expect((await power(true)).data.content).not.toContain("/pc");
    expect((await meta()).get("pc_write_key")).toBeUndefined();
    // ключи телефона и чтения продолжают работать
    expect((await call(`${KEY}/ping`, T0)).status).toBe(401); // после «Нового ключа» старый ключ датчика заменён
    expect(JSON.stringify(a.data.content)).toContain("/state");
  });
});
