// Прогноз погоды для Днепра (решение владельца D3 «Погода (D)», docs/DECISIONS.md): поставщик — Open-Meteo, модель `best_match`
// (по сравнению достоверности за 5–6 суток она дала самую малую ошибку; бесплатно, без ключа, тот же сайт, что у «дождя» из src/rain.ts).
// Из одного запроса (текущее, 15-минутные слоты, часы, сутки на 2 дня) берутся: строка утренней сводки, ответ на «какая погода / брать зонт / что надеть»,
// предупреждения об экстремальной погоде и «что на улице сейчас» (дождь через 30–60 минут — по кнопке).
// Чистая логика без базы и Discord: время «сейчас» и ответ сайта приходят аргументами; в cron.ts и interactions.ts — только проводка.
import { RAIN_CONFIG, type RainReading, parseRain, timeMs } from "./rain.ts";
import { MINUTE, localDate, wallOf } from "./time/tz.ts";

// ---------- НАСТРОЙКИ (стартовые значения; включение, предупреждения и пороги — ещё и в /settings → «⋯ Ещё») ----------

/** Пороги предупреждений об экстремальной погоде; меняются в /settings → «⋯ Ещё» → «Пороги погоды…». */
export interface WeatherThresholds {
  /** жара: максимум за день, °C, и выше */
  heat: number;
  /** мороз: минимум за день, °C, и ниже */
  frost: number;
  /** сильный ветер: порывы, км/ч, и выше */
  wind: number;
  /** сильные осадки (ливень, снегопад): сумма за день, мм, и больше */
  rain: number;
}

export const WEATHER_CONFIG = {
  latitude: RAIN_CONFIG.latitude,
  longitude: RAIN_CONFIG.longitude,
  timezone: RAIN_CONFIG.timezone,
  /** таймаут запроса, мс */
  requestTimeoutMs: 10_000,
  /** срез старше этого (минут) — сайт «завис», прогноз негоден */
  staleDataMinutes: 180,
  /** какие часы суток показываем как «утро», «день», «вечер» (по часам Киева) */
  hours: { morning: 8, day: 14, evening: 20 },
  /** зонт: сумма осадков за день (мм) или вероятность (%) вместе с хоть какими-то осадками */
  umbrellaMm: 1,
  umbrellaProb: 60,
  umbrellaProbMinMm: 0.3,
  /** гроза в часы с 6 до 23 */
  stormFromHour: 6,
  /** порывы, с которых к совету про одежду добавляется «ветрено», км/ч */
  windyKmh: 40,
  /** окно предупреждений: не раньше и не позже, минуты от полуночи (до 18:00: «жара до +36°» вечером уже не новость) */
  warnFromMinute: 7 * 60,
  warnToMinute: 18 * 60,
  /** если источник не ответил — следующая попытка предупреждения не раньше чем через столько минут */
  warnRetryMinutes: 30,
  /** стартовые пороги */
  thresholds: { heat: 35, frost: -15, wind: 60, rain: 15 } as WeatherThresholds,
};

export const WEATHER_WARN_DAY_KEY = "weather_warn_day";
export const WEATHER_NEXT_KEY = "weather_next";

// ---------- запрос и разбор ----------

export interface Slot {
  /** температура, °C */
  t: number | null;
  /** «ощущается как», °C */
  feels: number | null;
}

export type PrecipWord = "rain" | "snow" | "mixed";

export interface DayForecast {
  /** ГГГГ-ММ-ДД по Киеву */
  date: string;
  tMax: number;
  tMin: number;
  /** сумма осадков за сутки, мм; null — сайт не прислал */
  precipMm: number | null;
  /** наибольшая вероятность осадков за сутки, % (может не быть) */
  probMax: number | null;
  /** ветер, км/ч (максимум за сутки) и порывы */
  windMax: number | null;
  gustMax: number | null;
  /** код погоды WMO (самый «тяжёлый» за сутки) */
  code: number | null;
  morning: Slot;
  day: Slot;
  evening: Slot;
  /** вид осадков по часам; null — осадков в часах нет */
  kind: PrecipWord | null;
  /** гроза в дневные часы */
  storm: boolean;
}

