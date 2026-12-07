// «Копия дел» (⋯ Ещё → 📤 Копия дел): файл JSON с делами уходит в личку; без секретов, служебных значений и журнала.
import { beforeEach, describe, expect, it } from "vitest";
import { EXPORT_MAX_BYTES, EXPORT_SCHEMA, EXPORT_SETTING_KEYS, buildExport, exportCaption, localIso, makeExport, readRaw, type RawData } from "../src/export.ts";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { setMeta, setSetting } from "../src/db/repo.ts";
import { createDiscordApi } from "../src/discord/api.ts";
import { NOW, kyiv } from "./helpers.ts";
import { OWNER, World } from "./world.ts";

let w: World;
let pending: Promise<unknown>[];
let seq = 0;

async function click(custom_id: string): Promise<{ type: number; data?: any }> {
  const r = await handleInteraction(
    { id: String(++seq), token: "tok", application_id: "app1", guild_id: "g1", channel_id: "c-other", member: { user: { id: OWNER } }, type: 3, data: { custom_id }, message: { id: "m1" } } as Interaction,
    { repo: w.repo(), api: w.discord, now: NOW, env: {}, defer: (p) => void pending.push(p) },
  );
  await Promise.all(pending.splice(0));
  return r as { type: number; data?: any };
}

const SECRET_KEYS = ["power_key-СЕКРЕТ-111", "power_read_key-СЕКРЕТ-222", "pc_write_key-СЕКРЕТ-333"];

/** Мир с выдуманными данными: дела, повтор, заметка, секрет, ключи в мете, аниме, чтение, календарь. */
async function fill(): Promise<void> {
  await w.create("завтра в 10 купить хлеб");
  await w.create("каждый день в 9:00 полить цветы");
  const note = w.d1.q<{ id: number }>("SELECT id FROM items ORDER BY id")[0];
  w.d1.sqlite.exec(`UPDATE items SET category = 'дом', tags = 'быт', critical = 1 WHERE id = ${note.id}`);
  // дело-заметка без срока
  w.d1.sqlite.exec(`INSERT INTO items (kind, title, body, created_at, source) VALUES ('note', 'Идея для отпуска', 'Поехать в горы', ${NOW}, 'dm')`);
  // секретное дело (флаг) и дело-«старая запись» с текстом, похожим на ключ; удалённое и стёртое
  w.d1.sqlite.exec(`INSERT INTO items (kind, title, created_at, source, secret_flag, secret_note) VALUES ('note', 'Пароль от банка', ${NOW}, 'dm', 1, 'банк')`);
  w.d1.sqlite.exec(`INSERT INTO items (kind, title, created_at, source) VALUES ('note', 'ключ ghp_abcdefghijklmnopqrstuvwxyz0123456789', ${NOW}, 'dm')`);
  w.d1.sqlite.exec(`INSERT INTO items (kind, title, created_at, source, archived_at) VALUES ('note', 'Удалённое дело', ${NOW}, 'dm', ${NOW})`);
  w.d1.sqlite.exec(`INSERT INTO items (kind, title, created_at, source, scrubbed_at) VALUES ('note', '(стёрто)', ${NOW}, 'dm', ${NOW})`);
  const kept = w.d1.q<{ id: number }>("SELECT id FROM items WHERE title = 'Пароль от банка'")[0];
  w.d1.sqlite.exec(`INSERT INTO occurrences (item_id, kind, due_at, state, created_at, next_fire_at) VALUES (${kept.id}, 'main', ${NOW + 1000}, 'planned', ${NOW}, ${NOW + 1000})`);
  await w.repo().exec([
    setMeta("power_key", SECRET_KEYS[0]),
    setMeta("power_read_key", SECRET_KEYS[1]),
    setMeta("pc_write_key", SECRET_KEYS[2]),
    setMeta("dm_channel_id", "777000111"),
    setSetting("away_until", String(NOW + 86_400_000)),
    setSetting("quiet_enabled", "1"),
    setSetting("secret_setting_not_in_list", "ТАЙНА"),
  ]);
  w.d1.sqlite.exec(`INSERT INTO events (at, kind, detail) VALUES (${NOW}, 'ЖУРНАЛ-СОБЫТИЕ', 'не должно попасть')`);
  w.d1.sqlite.exec(`INSERT INTO anime (mal_id, title_ru, title_orig, status, watched, liked, episodes, added_at, updated_at) VALUES (52991, 'Фрирен', 'Sousou no Frieren', 'watching', 12, 2, 28, ${NOW}, ${NOW})`);
  w.d1.sqlite.exec(`INSERT INTO reading (mal_id, kind, title_ru, status, unit, read_ch, liked, added_at, updated_at) VALUES (13, 'manga', 'Ван-Пис', 'reading', 'ch', 1100, 1, ${NOW}, ${NOW})`);
  w.d1.sqlite.exec(`INSERT INTO annuals (kind, name, month, day, created_at) VALUES ('birthday', 'Мама', 3, 14, ${NOW})`);
}

