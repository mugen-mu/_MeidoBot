// Автокопия боевой базы (Cloudflare D1) в backups/. Запускает её расписание Windows раз в сутки (scripts/backup-task.ps1);
// копию делает, только если последней нет или ей уже 14 дней, — в остальные дни тихо выходит, ничего не трогая.
// Запуск руками: npm run backup (по расписанию) или npm run backup:now (сделать сейчас, не глядя на возраст последней).
// Только чтение боевой базы. Копия сначала пишется во временный файл, проверяется и лишь потом получает имя: оборванная загрузка не станет «последней копией».
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { AUTO_EVERY_DAYS, autoName, checkDump, daysAgo, isDue, listBackups, newestCopy, pickExpired, shrinkWarning } from "./lib/backup.ts";
import { realRunner, root } from "./lib/runner.ts";

const dir = join(root, "backups");
const logFile = join(dir, "backup.log");
const force = process.argv.includes("--force");

mkdirSync(dir, { recursive: true });

function log(msg: string): void {
  const t = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const stamp = `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`;
  appendFileSync(logFile, `${stamp} ${msg}\n`);
  console.log(msg);
}

const now = Date.now();
const before = listBackups(dir);
if (!force && !isDue(before, now)) {
  const last = newestCopy(before);
  console.log(`Копия не нужна: последняя ${last ? daysAgo(last.mtime, now) : "?"} дн. назад, делаем раз в ${AUTO_EVERY_DAYS}.`);
  process.exit(0);
}

const tmp = join(dir, ".meido-auto.tmp");
rmSync(tmp, { force: true });
const r = await realRunner().wrangler(["d1", "export", "meido", "--remote", "--output", tmp, "--skip-confirmation"], { quiet: true });
if (r.code !== 0) {
  // в выводе wrangler бывает временная ссылка на выгрузку: в журнал её не кладём
  const tail = r.out.replace(/https?:\/\/\S+/g, "<ссылка>").trim().split(/\r?\n/).slice(-3).join(" | ").slice(0, 300);
  log(`ОШИБКА: копию сделать не удалось (выход ${r.code}). Возможно, истёк вход в Cloudflare: выполните setup.cmd. ${tail}`);
  rmSync(tmp, { force: true });
  process.exit(1);
}

let sql = "";
try {
  sql = readFileSync(tmp, "utf8");
} catch {
  /* нет файла — проверка ниже скажет «пустой» */
}
const problem = checkDump(sql);
if (problem) {
  log(`ОШИБКА: копия получилась негодной (${problem}), стёрта. Прежние копии целы.`);
  rmSync(tmp, { force: true });
  process.exit(1);
}

const name = autoName(new Date());
const warn = shrinkWarning(newestCopy(before)?.size ?? null, Buffer.byteLength(sql));
renameSync(tmp, join(dir, name));
log(`Копия сохранена: backups/${name} (${Math.round(Buffer.byteLength(sql) / 1024)} КБ).${warn ? ` Внимание: ${warn}.` : ""}`);

const expired = pickExpired(listBackups(dir));
for (const n of expired) rmSync(join(dir, n), { force: true });
if (expired.length) log(`Стёрты старые автокопии: ${expired.join(", ")}.`);
