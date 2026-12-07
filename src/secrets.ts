// Похоже ли сообщение на пароль, ключ или номер карты. Само значение нигде не сохраняем и не пишем в журнал:
// вызывающий код при `secret = true` не кладёт текст ни в базу, ни в events.

export type SecretKind = "card" | "keyword" | "token" | "pem";

const B = "(?<![\\p{L}\\p{N}])";

export function luhn(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function hasCard(text: string): boolean {
  // серия цифр, разделённых одним пробелом или дефисом; саму серию проверяем целиком и ещё с одним коротким числом спереди и/или сзади
  // (CVV, сумма, срок: «4242 4242 4242 4242 123», «500 4242424242424242»): иначе жадный разбор принимал бы их за часть номера и пропускал карту
  for (const m of text.matchAll(/(?<!\d)\d+(?:[ -]\d+)*(?!\d)/g)) {
    const g = m[0].split(/[ -]/);
    if (g.length > 40) continue;
    const edgeOk = (x: string | undefined) => x !== undefined && x.length <= 6;
    const spans: [number, number][] = [[0, g.length]];
    if (g.length > 1 && edgeOk(g[0])) spans.push([1, g.length]);
    if (g.length > 1 && edgeOk(g[g.length - 1])) spans.push([0, g.length - 1]);
    if (g.length > 2 && edgeOk(g[0]) && edgeOk(g[g.length - 1])) spans.push([1, g.length - 1]);
    for (const [from, to] of spans) {
      const d = g.slice(from, to).join("");
      if (d.length >= 13 && d.length <= 19 && luhn(d)) return true;
    }
  }
  return false;
}

/** Строка без пробелов, где вперемешку буквы, цифры и/или знаки — типично для ключа. */
function looksRandom(tok: string): boolean {
  if (tok.length < 20) return false;
  if (/^https?:\/\//i.test(tok)) return false;
  const classes =
    Number(/[a-z]/.test(tok)) + Number(/[A-Z]/.test(tok)) + Number(/\d/.test(tok)) + Number(/[^A-Za-z\d]/.test(tok));
  return classes >= 3 && /^[\x21-\x7e]+$/.test(tok);
}

/** Пароль/ключ/PIN сразу после слова-подсказки и разделителя (само слово без значения — не секрет: «сменить пароль» допустимо). Разделитель обязателен и после «от <чего>» (тире — только отдельным знаком: «Wi-Fi» и «TP-Link» не делятся). */
const KEYWORD_VALUE = new RegExp(
  `${B}(?:парол[ьяю]|password|passwd|pwd|pass|пин(?:-?код)?|pin|токен|token|секрет|secret|api[ _-]?key|ключ|cvv|cvc)\\s*(?:[:=—–：-]|\\sот\\s+\\S+?(?:\\s*[:=：]|\\s+[—–-]))\\s*(\\S{4,})`,
  "iu",
);

// ---------- значение после слова «пароль» / «пин» БЕЗ двоеточия: «пароль qwerty123», «пин 1234» (M29, решение владельца 2026-12-06) ----------
// Опора — вид значения, а не слово «пароль»: одно слово без пробелов, где цифры вперемешку с буквами, знаки вроде «@#$%», либо только цифры (4+).
// Обычные слова («в банке», «от почты», «Wi-Fi», «iCloud», дата «30.12», «15-го») значением не считаются.

const HINT_WORD = new RegExp(
  `${B}(?:парол(?:ь|я|ю|ем|е|и|ей)|password|passwd|pwd|pass(?:word|code)?|пин(?:а|у|ом|е)?(?:[ -]?код(?:а|у|ом|е)?)?|pin(?:[ -]?code)?)(?![\\p{L}\\p{N}])`,
  "giu",
);
/** Слова, за которыми идёт «чей/от чего» пароль: «пароль от почты qwerty123», «password for gmail hunter2024». */
const LINK_WORD = /^(?:от|для|на|в|во|у|к|for|of|to|from)$/i;
/** После числа эти слова делают его количеством или датой, а не значением («пароль 2026 года», «пин 1500 грн»). */
const QUANTITY_AFTER =
  /^(?:г|года?|году|числа?|час(?:а|ов)?|мин(?:ут\p{L}*)?|дн(?:я|ей|ь)|недел\p{L}*|месяц\p{L}*|раз(?:а)?|шт|грн|руб\p{L}*|usd|eur|грив\p{L}*|долл\p{L}*|евро|%|январ\p{L}*|феврал\p{L}*|март\p{L}*|апрел\p{L}*|ма[яй]|июн\p{L}*|июл\p{L}*|август\p{L}*|сентябр\p{L}*|октябр\p{L}*|ноябр\p{L}*|декабр\p{L}*)$/iu;
/** Известные слова с цифрами и единицы измерения: не значения («Wi-Fi6», «Office365», «2.4GHz», «iPhone15»). */
const NOT_A_VALUE = /^(?:wi-?fi\d*|ipv[46]|win(?:dows)?-?\d+|office-?\d+|iphone-?\d+|ipad\d*|ps\d|xbox\d*|ubuntu-?\d+|gta\d|\d+(?:[.,]\d+)?(?:ghz|mhz|gb|mb|kb|tb|kg|km|[kк]))$/i;

const stripToken = (t: string): string =>
  t
    .replace(/^[\s"'«»„“”‘’`()[\]{}<>:=—–：-]+/u, "")
    .replace(/[\s"'«»„“”‘’`()[\]{}<>.,;:]+$/u, "");

/** Похоже ли слово на сам пароль или PIN. `next` — следующее слово фразы (чтобы отличить число-значение от «2026 года»). */
function looksLikeValue(raw: string, next: string | undefined): boolean {
  const t = stripToken(raw);
  if (t.length < 4 || t.length > 64) return false;
  if (/^https?:\/\//i.test(t) || /^www\./i.test(t)) return false;
  if (/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(t)) return false; // адрес почты — это логин, а не пароль
  if (/^\d{1,4}[.:/-]\d{1,2}(?:[.:/-]\d{1,4})?$/.test(t)) return false; // дата, время, «5/10»
  if (NOT_A_VALUE.test(t)) return false;
  if (/^\d+$/.test(t)) return !(next !== undefined && QUANTITY_AFTER.test(stripToken(next)));
  if (/^\d+[.,-]?\p{L}+$/u.test(t) && /[а-яё]/iu.test(t)) return false; // «15-го», «2026году», «5минут»
  if (/^[\p{L}\d]+$/u.test(t)) {
    if (!/\d/.test(t) || !/\p{L}/u.test(t) || t.length < 6) return false; // только буквы — слово, а не пароль
    return !/[а-яё]/iu.test(t) || (t.match(/\d/g) ?? []).length >= 3; // «мама1985» — да, «пункт2» — нет
  }
  // есть знаки: «P@ssw0rd», «Qw3rty!x7»; дефис, точка и подчёркивание между словами («TP-Link», «my_router») сами по себе пароля не дают
  if (t.length < 6 || !/[\p{L}\d]/u.test(t)) return false;
  return /[!@#$%^&*+=?~\|<>]/.test(t) || (/\d/.test(t) && /\p{L}/u.test(t));
}

/** «пароль qwerty123», «пароль от почты Tr0ub4dor», «пин 1234»: значение сразу после слова или после «от <чего>» (до двух слов). */
function hasBareSecret(text: string): boolean {
  for (const m of text.matchAll(HINT_WORD)) {
    const rest = text.slice((m.index ?? 0) + m[0].length).split(/\s+/).filter((x) => x && !/^[:=—–：-]+$/u.test(x));
    if (!rest.length) continue;
    const at = LINK_WORD.test(stripToken(rest[0])) ? [2, 3] : [0];
    for (const i of at) {
      if (rest[i] !== undefined && looksLikeValue(rest[i], rest[i + 1])) return true;
    }
  }
  return false;
}

export function detectSecret(text: string): { secret: boolean; kind?: SecretKind } {
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) return { secret: true, kind: "pem" };
  if (hasCard(text)) return { secret: true, kind: "card" };
  if (/(?:^|[\s:=])(?:sk-[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})/.test(text)) {
    return { secret: true, kind: "token" };
  }
  const kv = KEYWORD_VALUE.exec(text);
  if (kv && (/\d/.test(kv[1]) || /[^\p{L}\d]/u.test(kv[1]) || /[A-Z]/.test(kv[1]))) {
    return { secret: true, kind: "keyword" };
  }
  if (hasBareSecret(text)) return { secret: true, kind: "keyword" };
  for (const tok of text.split(/\s+/)) {
    if (looksRandom(tok)) return { secret: true, kind: "token" };
  }
  return { secret: false };
}
