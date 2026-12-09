// «Копия дел» (⋯ Ещё → 📤 Копия дел): бот собирает читаемый JSON с делами, повторами, аниме, чтением, календарём и
// безобидными настройками и присылает файлом в личные сообщения. Чистая сборка (без Discord) — здесь, отправка — в interactions.ts.
//
// Что НЕ входит (и проверяется тестами): служебные значения (`meta` — там ключи датчика света и отчёта ПК), каналы Discord и
// «отъезд» из настроек, журнал событий, история сообщений-напоминаний, настроение горничной, дела с секретом (флаг) и дела,
// текст которых похож на пароль, ключ или карту (на случай старой записи). Удалённые дела и дела со стёртым текстом тоже не входят.
import { type Repo, op } from "./db/repo.ts";
import { describeRecipe } from "./time/format.ts";
import { localDate, offsetAt, wallOf } from "./time/tz.ts";
import type { Recipe } from "./recur.ts";
import { detectSecret } from "./secrets.ts";
import { SETTING_KEYS } from "./settings.ts";

/** Версия схемы файла: растёт, если меняются названия полей или их смысл. */
export const EXPORT_SCHEMA = 1;
/** Предел вложения: у Discord в личке 10 МБ; берём с запасом. */
export const EXPORT_MAX_BYTES = 8 * 1024 * 1024;

/** Настройки, которые попадают в копию: все, кроме каналов Discord, списка каналов приёма и «в отъезде до». */
export const EXPORT_SETTING_KEYS: readonly string[] = SETTING_KEYS.filter((k) => !k.startsWith("ch_") && k !== "intake" && k !== "away_until");

interface ItemRow {
  id: number; kind: string; title: string; body: string | null; category: string | null; tags: string | null; created_at: number;
  source: string; critical: number; plain: number; weight: number; ladder: string | null;
}
interface RuleRow { item_id: number; recipe: string; tz: string; lead_days: string | null; until_at: number | null }
interface OccRow {
  id: number; item_id: number; kind: string; lead_days: number | null; due_at: number | null; state: string; fire_count: number;
  snooze_count: number; next_fire_at: number | null; created_at: number; closed_at: number | null; closed_reason: string | null;
}
interface AnimeRow {
  mal_id: number; title_ru: string; title_orig: string | null; status: string; watched: number; liked: number; notify: number;
  episodes: number | null; src_status: string | null; drop_reason: string | null; added_at: number;
}
interface ReadingRow {
  mal_id: number; kind: string; title_ru: string; title_orig: string | null; status: string; unit: string; read_ch: number | null;
  read_vol: number | null; liked: number; total_ch: number | null; total_vol: number | null; src_status: string | null; added_at: number;
}
interface AnnualRow { kind: string; name: string; month: number; day: number; year: number | null; marked: string | null; created_at: number }

export interface RawData {
  items: ItemRow[];
  rules: RuleRow[];
  occs: OccRow[];
  anime: AnimeRow[];
  reading: ReadingRow[];
  annuals: AnnualRow[];
  settings: { key: string; value: string }[];
  /** какие из необязательных таблиц не удалось прочитать (нет такой таблицы на сервере) */
  missing: string[];
}

const KIND: Record<string, string> = { reminder: "напоминание", timer: "таймер", note: "заметка", link: "ссылка", file: "файл" };
const SOURCE: Record<string, string> = { slash: "команда", menu: "меню", dm: "личка", inbox: "входящие", channel: "канал «бот»", siri: "Siri", share: "«Поделиться»" };
const STATE: Record<string, string> = {
  draft: "без срока", planned: "запланировано", fired: "напомнило, ждёт ответа", snoozed: "отложено", overdue: "просрочено", done: "готово", cancelled: "отменено",
};
const REASON: Record<string, string> = { frozen: "заморожено (давно без ответа)", not_needed: "не нужно", edit: "заменено правкой", next: "пришло следующее повторение", done: "готово", main_done: "готово (основное сделано)" };
const WEIGHT = ["решает бот", "мелочь", "главное"];
const ANIME_STATUS: Record<string, string> = { watching: "смотрю", planned: "в планах", done: "просмотрено", dropped: "брошено" };
const READING_STATUS: Record<string, string> = { reading: "читаю", planned: "в планах", done: "дочитано", dropped: "брошено", waiting: "жду продолжения" };
const READING_KIND: Record<string, string> = { manga: "манга", ranobe: "ранобэ" };
const ANNUAL_KIND: Record<string, string> = { birthday: "день рождения", tax: "налог", doc: "документ", pay: "платёж", other: "другое" };
const LIKED: Record<number, string> = { 2: "в восторге", 1: "понравилось", 0: "нет отметки", [-1]: "так себе", [-2]: "не понравилось" };

