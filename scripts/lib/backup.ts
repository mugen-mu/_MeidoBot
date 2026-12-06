// Автокопия базы: чистая логика (когда пора, какие копии стереть, не битый ли файл). Файлы и wrangler — в scripts/backup.ts.
// Копии лежат в backups/ (в git не попадают: в них дела пользователя).
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** Раз во сколько дней бот-сторож делает копию сам (решение владельца 2026-12-06: «раз в пару недель»). */
export const AUTO_EVERY_DAYS = 14;
/** Сколько автокопий хранить (8 штук ≈ 4 месяца). Копии «руками» (npm run export, перед миграциями) никогда не стираются. */
export const KEEP_AUTO = 8;

export interface BackupFile {
  name: string;
  /** время изменения файла, мс */
  mtime: number;
  size: number;
}

const DAY_MS = 86_400_000;
const COPY_RE = /^meido-.+\.sql$/;
const AUTO_RE = /^meido-auto-\d{4}-\d{2}-\d{2}\.sql$/;

/** Все копии в папке (временные и чужие файлы не считаются). */
export function listBackups(dir: string): BackupFile[] {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => COPY_RE.test(n))
    .map((n) => {
      const st = statSync(join(dir, n));
      return { name: n, mtime: st.mtimeMs, size: st.size };
    });
}

export function newestCopy(files: BackupFile[]): BackupFile | null {
  return files.reduce<BackupFile | null>((best, f) => (!best || f.mtime > best.mtime ? f : best), null);
}

/** Пора ли делать копию: самой свежей (любой, и ручной тоже) нет или ей не меньше `everyDays` суток. */
export function isDue(files: BackupFile[], now: number, everyDays = AUTO_EVERY_DAYS): boolean {
  const last = newestCopy(files);
  return !last || now - last.mtime >= everyDays * DAY_MS;
}

/** Имя автокопии за сегодня (по местному времени ПК). */
export function autoName(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `meido-auto-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.sql`;
}

/** Какие автокопии стереть: самые старые сверх `keep`. Ручные копии не трогаем. */
export function pickExpired(files: BackupFile[], keep = KEEP_AUTO): string[] {
  const auto = files.filter((f) => AUTO_RE.test(f.name)).sort((a, b) => b.name.localeCompare(a.name));
  return auto.slice(keep).map((f) => f.name);
}

/** Похоже ли содержимое на целую копию базы. Возвращает причину отказа по-русски или null, если всё в порядке. */
export function checkDump(sql: string): string | null {
  if (!sql.trim()) return "файл пустой";
  for (const t of ["items", "occurrences", "settings", "meta"]) {
    if (!new RegExp(`CREATE TABLE (IF NOT EXISTS )?["\`]?${t}["\`]?\\s*\\(`, "i").test(sql)) return `в копии нет таблицы ${t}`;
  }
  if (!sql.trimEnd().endsWith(";")) return "файл оборван на полуслове";
  return null;
}

/** Предупреждение, если новая копия заметно меньше прежней (база обычно только растёт). Не отказ: копию всё равно оставляем. */
export function shrinkWarning(prevSize: number | null, size: number): string | null {
  return prevSize && size < prevSize * 0.5 ? `копия вдвое меньше предыдущей (${size} Б против ${prevSize} Б): проверьте, всё ли на месте` : null;
}

/** Сколько суток прошло, целым числом вниз. */
export const daysAgo = (mtime: number, now: number): number => Math.max(0, Math.floor((now - mtime) / DAY_MS));

const plural = (n: number, one: string, few: string, many: string): string => {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
};

/** Строка для `npm run status`: когда была последняя копия и не просрочена ли. */
export function backupStatusLine(files: BackupFile[], now: number): string {
  const last = newestCopy(files);
  if (!last) return "Копия базы: ни одной (запустите npm run backup:now).";
  const d = daysAgo(last.mtime, now);
  const ago = d === 0 ? "сегодня" : `${d} ${plural(d, "день", "дня", "дней")} назад`;
  // сторож проверяет раз в сутки и делает копию, когда прошло AUTO_EVERY_DAYS; запас в 3 дня на выключенный ПК
  return d > AUTO_EVERY_DAYS + 3
    ? `Копия базы: ПРОСРОЧЕНА — последняя ${ago} (${last.name}). Загляните в backups/backup.log.`
    : `Копия базы: последняя ${ago} (${last.name}); автокопия — раз в ${AUTO_EVERY_DAYS} дней.`;
}
