// Мелкие правки 2026-12-06 (по «да» владельца на рекомендации ревью и разбора): пароль без двоеточия (M29),
// несуществующие даты (M31), ежемесячное дело про копии (M10), пять самых недавних тайтлов «Смотрю» (M9).
// Все тексты и названия выдуманные; сети, настоящих ключей и боевой базы нет.
import { beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHORES } from "../src/chores.ts";
import { detectSecret } from "../src/secrets.ts";
import { createFromText } from "../src/intake.ts";
import { parseInput } from "../src/time/parse.ts";
import { MINUTE } from "../src/time/tz.ts";
import { NOW, TZ, kyiv } from "./helpers.ts";
import { CH_BOT, OWNER, World } from "./world.ts";

// ---------- M29: пароль без двоеточия ----------

describe("M29: значение после слова «пароль» без двоеточия — секрет", () => {
  it("пароль / password / pass / пин / pin и значение рядом (разные падежи, тире или без)", () => {
    for (const t of [
      "пароль qwerty123",
      "Пароль Qwerty123",
      "паролем qwerty123",
      "пароля qwerty123",
      "паролю qwerty123 сменить",
      "пароль - qwerty123",
      "пароль — Tr0ub4dor",
      "пароль – Tr0ub4dor&3",
      "password qwerty123",
      "password hunter2024",
      "pass qwerty123",
      "pass: P@ssw0rd",
      "pwd Xk39dd2",
      "пароль от почты qwerty123",
      "пароль от вайфая Tr0ub4dor",
      "wifi пароль 12345678",
      "пароль 12345678",
      "пароль мама1985",
      "пин 1234",
      "пин-код 4821",
      "пин код 4821",
      "pin 4821",
      "pin 482910",
      "ПИН 0000 от карты",
      "запиши пароль от роутера admin2026 на потом",
      "пароль P@ssw0rd!",
      "пароль «qwerty123»",
      "пароль (qwerty123)",
      "пароль qwerty123.",
    ]) {
      const r = detectSecret(t);
      expect(r.secret, t).toBe(true);
      expect(r.kind, t).toBe("keyword");
    }
  });

  it("обычные дела со словом «пароль» остаются делами", () => {
    for (const t of [
      "Поменять пароль в банке",
      "Сменить пароль на роутере завтра",
      "Забыл пароль от почты — восстановить",
      "пароль от вайфая спросить у соседа",
      "сменить пароль от почты",
      "напомнить про пароль",
      "Сменить пароль на роутере завтра в 19:00",
      "поменять пароль 15 января",
      "поменять пароль 30.12",
      "поменять пароль 30.12.2026",
      "сменить пароль в 10:30",
      "пароль от банка через 2 недели",
      "обновить пароль от iCloud",
      "сменить пароль от Wi-Fi",
      "сменить пароль от TP-Link",
      "сменить пароль у Office365",
      "сменить пароль от роутера 2.4GHz",
      "сменить пароль на 5ghz сети",
      "спросить пароль от вайфая у Ивана",
      "пароль от Bitwarden сменить в пятницу",
      "сменить пароль от ihor@example.com",
      "сменить пароль на https://example.com/reset?token=abc",
      "пароль 15-го числа сменить",
      "сменить пароль 3 раза",
      "pass the exam в пятницу",
      "забрать пин для карты в банке",
      "купить пин для ногтей",
      "pin на карте посмотреть",
      "сделать новый пароль, а старый удалить",
      "проверить, что пароль надёжный",
      "подобрать длинную парольную фразу",
    ]) {
      expect(detectSecret(t).secret, t).toBe(false);
    }
  });

  it("прежние правила целы: с двоеточием, карты, токены", () => {
    expect(detectSecret("пароль: Qw3rty!x").kind).toBe("keyword");
    expect(detectSecret("password = hunter2024").secret).toBe(true);
    expect(detectSecret("пароль от wifi: Tr0ub4dor").secret).toBe(true);
    expect(detectSecret("карта 4242 4242 4242 4242").kind).toBe("card");
    expect(detectSecret("ghp_abcdefghijklmnopqrstuvwxyz0123456789").kind).toBe("token");
  });
});

describe("M29: «пароль qwerty123» в канале «бот» — не дело, значения нигде нет, в журнале только secret_seen", () => {
  let w: World;
  beforeEach(async () => {
    w = new World();
    await w.seed({ intake: true, settings: { summary_morning: "off", summary_evening: "off", weekly: "off" } });
  });

  it("отказ с советом про менеджер паролей, дело не создано, ни в одной таблице значения нет", async () => {
    await w.run(NOW);
    const items0 = w.d1.q("SELECT 1 FROM items").length;
    w.discord.say(CH_BOT, OWNER, "пароль qwerty123");
    await w.run(NOW + MINUTE);
    expect(w.d1.q("SELECT 1 FROM items").length).toBe(items0);
    const reply = w.discord.posted.map((p) => p.body.content ?? "").find((c) => c.includes("Bitwarden"));
    expect(reply).toBeTruthy();
    expect(reply).not.toContain("qwerty123");
    expect(w.d1.q<{ kind: string }>("SELECT kind FROM events WHERE kind = 'secret_seen'").length).toBe(1);
    const tables = w.d1.q<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name);
    expect(tables).toContain("items");
    for (const table of tables) expect(JSON.stringify(w.d1.q(`SELECT * FROM "${table}"`)), table).not.toContain("qwerty123");
  });

  it("«Поменять пароль в банке» в том же канале по-прежнему записывается делом", async () => {
    await w.run(NOW);
    w.discord.say(CH_BOT, OWNER, "завтра в 10 поменять пароль в банке");
    await w.run(NOW + MINUTE);
    expect(w.d1.q<{ title: string }>("SELECT title FROM items").map((r) => r.title.toLowerCase())).toContain("поменять пароль в банке");
  });
});

