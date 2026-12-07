// Еженедельная копия дел (решение владельца 2026-12-07, «ладно»; NEXT-STEPS п. 60): по воскресеньям в «утро» из настроек бот сам
// присылает в личные сообщения тот же файл, что даёт кнопка «📤 Копия дел» (src/export.ts: без секретов, ключей и журнала, тот же предел размера).
//
// Защита от повторов — метка в meta `copy_week` с датой воскресенья, за которое копия отправлена (миграций нет): второй раз за ту же неделю
// не шлём, сколько бы раз cron ни перезапускался. Пропущенное воскресенье наверстывается в течение понедельника (метка при этом остаётся
// воскресной), дальше ждём следующей недели. В отъезде и в тихие часы не шлём (в тихие — после их конца в тот же день, как у других сообщений).
// Закрытая личка (Discord отказал) — одна запись в журнале `weekly_copy_failed` и больше в эту неделю не пробуем. Временный сбой
// (429, 5xx) — пробуем снова не раньше чем через полчаса (`copy_retry`). Не хватило подзапросов запуска — ничего не отмечаем, уйдёт в следующий запуск.
import { BudgetExceeded, type Repo, event, setMeta } from "./db/repo.ts";
import type { Op } from "./db/types.ts";
import { DiscordError } from "./discord/types.ts";
import type { DiscordApi } from "./discord/types.ts";
import { buildExport, exportCaption } from "./export.ts";
import { type AppSettings, inQuietHours } from "./settings.ts";
import { MINUTE, addDaysWall, localDate, wallOf } from "./time/tz.ts";

/** Метка в meta: дата воскресенья (ГГГГ-ММ-ДД), за которое копия уже отправлена или о сбое которого уже записано. */
export const WEEKLY_COPY_KEY = "copy_week";
/** Метка в meta: не пробовать раньше этого момента (после временного сбоя), мс. */
export const WEEKLY_COPY_RETRY_KEY = "copy_retry";
/** Если утренняя сводка выключена, «утро» для копии — 08:00 (стартовое значение сводки). */
export const WEEKLY_COPY_FALLBACK_AT = 8 * 60;
export const WEEKLY_COPY_RETRY_AFTER = 30 * MINUTE;

/**
 * За какое воскресенье копия положена в этот момент: воскресенье после «утра» — за него самого, понедельник — за вчерашнее (наверстывание);
 * остальное время — ни за какое (null).
 */
export function weeklyCopyTarget(now: number, tz: string, morning: number | null): string | null {
  const w = wallOf(now, tz);
  if (w.wd === 7) return w.h * 60 + w.mi >= (morning ?? WEEKLY_COPY_FALLBACK_AT) ? localDate(now, tz) : null;
  if (w.wd === 1) return localDate(addDaysWall(now, -1, tz), tz);
  return null;
}

export interface WeeklyCopyArgs {
  repo: Repo;
  api: DiscordApi;
  now: number;
  s: AppSettings;
  meta: Map<string, string>;
  owner: string | null;
  away: boolean;
  minuteOfDay: number;
  /** хватит ли подзапросов на n действий (как room2 в cron) */
  room: (n: number) => boolean;
}

/** Часть минутного цикла про еженедельную копию: записи для общей пачки и пометки в отчёт. */
export async function runWeeklyCopy(a: WeeklyCopyArgs): Promise<{ ops: Op[]; notes: string[] }> {
  const { repo, api, now, s, meta } = a;
  const ops: Op[] = [];
  const notes: string[] = [];
  if (!s.weeklyCopy || !a.owner || a.away) return { ops, notes };
  const target = weeklyCopyTarget(now, s.tz, s.morning);
  if (!target || meta.get(WEEKLY_COPY_KEY) === target) return { ops, notes };
  if (inQuietHours(s, a.minuteOfDay)) return { ops, notes };
  if (now < (Number(meta.get(WEEKLY_COPY_RETRY_KEY) ?? 0) || 0)) return { ops, notes };
  // сборка (4 запроса к базе), при необходимости открытие личного чата и отправка файла
  if (!a.room(8)) return { ops, notes };
  try {
    const res = await buildExport(repo, now, s.tz);
    if (!res) {
      // больше предела Discord: файл не отправить; записываем и больше в эту неделю не пробуем
      ops.push(setMeta(WEEKLY_COPY_KEY, target), event(now, "weekly_copy_failed", null, "size"));
      notes.push("копия дел: больше предела Discord, не отправлена");
      return { ops, notes };
    }
    let dm = meta.get("dm_channel_id");
    if (!dm) {
      dm = (await api.createDm(a.owner)).id;
      ops.push(setMeta("dm_channel_id", dm));
    }
    await api.postFile(dm, { content: exportCaption(res, now, s.tz, true), allowed_mentions: { parse: [] } }, { name: res.name, content: res.content });
    ops.push(setMeta(WEEKLY_COPY_KEY, target), event(now, "weekly_copy", null, `n=${res.counts.дела}`));
    if (meta.has(WEEKLY_COPY_RETRY_KEY)) ops.push(setMeta(WEEKLY_COPY_RETRY_KEY, "0"));
    notes.push(`копия дел: отправлена (${res.counts.дела})`);
  } catch (e) {
    if (e instanceof BudgetExceeded) return { ops, notes }; // номер личного чата, если успели узнать, сохраняем: он верный в любом случае
    const status = e instanceof DiscordError ? e.status : 0;
    if (status === 429 || status >= 500) {
      // временный сбой Discord: пробуем снова через полчаса
      ops.push(setMeta(WEEKLY_COPY_RETRY_KEY, String(now + WEEKLY_COPY_RETRY_AFTER)));
      notes.push(`копия дел: Discord ответил ${status}, повторим позже`);
      return { ops, notes };
    }
    // личка закрыта (403) или другая постоянная причина: одна запись и без повторов в эту неделю (в записи только код, без текста)
    ops.push(setMeta(WEEKLY_COPY_KEY, target), event(now, "weekly_copy_failed", null, String(status || "error")));
    notes.push(`копия дел: не отправлена (${status || "ошибка"})`);
  }
  return { ops, notes };
}
