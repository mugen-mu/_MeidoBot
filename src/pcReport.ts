// Остаток зарядной станции от ПК (приложение Teiden): ПК, пока нет света, раз в 1–2 минуты присылает на адрес записи
// POST /power/<ключ записи>/pc заряд станции (оценка), бот показывает его строкой в сообщении «Света нет»,
// пишет отдельно на 30 / 20 / 10 % и честно говорит «нет данных от ПК», если отчёты пропали больше чем на 15 минут.
// Состояние — в таблице meta (ключи pc_*); ключ записи нигде не пишется в журнал.
import { type Repo, setMeta } from "./db/repo.ts";
import type { Op } from "./db/types.ts";
import type { DiscordApi } from "./discord/types.ts";
import type { AppSettings } from "./settings.ts";
import { MINUTE, fmtHHMM, wallOf } from "./time/tz.ts";

/** Нет отчётов от ПК дольше этого — в сообщении «нет данных от ПК», а не старые цифры. */
export const PC_STALE_MS = 15 * MINUTE;
/** Строка в сообщении «Света нет» правится не чаще раза в это время. */
export const PC_EDIT_EVERY_MS = 10 * MINUTE;
/** Пороги заряда, на которых бот пишет отдельное сообщение (раз за отключение). */
export const PC_THRESHOLDS = [30, 20, 10] as const;
/** Отчёт ПК «свет вернулся» учитывается, только если пришёл не позже этого после возвращения света. */
export const PC_FINAL_WINDOW_MS = 30 * MINUTE;
/** Предел размера тела запроса (байт): отчёт — десятки байт. */
export const PC_BODY_MAX = 2048;

export interface PcReport {
  /** заряд станции, % (оценка ПК); null — ПК процент не прислал (владелец может выключить его отправку: оценка расходится со станцией) */
  percent: number | null;
  /** на сколько минут хватит; null — ПК не знает */
  etaMin: number | null;
  /** средняя мощность, Вт; null — не прислана */
  watts: number | null;
  /** профиль питания ПК: grid (от сети) или любой другой (station, eco, survival…): от станции */
  profile: string;
  /** когда бот получил отчёт (мс, часы сервера; часам ПК бот не верит) */
  rx: number;
}

const num = (v: unknown, min: number, max: number): number | null | undefined => {
  if (v === undefined || v === null) return null;
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : undefined;
};

/** Разбор тела запроса. null — тело неверное (код 400). Поля outageSince и ts принимаются, но не используются. */
export function parsePcBody(text: string, now: number): PcReport | null {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof j !== "object" || j === null || Array.isArray(j)) return null;
  const o = j as Record<string, unknown>;
  if (o.v !== 1) return null;
  // процент необязателен: нет поля или null — «не прислан»; прислан, но не число 0–100 — тело неверное
  const percent = num(o.percent, 0, 100);
  if (percent === undefined) return null;
  const etaMin = num(o.etaMin, 0, 100_000);
  const watts = num(o.watts, 0, 100_000);
  if (etaMin === undefined || watts === undefined) return null;
  if (typeof o.profile !== "string" || !/^[a-z][a-z0-9_-]{0,15}$/.test(o.profile)) return null;
  return { percent, etaMin, watts, profile: o.profile, rx: now };
}

export function readPcReport(meta: Map<string, string>): PcReport | null {
  try {
    const r = JSON.parse(meta.get("pc_report") ?? "") as Partial<PcReport>;
    if ((typeof r.percent !== "number" && r.percent !== null) || typeof r.rx !== "number" || typeof r.profile !== "string") return null;
    return { percent: r.percent, etaMin: r.etaMin ?? null, watts: r.watts ?? null, profile: r.profile, rx: r.rx };
  } catch {
    return null;
  }
}

const hhmm = (ms: number, tz: string): string => {
  const w = wallOf(ms, tz);
  return fmtHHMM(w.h * 60 + w.mi);
};
const pct = (r: PcReport): number | null => (r.percent === null ? null : Math.round(r.percent));
/** «хватит до ~17:40» без запятой и двоеточия; пусто, если ПК не знает */
const untilCore = (r: PcReport, tz: string): string => (r.etaMin === null ? "" : `хватит до ~${hhmm(r.rx + r.etaMin * MINUTE, tz)}`);
const until = (r: PcReport, tz: string): string => (r.etaMin === null ? "" : `, ${untilCore(r, tz)}`);