export interface CurrentWeather {
  at: number;
  t: number | null;
  feels: number | null;
  wind: number | null;
  code: number | null;
}

export interface Forecast {
  days: DayForecast[];
  current: CurrentWeather | null;
  /** осадки сейчас и на ближайший час (слоты по 15 минут); null — блока нет */
  nowcast: RainReading | null;
}

export type WeatherFetch = { ok: true; forecast: Forecast } | { ok: false; why: string };

export function weatherUrl(cfg = WEATHER_CONFIG): string {
  const q = [
    `latitude=${cfg.latitude}`,
    `longitude=${cfg.longitude}`,
    "current=temperature_2m,apparent_temperature,precipitation,rain,showers,snowfall,weather_code,wind_speed_10m",
    "minutely_15=precipitation,rain,showers,snowfall",
    "forecast_minutely_15=4",
    "hourly=temperature_2m,apparent_temperature,precipitation,weather_code",
    "daily=temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,wind_speed_10m_max,wind_gusts_10m_max,weather_code",
    "forecast_days=2",
    "wind_speed_unit=kmh",
    `timezone=${encodeURIComponent(cfg.timezone)}`,
    "timeformat=unixtime",
  ];
  // модель не указываем: без параметра `models` Open-Meteo сам берёт `best_match` — ту, что выиграла сравнение
  return `https://api.open-meteo.com/v1/forecast?${q.join("&")}`;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** Массив поля блока; ответ с несколькими моделями называет поля с суффиксом `_best_match` — понимаем и его. */
function col(block: Record<string, unknown> | null, name: string): unknown[] {
  if (!block) return [];
  const a = block[name] ?? block[`${name}_best_match`];
  return Array.isArray(a) ? a : [];
}

const SNOW_CODES = new Set([71, 73, 75, 77, 85, 86]);
const isStorm = (code: number | null): boolean => code === 95 || code === 96 || code === 99;

function dayKey(v: unknown, offsetSec: number, tz: string): string | null {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) return v.slice(0, 10);
  const ms = timeMs(v, offsetSec);
  return ms === null ? null : localDate(ms, tz);
}

