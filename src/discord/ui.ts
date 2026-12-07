// Сообщения, кнопки и окна бота: тон нейтральный и короткий, всё по-русски.
import { CHARACTER_LABELS, type Character, tired } from "../flavor.ts";
import { type FirePlan, type LadderSpec, PRESET_LABELS, describeSpec } from "../ladder.ts";
import { groupInputValue } from "../light.ts";
import { type AppSettings } from "../settings.ts";
import { describeRecipe, formatDate, formatWhen } from "../time/format.ts";
import { QUICK_OPTIONS } from "../time/quick.ts";
import { MINUTE, civilDay, fmtHHMM, startOfDay, wallOf } from "../time/tz.ts";
import type { OccView } from "../db/types.ts";
import { type Mood } from "../personality/moodEngine.ts";
import type { Voice } from "../personality/persona.ts";
import { embedText, spriteCard } from "../personality/look.ts";
import { styleSummary } from "../personality/styleReport.ts";
import { parseRecipe } from "../service.ts";
import { TAIL_DAYS, isTail } from "../tail.ts";
import type { ActionRow, Button, MessageBody } from "./types.ts";

export const cid = (...parts: (string | number)[]): string => parts.join(":");

export function fmtDuration(min: number): string {
  if (min < 90) return `${Math.max(1, Math.round(min))} мин`;
  if (min < 48 * 60) return `${Math.round(min / 60)} ч`;
  return `${Math.round(min / 1440)} дн.`;
}

const btn = (label: string, id: string, style: Button["style"] = 2): Button => ({ type: 2, style, label, custom_id: id });
const row = (...components: ActionRow["components"]): ActionRow => ({ type: 1, components });