const CLOSED = new Set(["done", "cancelled"]);

const p2 = (n: number) => String(n).padStart(2, "0");

/** Время в поясе владельца с поправкой: «2026-12-08T09:00+02:00» (однозначно и читаемо). */
export function localIso(ms: number, tz: string): string {
  const w = wallOf(ms, tz);
  const off = Math.round(offsetAt(ms, tz) / 60_000);
  const sign = off < 0 ? "-" : "+";
  const a = Math.abs(off);
  return `${w.y}-${p2(w.mo)}-${p2(w.d)}T${p2(w.h)}:${p2(w.mi)}${sign}${p2(Math.floor(a / 60))}:${p2(a % 60)}`;
}

const when = (ms: number | null, tz: string): string | null => (ms === null || ms === undefined ? null : localIso(ms, tz));
const noNull = <T extends Record<string, unknown>>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)) as Partial<T>;

function parseJson(s: string | null): unknown {
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/** Читает из базы всё нужное одной сборкой запросов (необязательные таблицы — каждая отдельно, чтобы отсутствие одной не ломало остальное). */
export async function readRaw(repo: Repo): Promise<RawData> {
  const [it, ru, oc, se] = await repo.exec([
    op("SELECT id, kind, title, body, category, tags, created_at, source, critical, plain, weight, ladder FROM items WHERE secret_flag = 0 AND archived_at IS NULL AND scrubbed_at IS NULL ORDER BY id"),
    op("SELECT r.item_id, r.recipe, r.tz, r.lead_days, r.until_at FROM rules r JOIN items i ON i.id = r.item_id WHERE i.secret_flag = 0 AND i.archived_at IS NULL AND i.scrubbed_at IS NULL"),
    op("SELECT o.id, o.item_id, o.kind, o.lead_days, o.due_at, o.state, o.fire_count, o.snooze_count, o.next_fire_at, o.created_at, o.closed_at, o.closed_reason FROM occurrences o JOIN items i ON i.id = o.item_id WHERE i.secret_flag = 0 AND i.archived_at IS NULL AND i.scrubbed_at IS NULL ORDER BY o.id"),
    op(`SELECT key, value FROM settings WHERE key IN (${EXPORT_SETTING_KEYS.map(() => "?").join(", ")}) ORDER BY key`, ...EXPORT_SETTING_KEYS),
  ]);
  const missing: string[] = [];
  const optional = async <T>(name: string, sql: string): Promise<T[]> => {
    try {
      return await repo.all<T>(sql);
    } catch {
      missing.push(name);
      return [];
    }
  };
  const anime = await optional<AnimeRow>("аниме", "SELECT mal_id, title_ru, title_orig, status, watched, liked, notify, episodes, src_status, drop_reason, added_at FROM anime ORDER BY id");
  const reading = await optional<ReadingRow>("чтение", "SELECT mal_id, kind, title_ru, title_orig, status, unit, read_ch, read_vol, liked, total_ch, total_vol, src_status, added_at FROM reading ORDER BY id");
  const annuals = await optional<AnnualRow>("календарь", "SELECT kind, name, month, day, year, marked, created_at FROM annuals ORDER BY id");
  return {
    items: (it.results ?? []) as ItemRow[],
    rules: (ru.results ?? []) as RuleRow[],
    occs: (oc.results ?? []) as OccRow[],
    settings: (se.results ?? []) as { key: string; value: string }[],
    anime, reading, annuals, missing,
  };
}

export interface ExportCounts {
  дела: number;
  повторяющиеся: number;
  аниме: number;
  чтение: number;
  календарь: number;
}

export interface ExportResult {
  /** имя файла: meido-ГГГГ-ММ-ДД.json */
  name: string;
  content: string;
  bytes: number;
  counts: ExportCounts;
  /** файл урезан, чтобы влезть в предел Discord (закрытые дела убраны) */
  trimmed: boolean;
  /** пропущено дел из-за секрета (их текст файл не получает) */
  skippedSecrets: number;
  missing: string[];
}

/** Собранная структура (до превращения в текст). `trimLevel` 1 — без закрытых срабатываний и законченных дел. */
function assemble(raw: RawData, now: number, tz: string, trimLevel: 0 | 1): { doc: Record<string, unknown>; counts: ExportCounts; skippedSecrets: number } {
  let skippedSecrets = 0;
  const rules = new Map(raw.rules.map((r) => [r.item_id, r]));
  const occs = new Map<number, OccRow[]>();
  for (const o of raw.occs) {
    const l = occs.get(o.item_id);
    if (l) l.push(o);
    else occs.set(o.item_id, [o]);
  }

  const items: Record<string, unknown>[] = [];
  let recurring = 0;
  for (const it of raw.items) {
    if (detectSecret(`${it.title}\n${it.body ?? ""}\n${it.category ?? ""}\n${it.tags ?? ""}`).secret) {
      skippedSecrets++;
      continue;
    }
    const rule = rules.get(it.id);
    const all = occs.get(it.id) ?? [];
    const hasOpen = all.some((o) => !CLOSED.has(o.state) || (o.state === "cancelled" && o.closed_reason === "frozen"));
    // урезание: закончившееся дело без повтора и с одними закрытыми срабатываниями не берём
    if (trimLevel === 1 && !rule && !hasOpen) continue;
    const list = trimLevel === 1 ? all.filter((o) => !CLOSED.has(o.state) || o.closed_reason === "frozen") : all;
    let ruleOut: Record<string, unknown> | undefined;
    if (rule) {
      recurring++;
      const recipe = parseJson(rule.recipe) as Recipe | string | null;
      let words: string | null = null;
      if (recipe && typeof recipe === "object") {
        try {
          words = describeRecipe(recipe, rule.tz);
        } catch {
          words = null;
        }
      }
      ruleOut = noNull({
        словами: words,
        часовой_пояс: rule.tz,
        заранее_за_дней: parseJson(rule.lead_days),
        до: when(rule.until_at, rule.tz),
        точное_правило: recipe,
      });
    }
    items.push(
      noNull({
        номер: it.id,
        вид: KIND[it.kind] ?? it.kind,
        название: it.title,
        текст: it.body,
        категория: it.category,
        метки: it.tags,
        создано: localIso(it.created_at, tz),
        откуда: SOURCE[it.source] ?? it.source,
        пробивает_тихие_часы: it.critical === 1 ? true : null,
        без_стиля: it.plain === 1 ? true : null,
        важность: it.weight ? (WEIGHT[it.weight] ?? it.weight) : null,
        лестница_напоминаний: parseJson(it.ladder),
        повтор: ruleOut,
        срабатывания: list.map((o) =>
          noNull({
            номер: o.id,
            вид: o.kind === "lead" ? `заранее${o.lead_days ? ` (за ${o.lead_days} дн.)` : ""}` : "основное",
            срок: when(o.due_at, tz),
            состояние: STATE[o.state] ?? o.state,
            следующее_напоминание: o.next_fire_at ? when(o.next_fire_at, tz) : null,
            сколько_раз_напомнило: o.fire_count || null,
            сколько_раз_отложено: o.snooze_count || null,
            создано: localIso(o.created_at, tz),
            закрыто: when(o.closed_at, tz),
            причина_закрытия: o.closed_reason ? (REASON[o.closed_reason] ?? o.closed_reason) : null,
          }),
        ),
      }),
    );
  }

  const anime = raw.anime.map((a) =>
    noNull({
      номер_MAL: a.mal_id,
      название: a.title_ru,
      оригинал: a.title_orig,
      статус: ANIME_STATUS[a.status] ?? a.status,
      просмотрено_серий: a.watched,
      всего_серий: a.episodes,
      отметка: LIKED[a.liked] ?? a.liked,
      напоминать_о_сериях: a.notify === 1,
      состояние_в_источнике: a.src_status,
      почему_бросил: a.drop_reason,
      добавлено: localIso(a.added_at, tz),
    }),
  );
  const reading = raw.reading.map((r) =>
    noNull({
      номер_MAL: r.mal_id,
      вид: READING_KIND[r.kind] ?? r.kind,
      название: r.title_ru,
      оригинал: r.title_orig,
      статус: READING_STATUS[r.status] ?? r.status,
      считаю: r.unit === "vol" ? "томами" : "главами",
      прочитано_глав: r.read_ch,
      прочитано_томов: r.read_vol,
      всего_глав: r.total_ch,
      всего_томов: r.total_vol,
      отметка: LIKED[r.liked] ?? r.liked,
      состояние_в_источнике: r.src_status,
      добавлено: localIso(r.added_at, tz),
    }),
  );
  const annuals = raw.annuals.map((a) =>
    noNull({
      вид: ANNUAL_KIND[a.kind] ?? a.kind,
      название: a.name,
      месяц: a.month,
      день: a.day,
      год: a.year,
      отметка: a.marked,
      добавлено: localIso(a.created_at, tz),
    }),
  );
  const settings: Record<string, string> = {};
  for (const s of raw.settings) if (EXPORT_SETTING_KEYS.includes(s.key)) settings[s.key] = s.value;

  const counts: ExportCounts = { дела: items.length, повторяющиеся: recurring, аниме: anime.length, чтение: reading.length, календарь: annuals.length };
  const doc: Record<string, unknown> = {
    версия_схемы: EXPORT_SCHEMA,
    что_это: "Копия дел бота Meido. Читать можно в любом текстовом редакторе. Хранить в надёжном месте: здесь ваши дела.",
    создано: localIso(now, tz),
    часовой_пояс: tz,
    все_даты: "по времени вашего часового пояса, с поправкой от UTC (например, 2026-12-08T09:00+02:00)",
    не_входит: ["журнал событий бота", "ключи и ссылки датчика света и отчёта ПК", "каналы Discord", "пароли, ключи и номера карт (бот их не хранит)", "удалённые дела и дела со стёртым текстом"],
    итого: counts,
    ...(trimLevel === 1 ? { обрезано: "Файл не влез в предел Discord: закрытые дела и закрытые срабатывания убраны, открытые и повторяющиеся остались." } : {}),
    дела: items,
    аниме: anime,
    чтение: reading,
    календарь: annuals,
    настройки: settings,
    ...(skippedSecrets ? { пропущено_из_за_секрета: skippedSecrets } : {}),
  };
  return { doc, counts, skippedSecrets };
}

const byteLength = (s: string) => new TextEncoder().encode(s).length;

/** Из сырых строк — готовый файл. Сначала с отступами, если велик — плотно, если всё равно велик — без закрытых дел; не влезло — null. */
export function makeExport(raw: RawData, now: number, tz: string, maxBytes = EXPORT_MAX_BYTES): ExportResult | null {
  const name = `meido-${localDate(now, tz)}.json`;
  const finish = (a: ReturnType<typeof assemble>, indent: number | undefined, trimmed: boolean): ExportResult | null => {
    const content = JSON.stringify(a.doc, null, indent);
    const bytes = byteLength(content);
    if (bytes > maxBytes) return null;
    return { name, content, bytes, counts: a.counts, trimmed, skippedSecrets: a.skippedSecrets, missing: raw.missing };
  };
  const full = assemble(raw, now, tz, 0);
  const pretty = finish(full, 2, false);
  if (pretty) return pretty;
  const dense = finish(full, undefined, false);
  if (dense) return dense;
  const cut = assemble(raw, now, tz, 1);
  return finish(cut, undefined, true);
}

export async function buildExport(repo: Repo, now: number, tz: string, maxBytes = EXPORT_MAX_BYTES): Promise<ExportResult | null> {
  return makeExport(await readRaw(repo), now, tz, maxBytes);
}

/** Подпись к файлу в личке и ответ на кнопку: сколько чего. `weekly` — файл пришёл сам, по воскресеньям: в подпись добавлено, как это выключить. */
export function exportCaption(r: ExportResult, now: number, tz: string, weekly = false): string {
  const c = r.counts;
  const parts = [`дел ${c.дела}`];
  if (c.повторяющиеся) parts.push(`из них повторяющихся ${c.повторяющиеся}`);
  if (c.аниме) parts.push(`аниме ${c.аниме}`);
  if (c.чтение) parts.push(`чтение ${c.чтение}`);
  if (c.календарь) parts.push(`дат в календаре ${c.календарь}`);
  const sizeKb = Math.max(1, Math.round(r.bytes / 1024));
  return [
    `**${weekly ? "Копия дел на воскресенье" : "Копия дел"}** на ${localIso(now, tz).replace("T", ", ").slice(0, 17)}`,
    `В файле: ${parts.join(", ")} (${sizeKb} КБ).`,
    r.trimmed ? "Файл получился слишком большим для Discord, поэтому закрытые дела в него не вошли." : "",
    "Это обычный текстовый файл, его откроет любой редактор. Храните в надёжном месте: в нём ваши дела. Паролей, ключей и журнала событий в файле нет.",
    weekly ? "Такая копия приходит сама каждое воскресенье утром. Выключить: на сайте, вкладка «⚙» → «Ещё настройки» → «Копия дел по воскресеньям»." : "",
  ].filter(Boolean).join("\n");
}
