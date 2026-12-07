// Разбор русских фраз: «завтра в 10 купить хлеб», «каждые 20 минут проверить плиту до 23:00»,
// «каждый месяц 20-го оплатить ФОП заранее за 7, 3 и 1 день», «каждую вторую пятницу в 15:00 отчёт».
// Даты-слова, время и интервалы разбираем сами (предсказуемо, без сюрпризов с часовыми поясами);
// chrono-node (ru) подключаем для дат с названием месяца («20 ноября», «15 марта 2027»).
import * as chrono from "chrono-node";
import { type Recipe, clampDay, startSeries } from "../recur.ts";
import {
  DAY,
  HOUR,
  MINUTE,
  addDaysWall,
  civilDay,
  daysInMonth,
  fromCivilDay,
  wallOf,
  wallToUtc,
} from "./tz.ts";

export interface ParseOptions {
  now: number;
  tz: string;
  /** время для дел «на дату без часа», минуты от полуночи (по умолчанию 09:00) */
  defaultTime?: number;
  /** что значит «утром», минуты от полуночи (по умолчанию 09:00) */
  morningTime?: number;
  /** что значит «вечером», минуты от полуночи (по умолчанию 19:00) */
  eveningTime?: number;
}

export interface Parsed {
  title: string;
  /** первое срабатывание (UTC, мс) или null, если время не названо */
  due: number | null;
  /** названное время уже прошло */
  past: boolean;
  recipe: Recipe | null;
  /** «заранее за N дней» */
  leadDays: number[];
  critical: boolean;
  /** метка веса словом хозяина: «мелочь» (minor) или «главное» (major); нет метки — вес решает бот */
  weight?: "minor" | "major";
  /** интервальный таймер («каждые 20 минут») */
  timer: boolean;
  /** повтор распознан, но завершился до первого срабатывания */
  seriesEmpty: boolean;
  /** названа дата, которой нет в календаре («30 февраля», «02.30», «31 апреля»): срок не ставим, спрашиваем число заново (только у разовых дел) */
  badDate?: { y: number; mo: number; d: number };
}

const B = "(?<![\\p{L}\\p{N}])";
const E = "(?![\\p{L}\\p{N}])";
const rx = (src: string, flags = "iu") => new RegExp(src, flags);

const NUMW =
  "\\d+(?:[.,]\\d+)?|один|одну|одна|два|две|три|четыре|пять|шесть|семь|восемь|девять|десять|пятнадцать|двадцать|тридцать|сорок|пятьдесят";
// последние три — сокращения после числа: «10м», «2ч», «3д» (м — минуты, не месяцы)
const UNIT = "минут\\p{L}*|мин|час\\p{L}*|дн\\p{L}*|день|сутки|недел\\p{L}*|месяц\\p{L}*|год\\p{L}*|лет|м|ч|д";
const WD =
  "понедельник\\p{L}*|вторник\\p{L}*|сред[аыуе]\\p{L}*|четверг\\p{L}*|пятниц\\p{L}*|суббот\\p{L}*|воскресень\\p{L}*";
// сокращения дней недели — только в «по пн и ср», «каждый пн» (в остальных фразах «ср», «вс» слишком двусмысленны)
const WDA = `${WD}|пн|вт|ср|чт|пт|сб|вс`;
const ORD = "перв\\p{L}*|втор\\p{L}*|трет\\p{L}*|четв[её]рт\\p{L}*|последн\\p{L}*";

const WORDNUM: Record<string, number> = {
  один: 1, одну: 1, одна: 1, два: 2, две: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7,
  восемь: 8, девять: 9, десять: 10, пятнадцать: 15, двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50,
};

function num(w: string | undefined): number {
  if (!w) return 1;
  const l = w.toLowerCase().replace(",", ".");
  return WORDNUM[l] ?? Number(l);
}

/**
 * Потолок «сколько единиц» в «через N …» и «каждые N …» (примерно сто лет): дальше срок нельзя посчитать (дата выходит за календарь),
 * а такая фраза — почти наверняка опечатка. Фраза остаётся в названии, срока нет — бот спросит «когда напомнить?».
 */
const MAX_UNITS = { minutes: 52_560_000, hours: 876_000, days: 36_500, weeks: 5_200, months: 1_200, years: 100 } as const;
/** «Заранее за N дней»: больше десяти лет не бывает. */
const MAX_LEAD_DAYS = 3_650;