/** Ответ Open-Meteo -> прогноз. Нет блока `daily` или в нём ни одного полного дня — «не разобралось». */
export function parseWeather(json: unknown, cfg = WEATHER_CONFIG): WeatherFetch {
  const j = rec(json);
  if (!j) return { ok: false, why: "ответ не JSON-объект" };
  if (j.error === true) return { ok: false, why: `Open-Meteo: ${String(j.reason ?? "ошибка")}`.slice(0, 160) };
  const tz = cfg.timezone;
  const offset = num(j.utc_offset_seconds) ?? 0;
  const daily = rec(j.daily);
  if (!daily) return { ok: false, why: "в ответе нет блока daily" };

  // часы по суткам
  const hourly = rec(j.hourly);
  const byDay = new Map<string, { slots: Record<number, Slot>; mm: number; wet: Set<PrecipWord>; storm: boolean }>();
  const ht = col(hourly, "time");
  const hTemp = col(hourly, "temperature_2m");
  const hFeel = col(hourly, "apparent_temperature");
  const hPre = col(hourly, "precipitation");
  const hCode = col(hourly, "weather_code");
  for (let i = 0; i < ht.length; i++) {
    const ms = timeMs(ht[i], offset);
    if (ms === null) continue;
    const date = localDate(ms, tz);
    const hour = wallOf(ms, tz).h;
    let d = byDay.get(date);
    if (!d) byDay.set(date, (d = { slots: {}, mm: 0, wet: new Set(), storm: false }));
    d.slots[hour] = { t: num(hTemp[i]), feels: num(hFeel[i]) };
    const p = num(hPre[i]) ?? 0;
    const code = num(hCode[i]);
    d.mm += p;
    if (p >= 0.1) d.wet.add(code !== null && SNOW_CODES.has(code) ? "snow" : "rain");
    if (isStorm(code) && hour >= cfg.stormFromHour) d.storm = true;
  }

  const dt = col(daily, "time");
  const tmax = col(daily, "temperature_2m_max");
  const tmin = col(daily, "temperature_2m_min");
  const dsum = col(daily, "precipitation_sum");
  const dprob = col(daily, "precipitation_probability_max");
  const dwind = col(daily, "wind_speed_10m_max");
  const dgust = col(daily, "wind_gusts_10m_max");
  const dcode = col(daily, "weather_code");
  const days: DayForecast[] = [];
  for (let i = 0; i < dt.length; i++) {
    const date = dayKey(dt[i], offset, tz);
    const hi = num(tmax[i]);
    const lo = num(tmin[i]);
    if (date === null || hi === null || lo === null) continue;
    const h = byDay.get(date);
    const code = num(dcode[i]);
    const wet = h?.wet ?? new Set<PrecipWord>();
    const precip = num(dsum[i]) ?? (h && h.slots ? Math.round(h.mm * 10) / 10 : null);
    let kind: PrecipWord | null = wet.size === 0 ? null : wet.size === 2 ? "mixed" : wet.has("snow") ? "snow" : "rain";
    if (kind === null && precip !== null && precip >= 0.1) kind = code !== null && SNOW_CODES.has(code) ? "snow" : "rain";
    days.push({
      date,
      tMax: hi,
      tMin: lo,
      precipMm: precip,
      probMax: num(dprob[i]),
      windMax: num(dwind[i]),
      gustMax: num(dgust[i]),
      code,
      morning: h?.slots[cfg.hours.morning] ?? { t: null, feels: null },
      day: h?.slots[cfg.hours.day] ?? { t: null, feels: null },
      evening: h?.slots[cfg.hours.evening] ?? { t: null, feels: null },
      kind,
      storm: (h?.storm ?? false) || isStorm(code),
    });
  }
  if (days.length === 0) return { ok: false, why: "в daily нет ни одного полного дня" };

  const cur = rec(j.current);
  const curAt = cur ? timeMs(cur.time, offset) : null;
  const current: CurrentWeather | null =
    cur && curAt !== null
      ? { at: curAt, t: num(cur.temperature_2m), feels: num(cur.apparent_temperature), wind: num(cur.wind_speed_10m), code: num(cur.weather_code) }
      : null;
  const rain = parseRain(json);
  return { ok: true, forecast: { days, current, nowcast: rain.ok ? rain.reading : null } };
}

/** Запрос к Open-Meteo с таймаутом. Никогда не бросает: любой сбой — `{ ok: false, why }` (в чат об этом не пишем, кроме ответа на прямой вопрос). */
export async function fetchWeather(fetchFn: typeof fetch, now: number, cfg = WEATHER_CONFIG): Promise<WeatherFetch> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), cfg.requestTimeoutMs);
  try {
    const res = await fetchFn(weatherUrl(cfg), { signal: ctl.signal, headers: { accept: "application/json" } });
    if (!res.ok) return { ok: false, why: `Open-Meteo ответил HTTP ${res.status}` };
    const got = parseWeather(await res.json(), cfg);
    if (got.ok && got.forecast.current && now - got.forecast.current.at > cfg.staleDataMinutes * MINUTE) {
      return { ok: false, why: `данные устарели: срез от ${Math.round((now - got.forecast.current.at) / MINUTE)} мин назад` };
    }
    return got;
  } catch (e) {
    const name = (e as Error)?.name;
    return { ok: false, why: name === "AbortError" ? `нет ответа за ${cfg.requestTimeoutMs / 1000} с` : `сбой запроса: ${String((e as Error)?.message ?? e).slice(0, 120)}` };
  } finally {
    clearTimeout(timer);
  }
}

/** Сутки с нужной датой (ГГГГ-ММ-ДД) или null. */
export const dayFor = (f: Forecast, date: string): DayForecast | null => f.days.find((d) => d.date === date) ?? null;

// ---------- слова и числа ----------

