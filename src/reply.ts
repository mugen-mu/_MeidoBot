// Ответ (Reply) пользователя на сообщение-напоминание обычным текстом:
// «через 2 мин», «на час», «завтра в 10», «готово». Действует на то дело, к чьему сообщению привязан ответ.
// Просьба «перенеси на завтра», «отложи на вечер» работает и без ответа: тогда переносится последнее напоминание бота (см. handleReply).
import type { Repo } from "./db/repo.ts";
import { OPEN_STATES, type OccView, type Op } from "./db/types.ts";
import type { DiscordApi, IncomingMessage, MessageBody } from "./discord/types.ts";
import { messageTime } from "./intake.ts";
import { doneMessage, factTail, plainMessage, snoozedMessage, voice } from "./discord/ui.ts";
import { SNOOZE_TEASE_AT } from "./ladder.ts";
import { type MoodSession, reactionLine, recordDone } from "./personality/director.ts";
import type { Situation } from "./personality/phrases.ts";
import { detectSecret } from "./secrets.ts";
import { cancelItemOps, doneOps, rescheduleOps, snoozeKeepSeriesOps } from "./service.ts";
import { type AppSettings, timeOpts } from "./settings.ts";
import { formatMoveTarget, formatWhen } from "./time/format.ts";
import { parseInput, parseWhen } from "./time/parse.ts";
import { DAY } from "./time/tz.ts";

export type ReplyAction = { kind: "done" } | { kind: "cancel" } | { kind: "snooze"; due: number } | { kind: "past" } | { kind: "ask" } | { kind: "unknown" };

type TimeCtx = { at: number; tz: string; defaultTime: number; morningTime?: number; eveningTime?: number };

const DONE_RX = /^(?:напомни\s+)?(?:готово|сделано|сделал[аи]?|выполнено|закрыть|закрой|done)$/u;
const CANCEL_RX = /^(?:отмени(?:ть|те)?|отмена|удали(?:ть|те)?|не\s+надо|не\s+нужно|cancel)(?:\s+(?:это|дело|его|её))?$/u;
// «на час», «на 15 минут», «отложи на полчаса» -> «через …» (время «на 18:30» сюда не попадает)
const ON_DURATION_RX = /^(?:(?:отложи(?:ть)?|перенеси(?:ть)?|напомни)\s+)?на\s+((?:\d+(?:[.,]\d+)?|час|полчаса|полтора\s+часа|неделю|день|сутки|месяц)(?:\s*(?:мин\S*|час\S*|ч|дн\S*|день|сутки|нед\S*))?)$/u;

function normalize(raw: string): string {
  let t = raw.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!…]+$/u, "");
  const m = ON_DURATION_RX.exec(t);
  if (m) t = `через ${m[1]}`;
  return t.replace(/\bполчаса\b/u, "30 минут").replace(/\bполтора\s+часа\b/u, "90 минут");
}

/** Что хотел сказать ответ. `at` — время отправки сообщения (от него считается «через 2 мин»). */
export function parseReply(text: string, ctx: TimeCtx): ReplyAction {
  const t = normalize(text);
  if (DONE_RX.test(t)) return { kind: "done" };
  if (CANCEL_RX.test(t)) return { kind: "cancel" };
  const w = parseWhen(t, { now: ctx.at, tz: ctx.tz, defaultTime: ctx.defaultTime, morningTime: ctx.morningTime, eveningTime: ctx.eveningTime });
  if (!w) return { kind: "unknown" };
  return w.past ? { kind: "past" } : { kind: "snooze", due: w.due };
}

// ---------- перенос фразой: «перенеси на завтра», «перенеси напоминание на пятницу в 18:00», «отложи на вечер» ----------
// Строго: всё сообщение — глагол, (необязательно) «это / напоминание / дело» и только время. Любое другое слово — это обычное дело,
// а не просьба: «перенеси файл на диск D», «отложи деньги на отпуск», «перенеси встречу на пятницу» остаются делами (как раньше).

export type MoveAction = { kind: "move"; due: number } | { kind: "past" } | { kind: "ask" };