/** ПК питается от станции в любом профиле, кроме «grid» (у Teiden это station, eco, survival: лестница сама переводит ПК ниже по мере разряда). */
export const onStation = (profile: string): boolean => profile !== "grid";
/** Название профиля в строке: для основного «station» не пишется, остальные — «(Eco)». */
const label = (r: PcReport): string => (r.profile === "station" ? "" : ` (${r.profile[0].toUpperCase()}${r.profile.slice(1)})`);

/** «ПК на станции: 58 %, хватит до ~17:40» или «ПК на станции (Eco): 18 %, хватит до ~17:40» */
export const pcLine = (r: PcReport, tz: string): string => {
  const p = pct(r);
  // без процента: «ПК на станции (Eco)» или «ПК на станции (Eco): хватит до ~17:40» — без цифр заряда
  if (p === null) return `ПК на станции${label(r)}${r.etaMin === null ? "" : `: ${untilCore(r, tz)}`}`;
  return `ПК на станции${label(r)}: ${p} %${until(r, tz)}`;
};
/** Вместо цифр, когда отчётов давно нет. */
export const pcNoDataLine = (r: PcReport, tz: string): string => `ПК на станции: нет данных от ПК с ${hhmm(r.rx, tz)}`;
/** Последняя правка сообщения, когда свет вернулся. */
export const pcFinalLine = (r: PcReport): string => {
  const p = pct(r);
  return p === null ? "ПК работал от станции" : `ПК работал от станции, осталось около ${p} %`;
};

/** Только для отчёта с процентом (без процента пороги не проверяются). */
function alertText(owner: string, r: PcReport, tz: string, threshold: number): string {
  const head = threshold <= 10 ? "Станция почти разряжена" : "Станция разряжается";
  return `<@${owner}> ${head}: осталось около ${pct(r)} %${until(r, tz).replace(", хватит", ", ПК хватит")}`;
}

/** Данные для строки в сообщении «Света нет» в момент отправки: свежий отчёт ПК этого отключения, иначе null. */
export function freshLineAt(meta: Map<string, string>, outageSince: number, now: number, tz: string): string | null {
  const r = readPcReport(meta);
  if (!r || !onStation(r.profile) || meta.get("pc_outage") !== String(outageSince) || now - r.rx > PC_STALE_MS) return null;
  return pcLine(r, tz);
}

/** Запись «сообщение „Света нет“ отправлено»: правки строки про ПК идут в него (привязано к началу отключения). */
export function trackOutageMessage(a: { channelId: string; messageId: string; outageSince: number; base: string; hasLine: boolean; now: number }): Op[] {
  return [
    setMeta("pc_msg", `${a.channelId}:${a.messageId}`),
    setMeta("pc_msg_since", String(a.outageSince)),
    setMeta("pc_msg_base", a.base),
    setMeta("pc_edit_at", a.hasLine ? String(a.now) : "0"),
    setMeta("pc_nodata", ""),
    setMeta("pc_final", ""),
  ];
}

function trackedMessage(meta: Map<string, string>, outageSince: number): { channelId: string; messageId: string; base: string } | null {
  const msg = meta.get("pc_msg");
  const base = meta.get("pc_msg_base");
  if (!msg || !base || meta.get("pc_msg_since") !== String(outageSince)) return null;
  const i = msg.indexOf(":");
  return i > 0 ? { channelId: msg.slice(0, i), messageId: msg.slice(i + 1), base } : null;
}

/** Правка исходного сообщения: упоминание остаётся текстом, но второй раз не пингует. */
async function editLine(api: DiscordApi, m: { channelId: string; messageId: string; base: string }, line: string): Promise<boolean> {
  try {
    await api.editMessage(m.channelId, m.messageId, { content: `${m.base}\n${line}`, allowed_mentions: { parse: [] } });
    return true;
  } catch {
    return false;
  }
}

