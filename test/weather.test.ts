// Прогноз погоды (src/weather.ts, решение «Погода (D)»): разбор ответа Open-Meteo на выдуманных фикстурах, строка сводки, советы про зонт и одежду,
// пороги и «не чаще раза в сутки», тишина при сбое источника, ответ на «какая погода», «что на улице сейчас», настройки в «⋯ Ещё».
import { beforeEach, describe, expect, it } from "vitest";
import { setMeta, setSetting } from "../src/db/repo.ts";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { parsePassport } from "../src/sources.ts";
import { readSettings } from "../src/settings.ts";
import { PHRASES } from "../src/personality/phrases.ts";
import { MINUTE } from "../src/time/tz.ts";
import {
  WEATHER_CONFIG, type DayForecast, type Forecast, adviceFor, askedDay, askedWeek, clothesFor, describeThresholds, fetchWeather, fmtMm, fmtTemp,
  outsideNow, parseThresholds, parseWeather, thresholdsFromFields, umbrellaFor, warnDue, warningText, warningsFor, weatherAnswer, weatherLine, weatherUrl,
} from "../src/weather.ts";
import { isWeatherQuestion } from "../src/weatherAsk.ts";
import { NOW, kyiv } from "./helpers.ts";
import { CH_BOT, CH_REMIND, OWNER, World } from "./world.ts";

// ---------- выдуманные ответы Open-Meteo ----------

const sec = (ms: number) => Math.floor(ms / 1000);
const floor15 = (ms: number) => Math.floor(ms / 900_000) * 900_000;

interface Fx {
  /** сутки 0 (сегодня): макс и мин */
  tmax?: number;
  tmin?: number;
  /** температура утром (08), днём (14), вечером (20); остальные часы — как днём */
  m?: number;
  d?: number;
  e?: number;
  /** «ощущается» днём; по умолчанию на 2 градуса ниже температуры */
  feelsDay?: number;
  mm?: number;
  prob?: number;
  wind?: number;
  gust?: number;
  code?: number;
  /** код погоды в каждый час (по умолчанию = code) */
  hourCode?: (hour: number) => number;
  /** осадки по часам (по умолчанию mm распределяется на 4 часа с 14:00) */
  hourMm?: (hour: number) => number;
  cur?: { t?: number; feels?: number; wind?: number; code?: number; mm?: number; next?: number[] };
  /** возраст среза «сейчас», минут */
  ageMin?: number;
}

/** Ответ в нашем формате (unixtime, два дня), как настоящий: день `y-mo-d` и следующий. */
function om(now: number, y: number, mo: number, d: number, f: Fx = {}) {
  const t0 = kyiv(y, mo, d, 0, 0);
  const code = f.code ?? 3;
  const mm = f.mm ?? 0;
  const day = f.d ?? 12;
  const hours = Array.from({ length: 48 }, (_, i) => i);
  const hourT = (i: number) => {
    const h = i % 24;
    return h === 8 ? (f.m ?? day) : h === 14 ? day : h === 20 ? (f.e ?? day) : day;
  };
  const cur = floor15(now - (f.ageMin ?? 0) * MINUTE);
  const cm = f.cur?.mm ?? 0;
  const slots = [cm, ...(f.cur?.next ?? [0, 0, 0])];
  return {
    latitude: 48.44558, longitude: 35.048775, utc_offset_seconds: 7200, timezone: "Europe/Kyiv",
    current: {
      time: sec(cur), interval: 900, temperature_2m: f.cur?.t ?? day, apparent_temperature: f.cur?.feels ?? (f.cur?.t ?? day) - 2,
      precipitation: cm, rain: cm, showers: 0, snowfall: 0, weather_code: f.cur?.code ?? code, wind_speed_10m: f.cur?.wind ?? 11,
    },
    minutely_15: {
      time: slots.map((_, i) => sec(cur + i * 900_000)), precipitation: slots, rain: slots, showers: slots.map(() => 0), snowfall: slots.map(() => 0),
    },
    hourly: {
      time: hours.map((i) => sec(t0 + i * 3_600_000)),
      temperature_2m: hours.map(hourT),
      apparent_temperature: hours.map((i) => (i % 24 === 14 && f.feelsDay !== undefined ? f.feelsDay : hourT(i) - 2)),
      precipitation: hours.map((i) => (f.hourMm ? f.hourMm(i % 24) : i < 24 && i % 24 >= 14 && i % 24 < 18 ? mm / 4 : 0)),
      weather_code: hours.map((i) => (f.hourCode ? f.hourCode(i % 24) : code)),
    },
    daily: {
      time: [sec(t0), sec(t0 + 86_400_000)],
      temperature_2m_max: [f.tmax ?? day + 2, (f.tmax ?? day + 2) + 1],
      temperature_2m_min: [f.tmin ?? day - 6, (f.tmin ?? day - 6) + 1],
      precipitation_sum: [mm, 0],
      precipitation_probability_max: [f.prob ?? 10, 5],
      wind_speed_10m_max: [f.wind ?? 12, 10],
      wind_gusts_10m_max: [f.gust ?? 20, 18],
      weather_code: [code, 3],
    },
  };
}

const T0 = kyiv(2026, 12, 7, 8, 0); // понедельник, 08:00 по Киеву
const DATE = "2026-12-07";
const day0 = (f: Fx = {}, now = T0): DayForecast => {
  const r = parseWeather(om(now, 2026, 12, 7, f));
  if (!r.ok) throw new Error(r.why);
  return r.forecast.days[0];
};
const fcast = (f: Fx = {}, now = T0): Forecast => {
  const r = parseWeather(om(now, 2026, 12, 7, f));
  if (!r.ok) throw new Error(r.why);
  return r.forecast;
};
const okResp = (body: unknown) => (async () => Response.json(body)) as unknown as typeof fetch;