function unitOf(w: string): "minutes" | "hours" | "days" | "weeks" | "months" | "years" | null {
  const l = w.toLowerCase();
  if (l === "м" || l.startsWith("мин")) return "minutes";
  if (l === "ч" || l.startsWith("час")) return "hours";
  if (l === "д") return "days";
  if (l.startsWith("дн") || l.startsWith("ден") || l.startsWith("сут")) return "days";
  if (l.startsWith("нед")) return "weeks";
  if (l.startsWith("мес")) return "months";
  if (l.startsWith("год") || l.startsWith("лет")) return "years";
  return null;
}

function weekdayOf(w: string): number {
  const l = w.toLowerCase();
  if (l === "пн") return 1;
  if (l === "вт") return 2;
  if (l === "ср") return 3;
  if (l === "чт") return 4;
  if (l === "пт") return 5;
  if (l === "сб") return 6;
  if (l.startsWith("понед")) return 1;
  if (l.startsWith("вторн")) return 2;
  if (l.startsWith("сред")) return 3;
  if (l.startsWith("четв")) return 4;
  if (l.startsWith("пятн")) return 5;
  if (l.startsWith("субб")) return 6;
  return 7;
}

function ordOf(w: string): number {
  const l = w.toLowerCase();
  if (l.startsWith("перв")) return 1;
  if (l.startsWith("втор")) return 2;
  if (l.startsWith("трет")) return 3;
  if (l.startsWith("четв")) return 4;
  return -1; // последний
}

const MONTHS: Record<string, number> = {
  янв: 1, фев: 2, мар: 3, апр: 4, мая: 5, май: 5, июн: 6, июл: 7, авг: 8, сен: 9, окт: 10, ноя: 11, дек: 12,
};

class Work {
  s: string;
  constructor(s: string) {
    this.s = s;
  }
  /** Найти первое совпадение и «стереть» его (пробелами, индексы не сдвигаются). */
  take(re: RegExp): RegExpExecArray | null {
    const m = re.exec(this.s);
    if (!m) return null;
    this.s = this.s.slice(0, m.index) + " ".repeat(m[0].length) + this.s.slice(m.index + m[0].length);
    return m;
  }
  has(re: RegExp): boolean {
    return re.test(this.s);
  }
}

function addMonthsWall(ms: number, n: number, tz: string): number {
  const w = wallOf(ms, tz);
  const idx = w.y * 12 + (w.mo - 1) + n;
  const y = Math.floor(idx / 12);
  const mo = (idx % 12) + 1;
  return wallToUtc({ y, mo, d: clampDay(y, mo, w.d), h: w.h, mi: w.mi }, tz);
}

function toMinutes(h: number, mer: string | undefined): number | null {
  const m = mer?.toLowerCase();
  if (h > 23) return null;
  if (m === "утра") return h === 12 ? 0 : h;
  if (m === "дня") return h < 12 ? h + 12 : h;
  if (m === "вечера") return h < 12 ? h + 12 : h;
  if (m === "ночи") return h === 12 ? 0 : h < 6 ? h : h + 12;
  return h;
}

// ---------- время суток ----------

function hasDateContext(s: string): boolean {
  return rx(`${B}(?:сегодня|завтра|послезавтра|${WD}|кажд\\p{L}*|ежедневно|по\\s+будн\\p{L}*)${E}`).test(s) ||
    /\d{1,2}\.\d{1,2}/.test(s) ||
    rx(`${B}\\d{1,2}\\s+(?:янв|фев|мар|апр|ма[йя]|июн|июл|авг|сен|окт|ноя|дек)\\p{L}*`).test(s);
}

