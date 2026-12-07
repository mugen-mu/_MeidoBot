// Настройки бота на сайте: вкладка «⚙» страницы. Читает и пишет те же настройки (таблица settings), что окна `/settings` в Discord, и проверяет значения
// теми же функциями (`settingsInput.ts`, `light.ts`, `water.ts`): записанное здесь бот читает так же, как записанное в Discord.
// Здесь все обычные настройки: сводки, тихие часы, отъезд и выходной, группы света, слова воды и газа, дождь и погода, пороги, «утром»/«вечером»,
// как часто напоминать, характер, стиль речи, подборка аниме, чтение, копия дел, прочее. В Discord остаётся только то, что требует самого Discord
// или опасно: каналы и приём сообщений, личка (нужен API Discord), ссылки для телефона и ключ, слова Хару, «сбросить настроение».
// Значения слов места (адрес по сути) в журнал не пишем.
import { type Repo, deleteMeta, setMeta, setSetting } from "../db/repo.ts";
import type { Op } from "../db/types.ts";
import { GAS_WORDS_HINT } from "../gas.ts";
import { type LadderSpec, PRESETS, PRESET_LABELS, describeSpec, parseCustomSteps } from "../ladder.ts";
import { NEW_GROUP_COUNT, legacyNameOf, lightGroupLabel, lightSpec, parseGroupInput } from "../light.ts";
import { MOOD_CONFIG } from "../personality/config.ts";
import { RAIN_MODES, type RainMode, rainModeWord } from "../rain.ts";
import { type AppSettings, rainModeOf } from "../settings.ts";
import { AWAY_MAX_DAYS, WEEKDAYS, awayUntil, dayOffUntil, quietTimes, timeOrOff, validAwayDays, validDayOffHours, validTimeZone, weeklyValue } from "../settingsInput.ts";
import { formatWhen } from "../time/format.ts";
import { fmtHHMM, parseHHMM } from "../time/tz.ts";
import { WATER_WORDS_HINT, parseWaterWords } from "../water.ts";
import { THRESHOLD_RANGES, serializeThresholds, thresholdsFromFields } from "../weather.ts";

export interface SettingsView {
  summ: { morning: string | null; evening: string | null; weekly: { dow: number; at: string } | null; tz: string };
  quiet: { on: boolean; from: string; to: string };
  /** `until` — мс или 0; `text` — «завтра, 10:00» или null */
  away: { until: number; text: string | null; maxDays: number; dayOffHours: number };
  /** «утром» и «вечером» в делах: действующее время (пусто в настройке — по умолчанию) */
  words: { morning: string; evening: string };
  /** как часто напоминать: preset или свои числа (минуты через пробел); label — как в Discord */
  ladder: { preset: string | null; custom: string; label: string };
  /** ids — выбранные номера групп; names — прежние имена известных групп; legacy — в базе ещё прежняя запись «3»; label — как в экранах Discord */
  light: { ids: number[]; names: Record<string, string>; legacy: boolean; label: string | null; count: number };
  water: string;
  gas: string;
  weather: { rain: RainMode; forecast: boolean; warn: boolean };
  /** пороги предупреждений; ranges — допустимые пределы для подсказки */
  thresholds: { heat: number; frost: number; wind: number; rain: number; ranges: Record<string, readonly [number, number]> };
  /** названия полей совпадают с телом POST: переключатель отправляет весь раздел с одним изменённым полем */
  character: { character: string; mood: boolean; live: boolean; dayVoice: boolean };
  style: { level: number; script: string; sfx: string; honorifics: boolean; kaomoji: string; hints: boolean };
  digests: { animePick: string | null; reading: { dow: number; at: string } | null; weeklyCopy: boolean };
  misc: { llm: boolean; recent: boolean; sound: boolean };
}