// ---------- разбор ----------

describe("погода: разбор ответа Open-Meteo", () => {
  it("сутки: температуры утром, днём и вечером, «ощущается», осадки, вероятность, ветер, порывы, код", () => {
    const d = day0({ tmax: 15, tmin: 6, m: 8, d: 14, e: 10, feelsDay: 12, mm: 3.2, prob: 70, wind: 22, gust: 40, code: 61 });
    expect(d.date).toBe(DATE);
    expect([d.tMax, d.tMin]).toEqual([15, 6]);
    expect(d.morning).toEqual({ t: 8, feels: 6 });
    expect(d.day).toEqual({ t: 14, feels: 12 });
    expect(d.evening).toEqual({ t: 10, feels: 8 });
    expect(d.precipMm).toBe(3.2);
    expect(d.probMax).toBe(70);
    expect([d.windMax, d.gustMax]).toEqual([22, 40]);
    expect(d.code).toBe(61);
    expect(d.kind).toBe("rain");
    expect(d.storm).toBe(false);
  });

  it("два дня: второй — завтра", () => {
    const f = fcast({ d: 10 });
    expect(f.days.map((x) => x.date)).toEqual([DATE, "2026-12-08"]);
    expect(f.current?.t).toBe(10);
    expect(f.nowcast).not.toBeNull();
  });

  it("снег по коду часа — вид «снег»; дождь и снег в разные часы — «дождь со снегом»; гроза днём отмечена", () => {
    expect(day0({ mm: 2, code: 71 }).kind).toBe("snow");
    expect(day0({ mm: 2, code: 61, hourCode: (h) => (h === 14 ? 61 : h === 16 ? 73 : 3) }).kind).toBe("mixed");
    expect(day0({ mm: 5, code: 95 }).storm).toBe(true);
    expect(day0({ mm: 0, code: 3, hourCode: (h) => (h === 3 ? 95 : 3) }).storm).toBe(false); // ночная гроза до 6 утра в «день» не идёт
    expect(day0({ mm: 0, code: 3, hourCode: (h) => (h === 15 ? 96 : 3) }).storm).toBe(true);
  });

  it("поля с суффиксом `_best_match` (ответ с названием модели) читаются так же", () => {
    const j = om(T0, 2026, 12, 7, { tmax: 9, tmin: 1, mm: 1 }) as any;
    for (const blk of ["daily", "hourly"]) {
      for (const k of Object.keys(j[blk])) if (k !== "time") {
        j[blk][`${k}_best_match`] = j[blk][k];
        delete j[blk][k];
      }
    }
    const r = parseWeather(j);
    expect(r.ok && [r.forecast.days[0].tMax, r.forecast.days[0].tMin, r.forecast.days[0].precipMm]).toEqual([9, 1, 1]);
  });

  it("время в формате ISO (по умолчанию у Open-Meteo): сутки и часы находятся по поясу", () => {
    const j: any = om(T0, 2026, 12, 7, { m: 5, d: 9, e: 7 });
    j.daily.time = ["2026-12-07", "2026-12-08"];
    j.hourly.time = j.hourly.time.map((s: number) => {
      const ms = s * 1000 + 7200_000;
      return new Date(ms).toISOString().slice(0, 16); // «2026-12-07T08:00» — стенное время Киева
    });
    const r = parseWeather(j);
    expect(r.ok && r.forecast.days[0].morning.t).toBe(5);
    expect(r.ok && r.forecast.days[0].evening.t).toBe(7);
  });

  it("часов нет — сутки всё равно есть (температуры слотов пусты)", () => {
    const j: any = om(T0, 2026, 12, 7);
    delete j.hourly;
    const r = parseWeather(j);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.forecast.days[0].morning).toEqual({ t: null, feels: null });
  });

  it.each([
    ["не объект", "строка"],
    ["пусто", null],
    ["нет daily", { latitude: 1 }],
    ["daily без дней", { daily: { time: [] } }],
    ["температуры не числа", { daily: { time: [1], temperature_2m_max: ["жарко"], temperature_2m_min: [null] } }],
    ["ошибка API", { error: true, reason: "Cannot initialize" }],
  ])("мусор (%s) — не разобралось, а не падение", (_n, body) => {
    expect(parseWeather(body).ok).toBe(false);
  });

  it("адрес запроса: Днепр, часы и сутки, км/ч, пояс Киева; поставщик best_match — без параметра models", () => {
    const u = weatherUrl();
    expect(u).toContain("api.open-meteo.com/v1/forecast");
    expect(u).toContain("latitude=48.4647");
    expect(u).toContain("longitude=35.0462");
    expect(u).toContain("daily=temperature_2m_max,temperature_2m_min,precipitation_sum");
    expect(u).toContain("hourly=temperature_2m,apparent_temperature");
    expect(u).toContain("wind_speed_unit=kmh");
    expect(u).toContain("timezone=Europe%2FKyiv");
    expect(u).not.toContain("models=");
    expect(u).not.toMatch(/pressure/); // давление не запрашиваем
  });
});

