import { describe, expect, it } from "vitest";
import { type BackupFile, KEEP_AUTO, autoName, backupStatusLine, checkDump, isDue, newestCopy, pickExpired, shrinkWarning } from "../scripts/lib/backup.ts";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 6, 12, 0, 0);
const f = (name: string, daysOld: number, size = 1000): BackupFile => ({ name, mtime: NOW - daysOld * DAY, size });

const GOOD = [
  'PRAGMA defer_foreign_keys=TRUE;',
  'CREATE TABLE items (id INTEGER PRIMARY KEY);',
  'CREATE TABLE occurrences (id INTEGER PRIMARY KEY);',
  'CREATE TABLE settings (key TEXT, value TEXT);',
  'CREATE TABLE meta (key TEXT, value TEXT);',
  "INSERT INTO meta (key,value) VALUES('a','b');",
].join("\n");

describe("автокопия: когда пора", () => {
  it("копий нет — пора", () => expect(isDue([], NOW)).toBe(true));
  it("свежая копия — не пора", () => expect(isDue([f("meido-auto-2026-12-01.sql", 5)], NOW)).toBe(false));
  it("ровно 14 суток — пора, 13 — ещё нет", () => {
    expect(isDue([f("meido-auto-2026-11-22.sql", 14)], NOW)).toBe(true);
    expect(isDue([f("meido-auto-2026-11-23.sql", 13)], NOW)).toBe(false);
  });
  it("ручная свежая копия тоже считается", () => {
    expect(isDue([f("meido-auto-2026-11-01.sql", 35), f("meido-2026-12-05.sql", 1)], NOW)).toBe(false);
  });
  it("берёт самую свежую по времени файла", () => {
    expect(newestCopy([f("meido-a.sql", 9), f("meido-b.sql", 2), f("meido-c.sql", 20)])?.name).toBe("meido-b.sql");
    expect(newestCopy([])).toBeNull();
  });
});

describe("автокопия: имя и чистка", () => {
  it("имя по местной дате", () => expect(autoName(new Date(2026, 11, 6, 23, 59))).toBe("meido-auto-2026-12-06.sql"));
  it("стирает только самые старые автокопии сверх лимита", () => {
    // KEEP_AUTO + 2 автокопий через каждые 14 суток, от свежей к старой
    const files = Array.from({ length: KEEP_AUTO + 2 }, (_, i) => f(`meido-auto-${new Date(NOW - i * 14 * DAY).toISOString().slice(0, 10)}.sql`, i * 14));
    const oldest = files.slice(-2).map((x) => x.name).sort();
    expect(pickExpired(files).sort()).toEqual(oldest);
  });
  it("ручные копии и чужие файлы не трогает, даже старые", () => {
    const manual = [f("meido-2026-11-10.sql", 26), f("meido-2026-11-18-before-0011.sql", 18)];
    const auto = Array.from({ length: KEEP_AUTO }, (_, i) => f(`meido-auto-2026-12-${String(i + 1).padStart(2, "0")}.sql`, 1));
    expect(pickExpired([...manual, ...auto])).toEqual([]);
  });
});

describe("автокопия: проверка файла", () => {
  it("целая копия проходит", () => expect(checkDump(GOOD)).toBeNull());
  it("пустой файл — отказ", () => expect(checkDump("  \n")).toMatch(/пустой/));
  it("нет нужной таблицы — отказ с её именем", () => expect(checkDump(GOOD.replace("CREATE TABLE occurrences", "CREATE TABLE other"))).toMatch(/occurrences/));
  it("оборванный файл — отказ", () => expect(checkDump(GOOD.slice(0, -5))).toMatch(/оборван/));
  it("кавычки вокруг имени таблицы и IF NOT EXISTS допустимы", () => {
    expect(checkDump(GOOD.replace("CREATE TABLE meta", 'CREATE TABLE IF NOT EXISTS "meta"'))).toBeNull();
  });
});

describe("автокопия: предупреждения и строка для status", () => {
  it("копия вдвое меньше прежней — предупреждение, нормальный рост — нет", () => {
    expect(shrinkWarning(1000, 400)).toMatch(/вдвое/);
    expect(shrinkWarning(1000, 1200)).toBeNull();
    expect(shrinkWarning(null, 10)).toBeNull();
  });
  it("status: свежая, обычная, просроченная, пусто", () => {
    expect(backupStatusLine([f("meido-auto-2026-12-06.sql", 0)], NOW)).toContain("последняя сегодня");
    expect(backupStatusLine([f("meido-auto-2026-11-25.sql", 11)], NOW)).toContain("11 дней назад");
    expect(backupStatusLine([f("meido-auto-2026-11-02.sql", 22)], NOW)).toContain("ПРОСРОЧЕНА");
    expect(backupStatusLine([f("meido-auto-2026-12-05.sql", 1)], NOW)).toContain("1 день назад");
    expect(backupStatusLine([], NOW)).toContain("ни одной");
  });
});
