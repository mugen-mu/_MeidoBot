// «Прочитать позже» (решение владельца: «ссылка в канал «бот», бот спрашивает когда»; DECISIONS 2026-11-07 F, A32): ссылка без времени
// становится делом-ссылкой с названием страницы. Бот одним вопросом спрашивает «когда прочитать?» — вечером, в субботу или просто сохранить.
// Здесь чистые куски: поиск ссылки в тексте, название страницы, домен. Создание дела — в intake.ts, кнопки — в discord/ui.ts.
import { siteByHost } from "./reading/siteIds.ts";
import { parseInput, type ParseOptions } from "./time/parse.ts";

/** Сколько знаков комментария рядом со ссылкой допустимо: длинный текст — это уже не «ссылка на потом». */
export const COMMENT_MAX = 200;
/** Сколько знаков названия страницы храним. */
export const TITLE_MAX = 150;
/** Сколько ждём страницу, мс, и сколько байт читаем (название лежит в начале). */
export const FETCH_TIMEOUT_MS = 2500;
const FETCH_BYTES = 64 * 1024;

const URL_RE = /https?:\/\/[^\s<>"]+/giu;
const TRAIL = /[.,;:!?)\]}»”’'"]+$/u;

export interface FoundLink {
  /** адрес целиком, как прислал хозяин (без знаков препинания на конце) */
  url: string;
  /** остальной текст сообщения без ссылки: комментарий */
  rest: string;
}

/** Единственная ссылка в тексте и остальной текст. Нет ссылки или их несколько — null. */
export function findLink(text: string): FoundLink | null {
  const found = [...text.matchAll(URL_RE)];
  if (found.length !== 1) return null;
  const raw = found[0][0];
  const url = raw.replace(TRAIL, "");
  try {
    const u = new URL(url);
    if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname.includes(".")) return null;
  } catch {
    return null;
  }
  const idx = found[0].index ?? 0;
  const rest = `${text.slice(0, idx)} ${text.slice(idx + raw.length)}`.replace(/[<>]/g, " ").replace(/\s+/g, " ").trim().replace(/^[(\[{«“"']+|[)\]}»”"']+$/gu, "").trim();
  return { url, rest };
}

/**
 * Это «ссылка на потом»: в тексте одна ссылка, рядом нет времени, повтора и таймера («завтра в 10 прочитать <ссылка>» остаётся
 * обычным делом), а комментарий короткий.
 */
export function readLaterLink(text: string, opts: ParseOptions): FoundLink | null {
  const link = findLink(text);
  if (!link || link.rest.length > COMMENT_MAX) return null;
  if (link.rest) {
    const p = parseInput(link.rest, opts);
    if (p.due !== null || p.recipe || p.timer || p.seriesEmpty || p.past) return null;
  }
  return link;
}

/** Домен для подписи («example.com»), без «www.». */
export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return url;
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", laquo: "«", raquo: "»", hellip: "…" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? Number.parseInt(e.slice(2), 16) : Number.parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Название страницы из начала HTML: сначала og:title, потом <title>. Нет — null. */
export function titleFromHtml(html: string): string | null {
  const og = /<meta\b[^>]*?\bproperty\s*=\s*["']og:title["'][^>]*?\bcontent\s*=\s*["']([^"']*)["']/iu.exec(html) ?? /<meta\b[^>]*?\bcontent\s*=\s*["']([^"']*)["'][^>]*?\bproperty\s*=\s*["']og:title["']/iu.exec(html);
  const tag = /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(html);
  const raw = og?.[1] ?? tag?.[1];
  if (!raw) return null;
  const t = decodeEntities(raw).replace(/\s+/g, " ").trim();
  if (!t) return null;
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1).trimEnd()}…` : t;
}

/**
 * Хост не годится для запроса: адрес-число, localhost, служебные домены и сайты чтения (MangaLib, RanobeLib, Com-X и др.:
 * правило проекта — закрытые для программ страницы бот не открывает). Запрос идёт только на обычные сайты.
 */
function skipHost(host: string): boolean {
  return siteByHost(host) !== null || /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":") || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal");
}

/**
 * Название страницы по ссылке. Любой сбой (нет ответа, не HTML, нет названия, долго) — null, и дело всё равно создаётся
 * (с доменом вместо названия). Читаем только начало страницы.
 */
export async function fetchPageTitle(fetchFn: typeof fetch, url: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<string | null> {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  if (skipHost(host)) return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      signal: ctl.signal,
      redirect: "follow",
      headers: { accept: "text/html,application/xhtml+xml", "user-agent": "MeidoBot (personal, 0.1)" },
    });
    if (!res.ok) return null;
    const type = res.headers.get("content-type") ?? "";
    if (type && !/html/i.test(type)) return null;
    const reader = res.body?.getReader();
    if (!reader) return titleFromHtml((await res.text()).slice(0, FETCH_BYTES));
    const dec = new TextDecoder("utf-8");
    let html = "";
    let got = 0;
    while (got < FETCH_BYTES) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      got += value.length;
      html += dec.decode(value, { stream: true });
      if (/<\/title>/iu.test(html)) break;
    }
    await reader.cancel().catch(() => undefined);
    return titleFromHtml(html);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