export interface SettingsPayload {
  settings: SettingsView;
  weekdays: { n: number; name: string }[];
  rainModes: { value: RainMode; label: string }[];
  hints: { water: string; gas: string };
  /** варианты «как часто напоминать» с минутами от срока (для подписи) */
  ladderPresets: { value: string; label: string; steps: string }[];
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
    away: { until: away ? s.awayUntil : 0, text: away ? formatWhen(s.awayUntil, now, s.tz) : null, maxDays: AWAY_MAX_DAYS, dayOffHours: MOOD_CONFIG.quietDefaultHours },
    words: { morning: fmtHHMM(s.wordMorning), evening: fmtHHMM(s.wordEvening) },
    ladder: { preset: "preset" in s.defaultLadder ? s.defaultLadder.preset : null, custom: "custom" in s.defaultLadder ? s.defaultLadder.custom.join(" ") : "", label: describeSpec(s.defaultLadder) },
    light: { ids: spec.ids.map(Number), names, legacy: !!s.lightGroup && !spec.explicit, label: s.lightGroup ? lightGroupLabel(s.lightGroup) : null, count: NEW_GROUP_COUNT },
    water: s.waterWords.join(", "),
    gas: s.gasWords.join(", "),
    weather: { rain: rainModeOf(s), forecast: s.weatherOn, warn: s.weatherWarn },
    thresholds: { ...s.weatherTh, ranges: THRESHOLD_RANGES },
    character: { character: s.character, mood: s.moodOn, live: s.liveOn, dayVoice: s.dayVoiceOn },
    style: { level: s.style.level, script: s.style.script, sfx: s.style.sfx, honorifics: s.style.honorifics, kaomoji: s.style.kaomoji, hints: s.style.hints },
    digests: { animePick: hhmm(s.animePick), reading: s.reading ? { dow: s.reading.dow, at: fmtHHMM(s.reading.at) } : null, weeklyCopy: s.weeklyCopy },
    misc: { llm: s.llmOn, recent: s.recentOn, sound: s.soundAll },
  };
}

export const settingsPayload = (s: AppSettings, now: number): SettingsPayload => ({
  settings: settingsView(s, now),
  weekdays: WEEKDAYS.map(([n, name]) => ({ n, name })),
  rainModes: (["off", "on", "early"] as const).map((value) => ({ value, label: rainModeWord(value) })),
  hints: { water: WATER_WORDS_HINT, gas: GAS_WORDS_HINT },
  ladderPresets: (["soft", "standard", "strong"] as const).map((k) => ({ value: k, label: PRESET_LABELS[k][0].toUpperCase() + PRESET_LABELS[k].slice(1), steps: PRESETS[k].steps.join(" ") })),
});

export interface SettingsCtx {
  repo: Repo;
  now: number;
  settings: AppSettings;
}