/** «+8°», «-3°», «0°». */
export function fmtTemp(t: number): string {
  const r = Math.round(t);
  return r > 0 ? `+${r}°` : r === 0 ? "0°" : `${r}°`;
}

/** Осадки в мм: «0,4», «3,2», «12». */
export function fmtMm(mm: number): string {
  const v = mm < 10 ? Math.round(mm * 10) / 10 : Math.round(mm);
  return String(v).replace(".", ",");
}

const KIND_WORD: Record<PrecipWord, string> = { rain: "дождь", snow: "снег", mixed: "дождь со снегом" };

/** Небо словами по коду WMO. */
export function skyWord(code: number | null): string | null {
  if (code === null) return null;
  if (code === 0) return "ясно";
  if (code === 1) return "преимущественно ясно";
  if (code === 2) return "переменная облачность";
  if (code === 3) return "пасмурно";
  if (code === 45 || code === 48) return "туман";
  if (code >= 51 && code <= 55) return "морось";
  if (code === 56 || code === 57) return "морось с гололёдом";
  if (code >= 61 && code <= 65) return "дождь";
  if (code === 66 || code === 67) return "ледяной дождь";
  if (code === 71 || code === 73 || code === 75) return "снег";
  if (code === 77) return "снежная крупа";
  if (code >= 80 && code <= 82) return "ливни";
  if (code === 85 || code === 86) return "снегопад";
  if (code === 95) return "гроза";
  if (code === 96 || code === 99) return "гроза с градом";
  return null;
}

export function skyEmoji(code: number | null): string {
  if (code === null) return "⛅";
  if (code === 0) return "☀️";
  if (code <= 2) return "🌤";
  if (code === 3) return "☁️";
  if (code === 45 || code === 48) return "🌫";
  if (code >= 51 && code <= 67) return code >= 61 ? "🌧" : "🌦";
  if (code >= 71 && code <= 77) return "🌨";
  if (code >= 80 && code <= 82) return "🌧";
  if (code === 85 || code === 86) return "🌨";
  if (code >= 95) return "⛈";
  return "⛅";
}

// ---------- строка и ответ ----------

const dayShown = (d: DayForecast): { m: Slot; dd: Slot; e: Slot } => ({ m: d.morning, dd: d.day, e: d.evening });

/** «утро +8°, день +14° (ощущается +12°), вечер +10°»; нет часов — «от -2° до +9°». */
export function tempsText(d: DayForecast): string {
  const { m, dd, e } = dayShown(d);
  const parts: string[] = [];
  if (m.t !== null) parts.push(`утро ${fmtTemp(m.t)}`);
  if (dd.t !== null) parts.push(`день ${fmtTemp(dd.t)}${dd.feels !== null ? ` (ощущается ${fmtTemp(dd.feels)})` : ""}`);
  if (e.t !== null) parts.push(`вечер ${fmtTemp(e.t)}`);
  return parts.length ? parts.join(", ") : `от ${fmtTemp(d.tMin)} до ${fmtTemp(d.tMax)}`;
}

/** «без осадков» или «дождь 3,2 мм (вероятность до 70%)». */
export function precipText(d: DayForecast): string | null {
  if (d.precipMm === null && d.kind === null) return null;
  const mm = d.precipMm ?? 0;
  if (mm < 0.1 && d.kind === null) return "без осадков";
  const word = KIND_WORD[d.kind ?? "rain"];
  const prob = d.probMax !== null && d.probMax > 0 ? ` (вероятность до ${Math.round(d.probMax)}%)` : "";
  return `${word} ${fmtMm(mm)} мм${prob}`;
}

/** «ветер до 22 км/ч» (с порывами, если они заметно сильнее). */
export function windText(d: DayForecast): string | null {
  if (d.windMax === null) return null;
  const gust = d.gustMax !== null && d.gustMax - d.windMax >= 10 ? `, порывы до ${Math.round(d.gustMax)}` : "";
  return `ветер до ${Math.round(d.windMax)} км/ч${gust}`;
}

