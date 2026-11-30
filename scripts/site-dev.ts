// Сайт со списками у себя на ПК, без Cloudflare и Discord: Worker-обработчик `/site` поверх базы-заглушки в памяти с выдуманными тайтлами.
// Запуск: npm run site-dev  (адрес http://localhost:8787/site; пароль — из переменной SITE_PASSWORD, иначе «dev»). Настоящие данные и секреты не нужны и не используются.
import { createServer } from "node:http";
import { Counter, Repo } from "../src/db/repo.ts";
import { createFromText } from "../src/intake.ts";
import { handleSite } from "../src/web/handler.ts";
import { FakeD1 } from "../test/d1shim.ts";

if (typeof process !== "undefined") process.stdout.setDefaultEncoding?.("utf8");

const PORT = Number(process.env.PORT ?? 8787);
const PASSWORD = process.env.SITE_PASSWORD ?? "dev";
const d1 = new FakeD1();
const now = Date.now();
const H = 3600_000;
const DAY = 24 * H;

// выдуманные тайтлы: разные статусы, число серий, вышедшие и будущие серии
const anime: [number, string, string | null, string, number, number, number | null, string | null, number | null, number | null, number, number][] = [
  // mal, ru, orig, status, watched, liked, episodes, src_status, next_ep, next_at, aired, id-free
  [1001, "Волшебница из зимнего леса", "Winter Forest Witch", "watching", 5, 0, 12, "RELEASING", 8, now + 2 * DAY, 7, 0],
  [1002, "Кафе на краю света", "Cafe at the End", "watching", 11, 1, 12, "RELEASING", 12, now + 5 * DAY, 11, 0],
  [1003, "Академия летающих кораблей: часть вторая", "Airship Academy 2", "watching", 0, 0, 24, "RELEASING", 3, now + 1 * DAY, 2, 0],
  [1004, "Бесконечная дорога", "Endless Road", "watching", 410, 2, null, "RELEASING", 412, now + 3 * DAY, 411, 0],
  [1005, "Тихий город", "Quiet Town", "planned", 0, 0, 13, "FINISHED", null, null, 13, 0],
  [1006, "Новый рубеж", "New Frontier", "planned", 0, 0, 12, null, 1, now + 20 * DAY, 0, 0],
  [1007, "Последний поезд в Токио", "Last Train", "done", 0, 2, 26, "FINISHED", null, null, 26, 0],
  [1008, "Мой сосед — робот", "My Neighbor Robot", "done", 0, 1, 12, "FINISHED", null, null, 12, 0],
  [1009, "Скучный детектив", "Boring Detective", "dropped", 3, -2, 24, "FINISHED", null, null, 24, 0],
  [1010, "Так себе комедия", "Meh Comedy", "done", 0, -1, 12, "FINISHED", null, null, 12, 0],
];
for (const a of anime) {
  d1.sqlite
    .prepare(
      `INSERT INTO anime (mal_id, title_ru, title_orig, status, watched, liked, episodes, src_status, next_ep, next_at, aired_ep, added_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7], a[8], a[9], a[10], now - 30 * DAY, now - (a[0] % 10) * DAY);
}
for (let i = 0; i < 70; i++) {
  d1.sqlite
    .prepare("INSERT INTO anime (mal_id, title_ru, title_orig, status, watched, liked, episodes, src_status, aired_ep, added_at, updated_at) VALUES (?, ?, ?, 'done', 0, 1, 12, 'FINISHED', 12, ?, ?)")
    .run(2000 + i, `Просмотренный тайтл ${i + 1}`, `Watched Title ${i + 1}`, now - 60 * DAY, now - i * H);
}

const reading: [number, string, string, string, string, string, number | null, number | null, number | null, number | null, number | null, string | null, number | null, number | null, string | null][] = [
  // mal, kind, ru, orig, status, unit, read_ch, read_vol, ru_ch, ru_vol, total_ch, src_status, src_ch, src_vol, src_url
  [5001, "manga", "Кауру и дождливый день", "Kauru", "reading", "ch", 120, null, 149, 15, null, "ongoing", 160, 16, "https://example.com/kauru"],
  [5002, "manga", "Рыцарь из пустоты", "Void Knight", "waiting", "ch", 44, null, 44, 5, null, "ongoing", 46, 5, null],
  [5003, "manga", "Сад забытых слов", "Garden of Words", "planned", "ch", null, null, 80, 9, 80, "finished", 80, 9, null],
  [5004, "manga", "Стальной повар", "Steel Chef", "done", "ch", 210, null, 210, 22, 210, "finished", 210, 22, null],
  [5005, "ranobe", "Хроники туманного моря", "Fog Sea Chronicles", "reading", "vol", null, 5, 120, 8, null, "ongoing", 120, 9, "https://example.com/fog"],
  [5006, "ranobe", "Принцесса и библиотекарь", "Princess & Librarian", "reading", "vol", null, 2, null, 4, 4, "finished", 40, 4, null],
  [5007, "ranobe", "Дневник пасмурных дней", "Cloudy Diary", "dropped", "vol", null, 1, null, 3, null, "ongoing", 20, 3, null],
];
for (const r of reading) {
  d1.sqlite
    .prepare(
      `INSERT INTO reading (mal_id, kind, title_ru, title_orig, status, unit, read_ch, read_vol, ru_ch, ru_vol, total_ch, src_status, src_ch, src_vol, src_url, added_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(...r, now - 40 * DAY, now - 2 * DAY);
}

// выдуманные дела: разные состояния (висит, сегодня, неделя, без срока, повтор, таймер, замороженное)
{
  const repo = new Repo(d1.asD1, new Counter(1000));
  const { settings } = await repo.loadConfig();
  const mk = async (text: string): Promise<number> => {
    const r = await createFromText({ repo, settings, now }, text, "menu");
    if (r.kind !== "created") throw new Error(`не создано: ${text}`);
    return r.occId;
  };
  const hot = await mk("через 10 минут позвонить в банк");
  const fired = await mk("через 20 минут оплатить интернет");
  await mk("сегодня в 23:50 забрать посылку");
  await mk("завтра в 10 купить хлеб");
  await mk("через 3 дня встреча с врачом");
  await mk("позвонить маме");
  await mk("записаться на стрижку");
  await mk("каждый день в 23:00 выпить таблетки");
  await mk("каждые 30 минут разминка до 23:00");
  await mk("через 2 недели продлить страховку");
  const old = await mk("через 5 минут старое дело, про которое забыли");
  d1.sqlite.prepare("UPDATE occurrences SET state = 'overdue', due_at = ?, next_fire_at = NULL WHERE id = ?").run(now - 26 * H, hot);
  d1.sqlite.prepare("UPDATE occurrences SET state = 'fired', due_at = ?, next_fire_at = ? WHERE id = ?").run(now - 20 * 60_000, now + 10 * 60_000, fired);
  d1.sqlite.prepare("UPDATE occurrences SET state = 'cancelled', closed_reason = 'frozen', closed_at = ?, due_at = ?, next_fire_at = NULL WHERE id = ?").run(now - 5 * DAY, now - 40 * DAY, old);
}

const server = createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const url = `http://localhost:${PORT}${req.url ?? "/"}`;
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  const body = req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks);
  const request = new Request(url, { method: req.method, headers, body });
  const repo = new Repo(d1.asD1, new Counter(1000));
  const r = await handleSite(request, { repo, now: Date.now(), password: PASSWORD });
  const out: Record<string, string | string[]> = {};
  r.headers.forEach((v, k) => {
    if (k !== "set-cookie") out[k] = v;
  });
  const cookies = r.headers.getSetCookie();
  if (cookies.length) out["set-cookie"] = cookies;
  res.writeHead(r.status, out);
  res.end(Buffer.from(await r.arrayBuffer()));
});
server.listen(PORT, () => console.log(`Сайт со списками: http://localhost:${PORT}/site  (пароль: ${PASSWORD === "dev" ? "dev" : "из SITE_PASSWORD"})`));
