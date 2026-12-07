// Настройки бота на сайте: вкладка «⚙» страницы. Читает и пишет те же настройки (таблица settings), что окна `/settings` в Discord, и проверяет значения
// теми же функциями (`settingsInput.ts`, `light.ts`, `water.ts`): записанное здесь бот читает так же, как записанное в Discord.
// На сайт вынесены только безопасные и часто меняемые: сводки, тихие часы, отъезд, группы света, слова воды и газа, дождь и погода.
// Каналы, личка, характер, ключи остаются в Discord: ошибка там ломает бота. Значения слов места (адрес по сути) в журнал не пишем.
import { type Repo, deleteMeta, setMeta, setSetting } from "../db/repo.ts";
import type { Op } from "../db/types.ts";
import { GAS_WORDS_HINT } from "../gas.ts";
import { NEW_GROUP_COUNT, legacyNameOf, lightGroupLabel, lightSpec, parseGroupInput } from "../light.ts";
import { RAIN_MODES, type RainMode, rainModeWord } from "../rain.ts";
import { type AppSettings, rainModeOf } from "../settings.ts";
import { AWAY_MAX_DAYS, WEEKDAYS, awayUntil, quietTimes, timeOrOff, validAwayDays, validTimeZone, weeklyValue } from "../settingsInput.ts";
import { formatWhen } from "../time/format.ts";
import { fmtHHMM } from "../time/tz.ts";
import { WATER_WORDS_HINT, parseWaterWords } from "../water.ts";

export interface SettingsView {
  summ: { morning: string | null; evening: string | null; weekly: { dow: number; at: string } | null; tz: string };
  quiet: { on: boolean; from: string; to: string };
  /** `until` — мс или 0; `text` — «завтра, 10:00» или null */
  away: { until: number; text: string | null; maxDays: number };
  /** ids — выбранные номера групп; names — прежние имена известных групп; legacy — в базе ещё прежняя запись «3»; label — как в экранах Discord */
  light: { ids: number[]; names: Record<string, string>; legacy: boolean; label: string | null; count: number };
  water: string;
  gas: string;
  weather: { rain: RainMode; forecast: boolean; warn: boolean };
}

export interface SettingsPayload {
  settings: SettingsView;
  weekdays: { n: number; name: string }[];
  rainModes: { value: RainMode; label: string }[];
  hints: { water: string; gas: string };
}

const hhmm = (m: number | null): string | null => (m === null ? null : fmtHHMM(m));

export function settingsView(s: AppSettings, now: number): SettingsView {
  const spec = lightSpec(s.lightGroup);
  const names: Record<string, string> = {};
  for (let n = 1; n <= NEW_GROUP_COUNT; n++) {
    const old = legacyNameOf(String(n));
    if (old) names[String(n)] = old;
  }
  const away = s.awayUntil > now;
  return {
    summ: { morning: hhmm(s.morning), evening: hhmm(s.evening), weekly: s.weekly ? { dow: s.weekly.dow, at: fmtHHMM(s.weekly.at) } : null, tz: s.tz },
    quiet: { on: s.quietEnabled, from: fmtHHMM(s.quietFrom), to: fmtHHMM(s.quietTo) },
    away: { until: away ? s.awayUntil : 0, text: away ? formatWhen(s.awayUntil, now, s.tz) : null, maxDays: AWAY_MAX_DAYS },
    light: { ids: spec.ids.map(Number), names, legacy: !!s.lightGroup && !spec.explicit, label: s.lightGroup ? lightGroupLabel(s.lightGroup) : null, count: NEW_GROUP_COUNT },
    water: s.waterWords.join(", "),
    gas: s.gasWords.join(", "),
    weather: { rain: rainModeOf(s), forecast: s.weatherOn, warn: s.weatherWarn },
  };
}

export const settingsPayload = (s: AppSettings, now: number): SettingsPayload => ({
  settings: settingsView(s, now),
  weekdays: WEEKDAYS.map(([n, name]) => ({ n, name })),
  rainModes: (["off", "on", "early"] as const).map((value) => ({ value, label: rainModeWord(value) })),
  hints: { water: WATER_WORDS_HINT, gas: GAS_WORDS_HINT },
});

export interface SettingsCtx {
  repo: Repo;
  now: number;
  settings: AppSettings;
}