/** Строка утренней сводки: одна строка, без давления. */
export function weatherLine(d: DayForecast): string {
  return [`${skyEmoji(d.code)} Погода в Днепре: ${tempsText(d)}`, precipText(d), windText(d)].filter((x): x is string => !!x).join(" · ");
}

// ---------- советы: зонт и одежда ----------

export interface Advice {
  /** брать ли зонт */
  umbrella: boolean;
  /** почему: короткое пояснение к совету */
  why: string;
  /** что надеть */
  clothes: string;
}

/** Зонт: осадки дождём (не снегом) за день от порога, либо вероятный дождь, либо гроза. Только снег — зонт не нужен, но капюшон не помешает. */
export function umbrellaFor(d: DayForecast, cfg = WEATHER_CONFIG): { need: boolean; why: string } {
  const mm = d.precipMm ?? 0;
  const prob = d.probMax ?? 0;
  const rainy = d.kind === "rain" || d.kind === "mixed" || (d.kind === null && mm >= 0.1);
  if (d.storm) return { need: true, why: "ожидается гроза" };
  if (d.kind === "snow") return { need: false, why: `будет снег (${fmtMm(mm)} мм): зонт не нужен, нужен капюшон или шапка` };
  if (rainy && (mm >= cfg.umbrellaMm || (prob >= cfg.umbrellaProb && mm >= cfg.umbrellaProbMinMm))) {
    return { need: true, why: `ожидается ${KIND_WORD[d.kind ?? "rain"]}, ${fmtMm(mm)} мм` };
  }
  if (rainy && mm >= 0.1) return { need: false, why: `возможна лёгкая морось (${fmtMm(mm)} мм), но зонт не обязателен` };
  return { need: false, why: "осадков не ждут" };
}

/** Что надеть: по «ощущается как» (среднее за утро, день и вечер; нет часов — по среднему между минимумом и максимумом). */
export function clothesFor(d: DayForecast, cfg = WEATHER_CONFIG): string {
  const feels = [d.morning, d.day, d.evening].map((s) => s.feels ?? s.t).filter((x): x is number => x !== null);
  const ref = feels.length ? feels.reduce((a, b) => a + b, 0) / feels.length : (d.tMax + d.tMin) / 2;
  let text: string;
  if (ref <= -15) text = "очень холодно: пуховик, шапка, шарф, тёплые перчатки";
  else if (ref <= -5) text = "холодно: зимняя куртка, шапка, перчатки";
  else if (ref <= 3) text = "холодно: тёплая куртка и шапка";
  else if (ref <= 10) text = "прохладно: куртка и закрытая обувь";
  else if (ref <= 16) text = "свежо: лёгкая куртка или плотная кофта";
  else if (ref <= 22) text = "комфортно: рубашка или кофта";
  else if (ref <= 28) text = "тепло: футболка и лёгкие брюки";
  else text = "жарко: лёгкая одежда, головной убор, вода с собой";
  const gust = d.gustMax ?? d.windMax;
  if (gust !== null && gust >= cfg.windyKmh) text += "; ветрено, пригодится ветровка";
  const dayFeel = d.day.feels ?? d.day.t;
  const eveFeel = d.evening.feels ?? d.evening.t;
  if (dayFeel !== null && eveFeel !== null && dayFeel - eveFeel >= 6) text += "; к вечеру заметно холоднее, возьмите что-нибудь тёплое";
  return text;
}

export function adviceFor(d: DayForecast, cfg = WEATHER_CONFIG): Advice {
  const u = umbrellaFor(d, cfg);
  return { umbrella: u.need, why: u.why, clothes: clothesFor(d, cfg) };
}

/** Какой день спросили: «завтра» в тексте — завтрашний, иначе сегодняшний. */
export const askedDay = (text: string): "today" | "tomorrow" => (/завтра/iu.test(text) && !/послезавтра/iu.test(text) ? "tomorrow" : "today");

/** Спросили про неделю: прогноз на неделю не делаем, скажем честно. */
export const askedWeek = (text: string): boolean => /недел|ближайшие\s+дни/iu.test(text);