/** Время суток в минутах от полуночи или null; найденный кусок стирается. */
function extractTime(w: Work, words: { morning: number; evening: number } = { morning: 9 * 60, evening: 19 * 60 }): number | null {
  let m = w.take(rx(`(?:${B}(?:в|к|около|ровно)\\s+)?${B}(\\d{1,2}):(\\d{2})(?:\\s*(утра|вечера|дня|ночи)${E})?`));
  if (m) {
    const h = toMinutes(Number(m[1]), m[3]);
    if (h !== null && Number(m[2]) < 60) return h * 60 + Number(m[2]);
  }
  m = w.take(rx(`${B}(?:в|к)\\s+(\\d{1,2})\\.(\\d{2})(?![\\d.])(?:\\s*(утра|вечера|дня|ночи)${E})?`));
  if (m) {
    const h = toMinutes(Number(m[1]), m[3]);
    if (h !== null && Number(m[2]) < 60) return h * 60 + Number(m[2]);
  }
  if (w.has(rx(`${B}в\\s+полдень${E}`))) {
    w.take(rx(`${B}в\\s+полдень${E}`));
    return 12 * 60;
  }
  if (w.has(rx(`${B}в\\s+полночь${E}`))) {
    w.take(rx(`${B}в\\s+полночь${E}`));
    return 0;
  }
  // «в 10», «в 9 утра», «в 10 часов вечера», «к 8 вечера»
  const bare = rx(`${B}(?:в|к)\\s+(\\d{1,2})(?:\\s*час(?:а|ов)?)?(?:\\s*(утра|вечера|дня|ночи))?${E}`);
  const mb = bare.exec(w.s);
  if (mb) {
    const n = Number(mb[1]);
    const after = w.s.slice(mb.index + mb[0].length);
    const explicit = Boolean(mb[2]) || /час/i.test(mb[0]) || /^\s*[,.;!?]?\s*$/.test(after);
    if (n <= 23 && (explicit || hasDateContext(w.s))) {
      w.take(bare);
      const h = toMinutes(n, mb[2]);
      if (h !== null) return h * 60;
    }
  }
  // «завтра 9 позвонить маме», «сегодня 20 написать отчёт»: час сразу после слова-даты без «в».
  // Осторожно: число считаем временем только перед концом фразы, знаком препинания или глаголом на -ть/-ти/-чь
  // («завтра 5 яблок купить» — не время).
  const afterDate = rx(`(${B}(?:сегодня|завтра|послезавтра|${WD})\\s+)(\\d{1,2})(?=\\s*$|\\s*[,.;!?]|\\s+\\p{L}+(?:ться|ть|ти|чь)${E})`);
  const ma = afterDate.exec(w.s);
  if (ma && Number(ma[2]) <= 23) {
    const start = ma.index + ma[1].length;
    w.s = w.s.slice(0, start) + " ".repeat(ma[2].length) + w.s.slice(start + ma[2].length);
    return Number(ma[2]) * 60;
  }
  if (w.take(rx(`${B}в\\s+обед${E}`))) return 13 * 60;
  if (w.take(rx(`${B}утром${E}`))) return words.morning;
  // «днём» — время суток, но не в «с днём рождения» / «с Днём Победы»: там это праздник, и слово из названия дела пропадать не должно
  if (w.take(rx(`${B}(?<!(?:^|\\s)с\\s+)(?:днём|днем)(?!\\s+(?:рождени|победы|конституции|независимости|святого))${E}`))) return 13 * 60;
  if (w.take(rx(`${B}вечером${E}`))) return words.evening;
  return null;
}

// ---------- дата ----------

type DatePart =
  | { kind: "day"; y: number; mo: number; d: number; sameWeekday?: boolean }
  | { kind: "dom"; d: number };