// ---------- M10: ежемесячное дело «Сделать копию базы бота» убрано ----------

describe("M10: дела про копию базы больше нет; миграция 0017 закрывает только открытое точное совпадение", () => {
  const TITLE = "Сделать копию базы бота";
  const sql = readFileSync(join(process.cwd(), "migrations", "0017_remove_backup_chore.sql"), "utf8");
  let w: World;

  const addItem = (id: number, title: string, source: string, state: string, opts: { rule?: boolean; kind?: string } = {}) => {
    w.d1.sqlite.exec(`INSERT INTO items (id, kind, title, created_at, source) VALUES (${id}, 'reminder', '${title}', 1000, '${source}')`);
    if (opts.rule) w.d1.sqlite.exec(`INSERT INTO rules (item_id, recipe, tz) VALUES (${id}, '{}', 'Europe/Kyiv')`);
    const closed = state === "done" || state === "cancelled";
    w.d1.sqlite.exec(
      `INSERT INTO occurrences (item_id, kind, due_at, state, next_fire_at, created_at, closed_at, closed_reason)
       VALUES (${id}, '${opts.kind ?? "main"}', 5000, '${state}', ${closed ? "NULL" : "5000"}, 1000, ${closed ? "4000" : "NULL"}, ${closed ? "'done'" : "NULL"})`,
    );
  };
  const occ = (id: number) => w.d1.q<{ state: string; next_fire_at: number | null; closed_at: number | null }>("SELECT state, next_fire_at, closed_at FROM occurrences WHERE item_id = ?", id)[0];
  const archived = (id: number) => w.d1.q<{ archived_at: number | null }>("SELECT archived_at FROM items WHERE id = ?", id)[0].archived_at;

  beforeEach(() => {
    w = new World();
  });

  it("в коде такого дела нет", () => {
    expect(CHORES.map((c) => c.id)).not.toContain("backup");
    expect(CHORES.some((c) => /копи/i.test(c.title))).toBe(false);
  });

  it("закрывает открытые записи точного дела (разные открытые состояния) и архивирует его", () => {
    addItem(1, TITLE, "menu", "planned");
    addItem(2, TITLE, "menu", "fired");
    addItem(3, TITLE, "menu", "snoozed");
    addItem(4, TITLE, "menu", "overdue");
    w.d1.sqlite.exec(sql);
    for (const id of [1, 2, 3, 4]) {
      expect(occ(id)).toMatchObject({ state: "cancelled", next_fire_at: null });
      expect(occ(id).closed_at).toBeGreaterThan(0);
      expect(archived(id)).toBeGreaterThan(0);
    }
  });

  it("не трогает: выполненные и отменённые записи, повторяющееся дело, чужое название, дело не из меню, строки не стираются", () => {
    addItem(10, TITLE, "menu", "done");
    addItem(11, TITLE, "menu", "cancelled");
    addItem(12, TITLE, "menu", "planned", { rule: true }); // повторяющееся
    addItem(13, "Сделать копию базы данных клиента", "menu", "planned");
    addItem(14, "Сделать копию базы бота завтра", "menu", "planned");
    addItem(15, TITLE, "slash", "planned"); // записано руками командой
    addItem(16, "Проверить обновления бота", "menu", "planned");
    const before = w.d1.q("SELECT * FROM occurrences ORDER BY id");
    const items0 = w.d1.q("SELECT * FROM items ORDER BY id");
    w.d1.sqlite.exec(sql);
    expect(w.d1.q("SELECT * FROM occurrences ORDER BY id")).toEqual(before);
    expect(w.d1.q("SELECT * FROM items ORDER BY id")).toEqual(items0);
    expect(w.d1.q("SELECT 1 FROM rules WHERE item_id = 12")).toHaveLength(1);
  });

  it("повторный запуск ничего не меняет", () => {
    addItem(1, TITLE, "menu", "planned");
    w.d1.sqlite.exec(sql);
    const once = w.d1.q("SELECT * FROM occurrences");
    const onceItems = w.d1.q("SELECT * FROM items");
    w.d1.sqlite.exec(sql);
    expect(w.d1.q("SELECT * FROM occurrences")).toEqual(once);
    expect(w.d1.q("SELECT * FROM items")).toEqual(onceItems);
  });
});