beforeEach(async () => {
  w = new World();
  pending = [];
  await w.seed({ intake: true });
});

describe("копия дел: сборка файла", () => {
  it("структура: версия схемы, пояс, итого, дела с повтором и срабатываниями, остальные разделы", async () => {
    await fill();
    const r = await buildExport(w.repo(), NOW, "Europe/Kyiv");
    expect(r).not.toBeNull();
    expect(r!.name).toBe("meido-2026-11-07.json");
    const j = JSON.parse(r!.content);
    expect(j.версия_схемы).toBe(EXPORT_SCHEMA);
    expect(j.часовой_пояс).toBe("Europe/Kyiv");
    expect(j.создано).toBe("2026-11-07T12:00+02:00");
    expect(j.итого).toEqual({ дела: 3, повторяющиеся: 1, аниме: 1, чтение: 1, календарь: 1 });
    const titles = j.дела.map((d: any) => d.название);
    expect(titles).toEqual(["Купить хлеб", "Полить цветы", "Идея для отпуска"]);
    const bread = j.дела[0];
    expect(bread.вид).toBe("напоминание");
    expect(bread.категория).toBe("дом");
    expect(bread.пробивает_тихие_часы).toBe(true);
    expect(bread.срабатывания[0].срок).toBe("2026-11-08T10:00+02:00");
    expect(bread.срабатывания[0].состояние).toBe("запланировано");
    const flowers = j.дела[1];
    expect(flowers.повтор.словами).toBe("каждый день в 09:00");
    expect(flowers.повтор.часовой_пояс).toBe("Europe/Kyiv");
    expect(flowers.повтор.точное_правило.freq).toBe("days");
    expect(j.дела[2]).toMatchObject({ вид: "заметка", текст: "Поехать в горы", откуда: "личка" });
    expect(j.аниме[0]).toMatchObject({ название: "Фрирен", статус: "смотрю", просмотрено_серий: 12, отметка: "в восторге" });
    expect(j.чтение[0]).toMatchObject({ название: "Ван-Пис", вид: "манга", статус: "читаю", прочитано_глав: 1100 });
    expect(j.календарь[0]).toMatchObject({ вид: "день рождения", название: "Мама", месяц: 3, день: 14 });
    expect(j.настройки.quiet_enabled).toBe("1");
    expect(r!.counts.дела).toBe(3);
    expect(r!.trimmed).toBe(false);
  });

  it("читаемый: с отступами и русскими подписями, файл — валидный JSON", async () => {
    await fill();
    const r = (await buildExport(w.repo(), NOW, "Europe/Kyiv"))!;
    expect(r.content).toContain('\n  "дела": [');
    expect(() => JSON.parse(r.content)).not.toThrow();
  });

  it("секретов и служебного нет: ключи датчика, каналы, «отъезд», журнал, секретные и удалённые дела, чужие настройки", async () => {
    await fill();
    const r = (await buildExport(w.repo(), NOW, "Europe/Kyiv"))!;
    const text = r.content;
    for (const k of SECRET_KEYS) expect(text).not.toContain(k);
    for (const s of ["ghp_", "Пароль от банка", "банк", "ТАЙНА", "secret_setting_not_in_list", "ЖУРНАЛ-СОБЫТИЕ", "не должно попасть", "Удалённое дело", "(стёрто)", "777000111", "power_key", "away_until", "ch_remind", "intake", "dm_channel_id", "lock_token", "last_message_id"]) {
      expect(text, s).not.toContain(s);
    }
    expect(r.skippedSecrets).toBe(1);
    expect(JSON.parse(text).пропущено_из_за_секрета).toBe(1);
  });

  it("разрешённые настройки: каналов, приёма и отъезда в списке нет", () => {
    for (const k of EXPORT_SETTING_KEYS) {
      expect(k.startsWith("ch_")).toBe(false);
      expect(["intake", "away_until"]).not.toContain(k);
    }
    expect(EXPORT_SETTING_KEYS).toContain("tz");
    expect(EXPORT_SETTING_KEYS).toContain("quiet_from");
  });

  it("пустая база: валидный файл с нулями и пустыми разделами", async () => {
    const r = (await buildExport(w.repo(), NOW, "Europe/Kyiv"))!;
    const j = JSON.parse(r.content);
    expect(j.итого).toEqual({ дела: 0, повторяющиеся: 0, аниме: 0, чтение: 0, календарь: 0 });
    expect(j.дела).toEqual([]);
    expect(j.аниме).toEqual([]);
    expect(j.чтение).toEqual([]);
    expect(j.календарь).toEqual([]);
    expect(typeof j.настройки).toBe("object");
  });

  it("всё одним подзапросом на таблицу: не больше 7 обращений к базе", async () => {
    await fill();
    const repo = w.repo();
    await readRaw(repo);
    expect(repo.counter.used).toBeLessThanOrEqual(7);
  });

  it("нет таблицы календаря (миграция не применена): остальное целое, в missing — «календарь»", async () => {
    await fill();
    w.d1.sqlite.exec("DROP TABLE annuals");
    const raw = await readRaw(w.repo());
    expect(raw.missing).toEqual(["календарь"]);
    const r = makeExport(raw, NOW, "Europe/Kyiv")!;
    expect(JSON.parse(r.content).итого.дела).toBe(3);
  });

  it("часовой пояс владельца: летнее и зимнее смещение", () => {
    expect(localIso(kyiv(2026, 7, 1, 9, 30), "Europe/Kyiv")).toBe("2026-07-01T09:30+03:00");
    expect(localIso(kyiv(2026, 12, 8, 9, 0), "Europe/Kyiv")).toBe("2026-12-08T09:00+02:00");
    expect(localIso(Date.UTC(2026, 11, 8, 12, 0), "America/New_York")).toBe("2026-12-08T07:00-05:00");
  });
});