/** Как показать реплику горничной карточкой (этап Х3): цвет по настроению и, редко, спрайт; без этого — мелкий текст под сообщением. */
export interface Look {
  mood: Mood;
  /** голос, которым сказана реплика (образ дня или настроение): цвет карточки и спрайт по нему, а не по настроению движка */
  voice?: Voice | null;
  /** адрес Worker, где лежат спрайты; без него картинки нет, цвет остаётся */
  origin?: string | null;
  sprite?: boolean;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// ---------- напоминание ----------

/** Кнопки под напоминанием: три — «Готово», «Отложить», «Изменить» (у повторяющегося «таймера» вместо «Изменить» — «Стоп»). */
export function reminderButtons(occ: OccView): Button[] {
  if (occ.kind === "lead") return [btn("Принято", cid("done", occ.id), 3), btn("Отложить", cid("snzm", occ.id))];
  if (occ.item_kind === "timer") return [btn("Готово", cid("done", occ.id), 3), btn("Отложить", cid("snzm", occ.id)), btn("Стоп", cid("stop", occ.item_id), 4)];
  return [btn("Готово", cid("done", occ.id), 3), btn("Отложить", cid("snzm", occ.id)), btn("Изменить", cid("edit", occ.id))];
}

/** Второй шаг «Отложить»: быстрые варианты вместо трёх кнопок; «Назад» возвращает прежние. */
export function snoozeChoiceRow(occId: number): ActionRow {
  return row(btn("15 мин", cid("snz", occId, 15)), btn("1 час", cid("snz", occId, 60)), btn("На…", cid("snzat", occId)), btn("◀ Назад", cid("snzb", occId)));
}

export function reminderMessage(a: {
  occ: OccView;
  plan: FirePlan;
  ownerId: string;
  tz: string;
  now: number;
  /** реплика горничной под сообщением (настроение); суть напоминания остаётся без изменений */
  flavor?: string | null;
  /** оформление реплики карточкой; суть (время, дело) остаётся обычным текстом, карточка — только реплика */
  look?: Look | null;
}): MessageBody {
  const { occ, plan, ownerId, tz, now } = a;
  const due = occ.due_at ?? now;
  const ref = `#${occ.item_id}`;
  const mention = `<@${ownerId}>`;
  let content: string;
  const buttons = reminderButtons(occ);
  if (occ.kind === "lead") {
    content = `${mention} Скоро срок: **${occ.title}** — ${formatWhen(due, now, tz)} (через ${occ.lead_days} дн.) · ${ref}`;
  } else if (occ.item_kind === "timer") {
    const r = parseRecipe(occ);
    content = `${mention} **${occ.title}**\nПовтор: ${r ? describeRecipe(r, tz) : "по расписанию"} · ${ref}`;
  } else {
    const lines: string[] = [];
    if (plan.phase === "overdue") {
      lines.push(`${mention} **${occ.title}** — висит`);
      lines.push(`Срок был: ${formatWhen(due, now, tz)}. Прошло: ${fmtDuration(plan.lateMinutes)}. · ${ref}`);
    } else {
      lines.push(`${mention} **${occ.title}**`);
      const extra = [
        plan.ordinal > 1 ? `напоминание ${plan.ordinal} из ${plan.total}` : null,
        occ.snooze_count > 0 ? `отложено ${occ.snooze_count} р.` : null,
      ].filter(Boolean);
      lines.push(`Срок: ${formatWhen(due, now, tz)}${extra.length ? ` · ${extra.join(", ")}` : ""} · ${ref}`);
    }
    // пояснение дела (дела-сопровождение, календарь: варианты поздравления) — под сроком
    if (occ.item_body) lines.push(clip(occ.item_body, 900));
    content = lines.join("\n");
  }
  const body: MessageBody = { content, components: [row(...buttons)], allowed_mentions: { users: [ownerId] } };
  // один слой: фраза Хару сразу после упоминания и перед названием («@вы Пора. **Дело**»), дальше суть; со спрайтом — ещё карточка-миниатюра без текста
  if (a.flavor) {
    body.content = content.replace(mention, () => `${mention} ${voiceText(a.flavor!)}`);
    const card = spriteCard(a.look);
    if (card) body.embeds = card;
  }
  return body;
}

/**
 * Один слой ответа (отзыв владельца 2026-11-10): ответ строится вокруг фразы Хару, а не «обычная строка + мелкая фраза под ней».
 * Есть фраза — она идёт первой обычным текстом, суть (название, время, итог) — хвостом в той же строке: «Убрала. … **Дело** — отменено».
 * Нет фразы (тихий день, серьёзная тема, характер выключен) — прежняя обычная строка `plain`: смысл всегда на месте.
 */
export const voice = (plain: string, line: string | null | undefined, tail: string): string => (line ? `${voiceText(line)} ${tail}` : plain);

/** Фраза Хару обычным текстом, без «-# »: короткая (с манга-звуком) — одной строкой, монолог из трёх строк и больше — как есть; манга-звук курсивом. */
export const voiceText = (line: string): string => {
  const parts = embedText(line)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  return parts.join(parts.length >= 3 ? "\n" : " ");
};

/** Фраза шапкой над текстом (длинные сообщения: разбор, итоги): первой строкой обычным шрифтом, дальше сам текст. */
export const headVoice = (line: string | null | undefined, text: string): string => (line ? `${voiceText(line)}\n${text}` : text);

/** Хвост «суть»: `**Название** — итог`. */
export const factTail = (title: string, result: string): string => `**${title}** — ${result}`;

/** Текст ответа бота плюс (если есть) мелкая реплика Хару на новой строке. Только для сообщений, где суть — целый блок (списки, подсказки); короткие ответы — через `voice`. */
export const withLine = (text: string, line: string | null | undefined): string => (line ? `${text}\n${subtext(line)}` : text);

/** Мелкий серый текст Discord («-# …»): каждая строка отдельно, чтобы манга-звук второй строкой тоже был мелким. */
export const subtext = (text: string): string =>
  text
    .split("\n")
    .map((l) => (l.startsWith("-# ") ? l : `-# ${l}`))
    .join("\n");

/** После закрытия кнопкой «Готово» сообщение остаётся записью, без кнопок. */
export function doneMessage(title: string, ch: Character = "neutral", seed = 0, line: string | null = null, look: Look | null = null): MessageBody {
  const extra = line ?? tired(ch, "done", seed); // реплика настроения главнее прежнего «характера»
  const embeds = line ? spriteCard(look) : undefined;
  return { content: voice(`Готово: ${title}`, extra, factTail(title, "готово")), ...(embeds ? { embeds } : {}), components: [], allowed_mentions: { parse: [] } };
}

/** Обычный текст плюс (для характера «горничная») короткая фраза через пробел. */
const withTired = (text: string, extra: string | null): string => (extra ? `${text} ${extra}` : text);

export function snoozedMessage(a: { occId: number; title: string; whenText: string; itemId: number; line?: string | null }): MessageBody {
  return {
    content: voice(`Отложено: **${a.title}** — до ${a.whenText} · #${a.itemId}`, a.line, factTail(a.title, `отложено до ${a.whenText} · #${a.itemId}`)),
    allowed_mentions: { parse: [] },
    components: [row(btn("Готово", cid("done", a.occId), 3), btn("Изменить", cid("edit", a.occId)))],
  };
}

export function plainMessage(content: string, ephemeral = false): MessageBody {
  return { content, allowed_mentions: { parse: [] }, components: [], ...(ephemeral ? { flags: 64 } : {}) };
}

// ---------- «Верно / Изменить» и вопросы ----------

export function confirmMessage(a: {
  occId: number;
  itemId: number;
  title: string;
  whenText: string;
  recur?: string | null;
  lead?: string | null;
  /** строка «Настойчивость» показывается, только если у дела она своя (выбор убран из подтверждения: он в «Изменить») */
  ladderText?: string;
  /** не используется (оставлен, чтобы вызовы не менялись) */
  ladderKey?: string | null;
  /** строка-пояснение под записью (например, «время поняла модель») */
  note?: string;
  /** реплика горничной (настроение): карточкой, если есть `look`, иначе мелким текстом под записью */
  line?: string | null;
  look?: Look | null;
}): MessageBody {
  const lines = [voice(`Записано: **${a.title}** — ${a.whenText} · #${a.itemId}`, a.line, factTail(a.title, `записано: ${a.whenText} · #${a.itemId}`))];
  if (a.recur) lines.push(`Повтор: ${a.recur}`);
  if (a.lead) lines.push(`Заранее: ${a.lead}`);
  if (a.ladderText) lines.push(`Настойчивость: ${a.ladderText}`);
  if (a.note) lines.push(`-# ${a.note}`);
  const rows: ActionRow[] = [row(btn("Изменить", cid("edit", a.occId)), btn("Отменить", cid("rm", a.itemId), 4))];
  const embeds = a.line ? spriteCard(a.look) : undefined;
  return { content: lines.join("\n"), ...(embeds ? { embeds } : {}), allowed_mentions: { parse: [] }, components: rows };
}

export function confirmedMessage(a: { title: string; whenText: string; itemId: number }): MessageBody {
  return { content: `Записано: **${a.title}** — ${a.whenText} · #${a.itemId}`, components: [], allowed_mentions: { parse: [] } };
}

export function draftMessage(a: { occId: number; itemId: number; title: string; note?: string; line?: string | null }): MessageBody {
  return {
    // «#N» остаётся в конце строки с названием/пояснением: по нему находится дело при Reply; реплика — отдельной строкой ниже
    content: voice(`**${a.title}** — когда напомнить?${a.note ? `\n${a.note}` : ""} · #${a.itemId}`, a.line, `**${a.title}** — когда напомнить?${a.note ? ` ${a.note}` : ""} · #${a.itemId}`),
    allowed_mentions: { parse: [] },
    components: [
      row(
        btn("Через час", cid("when", a.occId, "h1")),
        btn("Вечером", cid("when", a.occId, "eve")),
        btn("Завтра", cid("when", a.occId, "tom")),
        btn("В понедельник", cid("when", a.occId, "mon")),
        btn("На…", cid("whenat", a.occId)),
      ),
      row(btn("Без срока", cid("nosd", a.occId))),
    ],
  };
}

/**
 * «Прочитать позже»: вопрос про ссылку без времени. Один вопрос и три кнопки; адрес в тексте не показываем (чтобы Discord не разворачивал
 * его карточкой), он лежит в деле и придёт вместе с напоминанием. Нажатия обрабатывают общие `when` и `nosd`.
 */
export function linkAskMessage(a: { occId: number; itemId: number; title: string; domain: string; note?: string | null; line?: string | null }): MessageBody {
  const plain = `🔗 **${a.title}** (${a.domain}) — когда прочитать?${a.note ? `
${a.note}` : ""} · #${a.itemId}`;
  return {
    content: voice(plain, a.line, plain),
    allowed_mentions: { parse: [] },
    components: [row(btn("Вечером", cid("when", a.occId, "eve")), btn("В субботу", cid("when", a.occId, "sat")), btn("Просто сохранить", cid("nosd", a.occId)))],
  };
}

export function snoozeQuestionMessage(a: { occId: number; itemId: number; title: string; count: number; line?: string | null }): MessageBody {
  return {
    content: voice(`Откладываешь «${a.title}» в ${a.count}-й раз. Что делаем?`, a.line, `Откладываешь «${a.title}» в ${a.count}-й раз. Что делаем?`),
    allowed_mentions: { parse: [] },
    components: [
      row(
        btn("Сегодня", cid("tdy", a.occId), 3),
        btn("Разбить на шаги", cid("split", a.occId)),
        btn("Удалить", cid("del", a.itemId), 4),
      ),
    ],
  };
}

// ---------- списки и сводки ----------

const STATE_LABEL: Record<string, string> = {
  draft: "без срока",
  planned: "запланировано",
  snoozed: "отложено до",
  fired: "ждёт «Готово»",
  overdue: "висит",
};

function itemLine(o: OccView, now: number, tz: string): string {
  const repeat = o.rule_recipe ? " ↻" : "";
  const when = o.due_at === null ? "" : o.state === "snoozed" && o.next_fire_at ? formatWhen(o.next_fire_at, now, tz) : formatWhen(o.due_at, now, tz);
  const label = STATE_LABEL[o.state] ?? o.state;
  return `• #${o.item_id} ${clip(o.title, 80)}${repeat} — ${label}${when ? `: ${when}` : ""}`;
}

function joinLines(head: string, lines: string[], max = 1900): string {
  let out = head;
  let shown = 0;
  for (const l of lines) {
    if (out.length + l.length + 1 > max) break;
    out += `\n${l}`;
    shown++;
  }
  if (shown < lines.length) out += `\n… и ещё ${lines.length - shown}`;
  return out;
}

export function listText(items: OccView[], now: number, tz: string, ch: Character = "neutral"): string {
  if (items.length === 0) return withTired("Открытых дел нет.", tired(ch, "listEmpty", now));
  return joinLines(`Открытые дела (${items.length}):`, items.map((o) => itemLine(o, now, tz)));
}

const isBurning = (o: OccView) => o.state === "overdue" || o.state === "fired";

/** «Что горит / что висит»: дела, которые ждут «Готово» или просрочены (ответ на вопрос текстом; с 2026-11-11 панели «Горит» в канале нет). */
export function hotText(items: OccView[], now: number, tz: string, ch: Character = "neutral"): string {
  const hot = items.filter(isBurning);
  if (hot.length === 0) return withTired("**Висит**\nНичего не висит.", tired(ch, "panelEmpty", 0));
  return joinLines("**Висит**", hot.map((o) => itemLine(o, now, tz)));
}

/** «Что на сегодня»: то, что висит, и дела со сроком на сегодня по порядку времени. */
export function todayText(items: OccView[], now: number, tz: string, ch: Character = "neutral"): string {
  const t0 = startOfDay(now, tz);
  const t1 = t0 + 24 * 60 * MINUTE;
  const hot = items.filter(isBurning);
  const today = items
    .filter((o) => !isBurning(o) && o.state !== "draft")
    .map((o) => ({ o, at: o.state === "snoozed" && o.next_fire_at ? o.next_fire_at : o.due_at }))
    .filter((x): x is { o: OccView; at: number } => x.at !== null && x.at >= t0 && x.at < t1)
    .sort((a, b) => a.at - b.at);
  const lines: string[] = [];
  if (hot.length) lines.push("Висит:", ...hot.map((o) => itemLine(o, now, tz)));
  if (today.length) {
    lines.push("По времени:");
    for (const { o, at } of today) {
      const w = wallOf(at, tz);
      lines.push(`• ${fmtHHMM(w.h * 60 + w.mi)} ${clip(o.title, 80)} (#${o.item_id})`);
    }
  }
  if (lines.length === 0) return withTired("На сегодня дел нет.", tired(ch, "listEmpty", now));
  return joinLines("**Сегодня**", lines);
}

export function weekText(items: OccView[], now: number, tz: string, ch: Character = "neutral"): string {
  const today = startOfDay(now, tz);
  const end = today + 7 * 24 * 60 * MINUTE;
  const hot = items.filter(isBurning);
  const upcoming = items
    .filter((o) => !isBurning(o) && o.state !== "draft")
    .map((o) => ({ o, at: o.state === "snoozed" && o.next_fire_at ? o.next_fire_at : o.due_at }))
    .filter((x): x is { o: OccView; at: number } => x.at !== null && x.at >= today && x.at < end)
    .sort((a, b) => a.at - b.at);
  const lines: string[] = [];
  if (hot.length) {
    lines.push("**Не закрыто:**", ...hot.map((o) => itemLine(o, now, tz)));
  }
  let lastDay = -1;
  for (const { o, at } of upcoming) {
    const w = wallOf(at, tz);
    const day = civilDay(w.y, w.mo, w.d);
    if (day !== lastDay) {
      lines.push(`**${formatDate(at, now, tz)}**`);
      lastDay = day;
    }
    lines.push(`• ${fmtHHMM(w.h * 60 + w.mi)} ${clip(o.title, 80)} (#${o.item_id})`);
  }
  if (lines.length === 0) return withTired("На ближайшие 7 дней дел нет.", tired(ch, "weekEmpty", now));
  return joinLines("Ближайшие 7 дней:", lines);
}

/** Сколько строк списка дел показывает сводка (остальное — по кнопке «Показать всё»). */
export const SUMMARY_MAX_LINES = 10;

export const summaryText = (kind: "morning" | "evening" | "return", a: SummaryArgs): string => summaryParts(kind, a).text;

type SummaryArgs = {
  items: OccView[];
  now: number;
  tz: string;
  ownerId: string;
  extra?: string[];
  character?: Character;
  /** без обрезки до 10 строк и без сворачивания давнего хвоста */
  full?: boolean;
  /** утром: добавить строку «Давнее висит: N» (пора по интервалу 1–3 дня, B8); сам хвост в сводках не перечисляется — его разбирает субботний разбор */
  tailNote?: boolean;
  /** утром: строка прогноза погоды (src/weather.ts) — сразу под заголовком; нет данных — строки нет */
  weather?: string;
};

/** Сводка: текст и признак «список обрезан» (тогда под сообщением нужна кнопка «Показать всё»). */
export function summaryParts(kind: "morning" | "evening" | "return", a: SummaryArgs): { text: string; truncated: boolean } {
  const ch = a.character ?? "neutral";
  const day = Math.floor(a.now / (24 * 60 * MINUTE));
  const { items, now, tz } = a;
  const today = startOfDay(now, tz);
  const tomorrow = today + 24 * 60 * MINUTE;
  const dayAfter = tomorrow + 24 * 60 * MINUTE;
  // давнее («висит» больше 7 дней) утренняя и вечерняя сводки не перечисляют: оно строкой-счётчиком и субботним разбором (этап 3, B2, B8)
  const collapse = !a.full && (kind === "morning" || kind === "evening");
  const tail = collapse ? items.filter((o) => isTail(o, now)) : [];
  const hot = items.filter((o) => isBurning(o) && !tail.includes(o));
  const at = (o: OccView) => (o.state === "snoozed" && o.next_fire_at ? o.next_fire_at : o.due_at);
  const dueIn = (from: number, to: number) =>
    items.filter((o) => !isBurning(o) && o.state !== "draft" && at(o) !== null && (at(o) as number) >= from && (at(o) as number) < to);
  // дела без срока в сводках не упоминаем (решение Ihor 2026-11-26: «о бессрочных напоминать не надо»); они видны в /list и в меню по его просьбе
  const time = (o: OccView) => fmtHHMM(wallOf(at(o) as number, tz).h * 60 + wallOf(at(o) as number, tz).mi);
  const lines: string[] = [];
  const head =
    kind === "morning" ? "Сводка на сегодня." : kind === "evening" ? "Вечерняя сводка." : "С возвращением. Накопилось за время отъезда:";
  if (kind === "morning") {
    const t = dueIn(today, tomorrow);
    lines.push(t.length ? "**Сегодня:**" : "На сегодня дел со сроком нет.", ...t.map((o) => `• ${time(o)} ${clip(o.title, 80)} (#${o.item_id})`));
    if (hot.length) lines.push("**Висит:**", ...hot.map((o) => itemLine(o, now, tz)));
    if (tail.length && a.tailNote) lines.push(`⏳ Давнее висит: ${tail.length} (разбор — по субботам; список — «Висит» в меню)`);
  } else if (kind === "evening") {
    lines.push(hot.length ? "**Не закрыто — закройте или перенесите на конкретное время:**" : tail.length ? "Свежего незакрытого нет." : "Незакрытого нет.", ...hot.map((o) => itemLine(o, now, tz)));
    const t = dueIn(tomorrow, dayAfter);
    if (t.length) lines.push("**Завтра:**", ...t.map((o) => `• ${time(o)} ${clip(o.title, 80)} (#${o.item_id})`));
  } else {
    lines.push(...(hot.length ? hot.map((o) => itemLine(o, now, tz)) : ["Ничего не висит."]));
    const t = dueIn(today, dayAfter);
    if (t.length) lines.push("**Скоро:**", ...t.map((o) => `• ${formatWhen(at(o) as number, now, tz)} ${clip(o.title, 80)} (#${o.item_id})`));
  }
  let truncated = false;
  if (!a.full && lines.length > SUMMARY_MAX_LINES) {
    const rest = lines.length - SUMMARY_MAX_LINES;
    lines.length = SUMMARY_MAX_LINES;
    lines.push(`… и ещё ${rest}`);
    truncated = true;
  }
  if (a.weather && kind === "morning") lines.unshift(a.weather);
  if (a.extra?.length) lines.push(...a.extra);
  if (kind === "morning") lines.push(tired(ch, "morningSign", day) ?? "Бот на месте.");
  if (kind === "evening") {
    const sign = tired(ch, "eveningSign", day);
    if (sign) lines.push(sign);
  }
  return { text: joinLines(`<@${a.ownerId}> ${head}`, lines), truncated };
}

/**
 * Субботний разбор давнего хвоста (B2): отдельное сообщение после утренней сводки, без упоминания. Всё давнее списком сразу (B3),
 * предупреждение о том, что заморозится до следующей субботы, и строка про уже замороженное; под сообщением одна кнопка «Разобрать».
 */
export function reviewMessage(a: { tail: OccView[]; soon: OccView[]; frozenRecent: number; frozenTotal: number; now: number; tz: string; line?: string | null }): MessageBody {
  const head = `**Разбор «Висит»** — давнее (больше ${TAIL_DAYS} дней): ${a.tail.length}`;
  let text = joinLines(head, a.tail.map((o) => itemLine(o, a.now, a.tz)), 1400);
  if (a.soon.length) {
    const titles = a.soon.slice(0, 5).map((o) => clip(o.title, 40)).join(", ");
    text += `\n⚠ Эти ${a.soon.length} заморожу до следующей субботы, если ничего не нажмёте: ${titles}${a.soon.length > 5 ? "…" : ""}`;
  }
  if (a.frozenRecent > 0) text += `\n🧊 Заморожено за неделю: ${a.frozenRecent}. Вернуть: «⋯ Ещё» → «🧊 Заморожено».`;
  else if (a.frozenTotal > 0) text += `\n🧊 Всего заморожено: ${a.frozenTotal} (в «⋯ Ещё» → «🧊 Заморожено»).`;
  return { content: headVoice(a.line, text), allowed_mentions: { parse: [] }, components: [row(btn("🧹 Разобрать", "pn:ls:r:0", 1))] };
}

/** «Висит» = 0 (B9): раз в неделю тёплая строка вместо разбора. */
export const calmMessage = (line?: string | null): MessageBody => ({
  content: voice("**Висит**\nНичего не висит — хорошая неделя.", line, "**Висит** — ничего, хорошая неделя."),
  allowed_mentions: { parse: [] },
});

/** Кнопка под обрезанной сводкой: полный список приходит отдельным сообщением «только вам». */
export const summaryMoreRow = (kind: "morning" | "evening" | "return"): ActionRow => row(btn("Показать всё", cid("sumall", kind)));

export function weeklyText(a: { doneCount: number; items: OccView[]; now: number; tz: string; ownerId: string; character?: Character; limitsLine?: string | null; sources?: string[]; sourcesLine?: string | null }): string {
  const hot = a.items.filter(isBurning);
  // дела без срока в итоге недели не считаем и не перечисляем (решение Ihor 2026-11-26)
  const dated = a.items.filter((o) => o.state !== "draft");
  const lines = [
    `Закрыто за неделю: ${a.doneCount}. Открыто: ${dated.length}, из них не закрыто: ${hot.length}.`,
  ];
  if (hot.length) lines.push("**Не закрыто:**", ...hot.map((o) => itemLine(o, a.now, a.tz)));
  // запас бесплатных лимитов Cloudflare за неделю (usage.ts): одна строка, чтобы тесноту было видно заранее
  if (a.limitsLine) lines.push(a.limitsLine);
  // источники, которые не отвечают (этап 4): раз в неделю в итоге, голосом Хару
  if (a.sources?.length) lines.push("**Источники не отвечают:**", ...a.sources, ...(a.sourcesLine ? [a.sourcesLine] : []));
  const sign = tired(a.character ?? "neutral", "weeklySign", Math.floor(a.now / (7 * 24 * 60 * MINUTE)));
  if (sign) lines.push(sign);
  return joinLines(`<@${a.ownerId}> Итоги недели.`, lines);
}

// ---------- настройки ----------

const WD_NAME = ["", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота", "воскресенье"];

export function describeWeekly(s: AppSettings): string {
  return s.weekly ? `${WD_NAME[s.weekly.dow]} ${fmtHHMM(s.weekly.at)}` : "выкл";
}

export function specKey(spec: LadderSpec): string {
  return "preset" in spec ? spec.preset : "";
}

// ---------- окна ----------

interface Choice {
  value: string;
  label: string;
}

export const textLabel = (
  label: string,
  id: string,
  o: { value?: string; placeholder?: string; required?: boolean; long?: boolean; max?: number } = {},
) => ({
  type: 18,
  label,
  component: {
    type: 4,
    custom_id: id,
    style: o.long ? 2 : 1,
    required: o.required ?? true,
    ...(o.value ? { value: o.value } : {}),
    ...(o.placeholder ? { placeholder: o.placeholder } : {}),
    ...(o.max ? { max_length: o.max } : {}),
  },
});

export const radioLabel = (label: string, id: string, options: Choice[], required = false) => ({
  type: 18,
  label,
  component: { type: 21, custom_id: id, required, options: options.map((c) => ({ value: c.value, label: c.label })) },
});

export const selectLabel = (label: string, id: string, options: Choice[], required = false) => ({
  type: 18,
  label,
  component: { type: 3, custom_id: id, required, options: options.map((c) => ({ value: c.value, label: c.label })) },
});

export const modal = (customId: string, title: string, components: unknown[]) => ({
  type: 9,
  data: { custom_id: customId, title: clip(title, 45), components },
});

const WHEN_CHOICES: Choice[] = [...QUICK_OPTIONS.map((q) => ({ value: q.key, label: q.label })), { value: "custom", label: "Своё время (впишите ниже)" }];

/** Окно «На…» / «Когда напомнить?»: быстрые варианты + строка «завтра 10:30». */
export function whenModal(customId: string, title: string) {
  return modal(customId, title, [
    radioLabel("Когда", "quick", WHEN_CHOICES),
    textLabel("Своё время", "text", { required: false, placeholder: "завтра 10:30", max: 100 }),
  ]);
}

export function editModal(a: { occId: number; title: string; whenText: string | null; /** у повторяющегося дела: правило повтора словами (поле «Повтор»); null — поля нет */ repeatText?: string | null; ladderKey: string; plain?: boolean; /** метка веса: 0 — решает Хару, 1 — мелочь, 2 — главное */ weight?: number }) {
  const comps: unknown[] = [textLabel("Название", "title", { value: a.title, max: 200 })];
  if (a.whenText !== null) comps.push(textLabel("Когда", "when", { value: a.whenText, placeholder: "завтра 10:30", required: false, max: 100 }));
  // «Когда» и «Повтор» не бывают вместе (у повторяющегося дела срок задаёт правило), поэтому полей по-прежнему не больше пяти
  if (a.repeatText) comps.push(textLabel("Повтор (пусто — не повторять)", "repeat", { value: a.repeatText, placeholder: "каждый день в 9", required: false, max: 100 }));
  comps.push(
    selectLabel("Настойчивость", "ladder", [
      { value: "keep", label: "Не менять" },
      { value: "soft", label: "Мягко" },
      { value: "standard", label: "Стандартно" },
      { value: "strong", label: "Настойчиво" },
      { value: "custom", label: "Свои числа (впишите ниже)" },
    ]),
    textLabel("Свои числа (минуты от срока)", "nums", { required: false, placeholder: "0 10 20 40", max: 60 }),
    // в окне пять полей — максимум Discord, поэтому важность живёт в этом же списке (пакет «оживление»)
    selectLabel("Реплики Хару и важность дела", "plain", [
      { value: "keep", label: `Не менять (сейчас: ${a.plain ? "без стиля" : "со стилем"}${a.weight === 1 ? ", мелочь" : a.weight === 2 ? ", главное" : ""})` },
      { value: "plain", label: "Без стиля: только суть" },
      { value: "styled", label: "Со стилем" },
      { value: "minor", label: "Мелочь: Хару почти не реагирует" },
      { value: "major", label: "Главное: Хару реагирует сильнее" },
      { value: "auto", label: "Важность: пусть Хару решит сама" },
    ]),
  );
  return modal(cid("m_edit", a.occId), "Изменить дело", comps);
}

export const splitModal = (occId: number) =>
  modal(cid("m_split", occId), "Разбить на шаги", [textLabel("Шаги, по одному в строке", "steps", { long: true, max: 1500 })]);

export const quietModal = (s: AppSettings) =>
  modal("m_quiet", "Тихие часы", [
    textLabel("Начало (ЧЧ:ММ)", "from", { value: fmtHHMM(s.quietFrom), max: 5 }),
    textLabel("Конец (ЧЧ:ММ)", "to", { value: fmtHHMM(s.quietTo), max: 5 }),
  ]);

export const summModal = (s: AppSettings) =>
  modal("m_summ", "Сводки и часовой пояс", [
    textLabel("Утренняя сводка (ЧЧ:ММ или «выкл»)", "morning", { value: s.morning === null ? "выкл" : fmtHHMM(s.morning), max: 10 }),
    textLabel("Вечерняя сводка (ЧЧ:ММ или «выкл»)", "evening", { value: s.evening === null ? "выкл" : fmtHHMM(s.evening), max: 10 }),
    textLabel("Итоги недели («воскресенье 19:00» или «выкл»)", "weekly", { value: describeWeekly(s), max: 30 }),
    textLabel("Часовой пояс", "tz", { value: s.tz, max: 40 }),
  ]);

/** «Утром» и «вечером» хозяина (C4): что бот понимает под этими словами в фразах и быстрых вариантах. */
export const dayWordsModal = (s: AppSettings) =>
  modal("m_dw", "«Утром» и «вечером»", [
    textLabel("Утром — это во сколько (ЧЧ:ММ)", "morning", { value: fmtHHMM(s.wordMorning), max: 5 }),
    textLabel("Вечером — это во сколько (ЧЧ:ММ)", "evening", { value: fmtHHMM(s.wordEvening), max: 5 }),
  ]);

export const lightModal = (s: AppSettings) =>
  modal("m_light", "График света", [
    textLabel("Группы ДТЕК, номера с сайта (1–18) через запятую; «выкл» — нет", "group", { value: s.lightGroup ? groupInputValue(s.lightGroup) : "выкл", placeholder: "15, 16, 18", max: 40 }),
  ]);

export const waterModal = (s: AppSettings) =>
  modal("m_water", "Вода: слова места", [
    textLabel("1–5 слов через запятую («выкл» — не следить)", "words", {
      value: s.waterWords.length ? s.waterWords.join(", ") : "",
      placeholder: "Чечелівськ, Могилевськ",
      required: false,
      max: 100,
    }),
  ]);

export const gasModal = (s: AppSettings) =>
  modal("m_gas", "Газ: слова адреса", [
    textLabel("1–5 слов через запятую («выкл» — не следить)", "words", {
      value: s.gasWords.length ? s.gasWords.join(", ") : "",
      placeholder: "Героїв 35, Козака Мамая",
      required: false,
      max: 100,
    }),
  ]);

/** Пороги предупреждений о погоде (src/weather.ts): жара, мороз, порывы ветра, осадки за день; пустое поле — стартовое значение. */
export const weatherModal = (s: AppSettings) =>
  modal("m_wth", "Пороги погоды", [
    textLabel("Жара: от скольких градусов (макс. за день)", "heat", { value: String(s.weatherTh.heat), max: 4 }),
    textLabel("Мороз: до скольких градусов (мин. за день)", "frost", { value: String(s.weatherTh.frost), max: 5 }),
    textLabel("Сильный ветер: порывы от (км/ч)", "wind", { value: String(s.weatherTh.wind), max: 4 }),
    textLabel("Сильные осадки: от скольких мм за день", "rain", { value: String(s.weatherTh.rain), max: 4 }),
  ]);

export const awayModal = () =>
  modal("m_away", "Я в отъезде", [textLabel("На сколько дней (0 — вернуться)", "days", { placeholder: "3", max: 3 })]);

export const ladderNumsModal = () =>
  modal("m_ladn", "Свои числа лестницы", [
    textLabel("Минуты от срока, через пробел", "nums", { placeholder: "0 10 20 40", max: 60 }),
  ]);
