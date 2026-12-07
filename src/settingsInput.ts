// Проверка значений настроек, общая для окон Discord (`discord/interactions.ts`) и страницы настроек на сайте (`web/settings.ts`):
// одни и те же правила в обоих местах, поэтому значение, записанное с сайта, бот читает так же, как записанное в Discord.
import { DAY, HOUR, fmtHHMM, parseHHMM } from "./time/tz.ts";

/** Самый долгий отъезд, дней (как в окне «Я в отъезде»). */
export const AWAY_MAX_DAYS = 90;

/** Дни недели для итогов недели и чтения: номер 1..7 и имя. */
export const WEEKDAYS: readonly (readonly [number, string])[] = [[1, "понедельник"], [2, "вторник"], [3, "среда"], [4, "четверг"], [5, "пятница"], [6, "суббота"], [7, "воскресенье"]];
export const WD_BY_NAME: Readonly<Record<string, number>> = Object.fromEntries(WEEKDAYS.map(([n, name]) => [name, n]));

/** «08:30» (или «8.30») -> «08:30»; пусто, «выкл», «off» -> «off»; остальное не годится (null). Так пишутся `summary_morning` и `summary_evening`. */
export function timeOrOff(raw: string): string | null {
  const t = raw.trim().toLowerCase();
  if (t === "" || t === "выкл" || t === "off") return "off";
  const m = parseHHMM(raw.trim());
  return m === null ? null : fmtHHMM(m);
}

/** День недели 1..7 и время -> «7@19:00» (значение `weekly`); не годится — null. */
export function weeklyValue(dow: number, at: string): string | null {
  const m = parseHHMM(at.trim());
  return Number.isInteger(dow) && dow >= 1 && dow <= 7 && m !== null ? `${dow}@${fmtHHMM(m)}` : null;
}

/** Фраза «воскресенье 19:00» или «выкл» -> значение `weekly` («7@19:00», «off»); не годится — null. */
export function weeklyFromText(raw: string): string | null {
  const t = raw.trim().toLowerCase();
  if (t === "" || t === "выкл" || t === "off") return "off";
  const m = /^(\S+)\s+(\d{1,2}[:.]\d{2})$/.exec(t);
  // hasOwn: «constructor» не должно стать днём недели
  return m && Object.hasOwn(WD_BY_NAME, m[1]) ? weeklyValue(WD_BY_NAME[m[1]], m[2]) : null;
}

/** Часовой пояс — настоящее имя из базы IANA («Europe/Kyiv»). */
export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Тихие часы: оба времени в виде ЧЧ:ММ -> нормальная запись; иначе null. */
export function quietTimes(from: string, to: string): { from: string; to: string } | null {
  const a = parseHHMM(from.trim());
  const b = parseHHMM(to.trim());
  return a === null || b === null ? null : { from: fmtHHMM(a), to: fmtHHMM(b) };
}

/** Отъезд: число дней 0..90 (0 — выключить). */
export const validAwayDays = (days: number): boolean => Number.isInteger(days) && days >= 0 && days <= AWAY_MAX_DAYS;

/** «Выходной на N часов» (кнопка рядом с отъездом): от 1 до 24 часов. */
export const validDayOffHours = (hours: number): boolean => Number.isInteger(hours) && hours >= 1 && hours <= 24;

/** Значение `away_until` для «выходного на N часов». */
export const dayOffUntil = (hours: number, now: number): number => now + hours * HOUR;

/** Значение `away_until`: «до какого момента молчать»; 0 — не в отъезде. */
export const awayUntil = (days: number, now: number): number => (days > 0 ? now + days * DAY : 0);
