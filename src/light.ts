// График отключений света для сводок. Источник — открытые данные Yasno (ДТЕК Дніпровські електромережі, Днепр):
// регион 3, оператор 301. Данные: по группам на сегодня и завтра, слоты в минутах от полуночи. С 28.11.2026 группы в Yasno — «1.1»…«18.1»
// (новая нумерация ДТЕК), хозяйские 3.1 и 3.2 — это 15 и 18 (`LEGACY_TO_NEW`); обе проверяются разом.
// Адрес дома бот не хранит и не знает — только номер группы, который пользователь задаёт в /settings.
import { addDaysWall, fmtHHMM, localDate, wallOf } from "./time/tz.ts";

export const YASNO_URL = "https://app.yasno.ua/api/blackout-service/public/shutdowns/regions/3/dsos/301/planned-outages";

export interface LightDay {
  status: string;
  /** дата в формате ГГГГ-ММ-ДД (по часам Yasno) */
  date: string;
  /** только слоты «света не будет», минуты от полуночи */
  off: { start: number; end: number }[];
}

export type LightData = Record<string, { today: LightDay; tomorrow: LightDay }>;

/**
 * График дня известен: «есть график» или «отключений нет». Со второй половины ноября 2026 Yasno помечает день без отключений
 * статусом `NoOutages` (все слоты «NotPlanned»); раньше бот не знал такого статуса и писал «график не опубликован».
 */
export const hasSchedule = (d: LightDay): boolean => d.status === "ScheduleApplies" || d.status === "NoOutages";

type RawSlot = { start?: number; end?: number; type?: string };
type RawDay = { slots?: RawSlot[]; date?: string; status?: string };

function parseDay(d: RawDay | undefined): LightDay | null {
  if (!d || !Array.isArray(d.slots)) return null;
  const off = d.slots
    .filter((s) => s.type === "Definite" && Number.isFinite(s.start) && Number.isFinite(s.end))
    .map((s) => ({ start: s.start as number, end: s.end as number }))
    .sort((a, b) => a.start - b.start);
  // соседние слоты склеиваем: 13:30–17:30 и 17:30–21:00 -> 13:30–21:00
  const merged: LightDay["off"] = [];
  for (const s of off) {
    const last = merged[merged.length - 1];
    if (last && last.end === s.start) last.end = s.end;
    else merged.push({ ...s });
  }
  return { status: String(d.status ?? ""), date: String(d.date ?? "").slice(0, 10), off: merged };
}

/** Разбор ответа Yasno; группы, которых не удалось разобрать, пропускаются. */
export function parseYasno(json: unknown): LightData {
  const out: LightData = {};
  if (!json || typeof json !== "object") return out;
  for (const [group, v] of Object.entries(json as Record<string, { today?: RawDay; tomorrow?: RawDay }>)) {
    const today = parseDay(v?.today);
    const tomorrow = parseDay(v?.tomorrow);
    if (today && tomorrow) out[group] = { today, tomorrow };
  }
  return out;
}

/** Сколько раз пробуем запросить Yasno за один раз (разовый сбой или таймаут не должен ломать сводку). Каждая попытка — подзапрос Cloudflare. */
export const YASNO_ATTEMPTS = 2;