const MOVE_VERB = "(?:перенеси(?:те)?|отложи(?:те)?|сдвинь(?:те)?|передвинь(?:те)?)";
const MOVE_THING = "(?:(?:это|эту|его|её|ее|моё|мое|мою|последнее|текущее)\\s+)*(?:напоминани[ея]|напоминалк[ауи]|дело|задач[ауи])|это|эту|его|её|ее";
const MOVE_RX = new RegExp(`^(?:(?:бот|хару)[,:]?\\s+)?(?:пожалуйста[,]?\\s+)?${MOVE_VERB}(?:\\s+мне)?(?:\\s+(${MOVE_THING})(?![\\p{L}\\p{N}]))?(?:\\s+(.+))?$`, "u");
/** «на потом», «на позже»: просят перенести, но время не назвали — уточняем, а не заводим дело */
const MOVE_VAGUE_RX = /^(?:на|до)\s+(?:потом|позже|попозже|когда-?нибудь)$/u;

function cleanMove(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[.!…]+$/u, "")
    .replace(/[,\s]*(?:пожалуйста|плиз)$/u, "")
    .replace(/[.!…]+$/u, "");
}

/** Начинается ли сообщение как просьба перенести (дёшево, без времени и базы): стоит ли вообще звать полный разбор. */
export function looksLikeMove(text: string): boolean {
  return MOVE_RX.test(cleanMove(text));
}

/** Хвост фразы в обычную для разбора форму: «до пятницы» → «пятницы», «на вечер» → «вечером», «на час» → «через час». */
function moveTail(rest: string): string {
  const t = normalize(rest).replace(/^до\s+/u, "");
  const core = t.replace(/^на\s+/u, "");
  if (/^(?:вечер|вечера)$/u.test(core)) return "вечером";
  if (/^(?:утро|утра)$/u.test(core)) return "утром";
  if (/^(?:обед|обеда)$/u.test(core)) return "в обед";
  if (/^следующ\p{L}*\s+недел\p{L}*$/u.test(core)) return "в следующий понедельник";
  // «на 9 утра», «на 6 вечера» — время суток, а не длительность
  const clock = /^(\d{1,2}(?:\s*час(?:а|ов)?)?\s*(?:утра|вечера|дня|ночи))$/u.exec(core);
  if (clock) return `в ${clock[1]}`;
  return t;
}

/**
 * Просьба перенести напоминание или null, если сообщение — не она. Время считается от `ctx.at` (когда отправили сообщение).
 * `ask` — просят перенести, а «на когда» не понято: спрашиваем одной строкой, ничего не меняя.
 */
export function parseMovePhrase(text: string, ctx: TimeCtx): MoveAction | null {
  const t = cleanMove(text);
  const m = MOVE_RX.exec(t);
  if (!m) return null;
  const thing = m[1] !== undefined;
  const rest = (m[2] ?? "").trim();
  if (rest === "") return { kind: "ask" };
  const p = parseInput(moveTail(rest), { now: ctx.at, tz: ctx.tz, defaultTime: ctx.defaultTime, morningTime: ctx.morningTime, eveningTime: ctx.eveningTime });
  if (!p.recipe && p.due !== null) {
    if (p.title) return null; // кроме времени есть ещё слова: это обычное дело
    return p.past ? { kind: "past" } : { kind: "move", due: p.due };
  }
  // время не поняли: уточняем, только если ясно, что речь о напоминании («перенеси это …», «отложи на потом»)
  return thing || MOVE_VAGUE_RX.test(rest) ? { kind: "ask" } : null;
}

// ---------- перенос по номеру и по названию: «перенеси #12 на завтра», «перенеси встречу на пятницу» (слово Ihor 2026-11-26) ----------
// Отдельно от `parseMovePhrase`, которая остаётся строгой: тут между глаголом и временем стоит ещё и название или номер дела.
// Название ищется среди открытых дел: одно совпадение — переносим, нет совпадений — это обычное дело (как раньше), несколько — просим номер.

export type MoveTarget = { id: number } | { text: string };
export interface TargetedMove {
  target: MoveTarget;
  action: { kind: "move"; due: number } | { kind: "past" };
}

