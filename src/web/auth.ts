// Вход на сайт-трекер: пароль из секрета Cloudflare, запоминание устройства, защита от подбора.
// Пароль в коде, в базе и в журналах не лежит: сравниваем по хэшам за одинаковое время (`safeEqual`), в базе — только метка устройства.
// Устройство запоминает кука со случайным ключом (256 бит); в базе (таблица meta, ключ `site_dev:<хэш>`) лежит HMAC этого ключа с паролем:
// украденная копия базы ключа не раскрывает, а смена пароля сама «выписывает» все устройства (HMAC перестаёт совпадать).
// Подбор: «ведро попыток» одним атомарным запросом — 5 попыток подряд, дальше по одной раз в 15 минут; верный пароль ведро опустошает.
import { type Repo, deleteMeta, op, setMeta } from "../db/repo.ts";
import type { Op } from "../db/types.ts";
import { safeEqual } from "../power.ts";
import { MINUTE } from "../time/tz.ts";

export const SITE_COOKIE = "meido_dev";
/** Столько попыток подряд пускаем сразу; потом — по одной за интервал. */
export const MAX_ATTEMPTS = 5;
/** Пауза после исчерпания попыток (и интервал между следующими попытками). */
export const ATTEMPT_INTERVAL_MS = 15 * MINUTE;
export const DEVICE_TTL_MS = 365 * 24 * 60 * MINUTE;
/** Сколько устройств помним одновременно (старые вытесняются). */
export const MAX_DEVICES = 10;

const GATE_KEY = "site_gate";
const DEVICE_PREFIX = "site_dev:";
const enc = new TextEncoder();

const hex = (buf: ArrayBuffer): string => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");

async function sha256Hex(s: string): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

async function hmacHex(key: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}

/** Секрет и введённое: пробелы и переводы строки по краям не считаются (секрет, заданный через stdin, мог получить «\n»). */
export const cleanPassword = (s: string): string => s.trim();

/** Совпал ли пароль: сравниваем хэши одинаковой длины за одинаковое время. */
export async function passwordMatches(input: string, secret: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256Hex(cleanPassword(input)), sha256Hex(cleanPassword(secret))]);
  return safeEqual(a, b);
}

export function newDeviceToken(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
}

const deviceKey = async (secret: string, token: string): Promise<string> => `${DEVICE_PREFIX}${await hmacHex(cleanPassword(secret), token)}`;

/** Ключ устройства из куки: 64 шестнадцатеричных знака, иначе кука чужая или повреждена. */
export const validToken = (t: string | null | undefined): t is string => typeof t === "string" && /^[0-9a-f]{64}$/.test(t);

/** Значение куки по имени из заголовка Cookie. */
export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** Заголовок Set-Cookie: только для /site, не доступна скриптам, не уходит с чужих сайтов; Secure — на https. */
export function cookieHeader(token: string | null, secure: boolean): string {
  const base = `${SITE_COOKIE}=${token ?? ""}; Path=/site; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;
  return token === null ? `${base}; Max-Age=0` : `${base}; Max-Age=${Math.floor(DEVICE_TTL_MS / 1000)}`;
}

/** Это устройство уже входило (кука с ключом, чей HMAC записан и не старше года)? */
export async function deviceKnown(repo: Repo, secret: string, token: string | null, now: number): Promise<boolean> {
  if (!validToken(token)) return false;
  const row = await repo.first<{ value: string }>("SELECT value FROM meta WHERE key = ?", await deviceKey(secret, token));
  const at = row ? Number(row.value) : NaN;
  return Number.isFinite(at) && at <= now + MINUTE && now - at < DEVICE_TTL_MS;
}

/** Забыть это устройство (кнопка «Выйти»). */
export async function forgetDevice(repo: Repo, secret: string, token: string | null): Promise<void> {
  if (!validToken(token)) return;
  await repo.exec([deleteMeta(await deviceKey(secret, token))]);
}

/** Операции «запомнить устройство»: своя запись и вытеснение самых старых сверх MAX_DEVICES. */
export function rememberOps(key: string, now: number): Op[] {
  return [
    setMeta(key, String(now)),
    op(
      `DELETE FROM meta WHERE key LIKE '${DEVICE_PREFIX}%' AND key NOT IN
         (SELECT key FROM meta WHERE key LIKE '${DEVICE_PREFIX}%' ORDER BY CAST(value AS INTEGER) DESC, key LIMIT ${MAX_DEVICES})`,
    ),
  ];
}

export type LoginResult =
  | { ok: true; token: string }
  | { ok: false; reason: "locked"; retryMs: number }
  | { ok: false; reason: "wrong"; left: number };

/**
 * Попытка входа. Сначала атомарно «берём» попытку из ведра (до проверки пароля: одновременные запросы не обходят предел),
 * потом сверяем пароль. Ведро хранится как «время, когда оно снова опустеет»: каждая попытка сдвигает его на интервал,
 * больше MAX_ATTEMPTS попыток вперёд не пускаем. Верный пароль ведро сбрасывает.
 */
export async function attemptLogin(repo: Repo, secret: string, input: string, now: number): Promise<LoginResult> {
  const T = ATTEMPT_INTERVAL_MS;
  const [taken, state] = await repo.exec([
    op(
      `INSERT INTO meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = CAST(MAX(CAST(value AS INTEGER), ?) + ? AS TEXT)
       WHERE CAST(value AS INTEGER) - ? <= ?
       RETURNING value`,
      GATE_KEY, String(now + T), now, T, now, (MAX_ATTEMPTS - 1) * T,
    ),
    op("SELECT value FROM meta WHERE key = ?", GATE_KEY),
  ]);
  const gate = Number(((state.results ?? [])[0] as { value?: string } | undefined)?.value);
  if (!(taken.results ?? []).length) return { ok: false, reason: "locked", retryMs: Math.max(MINUTE, gate - (MAX_ATTEMPTS - 1) * T - now) };
  if (!(await passwordMatches(input, secret))) {
    const used = Math.ceil((Number(((taken.results ?? [])[0] as { value: string }).value) - now) / T);
    return { ok: false, reason: "wrong", left: Math.max(0, MAX_ATTEMPTS - used) };
  }
  const token = newDeviceToken();
  await repo.exec([deleteMeta(GATE_KEY), ...rememberOps(await deviceKey(secret, token), now)]);
  return { ok: true, token };
}