type Failure = { error: string };
const bad = (error: string): Failure => ({ error });
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Операции записи для одного раздела или ошибка (тогда ничего не записывается). */
function sectionOps(c: SettingsCtx, body: Record<string, unknown>): Op[] | Failure {
  switch (body.section) {
    case "summ": {
      const ops: Op[] = [];
      for (const [field, key, label] of [["morning", "summary_morning", "Утренняя сводка"], ["evening", "summary_evening", "Вечерняя сводка"]] as const) {
        // не строка (поле пропущено, число) — ошибка, а не молчаливое «выкл»: выключение — это пустая строка
        const v = typeof body[field] === "string" ? timeOrOff(text(body[field])) : null;
        if (v === null) return bad(`${label}: нужно время ЧЧ:ММ или «выкл».`);
        ops.push(setSetting(key, v));
      }
      const w = body.weekly;
      if (w === null || w === undefined) ops.push(setSetting("weekly", "off"));
      else {
        const o = typeof w === "object" && !Array.isArray(w) ? (w as Record<string, unknown>) : {};
        const v = weeklyValue(Number(o.dow), text(o.at));
        if (v === null) return bad("Итоги недели: выберите день и время.");
        ops.push(setSetting("weekly", v));
      }
      const tz = text(body.tz);
      if (tz) {
        if (!validTimeZone(tz)) return bad("Часовой пояс: нужно название вроде Europe/Kyiv.");
        ops.push(setSetting("tz", tz));
      }
      return ops;
    }
    case "quiet": {
      const q = quietTimes(text(body.from), text(body.to));
      if (!q) return bad("Тихие часы: время нужно в виде ЧЧ:ММ, например 23:00.");
      return [setSetting("quiet_enabled", body.on === true ? "1" : "0"), setSetting("quiet_from", q.from), setSetting("quiet_to", q.to)];
    }
    case "away": {
      const days = typeof body.days === "number" ? body.days : Number.NaN;
      if (!validAwayDays(days)) return bad(`Дней отъезда — число от 0 до ${AWAY_MAX_DAYS}.`);
      return [setSetting("away_until", String(awayUntil(days, c.now)))];
    }
    case "light": {
      const ids = Array.isArray(body.ids) ? body.ids : null;
      if (!ids || ids.length > NEW_GROUP_COUNT || ids.some((n) => !Number.isInteger(n))) return bad("Не поняла список групп.");
      if (ids.length === 0) return [setSetting("light", "off")];
      const g = parseGroupInput(ids.join(","));
      return "error" in g ? bad(g.error) : [setSetting("light", g.value)];
    }
    case "water":
    case "gas": {
      if (typeof body.words !== "string") return bad("Не поняла слова.");
      const t = text(body.words);
      const key = body.section;
      const meta = [deleteMeta(`${key}_state`), deleteMeta(`${key}_outbox`)];
      if (t === "" || /^(выкл|off)$/i.test(t)) return [setSetting(key, "off"), ...meta];
      const words = parseWaterWords(t);
      if (!words.length) {
        return bad(key === "water" ? "Нужны слова от трёх букв через запятую, например: Чечелівськ, Могилевськ. Или оставьте пусто." : "Нужны слова от трёх букв через запятую, например: Героїв 35, Козака Мамая. Или оставьте пусто.");
      }
      // новые слова — заново читаем ленту сразу и забываем прежние объявления (как в окне Discord)
      return [setSetting(key, words.join(", ")), ...meta, setMeta(`${key}_next`, "0")];
    }
    case "weather": {
      const mode = body.rain;
      if (typeof mode !== "string" || !RAIN_MODES.includes(mode as RainMode)) return bad("Не поняла режим дождя.");
      if (typeof body.forecast !== "boolean" || typeof body.warn !== "boolean") return bad("Не поняла настройки погоды.");
      return [setSetting("rain", mode), setSetting("weather", body.forecast ? "on" : "off"), setSetting("weather_warn", body.warn ? "on" : "off")];
    }
    default:
      return bad("Не поняла, что менять.");
  }
}

/** Записать один раздел и вернуть свежие настройки целиком. Ошибка проверки — ничего не записано. */
export async function applySettings(c: SettingsCtx, body: Record<string, unknown>): Promise<SettingsPayload | Failure> {
  const ops = sectionOps(c, body);
  if (!Array.isArray(ops)) return ops;
  await c.repo.exec(ops);
  const { settings } = await c.repo.loadConfig();
  return settingsPayload(settings, c.now);
}