/** Ответ на вопрос про погоду: факты и совет (голос Хару — реплика перед ним, её ставит cron). */
export function weatherAnswer(d: DayForecast, which: "today" | "tomorrow", weekNote = false, cfg = WEATHER_CONFIG): string {
  const a = adviceFor(d, cfg);
  const sky = skyWord(d.code);
  const lines = [
    `${skyEmoji(d.code)} **Днепр, ${which === "tomorrow" ? "завтра" : "сегодня"}**${sky ? `: ${sky}` : ""}. ${tempsText(d)}.`,
    [precipText(d), windText(d)].filter((x): x is string => !!x).map((x) => x[0].toUpperCase() + x.slice(1)).join(". ") + ".",
    `☂ Зонт: ${a.umbrella ? "возьмите" : "не нужен"} (${a.why}).`,
    `👕 Одежда: ${a.clothes}.`,
  ];
  if (weekNote) lines.push("На неделю прогноз не делаю: показываю один день.");
  lines.push("Если вы хотели записать дело, нажмите кнопку.");
  return lines.filter((l) => l !== ".").join("\n");
}

/** Ответ, когда прогноз получить не вышло (источник молчит): честно, без выдумок. */
export const WEATHER_FAIL_REPLY =
  "Прогноз сейчас получить не вышло: источник (Open-Meteo) не ответил. Попробуйте чуть позже. Дело из вашего вопроса не заводила: если это было дело, нажмите кнопку.";

// ---------- что на улице сейчас (по кнопке) ----------

/** «Сейчас +9° (ощущается +7°), пасмурно, ветер 14 км/ч. Дождь начнётся минут через 30.» Осадки на час — слоты по 15 минут, это модель, а не радар. */
export function outsideNow(f: Forecast, now: number): string {
  const c = f.current;
  const lines: string[] = [];
  if (c && c.t !== null) {
    const sky = skyWord(c.code);
    lines.push(`🌡 **Сейчас в Днепре** ${fmtTemp(c.t)}${c.feels !== null ? ` (ощущается ${fmtTemp(c.feels)})` : ""}${sky ? `, ${sky}` : ""}${c.wind !== null ? `, ветер ${Math.round(c.wind)} км/ч` : ""}.`);
  } else lines.push("🌡 **Сейчас в Днепре**: температуру сайт не прислал.");
  const r = f.nowcast;
  if (r) {
    const thr = RAIN_CONFIG.thresholdMm;
    const word = (k: PrecipWord) => KIND_WORD[k];
    if (r.mm >= thr) {
      lines.push(`${r.kind === "snow" ? "🌨" : "🌧"} Сейчас идёт ${word(r.kind)}: ${fmtMm(r.mm)} мм за 15 минут.`);
    } else {
      const next = r.slots.filter((s) => s.at > now && s.mm >= thr).sort((a, b) => a.at - b.at)[0];
      if (next) {
        const min = Math.max(5, Math.round((next.at - now) / MINUTE / 5) * 5);
        lines.push(`⚠️ ${word(next.kind)[0].toUpperCase()}${word(next.kind).slice(1)} может начаться минут через ${min} (до ${fmtMm(next.mm)} мм за 15 минут).`);
      } else lines.push("☀️ Сейчас осадков нет, и в ближайший час их не ждут.");
    }
    lines.push("Это погодная модель, а не радар: до минуты не точно.");
  }
  return lines.join("\n");
}

// ---------- предупреждения об экстремальной погоде ----------

export type WarnKind = "heat" | "frost" | "wind" | "storm" | "rain";

export interface Warning {
  kind: WarnKind;
  text: string;
}