// ---------- M31: несуществующие даты переспрашиваются ----------

describe("M31: дата, которой нет в календаре, не подменяется ближайшей", () => {
  const P = (t: string) => parseInput(t, { now: NOW, tz: TZ }); // «сейчас» — 7 ноября 2026
  let w: World;
  beforeEach(async () => {
    w = new World();
    await w.seed({ intake: true, today: true });
  });
  const create = async (text: string) => createFromText({ repo: w.repo(), settings: (await w.repo().loadConfig()).settings, now: NOW }, text, "menu");

  it("«30 февраля», «31 апреля», «02.30», «2.29.2027», «31 июня в 10» — badDate и срока нет", () => {
    expect(P("30 февраля позвонить").badDate).toMatchObject({ mo: 2, d: 30 });
    expect(P("позвонить 31 апреля").badDate).toMatchObject({ mo: 4, d: 31 });
    expect(P("02.30 позвонить").badDate).toMatchObject({ mo: 2, d: 30 });
    expect(P("2.29.2027 позвонить").badDate).toMatchObject({ y: 2027, mo: 2, d: 29 });
    expect(P("31 июня в 10 позвонить").badDate).toMatchObject({ mo: 6, d: 31 });
    expect(P("31 сентября 2027 в 12:00 позвонить").badDate).toMatchObject({ y: 2027, mo: 9, d: 31 });
    for (const t of ["30 февраля позвонить", "02.30 позвонить", "31 июня в 10 позвонить"]) {
      const p = P(t);
      expect(p.due, t).toBeNull();
      expect(p.past, t).toBe(false);
    }
  });

  it("настоящие даты, високосный год и время «в 2.30» не задеты", () => {
    expect(P("29 февраля 2028 позвонить").badDate).toBeUndefined();
    expect(P("2.29.2028 позвонить").due).toBe(kyiv(2028, 2, 29, 9, 0));
    expect(P("28 февраля позвонить").badDate).toBeUndefined();
    expect(P("31 октября позвонить").due).toBe(kyiv(2027, 10, 31, 9, 0));
    expect(P("30 ноября позвонить").badDate).toBeUndefined();
    expect(P("завтра в 2.30 дня позвонить").badDate).toBeUndefined();
    expect(P("завтра в 9.31 позвонить").badDate).toBeUndefined();
    expect(P("20.11 позвонить").badDate).toBeUndefined();
    expect(P("12.31 позвонить").badDate).toBeUndefined();
    expect(P("завтра в 10 купить хлеб").badDate).toBeUndefined();
    expect(P("через 30 дней позвонить").badDate).toBeUndefined();
  });

  it("повторяющиеся «каждое 31 число», «каждый месяц 29-го», «каждый месяц 31 числа» работают, как после ревью", () => {
    for (const t of ["каждое 31 число оплатить", "31-го числа каждого месяца оплатить", "каждый месяц 29-го оплатить", "каждый месяц 31 числа платёж", "каждый месяц 31-го платёж"]) {
      const p = P(t);
      expect(p.badDate, t).toBeUndefined();
      expect(p.recipe, t).not.toBeNull();
      expect(p.due, t).not.toBeNull();
    }
    expect(P("каждый год 30 февраля день").badDate).toBeUndefined();
  });

  it("запись из канала/меню: дело не создаётся, ответ простыми словами и без значения даты в базе", async () => {
    const before = w.d1.q("SELECT 1 FROM items").length;
    const r = await create("30 февраля позвонить маме");
    expect(r.kind).toBe("bad_date");
    expect((r as { reply: string }).reply).toBe("В феврале нет 30-го числа — какого числа напомнить? Напишите дело ещё раз с верной датой.");
    expect(w.d1.q("SELECT 1 FROM items").length).toBe(before);
    expect(((await create("31 апреля купить хлеб")) as { reply: string }).reply).toContain("В апреле нет 31-го числа");
    expect(((await create("02.30 позвонить")) as { reply: string }).reply).toContain("В феврале нет 30-го числа");
    expect(((await create("2.29.2027 позвонить")) as { reply: string }).reply).toContain("В феврале 2027 года нет 29-го числа");
    expect((await create("30 ноября купить хлеб")).kind).toBe("created");
  });

  it("в канале «бот» то же: переспрашивает, дело не записано, следующее сообщение записывается", async () => {
    await w.run(NOW);
    const before = w.d1.q("SELECT 1 FROM items").length;
    w.discord.say(CH_BOT, OWNER, "30 февраля позвонить маме");
    w.discord.say(CH_BOT, OWNER, "завтра в 10 купить хлеб");
    await w.run(NOW + MINUTE);
    expect(w.discord.posted.some((p) => (p.body.content ?? "").includes("В феврале нет 30-го числа"))).toBe(true);
    const titles = w.d1.q<{ title: string }>("SELECT title FROM items").map((r) => r.title);
    expect(titles).toContain("Купить хлеб");
    expect(titles.some((t) => /февраля/.test(t))).toBe(false);
    expect(w.d1.q("SELECT 1 FROM items").length).toBe(before + 1);
  });
});