describe("погода: запрос с таймаутом", () => {
  it("успех, HTTP-ошибка, сбой сети, мусор, залежавшийся срез — ни разу не бросает", async () => {
    expect((await fetchWeather(okResp(om(T0, 2026, 12, 7)), T0)).ok).toBe(true);
    const http = await fetchWeather((async () => new Response("down", { status: 503 })) as unknown as typeof fetch, T0);
    expect(http).toEqual({ ok: false, why: "Open-Meteo ответил HTTP 503" });
    const net = await fetchWeather((async () => { throw new Error("connection reset"); }) as unknown as typeof fetch, T0);
    expect(net.ok).toBe(false);
    expect((await fetchWeather(okResp({ daily: {} }), T0)).ok).toBe(false);
    const stale = await fetchWeather(okResp(om(T0, 2026, 12, 7, { ageMin: 400 })), T0);
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.why).toContain("устарели");
  });
});

// ---------- строка сводки ----------

describe("погода: строка сводки", () => {
  it("температура утром, днём и вечером, «ощущается», осадки, ветер; давления нет", () => {
    const d = day0({ tmax: 15, tmin: 6, m: 8, d: 14, e: 10, feelsDay: 12, mm: 3.2, prob: 70, wind: 22, gust: 24, code: 61 });
    expect(weatherLine(d)).toBe("🌧 Погода в Днепре: утро +8°, день +14° (ощущается +12°), вечер +10° · дождь 3,2 мм (вероятность до 70%) · ветер до 22 км/ч");
    expect(weatherLine(d)).not.toMatch(/давлен|мм рт|гПа/i);
  });

  it("сухо — «без осадков»; порывы заметно сильнее ветра — называются; минус и нуль", () => {
    const d = day0({ m: -3, d: 0, e: -1, feelsDay: -5, tmax: 1, tmin: -4, mm: 0, wind: 15, gust: 35, code: 0 });
    expect(weatherLine(d)).toBe("☀️ Погода в Днепре: утро -3°, день 0° (ощущается -5°), вечер -1° · без осадков · ветер до 15 км/ч, порывы до 35");
  });

  it("снег называется снегом; нет часов — «от … до …»", () => {
    expect(weatherLine(day0({ mm: 2.5, code: 73 }))).toContain("снег 2,5 мм");
    const j: any = om(T0, 2026, 12, 7, { tmax: 4, tmin: -2 });
    delete j.hourly;
    const r = parseWeather(j);
    expect(r.ok && weatherLine(r.forecast.days[0])).toContain("от -2° до +4°");
  });

  it("числа: округление температуры и осадков", () => {
    expect([fmtTemp(8.4), fmtTemp(-0.4), fmtTemp(-2.6), fmtTemp(0.6)]).toEqual(["+8°", "0°", "-3°", "+1°"]);
    expect([fmtMm(0.04), fmtMm(0.46), fmtMm(3.24), fmtMm(12.6)]).toEqual(["0", "0,5", "3,2", "13"]);
  });
});

// ---------- советы: зонт и одежда ----------

describe("погода: советы про зонт и одежду", () => {
  it("зонт: дождь от порога, вероятный дождь, гроза — берите; сухо, морось, снег — нет", () => {
    expect(umbrellaFor(day0({ mm: 3, code: 61 })).need).toBe(true);
    expect(umbrellaFor(day0({ mm: 0.5, prob: 80, code: 61 })).need).toBe(true); // мало, но очень вероятно
    expect(umbrellaFor(day0({ mm: 0.5, prob: 20, code: 51 })).need).toBe(false); // лёгкая морось
    expect(umbrellaFor(day0({ mm: 0, code: 3 })).need).toBe(false);
    expect(umbrellaFor(day0({ mm: 0.2, prob: 90, code: 61 })).need).toBe(false); // следы осадков не считаем
    const snow = umbrellaFor(day0({ mm: 4, code: 73 }));
    expect(snow.need).toBe(false);
    expect(snow.why).toContain("капюшон");
    expect(umbrellaFor(day0({ mm: 0, code: 3, hourCode: (h) => (h === 15 ? 95 : 3) })).need).toBe(true);
  });

  it("одежда по «ощущается»: от пуховика до жары; ветер и холодный вечер — добавки", () => {
    const at = (t: number, f: Fx = {}) => clothesFor(day0({ m: t, d: t, e: t, feelsDay: t, tmax: t + 2, tmin: t - 4, ...f }));
    expect(at(-20)).toContain("пуховик");
    expect(at(-8)).toContain("зимняя куртка");
    expect(at(0)).toContain("тёплая куртка");
    expect(at(8)).toContain("куртка и закрытая обувь");
    expect(at(14)).toContain("лёгкая куртка");
    expect(at(20)).toContain("рубашка");
    expect(at(26)).toContain("футболка");
    expect(at(33)).toContain("жарко");
    expect(at(8, { gust: 55 })).toContain("ветровка");
    expect(clothesFor(day0({ m: 18, d: 20, e: 12, feelsDay: 20 }))).toContain("к вечеру заметно холоднее");
    expect(adviceFor(day0({ mm: 3, code: 61 })).umbrella).toBe(true);
  });

  it("ответ: день, небо, температуры, осадки, ветер, зонт, одежда; «на неделю» — честное примечание; кнопка «дело» упомянута", () => {
    const d = day0({ tmax: 15, tmin: 6, m: 8, d: 14, e: 10, feelsDay: 12, mm: 3.2, prob: 70, wind: 22, gust: 24, code: 61 });
    const t = weatherAnswer(d, "today");
    expect(t).toContain("Днепр, сегодня");
    expect(t).toContain("дождь");
    expect(t).toContain("утро +8°, день +14° (ощущается +12°), вечер +10°");
    expect(t).toContain("Дождь 3,2 мм");
    expect(t).toContain("Ветер до 22 км/ч");
    expect(t).toContain("Зонт: возьмите");
    expect(t).toContain("Одежда:");
    expect(t).toContain("нажмите кнопку");
    expect(t).not.toContain("неделю");
    expect(weatherAnswer(d, "tomorrow", true)).toContain("Днепр, завтра");
    expect(weatherAnswer(d, "tomorrow", true)).toContain("На неделю прогноз не делаю");
    expect(weatherAnswer(day0({ mm: 0, code: 0 }), "today")).toContain("Зонт: не нужен");
  });
});