type Failure = { error: string };
const bad = (error: string): Failure => ({ error });
const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const flag = (b: boolean): string => (b ? "1" : "0");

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
      // «выходной на N часов» (как /quiet в Discord) или отъезд на N дней; 0 дней — вернулся
      if (body.hours !== undefined) {
        if (typeof body.hours !== "number" || !validDayOffHours(body.hours)) return bad("Часов выходного — число от 1 до 24.");
        return [setSetting("away_until", String(dayOffUntil(body.hours, c.now)))];
      }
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
    case "words": {
      // «утром» и «вечером» хозяина: пусто — по умолчанию (как в окне Discord)
      const ops: Op[] = [];
      for (const [field, key, label] of [["morning", "time_morning", "Утром"], ["evening", "time_evening", "Вечером"]] as const) {
        if (typeof body[field] !== "string") return bad(`${label}: нужно время ЧЧ:ММ или пусто.`);
        const raw = text(body[field]);
        if (!raw) {
          ops.push(setSetting(key, ""));
          continue;
        }
        const t = parseHHMM(raw);
        if (t === null) return bad(`${label}: время нужно в виде ЧЧ:ММ, например 07:30.`);
        ops.push(setSetting(key, fmtHHMM(t)));
      }
      return ops;
    }
    case "ladder": {
      if (typeof body.preset === "string") {
        if (!["soft", "standard", "strong"].includes(body.preset)) return bad("Не поняла вариант.");
        return [setSetting("default_ladder", JSON.stringify({ preset: body.preset }))];
      }
      const steps = typeof body.custom === "string" ? parseCustomSteps(body.custom) : null;
      if (!steps) return bad("Нужны числа (минуты от срока) через пробел, например: 0 10 20 40.");
      const spec: LadderSpec = { custom: steps };
      return [setSetting("default_ladder", JSON.stringify(spec))];
    }
    case "thresholds": {
      const f: Record<string, string> = {};
      for (const k of ["heat", "frost", "wind", "rain"]) {
        const v = body[k];
        if (typeof v !== "string" && typeof v !== "number") return bad("Пороги: нужны числа (пустое поле — стартовое значение).");
        f[k] = String(v);
      }
      const r = thresholdsFromFields({ heat: f.heat, frost: f.frost, wind: f.wind, rain: f.rain });
      return r.ok ? [setSetting("weather_th", serializeThresholds(r.th))] : bad(r.error);
    }
    case "character": {
      if (body.character !== "neutral" && body.character !== "maid") return bad("Не поняла характер.");
      if (typeof body.mood !== "boolean" || typeof body.live !== "boolean" || typeof body.dayVoice !== "boolean") return bad("Не поняла переключатели.");
      return [setSetting("character", body.character), setSetting("mood_on", flag(body.mood)), setSetting("live_on", flag(body.live)), setSetting("day_voice", flag(body.dayVoice))];
    }
    case "style": {
      if (![0, 1, 2, 3].includes(body.level as number)) return bad("Уровень речи — от 0 до 3.");
      if (!["cyrillic", "latin", "mixed"].includes(body.script as string)) return bad("Не поняла письменность.");
      if (!["kana", "cyrillic", "off"].includes(body.sfx as string)) return bad("Не поняла манга-звуки.");
      if (!["auto", "on", "off"].includes(body.kaomoji as string)) return bad("Не поняла каомодзи.");
      if (typeof body.honorifics !== "boolean" || typeof body.hints !== "boolean") return bad("Не поняла переключатели.");
      return [
        setSetting("style_level", String(body.level)),
        setSetting("style_script", body.script as string),
        setSetting("style_sfx", body.sfx as string),
        setSetting("style_honorifics", flag(body.honorifics)),
        setSetting("style_kaomoji", body.kaomoji as string),
        setSetting("hints_on", flag(body.hints)),
      ];
    }
    case "digests": {
      // субботняя подборка аниме (время или выкл), сообщение про чтение (день и время или выкл), еженедельная копия дел
      if (typeof body.animePick !== "string") return bad("Подборка аниме: нужно время ЧЧ:ММ или «выкл».");
      const pick = timeOrOff(text(body.animePick));
      if (pick === null) return bad("Подборка аниме: нужно время ЧЧ:ММ или «выкл».");
      let reading = "off";
      if (body.reading !== null && body.reading !== undefined) {
        const o = typeof body.reading === "object" && !Array.isArray(body.reading) ? (body.reading as Record<string, unknown>) : {};
        const v = weeklyValue(Number(o.dow), text(o.at));
        if (v === null) return bad("Чтение: выберите день и время.");
        reading = v;
      }
      if (typeof body.weeklyCopy !== "boolean") return bad("Не поняла переключатель копии.");
      return [setSetting("anime_pick", pick), setSetting("reading", reading), setSetting("weekly_copy", body.weeklyCopy ? "on" : "off")];
    }
    case "misc": {
      if (typeof body.llm !== "boolean" || typeof body.recent !== "boolean" || typeof body.sound !== "boolean") return bad("Не поняла переключатели.");
      return [setSetting("llm_on", flag(body.llm)), setSetting("recent_on", flag(body.recent)), setSetting("sound_all", flag(body.sound))];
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