describe("копия дел: размер", () => {
  const rawWith = (n: number, closed = 0): RawData => ({
    items: Array.from({ length: n + closed }, (_, i) => ({
      id: i + 1, kind: "note", title: `Дело ${i} ${"слово ".repeat(20)}`, body: null, category: null, tags: null, created_at: NOW, source: "dm", critical: 0, plain: 0, weight: 0, ladder: null,
    })),
    rules: [],
    occs: Array.from({ length: n + closed }, (_, i) => ({
      id: i + 1, item_id: i + 1, kind: "main", lead_days: null, due_at: NOW, state: i < n ? "planned" : "done", fire_count: 0, snooze_count: 0, next_fire_at: null, created_at: NOW, closed_at: i < n ? null : NOW, closed_reason: i < n ? null : "done",
    })),
    anime: [], reading: [], annuals: [], settings: [], missing: [],
  });

  it("три тысячи длинных дел: влезают с запасом", () => {
    const r = makeExport(rawWith(3000), NOW, "Europe/Kyiv")!;
    expect(r.bytes).toBeLessThan(EXPORT_MAX_BYTES / 2);
    expect(r.trimmed).toBe(false);
    expect(r.counts.дела).toBe(3000);
  });

  it("велик с отступами — выдаём плотным; ещё велик — убираем закрытые дела и говорим об этом; совсем не влезает — null", () => {
    const raw = rawWith(40, 40);
    const pretty = makeExport(raw, NOW, "Europe/Kyiv")!;
    const dense = makeExport(raw, NOW, "Europe/Kyiv", pretty.bytes - 1)!;
    expect(dense.content).not.toContain("\n  ");
    expect(dense.trimmed).toBe(false);
    expect(dense.counts.дела).toBe(80);
    const cut = makeExport(raw, NOW, "Europe/Kyiv", dense.bytes - 1)!;
    expect(cut.trimmed).toBe(true);
    expect(cut.counts.дела).toBe(40);
    expect(JSON.parse(cut.content).обрезано).toContain("закрытые");
    expect(makeExport(raw, NOW, "Europe/Kyiv", 500)).toBeNull();
    expect(exportCaption(cut, NOW, "Europe/Kyiv")).toContain("закрытые дела в него не вошли");
  });
});