/** Что из экстремального ждёт в этот день по порогам хозяина. Пусто — всё спокойно. */
export function warningsFor(d: DayForecast, th: WeatherThresholds = WEATHER_CONFIG.thresholds): Warning[] {
  const out: Warning[] = [];
  if (d.tMax >= th.heat) out.push({ kind: "heat", text: `жара: до ${fmtTemp(d.tMax)}. Лучше меньше быть на солнце днём и взять воду` });
  if (d.tMin <= th.frost) out.push({ kind: "frost", text: `сильный мороз: до ${fmtTemp(d.tMin)}. Одеться теплее обычного` });
  const gust = d.gustMax ?? d.windMax;
  if (gust !== null && gust >= th.wind) out.push({ kind: "wind", text: `сильный ветер: порывы до ${Math.round(gust)} км/ч. Осторожнее на улице, в стороне от деревьев и вывесок` });
  if (d.storm) out.push({ kind: "storm", text: "гроза днём. Лучше не быть на открытом месте во время грозы" });
  if (d.precipMm !== null && d.precipMm >= th.rain) {
    out.push({ kind: "rain", text: `${d.kind === "snow" ? "сильный снегопад" : "сильные осадки"}: около ${fmtMm(d.precipMm)} мм за день` });
  }
  return out;
}

/** Текст предупреждения. */
export function warningText(ws: Warning[]): string {
  const first = ws.map((w) => `• ${w.text[0].toUpperCase()}${w.text.slice(1)}.`);
  return ["⚠️ **Погода в Днепре на сегодня: будьте внимательны**", ...first].join("\n");
}

/** Пора ли проверять предупреждения: включены, окно времени, сегодня ещё не проверяли, нет паузы после сбоя. */
export function warnDue(a: { on: boolean; today: string; doneDay: string | undefined; nextAt: number; now: number; minuteOfDay: number }, cfg = WEATHER_CONFIG): boolean {
  return a.on && a.doneDay !== a.today && a.now >= a.nextAt && a.minuteOfDay >= cfg.warnFromMinute && a.minuteOfDay < cfg.warnToMinute;
}

// ---------- настройка порогов (строка «35 -15 60 15» в настройке `weather_th`) ----------

const RANGES: Record<keyof WeatherThresholds, [number, number]> = { heat: [20, 55], frost: [-60, 0], wind: [20, 200], rain: [5, 300] };
const ORDER: (keyof WeatherThresholds)[] = ["heat", "frost", "wind", "rain"];
/** Допустимые пределы порогов (для подсказок на странице настроек). */
export const THRESHOLD_RANGES: Readonly<Record<keyof WeatherThresholds, readonly [number, number]>> = RANGES;

export function parseThresholds(raw: string | undefined | null): WeatherThresholds {
  const def = WEATHER_CONFIG.thresholds;
  if (!raw) return { ...def };
  const parts = raw.trim().split(/\s+/).map((x) => Number(x.replace(",", ".").replace("−", "-")));
  const out = { ...def };
  ORDER.forEach((k, i) => {
    const v = parts[i];
    if (Number.isFinite(v) && v >= RANGES[k][0] && v <= RANGES[k][1]) out[k] = v;
  });
  return out;
}

export const serializeThresholds = (th: WeatherThresholds): string => ORDER.map((k) => th[k]).join(" ");

/** Разбор окна «Пороги погоды»: четыре значения; пустое поле — стартовое. Ошибка — текст для хозяина. */
export function thresholdsFromFields(f: { heat: string; frost: string; wind: string; rain: string }): { ok: true; th: WeatherThresholds } | { ok: false; error: string } {
  const th = { ...WEATHER_CONFIG.thresholds };
  const names: Record<keyof WeatherThresholds, string> = { heat: "Жара", frost: "Мороз", wind: "Ветер", rain: "Осадки" };
  for (const k of ORDER) {
    const raw = f[k].trim();
    if (!raw) continue;
    const v = Number(raw.replace(",", ".").replace("−", "-"));
    if (!Number.isFinite(v) || v < RANGES[k][0] || v > RANGES[k][1]) return { ok: false, error: `${names[k]}: нужно число от ${RANGES[k][0]} до ${RANGES[k][1]}.` };
    th[k] = v;
  }
  return { ok: true, th };
}

export function describeThresholds(th: WeatherThresholds): string {
  return `жара от ${fmtTemp(th.heat)}, мороз от ${fmtTemp(th.frost)}, ветер (порывы) от ${th.wind} км/ч, осадки от ${th.rain} мм за день, гроза — всегда`;
}