const MOVE_TARGETED_RX = new RegExp(`^(?:(?:бот|хару)[,:]?\\s+)?(?:пожалуйста[,]?\\s+)?${MOVE_VERB}(?:\\s+мне)?\\s+(.+)$`, "u");
const NUM_TARGET_RX = /^(?:(?:дело|задач[ауи]|напоминани[ея]|напоминалк[ауи])\s+)?(?:#|№\s*)(\d{1,6})$/u;
/** слова, которые сами дело не называют («это», «моё напоминание»): такие фразы разбирает `parseMovePhrase` */
const SUBJECT_STOP = new Set(["мою", "моё", "мое", "мой", "моя", "это", "эту", "его", "её", "ее", "дело", "задачу", "задача", "напоминание", "напоминалку", "последнее", "текущее"]);
/** время должно начинаться с предлога или слова-дня: «на пятницу», «до вечера», «через час», «завтра в 10» */
const TIME_START_RX = /^(?:на|до|в|во|через|завтра|послезавтра|сегодня|вечером|утром)(?![\p{L}\p{N}])/u;

export function parseMoveTargeted(text: string, ctx: TimeCtx): TargetedMove | null {
  const m = MOVE_TARGETED_RX.exec(cleanMove(text));
  if (!m) return null;
  const words = m[1].split(" ");
  for (let k = 1; k < words.length && k <= 7; k++) {
    const subject = words.slice(0, k).join(" ");
    const rest = words.slice(k).join(" ");
    if (!TIME_START_RX.test(rest)) continue;
    const num = NUM_TARGET_RX.exec(subject);
    const bare = subject.split(/[^\p{L}\p{N}]+/u).filter((w) => w && !SUBJECT_STOP.has(w));
    if (!num && (bare.length === 0 || !bare.some((w) => w.length >= 3) || /[#№]/u.test(subject))) continue;
    const p = parseInput(moveTail(rest), { now: ctx.at, tz: ctx.tz, defaultTime: ctx.defaultTime, morningTime: ctx.morningTime, eveningTime: ctx.eveningTime });
    if (p.recipe || p.due === null || p.title) continue; // после названия — только время, любое лишнее слово сдвигает границу
    const action = p.past ? ({ kind: "past" } as const) : ({ kind: "move", due: p.due } as const);
    return { target: num ? { id: Number(num[1]) } : { text: bare.join(" ") }, action };
  }
  return null;
}

const stem = (w: string): string => (w.length <= 4 ? w : w.slice(0, Math.max(4, w.length - 2)));

/** Дела (по одному на item_id), в названии которых есть каждое слово названия из фразы (с учётом окончаний). */
export function matchByTitle<T extends { item_id: number; title: string }>(occs: T[], text: string): T[] {
  const ws = text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3).map(stem);
  if (!ws.length) return [];
  const seen = new Set<number>();
  const out: T[] = [];
  for (const o of occs) {
    if (seen.has(o.item_id)) continue;
    const tw = o.title.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (ws.every((s) => tw.some((t) => t.startsWith(s)))) {
      seen.add(o.item_id);
      out.push(o);
    }
  }
  return out;
}

export const moveNoItem = (id: number): string => `Не нашла открытого дела #${id} (номера — в /list).`;
export const moveSeveral = (hits: { item_id: number; title: string }[]): string =>
  `Подходит несколько дел: ${hits.slice(0, 5).map((o) => `#${o.item_id} ${o.title}`).join("; ")}${hits.length > 5 ? "…" : ""}. Напишите «перенеси #номер на …».`;

/** В какое окно «последнее напоминание» ещё считается тем, о котором речь (решение: сутки). */
export const MOVE_TARGET_AGE = DAY;
/** Ответ «Отмени» на своё сообщение действует на дело, созданное из него не раньше, чем неделю назад. */
export const OWN_REPLY_AGE = 7 * DAY;

/** Голое «отмени» / «удали» без номера и без ответа: делом не записываем, а объясняем, как указать, что отменить. */
const BARE_CANCEL_RX = /^(?:бот[,:]?\s+|хару[,:]?\s+)?(?:отмени(?:ть|те)?|отмена|удали(?:ть|те)?)$/u;
export const isBareCancel = (text: string): boolean => BARE_CANCEL_RX.test(text.trim().toLowerCase().replace(/[.!…]+$/u, ""));
export const CANCEL_NO_TARGET = "Не поняла, что отменить. Ответьте «отмени» на сообщение с делом или напишите «отмени #номер» (номера — в /list).";
export const MOVE_NO_TARGET = "Не вижу, какое перенести: ответьте на нужное напоминание.";
export const MOVE_ASK = "На когда перенести? Например: «на завтра», «на час», «на пятницу в 18:00».";
export const MOVE_PAST = "Это время уже прошло. Скажите, например, «на час» или «на завтра».";

export const REPLY_UNKNOWN = "Не поняла. Ответьте, например, «через 15 минут», «на час», «завтра 10:30», «готово» или «отмени».";
// с фразой Хару «Не поняла.» не повторяем: она уже сказала это своими словами, остаётся подсказка
export const REPLY_UNKNOWN_HINT = "Ответьте, например, «через 15 минут», «на час», «завтра 10:30», «готово» или «отмени».";
export const REPLY_PAST_HINT = "Время уже прошло. Ответьте, например, «через 15 минут» или «завтра 10:30».";
export const REPLY_PAST = "Это время уже прошло. Ответьте, например, «через 15 минут» или «завтра 10:30».";
export const REPLY_CLOSED = "Это дело уже закрыто.";

export interface ReplyResult {
  ops: Op[];
  /** во что превратить живое сообщение дела (как после нажатия кнопки) */
  edit: MessageBody | null;
  /** короткий ответ боту в канал */
  text: string;
}

/**
 * `doneLine` — реплика Хару: для «готово» она идёт в карточку «Готово», для остального — мелкой строкой под ответом бота
 * (и под правкой сообщения «Отменено»/«Отложено»). `moved` — это просьба словами «перенеси / отложи»: ответ «Перенесла …».
 */
export function applyReply(occ: OccView, action: ReplyAction, s: AppSettings, now: number, doneLine: string | null = null, moved = false): ReplyResult {
  if (!OPEN_STATES.includes(occ.state)) return { ops: [], edit: null, text: voice(REPLY_CLOSED, doneLine, "Это дело уже закрыто.") };
  switch (action.kind) {
    case "done":
      return { ops: doneOps(occ, now), edit: doneMessage(occ.title, s.character, occ.id, doneLine), text: `Готово: **${occ.title}**.` };
    case "cancel":
      return { ops: cancelItemOps(occ.item_id, now), edit: plainMessage(voice(`Отменено: ${occ.title}`, doneLine, factTail(occ.title, "отменено"))), text: voice(`Отменено: **${occ.title}**.`, doneLine, `${factTail(occ.title, "отменено")}.`) };
    case "snooze": {
      const whenText = formatWhen(action.due, now, s.tz);
      const draft = occ.state === "draft";
      const ops = draft ? rescheduleOps(occ, action.due, now) : snoozeKeepSeriesOps(occ, action.due, now);
      const on = formatMoveTarget(action.due, now, s.tz);
      return {
        ops,
        edit: draft ? null : snoozedMessage({ occId: occ.id, title: occ.title, whenText, itemId: occ.item_id, line: doneLine }),
        text: moved
          ? voice(`Перенесла «${occ.title}» ${on}.`, doneLine, `${factTail(occ.title, `перенесено ${on}`)}.`)
          : voice(`Отложено: **${occ.title}**. Напомню: ${whenText}.`, doneLine, `${factTail(occ.title, `отложено, напомню: ${whenText}`)}.`),
      };
    }
    case "past":
      return { ops: [], edit: null, text: moved ? voice(MOVE_PAST, doneLine, MOVE_PAST) : voice(REPLY_PAST, doneLine, REPLY_PAST_HINT) };
    case "ask":
      return { ops: [], edit: null, text: voice(MOVE_ASK, doneLine, MOVE_ASK) };
    default:
      return { ops: [], edit: null, text: voice(REPLY_UNKNOWN, doneLine, REPLY_UNKNOWN_HINT) };
  }
}

/**
 * Обработать сообщение хозяина из канала напоминаний или приёма. Работает в двух случаях:
 *  • ответ (Reply) на сообщение бота: «готово», «на час», «перенеси на завтра» — действует то дело, к чьему сообщению привязан ответ;
 *  • просьба перенести без ответа («перенеси на завтра», «отложи на вечер»): переносится последнее напоминание, которое бот отправил
 *    (не старше суток) и которое ещё открыто. Нет такого — честно «не вижу, какое перенести»; наугад ничего не переносим.
 * Остальное (обычный текст, ответ на постороннее сообщение) — молча пропускаем. Тратит до 5 подзапросов.
 */
export async function handleReply(
  d: { repo: Repo; api: DiscordApi; s: AppSettings; now: number; mood?: MoodSession | null },
  m: IncomingMessage,
  channelId: string,
): Promise<"handled" | "ignored"> {
  const refId = m.message_reference?.message_id;
  /** ответ на сообщение самого хозяина (не бота): правка этого сообщения невозможна, дело ищем по его тексту */
  const refIsOwn = !!m.referenced_message && !m.referenced_message.author?.bot;
  if (!m.content.trim()) return "ignored";
  const ctx = { at: messageTime(m, d.now), ...timeOpts(d.s) };
  // просьба перенести; на пароль и ключ не реагируем (их разбирает обычный приём), текст сообщения нигде не сохраняется
  const secret = detectSecret(m.content).secret;
  const move = secret ? null : parseMovePhrase(m.content, ctx);
  // «перенеси #12 на завтра», «перенеси встречу на пятницу»: дело называется в самой фразе (слово Ihor 2026-11-26)
  const targeted = secret || move ? null : parseMoveTargeted(m.content, ctx);
  if (!refId && !move && !targeted) return "ignored";
  const post = async (text: string): Promise<void> => {
    try {
      await d.api.postMessage(channelId, {
        content: text,
        allowed_mentions: { parse: [], replied_user: false },
        message_reference: { message_id: m.id, fail_if_not_exists: false },
      });
    } catch {
      /* не вышло ответить: дело всё равно обновлено */
    }
  };
  let occ: OccView | null = null;
  let viaTarget = false;
  let closedByNumber = false;
  if (targeted) {
    if ("id" in targeted.target) {
      occ = await d.repo.openMainOfItem(targeted.target.id);
      if (!occ) {
        await post(moveNoItem(targeted.target.id));
        return "handled";
      }
      viaTarget = true;
    } else {
      const hits = matchByTitle(await d.repo.openMain(100), targeted.target.text);
      if (hits.length > 1) {
        await post(moveSeveral(hits));
        return "handled";
      }
      if (hits.length === 1) {
        occ = await d.repo.openMainOfItem(hits[0].item_id);
        viaTarget = occ !== null;
      }
      // не нашли такого дела: «перенеси файл на диск D» — обычное дело; ответ на сообщение бота разберётся как раньше
      if (!viaTarget && !refId) return "ignored";
    }
  }
  if (viaTarget) {
    // дело названо в самой фразе: ответ-ссылка и «последнее напоминание» не нужны
  } else if (refId) {
    // сначала по запомненному сообщению; иначе — по номеру «#9» в тексте сообщения бота (старые «Записано», ответы на команды)
    occ = await d.repo.occByMessageId(refId);
    if (!occ) {
      const ref = m.referenced_message;
      const nums = ref?.author?.bot ? [...(ref.content ?? "").matchAll(/#(\d+)/g)] : [];
      const itemId = nums.length ? Number(nums[nums.length - 1][1]) : null;
      if (itemId !== null) {
        occ = await d.repo.openMainOfItem(itemId);
        // дело уже закрыто: ответ-команда («готово», «отмени», время) получает «Это дело уже закрыто», а не становится новым делом «Готово»
        if (!occ) {
          occ = await d.repo.lastMainOfItem(itemId);
          closedByNumber = occ !== null;
        }
      }
    }
    // ответ на СВОЁ сообщение, из которого бот сделал дело («Отмени» под «что рекомендуешь…»): дело ищем по тому же названию,
    // что получилось бы из этого текста, среди недавно созданных; больше одного не бывает — берём самое свежее
    if (!occ && refIsOwn && m.referenced_message?.content && !detectSecret(m.referenced_message.content).secret) {
      const title = parseInput(m.referenced_message.content, { now: ctx.at, tz: ctx.tz, defaultTime: ctx.defaultTime, morningTime: ctx.morningTime, eveningTime: ctx.eveningTime }).title;
      if (title) occ = await d.repo.openMainByTitle(title, d.now - OWN_REPLY_AGE);
    }
  } else {
    occ = await d.repo.lastReminded(d.now - MOVE_TARGET_AGE);
  }
  // перенос: не нашли дело (или без ответа последнее уже закрыто) — не угадываем другое, а просим ответить на нужное напоминание
  if (move && (!occ || (!refId && !OPEN_STATES.includes(occ.state)))) {
    await post(MOVE_NO_TARGET);
    return "handled";
  }
  if (!occ) return "ignored";
  const mv: MoveAction | TargetedMove["action"] | null = move ?? (viaTarget ? targeted!.action : null);
  const action: ReplyAction = mv ? (mv.kind === "move" ? { kind: "snooze", due: mv.due } : mv) : parseReply(m.content, ctx);
  // ответ на своё сообщение обычным текстом («купить хлеб», а не «отмени» или время) — это новое дело, а не «не поняла»
  if (refIsOwn && action.kind === "unknown") return "ignored";
  // закрытое дело нашли только по «#N» в старом тексте бота: обычный текст в ответе — новое дело, как раньше
  if (closedByNumber && action.kind === "unknown") return "ignored";
  // настроение: любой ответ — активность; «готово» — выполнено (вовремя или с опозданием)
  let doneLine: string | null = null;
  if (d.mood && OPEN_STATES.includes(occ.state)) {
    await d.mood.load();
    if (action.kind === "done") doneLine = await recordDone(d.mood, occ);
    else d.mood.apply({ type: "activity" });
  }
  // реплика Хару к остальным ответам (этап 2б): отмена, откладывание, «не поняла», «время прошло», «уже закрыто»
  if (d.mood && action.kind !== "done") {
    const sit: Situation = !OPEN_STATES.includes(occ.state)
      ? "reply_closed"
      : action.kind === "cancel" ? "cancelled" : action.kind === "snooze" ? (occ.snooze_count + 1 >= SNOOZE_TEASE_AT ? "snooze_5" : "snoozed") : action.kind === "past" ? "reply_past" : "reply_unknown";
    doneLine = await reactionLine(d.mood, sit, { title: occ.title, critical: occ.critical, plain: occ.plain, itemId: occ.item_id });
  }
  const res = applyReply(occ, action, d.s, d.now, doneLine, mv !== null);
  if (res.ops.length) await d.repo.exec(res.ops);
  // живое сообщение дела и то, на которое ответили (например, «Записано …» в канале приёма): обоим — новый вид без старых кнопок
  if (res.edit) {
    const targets: { ch: string; id: string }[] = [];
    if (occ.last_message_id && occ.last_channel_id) targets.push({ ch: occ.last_channel_id, id: occ.last_message_id });
    if (refId && !refIsOwn && !viaTarget && !targets.some((t) => t.id === refId)) targets.push({ ch: channelId, id: refId });
    // ответили на своё сообщение: кнопки под ответом бота («когда напомнить?», «Записано») тоже убираем
    if (refIsOwn && d.repo.counter.can(4)) {
      for (const bm of await d.repo.messagesOfOcc(occ.id)) {
        if (!targets.some((t) => t.id === bm.message_id)) targets.push({ ch: bm.channel_id, id: bm.message_id });
      }
    }
    for (const t of targets) {
      try {
        await d.api.editMessage(t.ch, t.id, res.edit);
      } catch {
        /* сообщения уже нет: не страшно */
      }
    }
  }
  await post(res.text);
  return "handled";
}