describe("копия дел: кнопка «⋯ Ещё → Копия дел»", () => {
  it("файл уходит в личку, а не в канал; кнопка отвечает отложенно, потом правит сообщение", async () => {
    await fill();
    const r = await click("mn:ex");
    expect(r.type).toBe(6);
    expect(w.discord.files).toHaveLength(1);
    const f = w.discord.files[0];
    expect(f.channel).toBe(`dm-${OWNER}`);
    expect(f.name).toBe("meido-2026-11-07.json");
    expect(f.body.allowed_mentions).toEqual({ parse: [] });
    expect(f.body.content).toContain("Копия дел");
    expect(f.body.content).toContain("дел 3");
    expect(JSON.parse(f.content).версия_схемы).toBe(EXPORT_SCHEMA);
    expect(w.discord.originals).toHaveLength(1);
    expect(w.discord.originals[0].body.content).toContain("Копия отправлена");
    expect(w.discord.posted.some((p) => p.channel !== `dm-${OWNER}`)).toBe(false);
  });

  it("из постоянной панели — отдельное сообщение «только вам» (type 5, флаг 64)", async () => {
    const r = await click("pn:ex");
    expect(r.type).toBe(5);
    expect(r.data.flags).toBe(64);
    expect(w.discord.files).toHaveLength(1);
  });

  it("личку не удалось отправить: понятный текст про личные сообщения, дела целы", async () => {
    await fill();
    w.discord.failPost = { status: 403, times: 1 };
    await click("mn:ex");
    expect(w.discord.files).toHaveLength(0);
    expect(w.discord.originals[0].body.content).toContain("Копию сделать не получилось");
    expect(w.discord.originals[0].body.content).toContain("личные сообщения");
    expect(w.d1.q("SELECT count(*) AS n FROM items")[0]).toMatchObject({ n: 7 });
  });

  it("чужому нажатие не даёт копию", async () => {
    await fill();
    const r = await handleInteraction(
      { id: "x1", token: "t", application_id: "app1", member: { user: { id: "555" } }, type: 3, data: { custom_id: "mn:ex" }, message: { id: "m1" } } as Interaction,
      { repo: w.repo(), api: w.discord, now: NOW, env: {}, defer: (p) => void pending.push(p) },
    );
    await Promise.all(pending.splice(0));
    expect((r as any).data.content).toContain("личный");
    expect(w.discord.files).toHaveLength(0);
  });
});

describe("копия дел: отправка файла настоящим клиентом Discord", () => {
  it("multipart: payload_json с вложением и сам файл; заголовок типа ставит fetch, токен на месте", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ id: "5", channel_id: "dm1" }), { status: 200 });
    }) as unknown as typeof fetch;
    const api = createDiscordApi("TOKEN", fetchFn);
    const sent = await api.postFile("dm1", { content: "Копия", allowed_mentions: { parse: [] } }, { name: "meido-2026-12-07.json", content: '{"a":1}' });
    expect(sent.id).toBe("5");
    expect(seen!.url).toContain("/channels/dm1/messages");
    const h = seen!.init.headers as Record<string, string>;
    expect(h.authorization).toBe("Bot TOKEN");
    expect(h["content-type"]).toBeUndefined();
    const form = seen!.init.body as FormData;
    expect(JSON.parse(form.get("payload_json") as string)).toEqual({ content: "Копия", allowed_mentions: { parse: [] }, attachments: [{ id: 0, filename: "meido-2026-12-07.json" }] });
    const file = form.get("files[0]") as File;
    expect(file.name).toBe("meido-2026-12-07.json");
    expect(await file.text()).toBe('{"a":1}');
  });
});