export interface PcDeps {
  repo: Repo;
  api: DiscordApi;
  now: number;
  ownerId: string | null;
  s: AppSettings;
  meta: Map<string, string>;
  /** состояние света у бота */
  power: { state: "on" | "off" | null; since: number };
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const plain = (status: number, body: string): Response => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

/**
 * Отчёт ПК. Ключ записи уже проверен. Всегда запоминает отчёт; дальше только пока бот считает, что света нет:
 * сообщения на 30 / 20 / 10 %, правка строки в «Света нет» (первый отчёт и раз в 10 минут), возврат после «нет данных».
 * Первый отчёт после возвращения света (в течение получаса) дописывает в то же сообщение итог.
 */
export async function handlePcReport(d: PcDeps, body: string): Promise<Response> {
  if (body.length > PC_BODY_MAX) return plain(413, "payload too large");
  const r = parsePcBody(body, d.now);
  if (!r) return plain(400, "bad request");
  const owner = d.meta.get("owner_id") ?? d.ownerId;
  const ok = json(200, { ok: true, now: d.now });
  await d.repo.exec([setMeta("pc_report", JSON.stringify({ percent: r.percent, etaMin: r.etaMin, watts: r.watts, profile: r.profile, rx: r.rx }))]);

  const { state, since } = d.power;
  if (state === "on") {
    const m = trackedMessage(d.meta, d.meta.get("pc_msg_since") ? Number(d.meta.get("pc_msg_since")) : -1);
    if (m && d.meta.get("pc_final") !== d.meta.get("pc_msg_since") && d.now - since < PC_FINAL_WINDOW_MS) {
      if (await editLine(d.api, m, pcFinalLine(r))) await d.repo.exec([setMeta("pc_final", d.meta.get("pc_msg_since") as string)]);
    }
    return ok;
  }
  if (state !== "off" || !onStation(r.profile)) return ok;

  // новое отключение — счётчик порогов и «нет данных» начинаются заново
  const sameOutage = d.meta.get("pc_outage") === String(since);
  const ops: Op[] = [];
  if (!sameOutage) ops.push(setMeta("pc_outage", String(since)), setMeta("pc_alerts", ""));
  const sent = new Set(sameOutage ? (d.meta.get("pc_alerts") ?? "").split(",").filter(Boolean).map(Number) : []);

  const pctNow = r.percent;
  const crossed = pctNow === null ? [] : PC_THRESHOLDS.filter((t) => pctNow <= t && !sent.has(t));
  if (crossed.length) {
    if (owner && d.s.chRemind) {
      try {
        await d.api.postMessage(d.s.chRemind, { content: alertText(owner, r, d.s.tz, Math.min(...crossed)), allowed_mentions: { users: [owner] } });
      } catch {
        if (ops.length) await d.repo.exec(ops);
        return plain(502, "recorded, message failed"); // отметка порога не ставится: следующий отчёт попробует снова
      }
    }
    for (const t of crossed) sent.add(t);
    ops.push(setMeta("pc_alerts", [...sent].sort((a, b) => b - a).join(",")));
  }

  const m = trackedMessage(d.meta, since);
  if (m) {
    const editAt = sameOutage ? Number(d.meta.get("pc_edit_at") ?? 0) || 0 : 0;
    const due = editAt === 0 || d.meta.get("pc_nodata") === "1" || d.now - editAt >= PC_EDIT_EVERY_MS;
    if (due && (await editLine(d.api, m, pcLine(r, d.s.tz)))) ops.push(setMeta("pc_edit_at", String(d.now)), setMeta("pc_nodata", ""));
  }
  if (ops.length) await d.repo.exec(ops);
  return ok;
}

/**
 * Для cron: свет всё ещё нет, ПК раньше присылал отчёты, а теперь молчит дольше 15 минут —
 * строка в «Света нет» меняется на «нет данных от ПК» (один раз; следующий отчёт вернёт цифры).
 */
export async function watchPcSilence(d: Omit<PcDeps, "repo" | "ownerId" | "s"> & { s: AppSettings }): Promise<Op[] | null> {
  if (d.power.state !== "off" || d.meta.get("pc_nodata") === "1" || d.meta.get("pc_outage") !== String(d.power.since)) return null;
  const r = readPcReport(d.meta);
  if (!r || !onStation(r.profile) || d.now - r.rx <= PC_STALE_MS) return null;
  const m = trackedMessage(d.meta, d.power.since);
  if (!m) return null;
  if (!(await editLine(d.api, m, pcNoDataLine(r, d.s.tz)))) return null;
  return [setMeta("pc_nodata", "1")];
}