function extractDate(w: Work, now: number, tz: string, allowWeekday = true): DatePart | null {
  const nw = wallOf(now, tz);
  const today = civilDay(nw.y, nw.mo, nw.d);
  const dayPart = (offset: number): DatePart => {
    const c = fromCivilDay(today + offset);
    return { kind: "day", y: c.y, mo: c.mo, d: c.d };
  };
  if (w.take(rx(`${B}послезавтра${E}`))) return dayPart(2);
  if (w.take(rx(`${B}завтра${E}`))) return dayPart(1);
  if (w.take(rx(`${B}сегодня${E}`))) return dayPart(0);

  const beforeDm = w.s;
  const dm = w.take(rx(`(?<![\\d.:])(\\d{1,2})\\.(\\d{1,2})(?:\\.(\\d{2,4}))?(?![\\d:])`));
  if (dm) {
    // американский порядок: месяц.день[.год] (решение пользователя 2026-11-08)
    const mo = Number(dm[1]);
    const d = Number(dm[2]);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      let y = dm[3] ? Number(dm[3]) : nw.y;
      if (y < 100) y += 2000;
      let part: DatePart = { kind: "day", y, mo, d: Math.min(d, daysInMonth(y, mo)) };
      if (!dm[3] && civilDay(y, mo, part.d) < today) {
        y += 1;
        part = { kind: "day", y, mo, d: Math.min(d, daysInMonth(y, mo)) };
      }
      return part;
    }
    w.s = beforeDm; // не дата месяц.день (например «20.11») — текст остаётся как был
  }

  // «20 ноября», «15 марта 2027» — через chrono (ru)
  const ref = new Date(nw.y, nw.mo - 1, nw.d, nw.h, nw.mi);
  // chrono теряет число, если рядом длинные пробелы (на месте «стёртых» кусков, например времени): сжимаем пробелы и помним позиции
  let flat = "";
  const at: number[] = [];
  for (let i = 0; i < w.s.length; i++) {
    const space = /\s/.test(w.s[i]);
    if (space && flat.endsWith(" ")) continue;
    flat += space ? " " : w.s[i];
    at.push(i);
  }
  const found = chrono.ru.parse(flat, ref, { forwardDate: true });
  for (const r of found) {
    if (r.start.isCertain("month") && r.start.isCertain("day")) {
      const y = r.start.get("year") ?? nw.y;
      const mo = r.start.get("month") ?? 1;
      const d = r.start.get("day") ?? 1;
      const from = at[r.index];
      const to = at[Math.min(r.index + r.text.length, at.length) - 1] + 1;
      w.s = w.s.slice(0, from) + " ".repeat(to - from) + w.s.slice(to);
      return { kind: "day", y, mo, d };
    }
  }

  if (allowWeekday) {
    const wm = w.take(rx(`(?:${B}(?:в|во|на)\\s+)?(?:(следующ\\p{L}*|эту|этот|ближайш\\p{L}*)\\s+)?${B}(${WD})${E}`));
    if (wm) {
      const wd = weekdayOf(wm[2]);
      let delta = (wd - nw.wd + 7) % 7;
      let sameWeekday = false;
      if (delta === 0) sameWeekday = true;
      if (wm[1] && /^следующ/i.test(wm[1])) {
        delta = delta === 0 ? 7 : delta + (wd > nw.wd ? 7 : 0);
        sameWeekday = false;
      }
      const c = fromCivilDay(today + delta);
      return { kind: "day", y: c.y, mo: c.mo, d: c.d, sameWeekday };
    }
  }

  const dom = w.take(rx(`${B}(\\d{1,2})-?(?:го|е|ое)(?:\\s+числа)?${E}`));
  if (dom) {
    const d = Number(dom[1]);
    if (d >= 1 && d <= 31) return { kind: "dom", d };
  }
  return null;
}

const MONTH_STEMS: [string, number][] = [
  ["январ", 1], ["феврал", 2], ["март", 3], ["апрел", 4], ["ма[йя]", 5], ["июн", 6], ["июл", 7], ["август", 8], ["сентябр", 9], ["октябр", 10], ["ноябр", 11], ["декабр", 12],
];

/**
 * Дата, которой не бывает: «30 февраля», «31 апреля», «02.30», «2.29.2027» (месяц.день.год, как и везде).
 * Раньше такую дату тихо прижимали к концу месяца (28 февраля); для разового дела лучше переспросить. Год не назван — берём ближайший, в который дата ещё впереди.
 */