// ---------- вопросы ----------

describe("погода: какой день и что спросили", () => {
  it("«завтра» — завтрашний день, «послезавтра» и всё прочее — сегодняшний; про неделю — отдельная пометка", () => {
    expect(askedDay("какая погода завтра")).toBe("tomorrow");
    expect(askedDay("какая погода")).toBe("today");
    expect(askedDay("погода послезавтра")).toBe("today");
    expect(askedWeek("прогноз на неделю")).toBe(true);
    expect(askedWeek("какая погода")).toBe(false);
  });

  it("распознаются: «что надеть», «как одеться», «брать зонт?»; делом остаётся «надеть куртку»", () => {
    for (const t of ["что надеть", "Что мне надеть?", "что надеть завтра", "как одеться", "во что мне одеться сегодня", "брать зонт?", "какая погода", "будет ли дождь"]) {
      expect(isWeatherQuestion(t), t).toBe(true);
    }
    for (const t of ["надеть куртку", "что надеть на свадьбу Пете", "купить зонт", "завтра в 10 что надеть"]) {
      expect(isWeatherQuestion(t), t).toBe(false);
    }
  });
});

// ---------- что на улице сейчас ----------

describe("погода: «что на улице сейчас»", () => {
  it("идёт дождь — так и скажет; дождь через 25 минут — «минут через 25»; ничего — «осадков нет»", () => {
    const now = kyiv(2026, 12, 7, 14, 5);
    const raining = outsideNow(fcast({ cur: { t: 9, feels: 7, wind: 14, code: 61, mm: 0.6 } }, now), now);
    expect(raining).toContain("Сейчас в Днепре** +9° (ощущается +7°)");
    expect(raining).toContain("Сейчас идёт дождь: 0,6 мм за 15 минут");
    const soon = outsideNow(fcast({ cur: { t: 9, feels: 7, wind: 14, code: 3, mm: 0, next: [0, 0.4, 0.4] } }, now), now);
    expect(soon).toMatch(/Дождь может начаться минут через 25 \(до 0,4 мм/);
    expect(soon).toContain("модель, а не радар");
    const dry = outsideNow(fcast({ cur: { t: 9, wind: 14, code: 3 } }, now), now);
    expect(dry).toContain("осадков нет, и в ближайший час их не ждут");
    expect(dry).toContain("ветер 14 км/ч");
  });
});

// ---------- предупреждения: пороги ----------

describe("погода: предупреждения об экстремальной погоде", () => {
  it("спокойный день — пусто", () => {
    expect(warningsFor(day0({ tmax: 20, tmin: 8, gust: 25, mm: 2, code: 61 }))).toEqual([]);
  });

  it("жара, мороз, ветер, гроза, ливень — каждое по порогу; граница включается", () => {
    expect(warningsFor(day0({ tmax: 36, tmin: 22 })).map((w) => w.kind)).toEqual(["heat"]);
    expect(warningsFor(day0({ tmax: 35, tmin: 22 })).map((w) => w.kind)).toEqual(["heat"]);
    expect(warningsFor(day0({ tmax: 34, tmin: 22 })).map((w) => w.kind)).toEqual([]);
    expect(warningsFor(day0({ tmax: -10, tmin: -17 })).map((w) => w.kind)).toEqual(["frost"]);
    expect(warningsFor(day0({ tmax: -10, tmin: -14 })).map((w) => w.kind)).toEqual([]);
    expect(warningsFor(day0({ gust: 65 })).map((w) => w.kind)).toEqual(["wind"]);
    expect(warningsFor(day0({ gust: 59 })).map((w) => w.kind)).toEqual([]);
    expect(warningsFor(day0({ mm: 1, code: 3, hourCode: (h) => (h === 16 ? 95 : 3) })).map((w) => w.kind)).toEqual(["storm"]);
    expect(warningsFor(day0({ mm: 22, code: 82 })).map((w) => w.kind)).toEqual(["rain"]);
    expect(warningsFor(day0({ mm: 14, code: 82 }))).toEqual([]);
  });

  it("несколько сразу; свои пороги из настроек меняют решение; текст — список с ⚠️", () => {
    const d = day0({ tmax: 37, tmin: 24, gust: 70 });
    const all = warningsFor(d);
    expect(all.map((w) => w.kind)).toEqual(["heat", "wind"]);
    const t = warningText(all);
    expect(t).toContain("⚠️");
    expect(t).toContain("• Жара: до +37°");
    expect(t).toContain("• Сильный ветер: порывы до 70 км/ч");
    expect(warningsFor(d, { heat: 38, frost: -15, wind: 80, rain: 15 })).toEqual([]);
    expect(warningsFor(day0({ tmax: 28, tmin: 15 }), { heat: 27, frost: -15, wind: 60, rain: 15 }).map((w) => w.kind)).toEqual(["heat"]);
    expect(warningText(warningsFor(day0({ mm: 20, code: 73 })))).toContain("снегопад");
  });

  it("окно и «не чаще раза в сутки» (чистая логика)", () => {
    const base = { on: true, today: DATE, doneDay: undefined as string | undefined, nextAt: 0, now: T0, minuteOfDay: 8 * 60 };
    expect(warnDue(base)).toBe(true);
    expect(warnDue({ ...base, on: false })).toBe(false);
    expect(warnDue({ ...base, doneDay: DATE })).toBe(false);
    expect(warnDue({ ...base, doneDay: "2026-12-06" })).toBe(true);
    expect(warnDue({ ...base, nextAt: T0 + MINUTE })).toBe(false);
    expect(warnDue({ ...base, minuteOfDay: 6 * 60 + 59 })).toBe(false);
    expect(warnDue({ ...base, minuteOfDay: WEATHER_CONFIG.warnToMinute })).toBe(false);
  });

  it("пороги: чтение строки настройки, окно настроек, ошибки ввода", () => {
    expect(parseThresholds(undefined)).toEqual(WEATHER_CONFIG.thresholds);
    expect(parseThresholds("33 -10 50 20")).toEqual({ heat: 33, frost: -10, wind: 50, rain: 20 });
    expect(parseThresholds("мусор 1 2")).toEqual(WEATHER_CONFIG.thresholds);
    expect(parseThresholds("33 99 50 20")).toEqual({ heat: 33, frost: -15, wind: 50, rain: 20 }); // мороз вне диапазона — стартовое
    expect(thresholdsFromFields({ heat: "33", frost: "-12,5", wind: "", rain: "20" })).toEqual({ ok: true, th: { heat: 33, frost: -12.5, wind: 60, rain: 20 } });
    const bad = thresholdsFromFields({ heat: "жара", frost: "", wind: "", rain: "" });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain("Жара");
    expect(thresholdsFromFields({ heat: "", frost: "", wind: "10", rain: "" }).ok).toBe(false);
    expect(describeThresholds(WEATHER_CONFIG.thresholds)).toContain("+35°");
    expect(readSettings([{ key: "weather_th", value: "31 -9 55 12" }]).weatherTh).toEqual({ heat: 31, frost: -9, wind: 55, rain: 12 });
  });
});

describe("погода: настройки по умолчанию", () => {
  it("строка в сводке и предупреждения включены; выкл — по значению off", () => {
    const s = readSettings([]);
    expect([s.weatherOn, s.weatherWarn]).toEqual([true, true]);
    const off = readSettings([{ key: "weather", value: "off" }, { key: "weather_warn", value: "off" }]);
    expect([off.weatherOn, off.weatherWarn]).toEqual([false, false]);
  });

  it("реплики Хару перед ответом: у восьми голосов есть «зонт нужен» и «зонт не нужен», без цифр и температур", () => {
    for (const v of ["tired", "tsundere", "sulking", "proud", "sleepy", "playful", "prim", "bright"]) {
      for (const sit of ["weather_wet", "weather_dry"] as const) {
        const pool = PHRASES[v]?.[sit] ?? [];
        expect(pool.length, `${v}/${sit}`).toBeGreaterThanOrEqual(3);
        for (const t of pool) {
          expect(t, `${v}/${sit}`).not.toMatch(/\d|°|градус/u);
        }
      }
    }
  });
});

// ---------- cron: сводка, ответ на вопрос, предупреждения ----------

describe("погода в cron", () => {
  let w: World;
  const T = (h: number, mi = 0, d = 7) => kyiv(2026, 12, d, h, mi);
  const wx = (f: Fx = {}, d = 7) => (now: number) => om(now, 2026, 12, d, f);
  const posts = () => w.discord.posted.map((p) => String(p.body.content ?? ""));
  const metaVal = (k: string) => w.d1.q<{ value: string }>("SELECT value FROM meta WHERE key = ?", k)[0]?.value;

  beforeEach(async () => {
    w = new World();
    await w.seed({ intake: true, settings: { weather: "on", weather_warn: "off", summary_evening: "off", weekly: "off" } });
  });

  it("утренняя сводка: строка погоды сразу под заголовком; один запрос; источник в «Состоянии» прочитан", async () => {
    w.weather = wx({ tmax: 15, tmin: 6, m: 8, d: 14, e: 10, feelsDay: 12, mm: 3.2, prob: 70, wind: 22, gust: 24, code: 61 });
    const rep = await w.run(T(8));
    expect(rep.summaries).toEqual(["morning"]);
    const text = posts().find((p) => p.includes("Сводка на сегодня")) ?? "";
    const lines = text.split("\n");
    expect(lines[1]).toBe("🌧 Погода в Днепре: утро +8°, день +14° (ощущается +12°), вечер +10° · дождь 3,2 мм (вероятность до 70%) · ветер до 22 км/ч");
    expect(w.weatherFetches).toBe(1);
    expect(parsePassport(metaVal("src_passport")).weather?.fails).toBe(0);
  });

  it("источник молчит — строки нет, ни ошибки, ни сообщения о сбое; сводка как обычно; паспорт отмечает неудачу", async () => {
    w.weather = null;
    const rep = await w.run(T(8));
    expect(rep.summaries).toEqual(["morning"]);
    const text = posts().find((p) => p.includes("Сводка на сегодня")) ?? "";
    expect(text).not.toMatch(/Погода/);
    expect(posts().filter((p) => /погод|Open-Meteo/i.test(p))).toEqual([]);
    expect(parsePassport(metaVal("src_passport")).weather?.fails).toBe(1);
    // сбой сети и мусор — то же
    const w2 = new World();
    await w2.seed({ settings: { weather: "on", weather_warn: "off", summary_evening: "off", weekly: "off" } });
    w2.weather = new Error("boom");
    expect((await w2.run(T(8))).summaries).toEqual(["morning"]);
    w2.weather = { nonsense: true };
    await w2.run(T(8, 1));
    expect(w2.discord.posted.map((p) => String(p.body.content)).join("\n")).not.toMatch(/Погода в Днепре/);
  });

  it("выключено в настройках — в сеть не ходит, строки нет", async () => {
    await w.repo().exec([setSetting("weather", "off")]);
    w.weather = wx({});
    await w.run(T(8));
    expect(w.weatherFetches).toBe(0);
    expect(posts().find((p) => p.includes("Сводка на сегодня")) ?? "").not.toMatch(/Погода в Днепре/);
  });

  it("вечерняя и недельная сводки погоду не берут", async () => {
    await w.repo().exec([setSetting("summary_evening", "20:00"), setSetting("summary_morning", "off")]);
    w.weather = wx({});
    await w.run(T(20));
    expect(w.weatherFetches).toBe(0);
  });

  it("запасы подзапросов: сводка с погодой и предупреждением не выходит за 50", async () => {
    await w.repo().exec([setSetting("weather_warn", "on"), setSetting("light", "3")]);
    w.weather = wx({ tmax: 38, tmin: 24, d: 36 });
    const rep = await w.run(T(8));
    expect(rep.subrequests).toBeLessThanOrEqual(50);
    expect(w.weatherFetches).toBe(1); // сводка и предупреждение берут один и тот же запрос
  });

  describe("ответ на вопрос в канале «бот»", () => {
    beforeEach(async () => {
      await w.run(T(9, 0)); // первый запуск запоминает конец канала
    });
    const ask = async (text: string, at = T(9, 1)) => {
      w.discord.say(CH_BOT, OWNER, text);
      const rep = await w.run(at);
      return { rep, msg: w.discord.live(CH_BOT)[0] };
    };

    it("«какая погода»: прогноз с советом про зонт и одежду, дело не заводится, кнопка «Это было дело» осталась", async () => {
      w.weather = wx({ tmax: 9, tmin: 3, m: 4, d: 8, e: 5, feelsDay: 6, mm: 4, prob: 80, wind: 18, gust: 22, code: 63 });
      const { rep, msg } = await ask("какая погода");
      expect(rep.intake).toBe(1);
      expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(0);
      const text = String(msg.body.content);
      expect(text).toContain("Днепр, сегодня");
      expect(text).toContain("утро +4°, день +8° (ощущается +6°), вечер +5°");
      expect(text).toContain("Зонт: возьмите");
      expect(text).toContain("Одежда: прохладно");
      expect(JSON.stringify(msg.body.components)).toContain("ldo:какая погода");
    });

    it("«брать зонт?» в сухой день — «не нужен»; «что надеть» отвечает тем же прогнозом", async () => {
      w.weather = wx({ mm: 0, code: 0, d: 20 });
      const a = await ask("брать зонт?");
      expect(String(a.msg.body.content)).toContain("Зонт: не нужен");
      w.discord.posted.length = 0;
      const b = await ask("что надеть", T(9, 2));
      expect(String(b.msg.body.content)).toContain("Одежда:");
      expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(0);
    });

    it("«прогноз на завтра» — завтрашние сутки; «на неделю» — пометка, что неделю не делаю", async () => {
      w.weather = wx({ d: 10, tmax: 12, tmin: 4 });
      const t = await ask("какой прогноз на завтра");
      expect(String(t.msg.body.content)).toContain("Днепр, завтра");
      expect(String(t.msg.body.content)).toContain("от"); // сутки 2026-12-08: tmax 13, tmin 5 в фикстуре
      w.discord.posted.length = 0;
      const wk = await ask("прогноз на неделю", T(9, 2));
      expect(String(wk.msg.body.content)).toContain("На неделю прогноз не делаю");
    });

    it("источник молчит — честное «не вышло» без выдумок, дело не создано, кнопка на месте", async () => {
      w.weather = null;
      const { msg } = await ask("какая погода");
      expect(String(msg.body.content)).toContain("не вышло");
      expect(String(msg.body.content)).not.toMatch(/°/);
      expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(0);
      expect(JSON.stringify(msg.body.components)).toContain("Это было дело");
    });

    it("с включённой Хару перед ответом стоит её реплика про зонт (из готового набора, без модели): дождь — «мокрая», сухо — «сухая»", async () => {
      await w.repo().exec([setSetting("mood_on", "1"), setSetting("character", "maid"), setSetting("style_level", "0"), setSetting("live_on", "0")]);
      const wet = new Set(Object.values(PHRASES).flatMap((p) => p.weather_wet ?? []));
      const dry = new Set(Object.values(PHRASES).flatMap((p) => p.weather_dry ?? []));
      w.weather = wx({ mm: 5, prob: 90, code: 63 });
      const a = await ask("брать зонт?");
      const first = String(a.msg.body.content).split("\n")[0];
      expect(wet.has(first), first).toBe(true);
      expect(String(a.msg.body.content).split("\n")[1]).toContain("Днепр, сегодня");
      w.discord.posted.length = 0;
      w.weather = wx({ mm: 0, code: 0 });
      const b = await ask("какая погода", T(9, 2));
      const firstB = String(b.msg.body.content).split("\n")[0];
      expect(dry.has(firstB), firstB).toBe(true);
    });
  });

  describe("предупреждения об экстремальной погоде", () => {
    beforeEach(async () => {
      await w.repo().exec([setSetting("weather_warn", "on"), setSetting("weather", "off"), setSetting("summary_morning", "off")]);
    });
    const warnPosts = () => posts().filter((p) => p.includes("⚠️ **Погода в Днепре"));

    it("жаркий день: одно сообщение со звуком в канал напоминаний; повторно в тот же день не пишет и в сеть не ходит", async () => {
      w.weather = wx({ tmax: 37, tmin: 24, d: 36 });
      await w.run(T(8, 0));
      expect(warnPosts()).toHaveLength(1);
      expect(warnPosts()[0]).toContain(`<@${OWNER}>`);
      expect(warnPosts()[0]).toContain("Жара: до +37°");
      expect(w.discord.posted[0].channel).toBe(CH_REMIND);
      expect(w.weatherFetches).toBe(1);
      for (let m = 1; m <= 30; m++) await w.run(T(8, m));
      await w.run(T(12, 0));
      expect(warnPosts()).toHaveLength(1);
      expect(w.weatherFetches).toBe(1);
      expect(metaVal("weather_warn_day")).toBe("2026-12-07");
      // на следующие сутки — снова
      w.weather = wx({ tmax: 38, tmin: 25, d: 37 }, 8);
      await w.run(T(8, 0, 8));
      expect(warnPosts()).toHaveLength(2);
    });

    it("спокойный день: молчит, а проверка за сутки одна", async () => {
      w.weather = wx({ tmax: 18, tmin: 9, d: 15 });
      for (let m = 0; m < 20; m++) await w.run(T(8, m));
      await w.run(T(13, 0));
      expect(warnPosts()).toEqual([]);
      expect(w.weatherFetches).toBe(1);
    });

    it("не раньше 07:00 и не позже 18:00", async () => {
      w.weather = wx({ tmax: 37, tmin: 24, d: 36 });
      await w.run(T(6, 30));
      await w.run(T(18, 5));
      expect(w.weatherFetches).toBe(0);
      expect(warnPosts()).toEqual([]);
      await w.run(T(7, 0));
      expect(warnPosts()).toHaveLength(1);
    });

    it("тихие часы: пока тихо — ни запроса, ни сообщения; кончились — предупреждение приходит", async () => {
      await w.repo().exec([setSetting("quiet_enabled", "1"), setSetting("quiet_from", "22:00"), setSetting("quiet_to", "09:00")]);
      w.weather = wx({ tmax: 37, tmin: 24, d: 36 });
      await w.run(T(8, 0));
      await w.run(T(8, 59));
      expect(w.weatherFetches).toBe(0);
      expect(warnPosts()).toEqual([]);
      await w.run(T(9, 0));
      expect(warnPosts()).toHaveLength(1);
    });

    it("«я в отъезде»: молчит", async () => {
      await w.repo().exec([setSetting("away_until", String(T(23, 0)))]);
      w.weather = wx({ tmax: 37, tmin: 24, d: 36 });
      await w.run(T(8, 0));
      expect(warnPosts()).toEqual([]);
    });

    it("выключатель: «Предупреждения: выкл» — ни запроса, ни сообщения", async () => {
      await w.repo().exec([setSetting("weather_warn", "off")]);
      w.weather = wx({ tmax: 37, tmin: 24, d: 36 });
      await w.run(T(8, 0));
      expect(w.weatherFetches).toBe(0);
      expect(warnPosts()).toEqual([]);
    });

    it("пороги из настроек: другой порог жары — другое решение", async () => {
      w.weather = wx({ tmax: 31, tmin: 20, d: 30 });
      await w.run(T(8, 0));
      expect(warnPosts()).toEqual([]);
      const w2 = new World();
      await w2.seed({ settings: { weather: "off", weather_warn: "on", summary_morning: "off", summary_evening: "off", weekly: "off", weather_th: "30 -15 60 15" } });
      w2.weather = wx({ tmax: 31, tmin: 20, d: 30 });
      await w2.run(T(8, 0));
      expect(w2.discord.posted.map((p) => String(p.body.content)).filter((p) => p.includes("Жара: до +31°"))).toHaveLength(1);
    });

    it("источник молчит: ничего в чат; повтор не раньше чем через 30 минут; потом получилось — одно сообщение", async () => {
      w.weather = null;
      await w.run(T(8, 0));
      expect(posts()).toEqual([]);
      expect(w.weatherFetches).toBe(1);
      await w.run(T(8, 10));
      await w.run(T(8, 29));
      expect(w.weatherFetches).toBe(1);
      w.weather = wx({ tmax: 37, tmin: 24, d: 36 });
      await w.run(T(8, 30));
      expect(w.weatherFetches).toBe(2);
      expect(warnPosts()).toHaveLength(1);
      expect(parsePassport(metaVal("src_passport")).weather?.fails).toBe(0);
    });

    it("сбой Discord при отправке: не помечаем сутки, пробуем снова; когда ушло — больше не шлём", async () => {
      w.weather = wx({ tmax: 37, tmin: 24, d: 36 });
      w.discord.failPost = { status: 500, times: 1 };
      await w.run(T(8, 0));
      expect(warnPosts()).toEqual([]);
      expect(metaVal("weather_warn_day")).toBeUndefined();
      await w.run(T(8, 5));
      expect(warnPosts()).toHaveLength(1);
      await w.run(T(8, 10));
      expect(warnPosts()).toHaveLength(1);
    });

    it("сбой источника трёх проверок подряд в чат не пишется и в итог недели не попадает", async () => {
      w.weather = null;
      for (const t of [T(8, 0), T(8, 30), T(9, 0), T(9, 30)]) await w.run(t);
      expect(posts().filter((p) => /погод|Open-Meteo/i.test(p))).toEqual([]);
      expect(parsePassport(metaVal("src_passport")).weather?.fails).toBeGreaterThanOrEqual(3);
    });
  });
});

// ---------- меню и настройки ----------

describe("погода: «⋯ Ещё» и кнопка «Что на улице»", () => {
  let w: World;
  let seq = 0;
  beforeEach(async () => {
    w = new World();
    await w.seed({ today: true, intake: true });
    await w.repo().exec([setSetting("weather", "on"), setSetting("weather_warn", "on")]);
  });
  const click = async (id: string, fetchFn?: typeof fetch, type = 3, data: Record<string, unknown> = {}) => {
    const pending: Promise<unknown>[] = [];
    const r = await handleInteraction(
      { id: String(++seq), token: "tok", application_id: "app1", guild_id: "g1", channel_id: CH_BOT, member: { user: { id: OWNER } }, type, data: type === 3 ? { custom_id: id } : data, message: { id: "m1" } } as Interaction,
      { repo: w.repo(), api: w.discord, now: NOW, env: {}, defer: (p) => void pending.push(p), fetchFn },
    );
    await Promise.all(pending);
    return r as { type: number; data?: any };
  };
  const rows = (r: { data?: any }) => (r.data?.components ?? []) as { components: { custom_id?: string; label?: string }[] }[];
  const ids = (r: { data?: any }) => rows(r).flatMap((x) => x.components.map((c) => c.custom_id));
  const val = (k: string) => w.d1.q<{ value: string }>("SELECT value FROM settings WHERE key = ?", k)[0]?.value;

  it("в «⋯ Ещё» настроек: три кнопки погоды в одном ряду, рядов не больше пяти, текст короче 2000", async () => {
    const r = await click("mn:s:a");
    expect(ids(r)).toEqual(expect.arrayContaining(["mn:tg:wx:a", "mn:tg:wxw:a", "mn:md:wth:a"]));
    expect(rows(r).length).toBeLessThanOrEqual(5);
    expect(rows(r).every((x) => x.components.length <= 5)).toBe(true);
    expect(String(r.data?.content).length).toBeLessThan(2000);
    expect(r.data?.content).toContain("Погода (Днепр, Open-Meteo): в утренней сводке вкл; предупреждения вкл");
  });

  it("кнопки «Погода в сводке» и «Предупреждения» переключают вкл ⇄ выкл", async () => {
    await click("mn:tg:wx:a");
    expect(val("weather")).toBe("off");
    await click("mn:tg:wx:a");
    expect(val("weather")).toBe("on");
    await click("mn:tg:wxw:a");
    expect(val("weather_warn")).toBe("off");
    await click("mn:tg:wxw:a");
    expect(val("weather_warn")).toBe("on");
  });

  it("«Пороги погоды…»: окно с текущими значениями; сохранение; ошибка ввода ничего не пишет", async () => {
    const m = await click("mn:md:wth:a");
    expect(m.type).toBe(9);
    const fields = (m.data.components as any[]).map((c) => [c.component.custom_id, c.component.value]);
    expect(fields).toEqual([["heat", "35"], ["frost", "-15"], ["wind", "60"], ["rain", "15"]]);
    const submit = (heat: string) => click("", undefined, 5, {
      custom_id: "m_wth:mn:a",
      components: ["heat", "frost", "wind", "rain"].map((id) => ({ type: 18, component: { type: 4, custom_id: id, value: id === "heat" ? heat : "" } })),
    });
    const bad = await submit("очень жарко");
    expect(String(bad.data?.content)).toContain("Жара");
    expect(val("weather_th")).toBeUndefined();
    await submit("33");
    expect(val("weather_th")).toBe("33 -15 60 15");
    expect((await w.settings()).weatherTh.heat).toBe(33);
  });

  it("«Ещё» главного меню: кнопка «Что на улице» (мн и панель); по нажатию — ответ после паузы правкой того же сообщения", async () => {
    const more = await click("mn:more");
    expect(ids(more)).toContain("mn:wx");
    const now = NOW;
    const body = om(now, 2026, 11, 7, { cur: { t: 3, feels: 0, wind: 20, code: 61, mm: 0.5 } });
    const r = await click("mn:wx", okResp(body));
    expect(r.type).toBe(6); // отложенное обновление, как у «Света»
    const sent = w.discord.originals.at(-1);
    expect(String(sent?.body.content)).toContain("Сейчас в Днепре** +3° (ощущается 0°)");
    expect(String(sent?.body.content)).toContain("Сейчас идёт дождь");
    const p = await click("pn:wx", okResp(body));
    expect(p.type).toBe(5);
    expect(p.data?.flags).toBe(64);
  });

  it("«Что на улице» при молчащем источнике — честно, без выдумок", async () => {
    await click("mn:wx", (async () => new Response("down", { status: 503 })) as unknown as typeof fetch);
    expect(String(w.discord.originals.at(-1)?.body.content)).toContain("не вышло");
  });

  it("«Состояние»: погода — отдельная строка (выкл, пока оба выключателя выкл)", async () => {
    await click("mn:tg:wx:a");
    await click("mn:tg:wxw:a");
    const off = String((await click("mn:ss")).data?.content);
    expect(off).toMatch(/Погода: прогноз \(Open-Meteo\)[^\n]*выключено в настройках/);
    await w.repo().exec([setSetting("weather", "on"), setMeta("src_passport", JSON.stringify({ weather: { ok: NOW - 60_000, try: NOW - 60_000, fails: 0 } }))]);
    expect(String((await click("mn:ss")).data?.content)).toMatch(/Погода: прогноз \(Open-Meteo\)[^\n]*читалось сегодня 11:59, всё в порядке/);
  });
});