async function fetchYasnoOnce(fetchFn: typeof fetch): Promise<LightData | null> {
  try {
    const res = await fetchFn(YASNO_URL, { headers: { accept: "application/json", "user-agent": "MeidoBot (personal, 0.1)" }, signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = parseYasno(await res.json());
    return Object.keys(data).length ? data : null;
  } catch {
    return null;
  }
}

/** Запрос к Yasno с повтором: вторая попытка через паузу. null — не ответил ни разу. */
export async function fetchYasno(fetchFn: typeof fetch = fetch, retryDelayMs = 800): Promise<LightData | null> {
  for (let i = 0; i < YASNO_ATTEMPTS; i++) {
    if (i > 0 && retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
    const data = await fetchYasnoOnce(fetchFn);
    if (data) return data;
  }
  return null;
}

/**
 * С 28.11.2026 ДТЕК и Yasno перешли на 18 групп: ключи Yasno «1.1»…«18.1» — это НОВЫЕ номера групп, а не прежние очереди
 * (прежний ключ «3.1» теперь — совсем другая группа). Прежние имена, которыми пользуется хозяин, соответствуют новым так:
 * пост канала аварийной службы 27.11 («Тепер графіки звичних груп відповідають оновленим групам»: 3.1 → 15, 4.1 → 14, 5.1 → 17)
 * и его же «група 18 (3.2)» от 28.11. Остальные соответствия неизвестны — не выдумываем.
 */
export const LEGACY_TO_NEW: Readonly<Record<string, string>> = { "3.1": "15", "3.2": "18", "4.1": "14", "5.1": "17" };
const NEW_TO_LEGACY: Readonly<Record<string, string>> = Object.fromEntries(Object.entries(LEGACY_TO_NEW).map(([old, n]) => [`${n}.1`, old]));

/**
 * Настройка «3», «3.1» или «3.2» -> обе подгруппы очереди: ["3.1", "3.2"] (решение хозяина 2026-11-28: проверять обе разом,
 * подгруппа в настройке не сужает). Не разобралось — пусто.
 */
export function subgroupsOf(group: string | null): string[] {
  const m = /^\s*([1-6])(?:\s*[.,]\s*[12])?\s*$/.exec(group ?? "");
  return m ? [`${m[1]}.1`, `${m[1]}.2`] : [];
}

/** Новая нумерация: в данных есть группа с номером больше шести (прежних очередей было 1–6). */
export const isNewScheme = (data: LightData): boolean => Object.keys(data).some((k) => Number.parseInt(k, 10) > 6);

/** Сколько групп в новой нумерации ДТЕК (с 28.11.2026). */
export const NEW_GROUP_COUNT = 18;

/**
 * Группы хозяина из настройки «Свет: группа». Два вида записи:
 *  — список новых номеров ДТЕК: «g15,16,18» (так пишет экран настроек; номера как на сайте ДТЕК, 1–18, любые, хоть одна);
 *  — прежняя запись «3», «3.1», «3.2» — очередь 3 целиком, то есть группы 15 и 18 (решение 2026-11-28); живёт, пока хозяин не перепишет настройку.
 * `ids` — новые номера («15»), `legacy` — прежние имена тех из них, что известны («3.1»): по ним читаются старые посты канала и старые ключи Yasno.
 */
export interface LightSpec {
  ids: string[];
  legacy: string[];
  /** список новых номеров (true) или прежняя запись (false) */
  explicit: boolean;
}

export function lightSpec(group: string | null): LightSpec {
  const list = /^g(\d{1,2}(?:,\d{1,2})*)$/.exec((group ?? "").trim());
  if (list) {
    const nums = [...new Set(list[1].split(",").map(Number))].filter((n) => n >= 1 && n <= NEW_GROUP_COUNT).sort((a, b) => a - b);
    const ids = nums.map(String);
    return { ids, legacy: ids.map((n) => NEW_TO_LEGACY[`${n}.1`]).filter((n): n is string => !!n), explicit: true };
  }
  const subs = subgroupsOf(group);
  return { ids: subs.map((s) => LEGACY_TO_NEW[s]).filter((n): n is string => !!n), legacy: subs, explicit: false };
}

const INPUT_HINT = `Нужны номера групп ДТЕК от 1 до ${NEW_GROUP_COUNT} через запятую, например 15, 16, 18, или слово «выкл».`;

/**
 * Ввод хозяина в «Свет: группа» -> значение настройки. Номера новые, как на сайте ДТЕК, через запятую или пробел: «16», «15, 16, 18».
 * Прежние имена с известным соответствием переводятся («3.1» -> 15, «3.2» -> 18); неизвестные — ошибка с подсказкой, угадывать не будем.
 */
export function parseGroupInput(text: string): { value: string } | { error: string } {
  const tokens = text
    .toLowerCase()
    .replace(/груп\p{L}*|№/gu, " ")
    .replace(/(?<![\p{L}\d])(?:и|та|і|й)(?![\p{L}\d])/gu, " ")
    .split(/[\s,;]+/)
    .filter(Boolean);
  const ids = new Set<number>();
  for (const t of tokens) {
    if (/^\d{1,2}$/.test(t)) {
      const n = Number(t);
      if (n < 1 || n > NEW_GROUP_COUNT) return { error: `Группы в новой нумерации ДТЕК — от 1 до ${NEW_GROUP_COUNT}, а «${t}» не подходит.` };
      ids.add(n);
    } else if (/^[1-6]\.[12]$/.test(t)) {
      const n = LEGACY_TO_NEW[t];
      if (!n) return { error: `Для очереди ${t} новый номер группы я не знаю: впишите номер, который показывает сайт ДТЕК (от 1 до ${NEW_GROUP_COUNT}).` };
      ids.add(Number(n));
    } else return { error: `Не поняла «${t}». ${INPUT_HINT}` };
  }
  if (ids.size === 0) return { error: INPUT_HINT };
  return { value: `g${[...ids].sort((a, b) => a - b).join(",")}` };
}

/** Что показать в поле ввода: номера групп новой нумерации через запятую («15, 18»; прежняя запись «3» раскрывается в «15, 18»). */
export const groupInputValue = (group: string | null): string => lightSpec(group).ids.join(", ");

/** Ключи Yasno для групп хозяина (по порядку подгрупп 3.1, 3.2 или по возрастанию номеров); отсутствующие в данных пропускаются. */
export function groupsFor(group: string, data: LightData): string[] {
  const spec = lightSpec(group);
  // не разобралось (мусор в старых настройках): как раньше, по ключу и по префиксу
  if (!spec.explicit && spec.legacy.length === 0) {
    return Object.keys(data)
      .filter((g) => g === group || g.startsWith(`${group}.`))
      .sort();
  }
  if (isNewScheme(data)) return spec.ids.map((n) => `${n}.1`).filter((k) => k in data);
  return spec.legacy.filter((s) => s in data);
}

/**
 * Имя группы в тексте для хозяина. Новая нумерация: ключ -> прежнее имя, если оно известно («15.1» -> «3.1»), иначе просто номер
 * («16.1» -> «16», при `newScheme`). Прежние ключи как есть.
 */
export const groupName = (key: string, newScheme = false): string => NEW_TO_LEGACY[key] ?? (newScheme ? key.replace(/\.1$/, "") : key);

/** Прежнее имя группы новой нумерации («15» -> «3.1»), если известно. */
export const legacyNameOf = (id: string): string | null => NEW_TO_LEGACY[`${id}.1`] ?? null;

/** Имя группы с прежним именем в скобках, когда оно известно: «15 (3.1)», «16». Для записи списком номеров. */
const numberedName = (key: string): string => {
  const n = key.replace(/\.1$/, "");
  const old = NEW_TO_LEGACY[key];
  return old ? `${n} (${old})` : n;
};

/** Как называть группы хозяина в сообщениях: по прежней записи — «3.1», по списку номеров — «15 (3.1)». */
export function groupNamer(group: string, data: LightData): (key: string) => string {
  const nw = isNewScheme(data);
  return lightSpec(group).explicit && nw ? numberedName : (k) => groupName(k, nw);
}

/** «группы 3.1 и 3.2», «группы 15 (3.1), 16 и 18 (3.2)», «группа 16». */
const groupsTitle = (names: string[]): string => (names.length > 1 ? `группы ${names.slice(0, -1).join(", ")} и ${names[names.length - 1]}` : `группа ${names[0]}`);

/** Как показать настройку «Свет: группа» в экранах: «группа 3 (3.1 и 3.2)» (прежняя запись) или «группы 15 (3.1), 16 и 18 (3.2)» (список номеров). */
export function lightGroupLabel(group: string): string {
  const spec = lightSpec(group);
  if (spec.explicit) return spec.ids.length ? groupsTitle(spec.ids.map((n) => numberedName(`${n}.1`))) : "группы не заданы";
  const subs = subgroupsOf(group);
  return subs.length ? `группа ${subs[0].split(".")[0]} (${subs.join(" и ")})` : `группа ${group}`;
}

/** То же для заголовка сообщения канала: прежняя запись — «группы 3.1 и 3.2», список номеров — как в экранах; не разобралось — «очередь …». */
export function lightGroupShort(group: string): string {
  const spec = lightSpec(group);
  if (spec.explicit) return lightGroupLabel(group);
  return spec.legacy.length ? `группы ${spec.legacy.join(" и ")}` : `очередь ${group}`;
}

/**
 * День группы для нужной даты. Обычно это «today» / «tomorrow» из ответа Yasno, но сразу после полуночи Yasno может ещё не переключить
 * «today» (там вчерашняя дата, а график на новые сутки лежит в «tomorrow»): тогда берём тот день, у которого дата совпала, а не пишем «не опубликован».
 * Нет совпадения ни у одного — прежний день по названию (его статус и покажется в тексте).
 */
export function dayFor(entry: { today: LightDay; tomorrow: LightDay }, which: "today" | "tomorrow", expectedDate: string): LightDay {
  const primary = entry[which];
  if (primary.date === expectedDate) return primary;
  const other = which === "today" ? entry.tomorrow : entry.today;
  return other.date === expectedDate ? other : primary;
}

const same = (a: LightDay, b: LightDay) => a.status === b.status && JSON.stringify(a.off) === JSON.stringify(b.off);
const range = (s: { start: number; end: number }) => `${fmtHHMM(s.start)}–${fmtHHMM(s.end)}`;

/**
 * Строки для сводки: график на сегодня или на завтра для обеих подгрупп хозяина. Совпали — одна строка с обоими именами
 * («группы 3.1 и 3.2»), разошлись — отдельная строка на каждую. `waitHint` — необязательное пояснение в скобках, когда график ещё не вышел.
 */
export function lightLines(which: "today" | "tomorrow", group: string, data: LightData, expectedDate: string, waitHint?: string): string[] {
  const keys = groupsFor(group, data);
  const when = which === "today" ? "сегодня" : "завтра";
  if (keys.length === 0) return [`График света: группа ${lightSpec(group).explicit ? lightSpec(group).ids.join(", ") : group} не найдена (проверьте номер в /settings).`];
  const describe = (d: LightDay): string => {
    if (d.status === "WaitingForSchedule" || d.date !== expectedDate) return waitHint ? `график ещё не опубликован (${waitHint})` : "график ещё не опубликован";
    if (d.status === "EmergencyShutdowns") return "Yasno сейчас показывает «аварийные отключения» без часов, график не опубликован (проверьте сайт ДТЭК)";
    if (!hasSchedule(d)) return `график не опубликован (статус Yasno «${d.status}»)`;
    return d.off.length ? `света не будет ${d.off.map(range).join(", ")}` : "отключений нет";
  };
  const days = keys.map((k) => dayFor(data[k], which, expectedDate));
  const nameOf = groupNamer(group, data);
  const names = keys.map(nameOf);
  // сравниваем готовые тексты: два «график ещё не опубликован» с разной вчерашней начинкой — одна строка, а не две одинаковые
  const texts = days.map(describe);
  if (texts.every((t) => t === texts[0])) return [`Свет ${when} (${groupsTitle(names)}): ${texts[0]}.`];
  return keys.map((_, i) => `Свет ${when} (группа ${names[i]}): ${texts[i]}.`);
}

export interface ScheduleCheck {
  /** emergency — Yasno сейчас показывает «аварийные отключения»: графики не действуют */
  verdict: "yes" | "no" | "mixed" | "unknown" | "emergency";
  /** интервал «света не будет», в который попал момент, например «17:30–20:30» */
  range?: string;
  /** при «mixed»: что показал график каждой подгруппы (имя — прежнее, «3.1», «3.2») */
  parts?: { name: string; verdict: ScheduleCheck["verdict"]; range?: string }[];
}

/** Допуск: сеть может отключиться чуть раньше начала слота. */
export const SCHEDULE_SLACK_MIN = 15;

/**
 * Попал ли момент `at` в график отключений группы («по графику» или нет).
 * Проверяются обе подгруппы (3.1 и 3.2); ответы разные — «mixed» с разбивкой по подгруппам (`parts`). Нет данных на эту дату — «unknown».
 */
export function checkSchedule(at: number, group: string, data: LightData, tz: string): ScheduleCheck {
  const w = wallOf(at, tz);
  const date = `${w.y}-${String(w.mo).padStart(2, "0")}-${String(w.d).padStart(2, "0")}`;
  const minute = w.h * 60 + w.mi;
  const results: ScheduleCheck[] = [];
  const keys = groupsFor(group, data);
  for (const k of keys) {
    const day = [data[k].today, data[k].tomorrow].find((d) => d.date === date);
    if (day?.status === "EmergencyShutdowns") {
      results.push({ verdict: "emergency" });
      continue;
    }
    if (!day || !hasSchedule(day)) {
      results.push({ verdict: "unknown" });
      continue;
    }
    const hit = day.off.find((s) => minute >= s.start - SCHEDULE_SLACK_MIN && minute < s.end);
    results.push(hit ? { verdict: "yes", range: range(hit) } : { verdict: "no" });
  }
  if (results.length === 0 || results.every((r) => r.verdict === "unknown")) return { verdict: "unknown" };
  const first = results[0];
  if (results.every((r) => r.verdict === first.verdict && r.range === first.range)) return first;
  const nameOf = groupNamer(group, data);
  return { verdict: "mixed", parts: results.map((r, i) => ({ name: nameOf(keys[i]), ...r })) };
}

/** Опубликован ли график на «сегодня» или «завтра» для всех подгрупп группы (на нужную дату). */
export function publishedFor(which: "today" | "tomorrow", group: string, data: LightData, expectedDate: string): boolean {
  const keys = groupsFor(group, data);
  return keys.length > 0 && keys.every((k) => {
    const d = dayFor(data[k], which, expectedDate);
    return hasSchedule(d) && d.date === expectedDate;
  });
}

/**
 * «Сейчас по графику…»: идёт ли отключение и когда следующее. Подгруппы совпали — одна фраза, разошлись — по фразе на каждую
 * («Сейчас по графику: 3.1 — света нет, включат около 10:30; 3.2 — свет есть, …»). null — график на сегодня неизвестен.
 */
export function nowLine(now: number, group: string, data: LightData, tz: string): string | null {
  const w = wallOf(now, tz);
  const date = `${w.y}-${String(w.mo).padStart(2, "0")}-${String(w.d).padStart(2, "0")}`;
  const minute = w.h * 60 + w.mi;
  const parts: { name: string; text: string }[] = [];
  const nameOf = groupNamer(group, data);
  for (const k of groupsFor(group, data)) {
    const day = dayFor(data[k], "today", date);
    if (!hasSchedule(day) || day.date !== date) return null;
    const inside = day.off.find((s) => minute >= s.start && minute < s.end);
    const next = day.off.find((s) => s.start > minute);
    parts.push({
      name: nameOf(k),
      text: inside
        ? `света нет, включат около ${fmtHHMM(inside.end)}`
        : next
          ? `свет есть, ближайшее отключение в ${fmtHHMM(next.start)}`
          : day.status === "NoOutages"
            ? "свет есть, сегодня отключений нет"
            : "свет есть, сегодня отключений больше нет",
    });
  }
  if (parts.length === 0) return null;
  if (parts.every((p) => p.text === parts[0].text)) return `Сейчас по графику ${parts[0].text}.`;
  return `Сейчас по графику: ${parts.map((p) => `${p.name} — ${p.text}`).join("; ")}.`;
}

/** Пояснение к «завтра ещё не опубликован» в полном ответе: Yasno выкладывает завтрашний график вечером (обычно около 20:00, бывает позже), ночью и днём его нет. */
export const TOMORROW_WAIT_HINT = "Yasno выкладывает завтрашний график вечером";

/**
 * Полный ответ «график света»: сегодня, «сейчас», завтра. Один вид для кнопки «Свет», команды /light и вопроса текстом в канале.
 * Сутки считаются по календарю, а не по тому, «что уже вышло»: ночью после полуночи «сегодня» — это уже новые сутки (их график Yasno выложил
 * накануне вечером), а «завтра» честно подписано «появится вечером», пока Yasno его не выложил.
 */
export function lightFullText(now: number, tz: string, group: string, data: LightData | null): string {
  if (!data) return "Не удалось получить график: Yasno не отвечает. Попробуйте позже.";
  const today = localDate(now, tz);
  const tomorrow = localDate(addDaysWall(now, 1, tz), tz);
  return [...lightLines("today", group, data, today), nowLine(now, group, data, tz), ...lightLines("tomorrow", group, data, tomorrow, TOMORROW_WAIT_HINT)].filter(Boolean).join("\n");
}

/** «2026-11-08» -> «11.08.2026» (американский формат месяц.день.год: решение пользователя 2026-11-08). */
export function usDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${m}.${d}.${y}`;
}

const TODAY_HEADS: ((a: string, date: string) => string)[] = [
  (a, date) => `${a}, график света на сегодня (${date}) наконец опубликован.`,
  (a, date) => `${a}, на сегодня (${date}) вышел график отключений.`,
];

const DIGEST_HEADS: ((a: string, date: string) => string)[] = [
  (a, date) => `${a}, график отключений на завтра ${date} опубликован.`,
  (a, date) => `${a}, на завтра (${date}) вышел график отключений.`,
  (a, date) => `${a}, график света на ${date} уже появился.`,
  (a, date) => `${a}, график отключений на ${date} опубликован.`,
];

/**
 * Сообщение «график на завтра опубликован»: заголовок (одна из нескольких формулировок, выбор по дате, чтобы не повторяться изо дня в день)
 * и строка «Света не будет 03:30–07:30, 14:00–18:00.». Если подгруппы расходятся, строка на каждую.
 */
export function tomorrowDigest(group: string, data: LightData, tomorrowIso: string, address: string, which: "today" | "tomorrow" = "tomorrow"): string {
  const a = address.charAt(0).toUpperCase() + address.slice(1);
  const seed = Number(tomorrowIso.replace(/-/g, "")) % DIGEST_HEADS.length;
  const head = which === "today" ? TODAY_HEADS[seed % TODAY_HEADS.length](a, usDate(tomorrowIso)) : DIGEST_HEADS[seed](a, usDate(tomorrowIso));
  const keys = groupsFor(group, data);
  const days = keys.map((k) => data[k][which]);
  const nameOf = groupNamer(group, data);
  const text = (d: LightDay) => (d.off.length ? `Света не будет ${d.off.map(range).join(", ")}.` : "Отключений не будет.");
  const body = days.every((d) => same(d, days[0]))
    ? [text(days[0])]
    : keys.map((k, i) => `Группа ${nameOf(k)}: ${text(days[i]).charAt(0).toLowerCase()}${text(days[i]).slice(1)}`);
  return [head, ...body].join("\n");
}