function findBadDate(s: string, now: number, tz: string): { y: number; mo: number; d: number } | null {
  const nw = wallOf(now, tz);
  const today = civilDay(nw.y, nw.mo, nw.d);
  const check = (mo: number, d: number, year: number | null): { y: number; mo: number; d: number } | null => {
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    let y = year ?? nw.y;
    if (year === null && civilDay(y, mo, Math.min(d, daysInMonth(y, mo))) < today) y += 1;
    return d > daysInMonth(y, mo) ? { y, mo, d } : null;
  };
  const num = /(?<![\d.:])(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?(?![\d:])/g;
  for (const m of s.matchAll(num)) {
    const y = m[3] ? Number(m[3]) : null;
    const bad = check(Number(m[1]), Number(m[2]), y === null ? null : y < 100 ? y + 2000 : y);
    if (bad) return bad;
  }
  for (const [stem, mo] of MONTH_STEMS) {
    for (const m of s.matchAll(rx(`${B}(\\d{1,2})\\s+${stem}\\p{L}*(?:\\s+(\\d{4})(?![\\d:]))?`, "giu"))) {
      const bad = check(mo, Number(m[1]), m[2] ? Number(m[2]) : null);
      if (bad) return bad;
    }
  }
  return null;
}

function resolveMoment(
  date: DatePart | null,
  timeMin: number | null,
  defMin: number,
  now: number,
  tz: string,
): { ms: number; past: boolean } | null {
  const nw = wallOf(now, tz);
  const at = (c: { y: number; mo: number; d: number }, m: number) =>
    wallToUtc({ ...c, h: Math.floor(m / 60), mi: m % 60 }, tz);
  if (!date) {
    if (timeMin === null) return null;
    let t = at(nw, timeMin);
    if (t <= now) t = addDaysWall(t, 1, tz);
    return { ms: t, past: false };
  }
  const m = timeMin ?? defMin;
  if (date.kind === "dom") {
    let y = nw.y;
    let mo = nw.mo;
    let t = at({ y, mo, d: clampDay(y, mo, date.d) }, m);
    if (t <= now) {
      mo += 1;
      if (mo > 12) {
        mo = 1;
        y += 1;
      }
      t = at({ y, mo, d: clampDay(y, mo, date.d) }, m);
    }
    return { ms: t, past: false };
  }
  let t = at(date, m);
  if (date.sameWeekday && t <= now) t = addDaysWall(t, 7, tz);
  return { ms: t, past: t <= now };
}

// ---------- повторы ----------

type Draft = Omit<Recipe, "anchor">;

function extractRecurrence(w: Work): Draft | null {
  // «в последний день месяца», «каждый месяц в последнюю пятницу», «во вторую пятницу месяца»
  let m = w.take(
    rx(`(?:${B}кажд\\p{L}*\\s+месяц\\s+)?(?:${B}(?:в|во)\\s+)?(${ORD})\\s+(${WD})\\s+(?:кажд\\p{L}*\\s+)?месяца${E}`),
  );
  if (!m) {
    m = w.take(rx(`${B}кажд\\p{L}*\\s+месяц\\s+(?:(?:в|во)\\s+)?(${ORD})\\s+(${WD})${E}`));
  }
  if (m) {
    return { freq: "months", interval: 1, nth: { n: ordOf(m[1]), weekday: weekdayOf(m[2]) } };
  }
  if (
    (m = w.take(
      rx(`(?:${B}кажд\\p{L}*\\s+месяц\\s+)?(?:${B}(?:в|во)\\s+)?${B}последн\\p{L}*\\s+(?:день|число)(?:\\s+(?:кажд\\p{L}*\\s+)?месяца)?${E}`),
    ))
  ) {
    return { freq: "months", interval: 1, monthDay: "last" };
  }
  // число месяца: «каждый месяц 20-го», «20-го числа каждого месяца», «каждое 20-е число», «ежемесячно 15-го»
  const domRes = [
    rx(`${B}(\\d{1,2})-?(?:го|е|ое)?(?:\\s+числа)?\\s+кажд\\p{L}*\\s+месяц\\p{L}*${E}`),
    // «каждый месяц в 9:00» / «в 9 утра» — время, а не 9-е число: после «в» число месяца только с «-го», «-е» или «числа»; после числа не идёт «:30»
    rx(`${B}(?:кажд\\p{L}*\\s+месяц|ежемесячно)\\s*,?\\s*(?:(?:на\\s+)?(\\d{1,2})(?:-?(?:го|е|ое))?(?:\\s+числа)?|в\\s+(\\d{1,2})(?:-?(?:го|е|ое)(?:\\s+числа)?|\\s+числа))(?![:.]\\d)${E}`),
    rx(`${B}кажд\\p{L}*\\s+(\\d{1,2})-?(?:е|ое|го)?\\s+числ\\p{L}*${E}`),
  ];
  for (const re of domRes) {
    m = w.take(re);
    if (m) {
      const d = Number(m[1] ?? m[2]);
      if (d >= 1 && d <= 31) return { freq: "months", interval: 1, monthDay: d };
      return { freq: "months", interval: 1 };
    }
  }
  if (w.take(rx(`${B}(?:кажд\\p{L}*\\s+квартал|раз\\s+в\\s+квартал)${E}`))) return { freq: "months", interval: 3 };
  if (w.take(rx(`${B}(?:кажд\\p{L}*\\s+пол\\s?года|раз\\s+в\\s+пол\\s?года)${E}`))) return { freq: "months", interval: 6 };
  if (w.take(rx(`${B}(?:кажд\\p{L}*\\s+пол\\s?часа|раз\\s+в\\s+пол\\s?часа)${E}`))) return { freq: "minutes", interval: 30 };

  // по дням недели: «по понедельникам и средам», «по будням», «по выходным»
  if (w.take(rx(`${B}(?:по\\s+будн\\p{L}*|в\\s+будни|кажд\\p{L}*\\s+будн\\p{L}*\\s+день)${E}`))) {
    return { freq: "weeks", interval: 1, weekdays: [1, 2, 3, 4, 5] };
  }
  if (w.take(rx(`${B}(?:по\\s+выходн\\p{L}*|в\\s+выходные)${E}`))) {
    return { freq: "weeks", interval: 1, weekdays: [6, 7] };
  }
  m = w.take(rx(`${B}по\\s+(${WDA})(?:\\s*(?:,|и)\\s*(${WDA}))*(?:\\s*(?:,|и)\\s*(${WDA}))*${E}`));
  if (m) {
    const days = [...m[0].matchAll(rx(`${B}(?:${WDA})`, "giu"))].map((x) => weekdayOf(x[0]));
    return { freq: "weeks", interval: 1, weekdays: [...new Set(days)].sort((a, b) => a - b) };
  }
  // «каждую вторую пятницу» = через неделю в пятницу; «каждый понедельник»
  m = w.take(rx(`${B}кажд\\p{L}*\\s+(?:(втор\\p{L}*|трет\\p{L}*|четв[её]рт\\p{L}*)\\s+)?(${WDA})${E}`));
  if (m) {
    const step = m[1] ? ordOf(m[1]) : 1;
    return { freq: "weeks", interval: step, weekdays: [weekdayOf(m[2])] };
  }
  // «каждые 20 минут», «каждый час», «каждые две недели», «раз в 2 недели», «каждый год»
  const everyRe = rx(`${B}(?:кажд\\p{L}*|раз\\s+в)\\s+(?:(${NUMW})\\s*)?(${UNIT})${E}`);
  const em = everyRe.exec(w.s);
  if (em) {
    const u = unitOf(em[2]);
    const n = Math.max(1, Math.round(num(em[1])));
    // слишком большой шаг («каждые 999999999999 минут») — не повтор: текст остаётся, срока нет
    if (u && n <= MAX_UNITS[u]) {
      w.take(everyRe);
      return { freq: u, interval: n };
    }
  }
  if (w.take(rx(`${B}ежедневно${E}`))) return { freq: "days", interval: 1 };
  if (w.take(rx(`${B}еженедельно${E}`))) return { freq: "weeks", interval: 1 };
  if (w.take(rx(`${B}ежемесячно${E}`))) return { freq: "months", interval: 1 };
  if (w.take(rx(`${B}ежегодно${E}`))) return { freq: "years", interval: 1 };
  return null;
}

// ---------- «через N …» ----------

function extractDuration(w: Work, now: number, tz: string): number | null {
  if (w.take(rx(`${B}через\\s+полчаса${E}`))) return now + 30 * MINUTE;
  if (w.take(rx(`${B}через\\s+полтора\\s+часа${E}`))) return now + 90 * MINUTE;
  const durRe = rx(`${B}через\\s+(?:(${NUMW})\\s*)?(${UNIT})(?:\\s+(?:и\\s+)?(${NUMW})\\s*(${UNIT}))?${E}`);
  const m = durRe.exec(w.s);
  if (!m) return null;
  const steps: { unit: NonNullable<ReturnType<typeof unitOf>>; k: number }[] = [];
  for (const [n, u] of [[m[1], m[2]], [m[3], m[4]]] as const) {
    if (!u) continue;
    const unit = unitOf(u);
    if (!unit) continue;
    const k = num(n);
    if (!(k <= MAX_UNITS[unit])) return null; // опечатка вроде «через 99999999999 дней»: фразу не трогаем, срока нет
    steps.push({ unit, k });
  }
  w.take(durRe);
  let t = now;
  for (const { unit, k } of steps) {
    if (unit === "minutes") t += k * MINUTE;
    else if (unit === "hours") t += k * HOUR;
    else if (unit === "days") t = addDaysWall(t, Math.round(k), tz);
    else if (unit === "weeks") t = addDaysWall(t, Math.round(k * 7), tz);
    else if (unit === "months") t = addMonthsWall(t, Math.round(k), tz);
    else t = addMonthsWall(t, Math.round(k * 12), tz);
  }
  return t;
}

// ---------- заголовок ----------

const STOP = new Set(["в", "во", "на", "к", "ко", "до", "и", "через", "за", "по", "с", "со", "—", "-", ":", ","]);

export function cleanTitle(raw: string): string {
  let s = raw.replace(/\s+/g, " ").trim();
  s = s.replace(/^(?:напомни(?:ть)?(?:\s+мне)?|напоминай(?:\s+мне)?)(?![\p{L}\p{N}])\s*[:,—-]?\s*/iu, "");
  s = s.replace(/^(?:что|чтобы)(?![\p{L}\p{N}])\s*/iu, "");
  // «чтобы я записал ребёнка» -> «Записать ребёнка»: «я» убираем, глагол прошедшего времени ставим в начальную форму
  s = s.replace(/^я\s+(\p{L}+?)(ал|ил|ел|ыл|ул|ял)(а)?(?![\p{L}\p{N}])/iu, (_m, stem: string, end: string) => `${stem}${end[0]}ть`);
  let tokens = s.split(" ").filter(Boolean);
  const junk = (t: string) => STOP.has(t.toLowerCase().replace(/[,.;:]+$/, "")) || /^[,.;:!?—-]+$/.test(t);
  while (tokens.length && junk(tokens[0])) tokens = tokens.slice(1);
  while (tokens.length && junk(tokens[tokens.length - 1])) tokens = tokens.slice(0, -1);
  s = tokens.join(" ").replace(/^[,.;:—\s-]+|[,;:—\s-]+$/g, "");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// ---------- вес дела: слова хозяина ----------

/**
 * Метка веса словом (пакет «оживление»): «главное» где угодно («главное: поздравить маму», «позвонить, главное») — важное дело;
 * «мелочь» или «пустяк» — пустяк, но только как метка в начале или в конце («мелочь: выключить чайник», «выключить чайник (мелочь)»),
 * чтобы «купить мелочь на проезд» не потеряло слово. Слово стирается из названия. Нет метки — null (вес решает бот).
 */
function extractWeight(w: Work): "minor" | "major" | null {
  if (w.take(rx(`${B}главное${E}`))) return "major";
  const m =
    /^[\s(]*(?:это\s+)?(?:мелочь|мелочи|мелочёвка|пустяк|пустяки)(?![\p{L}\p{N}])[\s,.:;—)-]*/iu.exec(w.s) ??
    /[\s,.:;—(-]+(?:это\s+)?(?:мелочь|мелочёвка|пустяк)[\s).!]*$/iu.exec(w.s);
  if (!m) return null;
  w.s = w.s.slice(0, m.index) + " ".repeat(m[0].length) + w.s.slice(m.index + m[0].length);
  return "minor";
}

// ---------- главный разбор ----------

export function parseInput(text: string, opts: ParseOptions): Parsed {
  const { now, tz } = opts;
  const defMin = opts.defaultTime ?? 9 * 60;
  const words = { morning: opts.morningTime ?? 9 * 60, evening: opts.eveningTime ?? 19 * 60 };
  const w = new Work(text);

  // «заранее»
  const leadDays: number[] = [];
  const leadWeeks = w.take(rx(`${B}(?:заранее\\s+)?за\\s+(?:(${NUMW})\\s*)?недел\\p{L}*${E}`));
  if (leadWeeks) leadDays.push(Math.round(num(leadWeeks[1]) * 7));
  const leadM = w.take(
    rx(`${B}(?:заранее\\s+)?за\\s+(\\d+(?:\\s*(?:,|и)\\s*\\d+)*)\\s*(?:дн(?:я|ей)|день)${E}`),
  );
  if (leadM) {
    for (const n of leadM[1].match(/\d+/g) ?? []) leadDays.push(Number(n));
  }
  w.take(rx(`${B}(?:и\\s+)?в\\s+день\\s+срока${E}`));
  const critical = Boolean(w.take(rx(`${B}(?:критичн\\p{L}*|пробивающ\\p{L}*)${E}`)));
  const weight = extractWeight(w);

  // повтор
  const draft = extractRecurrence(w);

  // «до 23:00» / «до 25 декабря» — только у повторяющихся
  let until: number | undefined;
  if (draft) {
    const um = /(?:^|\s)до\s+(\S.*)$/iu.exec(w.s);
    if (um) {
      const startIdx = um.index + um[0].indexOf("до");
      const tail = new Work(w.s.slice(startIdx + 2));
      const tTime = extractTime(tail, words);
      const tDate = extractDate(tail, now, tz);
      const r = resolveMoment(tDate, tTime, 23 * 60 + 59, now, tz);
      if (r) {
        until = r.ms;
        w.s = w.s.slice(0, startIdx) + " ".repeat(2) + tail.s;
      }
    }
  }

  // «через N …»
  const durationDue = draft ? null : extractDuration(w, now, tz);

  const timeMin = extractTime(w, words);
  // дата, которой нет в календаре: у разового дела срок не ставим (дальше бот переспросит число); у повторов («каждое 31-е») правила свои.
  // Проверка после времени: «в 2.30» — это время, а не 30 февраля.
  const badDate = draft ? null : findBadDate(w.s, now, tz);
  const date = extractDate(w, now, tz);

  let due: number | null = null;
  let past = false;
  let recipe: Recipe | null = null;
  let seriesEmpty = false;

  if (draft) {
    // дни недели, названные отдельно от «каждую неделю»
    if (draft.freq === "weeks" && !draft.weekdays && date?.kind === "day") {
      const wdAt = fromCivilDay(civilDay(date.y, date.mo, date.d)).wd;
      draft.weekdays = [wdAt];
    }
    if (draft.freq === "months" && draft.monthDay === undefined && !draft.nth && date) {
      if (date.kind === "dom") draft.monthDay = date.d;
      else if (date.kind === "day") draft.monthDay = date.d;
    }
    if (draft.freq === "years" && date?.kind === "day") {
      draft.month = date.mo;
      draft.monthDay = date.d;
    }
    if (draft.freq !== "minutes" && draft.freq !== "hours") {
      const tm = timeMin ?? defMin;
      draft.at = { h: Math.floor(tm / 60), mi: tm % 60 };
    }
    if (until !== undefined) draft.until = until;
    const started = startSeries(draft, now, tz);
    if (started) {
      recipe = started.recipe;
      due = started.first;
    } else {
      seriesEmpty = true;
    }
  } else if (durationDue !== null) {
    due = durationDue;
    if (timeMin !== null && durationDue - now >= DAY) {
      const ow = wallOf(durationDue, tz);
      due = wallToUtc({ y: ow.y, mo: ow.mo, d: ow.d, h: Math.floor(timeMin / 60), mi: timeMin % 60 }, tz);
    }
  } else {
    const r = resolveMoment(date, timeMin, defMin, now, tz);
    if (r) {
      due = r.ms;
      past = r.past;
    }
  }

  return {
    title: cleanTitle(w.s),
    due: badDate ? null : due,
    past: badDate ? false : past,
    recipe,
    leadDays: [...new Set(leadDays)].filter((n) => n > 0 && n <= MAX_LEAD_DAYS).sort((a, b) => b - a),
    critical,
    ...(weight ? { weight } : {}),
    timer: recipe !== null && (recipe.freq === "minutes" || recipe.freq === "hours"),
    seriesEmpty,
    ...(badDate ? { badDate } : {}),
  };
}

/** Только время («завтра 10:30», «через час») — для «На…», /snooze и «Изменить». */
export function parseWhen(text: string, opts: ParseOptions): { due: number; past: boolean } | null {
  const p = parseInput(text, opts);
  if (p.due === null || p.recipe) return null;
  return { due: p.due, past: p.past };
}

/**
 * Срок и повтор без названия («завтра 10:30», «каждый день в 23:00», «заранее за 3 дня») — для «Изменить» на сайте.
 * null — времени в тексте нет. Одноразовый срок и повтор различаются полем `recipe`.
 */
export function parseWhenRepeat(text: string, opts: ParseOptions): Pick<Parsed, "due" | "past" | "recipe" | "leadDays" | "timer" | "seriesEmpty"> | null {
  const p = parseInput(text, opts);
  if (p.due === null && !p.seriesEmpty) return null;
  return { due: p.due, past: p.past, recipe: p.recipe, leadDays: p.leadDays, timer: p.timer, seriesEmpty: p.seriesEmpty };
}

/** «Не повторять» словами: в окне «Изменить» (бот и сайт) это снимает повтор. */
export const NO_REPEAT = /^(?:без\s+повтора|не\s+повторять|убрать\s+повтор|снять\s+повтор)$/iu;

/** `/every 20 минут плита` -> «каждые 20 минут плита». */
export function normalizeEvery(text: string): string {
  const t = text.trim();
  if (/^(?:кажд|ежед|ежен|раз\s+в|по\s)/iu.test(t)) return t;
  if (/^\d/.test(t) || rx(`^(?:${NUMW})\\s+(?:${UNIT})`).test(t)) return `каждые ${t}`;
  return t;
}
