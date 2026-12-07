// Действия над делами как наборы операций для базы (одна пачка = один подзапрос).
// Здесь нет Discord и нет времени «сейчас»: всё получает аргументами, поэтому легко проверять тестами.
import { type Ladder, type LadderSpec, SINGLE, ladderFromSpec, parseSpec } from "./ladder.ts";
import { type Recipe, leadTime, nextOccurrence } from "./recur.ts";
import type { AppSettings } from "./settings.ts";
import {
  event,
  insertOccurrence,
  insertOccurrenceOnce,
  op,
  updateOcc,
} from "./db/repo.ts";
import { type ItemKind, OPEN_STATES, type OccView, type Op, type Source } from "./db/types.ts";
import type { Parsed } from "./time/parse.ts";
import { MINUTE } from "./time/tz.ts";

const OPEN = OPEN_STATES.map((s) => `'${s}'`).join(",");

export interface NewItemInput {
  parsed: Parsed;
  source: Source;
  settings: AppSettings;
  now: number;
  ladder?: LadderSpec | null;
  body?: string | null;
  /** вид дела; по умолчанию напоминание (таймер — по разбору); «ссылка» — «Прочитать позже» */
  kind?: ItemKind;
}

/**
 * Создание дела: само дело, правило, главное срабатывание и «заранее».
 * Результаты batch: [0].meta.last_row_id — id дела, [mainIndex].meta.last_row_id — id срабатывания.
 */
export function newItemOps(i: NewItemInput): { ops: Op[]; mainIndex: number } {
  const { parsed, now, settings } = i;
  const ops: Op[] = [
    op(
      `INSERT INTO items (kind, title, body, created_at, source, ladder, critical, weight) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      i.kind ?? (parsed.timer ? "timer" : "reminder"),
      parsed.title,
      i.body ?? null,
      now,
      i.source,
      i.ladder ? JSON.stringify(i.ladder) : null,
      parsed.critical ? 1 : 0,
      parsed.weight === "minor" ? 1 : parsed.weight === "major" ? 2 : 0,
    ),
  ];
  if (parsed.recipe) {
    ops.push(
      op(
        `INSERT INTO rules (item_id, recipe, tz, lead_days, until_at) VALUES ((SELECT MAX(id) FROM items), ?, ?, ?, ?)`,
        JSON.stringify(parsed.recipe),
        settings.tz,
        parsed.leadDays.length ? JSON.stringify(parsed.leadDays) : null,
        parsed.recipe.until ?? null,
      ),
    );
  }
  const mainIndex = ops.length;
  if (parsed.due === null) {
    ops.push(insertOccurrence(null, { kind: "main", dueAt: null, baseAt: null, state: "draft", nextFireAt: null, createdAt: now }));
  } else {
    ops.push(
      insertOccurrence(null, { kind: "main", dueAt: parsed.due, baseAt: parsed.due, state: "planned", nextFireAt: parsed.due, createdAt: now }),
    );
    ops.push(...leadOps(null, parsed.due, parsed.leadDays, settings.tz, now));
  }
  return { ops, mainIndex };
}

/** Предупреждения «заранее»: только те, чьё время ещё не прошло. */
export function leadOps(itemId: number | null, due: number, leadDays: number[], tz: string, now: number): Op[] {
  const out: Op[] = [];
  for (const n of leadDays) {
    const at = leadTime(due, n, tz);
    if (at <= now) continue;
    const o = { kind: "lead" as const, leadDays: n, dueAt: due, baseAt: at, state: "planned" as const, nextFireAt: at, createdAt: now };
    out.push(itemId === null ? insertOccurrence(null, o) : insertOccurrenceOnce(itemId, o));
  }
  return out;
}

export function ladderFor(occ: OccView, settings: AppSettings): Ladder {
  if (occ.kind === "lead" || occ.item_kind === "timer") return SINGLE;
  return ladderFromSpec(parseSpec(occ.item_ladder) ?? settings.defaultLadder);
}

export function parseRecipe(occ: OccView): Recipe | null {
  if (!occ.rule_recipe) return null;
  try {
    return JSON.parse(occ.rule_recipe) as Recipe;
  } catch {
    return null;
  }
}

/** Следующее срабатывание ряда и его «заранее» — создаётся, когда текущее сработало в первый раз. */
export function nextSeriesOps(occ: OccView, now: number): Op[] {
  if (occ.kind !== "main" || occ.due_at === null) return [];
  const recipe = parseRecipe(occ);
  if (!recipe) return [];
  const tz = occ.rule_tz ?? "Europe/Kyiv";
  const from = occ.item_kind === "timer" ? Math.max(occ.due_at, now) : occ.due_at;
  const next = nextOccurrence(recipe, from, tz);
  if (next === null) return [];
  const ops: Op[] = [
    insertOccurrenceOnce(occ.item_id, { kind: "main", dueAt: next, baseAt: next, state: "planned", nextFireAt: next, createdAt: now }),
  ];
  const leads = occ.rule_leads ? (JSON.parse(occ.rule_leads) as number[]) : [];
  ops.push(...leadOps(occ.item_id, next, leads, tz, now));
  return ops;
}

/** «Готово»: закрывает срабатывание и его «заранее». */
export function doneOps(occ: OccView, now: number, reason = "done"): Op[] {
  const ops = [
    updateOcc(occ.id, { state: "done", closed_at: now, closed_reason: reason, next_fire_at: null, lock_until: null, lock_token: null }),
    event(now, reason === "done" ? "done" : `closed_${reason}`, occ.id),
  ];
  if (occ.kind === "main" && occ.due_at !== null) {
    ops.push(
      op(
        `UPDATE occurrences SET state = 'done', closed_at = ?, closed_reason = 'main_done', next_fire_at = NULL
         WHERE item_id = ? AND kind = 'lead' AND due_at = ? AND state IN (${OPEN})`,
        now, occ.item_id, occ.due_at,
      ),
    );
  }
  return ops;
}

/** Остановить таймер целиком: все открытые срабатывания закрыты, ряд обрывается (новых не будет). */
export function stopSeriesOps(itemId: number, now: number): Op[] {
  return cancelItemOps(itemId, now, "stop");
}

/** Отмена дела целиком (повторяющегося — всей серии). */
export function cancelItemOps(itemId: number, now: number, reason = "cancel"): Op[] {
  return [
    op(
      `UPDATE occurrences SET state = 'cancelled', closed_at = ?, closed_reason = ?, next_fire_at = NULL, lock_until = NULL, lock_token = NULL
       WHERE item_id = ? AND (state IN (${OPEN}) OR (state = 'cancelled' AND closed_reason = 'frozen'))`,
      now, reason, itemId,
    ),
    op("UPDATE items SET archived_at = ? WHERE id = ?", now, itemId),
    event(now, reason),
  ];
}

/** Отложить на время `target`: лестница считается заново от него, счётчик откладываний растёт. */
export function snoozeOps(occ: OccView, target: number, now: number): Op[] {
  return [
    updateOcc(occ.id, {
      touched_at: now,
      state: "snoozed",
      base_at: target,
      next_fire_at: target,
      fire_count: 0,
      snooze_count: occ.snooze_count + 1,
      lock_until: null,
      lock_token: null,
    }),
    event(now, "snooze", occ.id, `n=${occ.snooze_count + 1}`),
  ];
}

/**
 * Отложить так, чтобы не оборвать повторяющееся дело: ещё не начавшаяся запись ряда («planned») уходит из «запланировано»,
 * а следующее повторение создаётся только при её первом срабатывании. Поэтому при переносе создаём его сразу
 * (повтор записи безвреден: `insertOccurrenceOnce`). У обычного дела и у «заранее» добавка пустая.
 * Все пути «отложить» (фраза, кнопки, окно, `/snooze`) идут через эту функцию.
 */
export function snoozeKeepSeriesOps(occ: OccView, target: number, now: number): Op[] {
  const ops = snoozeOps(occ, target, now);
  if (occ.state === "planned" && occ.kind === "main") ops.push(...nextSeriesOps(occ, now));
  return ops;
}

/**
 * «Отложить» одним правилом для кнопок, окон и сайта: у дела без срока (черновик) срок назначается, у остальных — откладывается так, чтобы не оборвать повтор.
 */
export function postponeOps(occ: OccView, due: number, now: number): Op[] {
  return occ.state === "draft" ? rescheduleOps(occ, due, now) : snoozeKeepSeriesOps(occ, due, now);
}

/** Что поменять в сроке и повторе дела (сайт, «Изменить»): новый срок этого срабатывания и повтор — поставить, заменить или снять (`recipe: null`). */
export interface WhenChange {
  due: number;
  recipe: Recipe | null;
  leadDays: number[];
}

/** «заранее» дела: ещё не сработавшие закрываем (они считались от прежнего срока), новые — от нового срока (только те, чьё время не прошло). */
function replaceLeadsOps(itemId: number, due: number, leadDays: number[], tz: string, now: number): Op[] {
  const ops: Op[] = [
    op(
      `UPDATE occurrences SET state = 'cancelled', closed_at = ?, closed_reason = 'edit', next_fire_at = NULL, lock_until = NULL, lock_token = NULL
       WHERE item_id = ? AND kind = 'lead' AND state IN (${OPEN})`,
      now, itemId,
    ),
  ];
  for (const n of leadDays) {
    const at = leadTime(due, n, tz);
    if (at > now) ops.push(insertOccurrence(itemId, { kind: "lead", leadDays: n, dueAt: due, baseAt: at, state: "planned", nextFireAt: at, createdAt: now }));
  }
  return ops;
}

/**
 * Поменять срок и повтор дела целиком (сайт). Срок — этому срабатыванию (лестница с нуля, как при обычной смене срока);
 * повтор — правилу дела: у дела без повтора правило появляется, у повторяющегося заменяется, `recipe: null` — снимается (дело остаётся одним).
 * Уже созданные срабатывания ряда не трогаем: пропущенное не стирается; следующие будут по новому правилу.
 * Таймеры («каждые 20 минут») сюда не попадают: их срок и повтор не меняются, только название.
 */
export function changeWhenOps(occ: OccView, ch: WhenChange, tz: string, now: number): Op[] {
  const ops = rescheduleOps(occ, ch.due, now);
  if (occ.rule_recipe !== null) ops.push(...dropFutureOps(occ, now, true)); // следующее повторение, созданное по прежнему правилу, не должно дублировать новое
  const had = occ.rule_recipe !== null;
  if (ch.recipe) {
    const json = JSON.stringify(ch.recipe);
    const leads = ch.leadDays.length ? JSON.stringify(ch.leadDays) : null;
    ops.push(
      had
        ? op("UPDATE rules SET recipe = ?, tz = ?, lead_days = ?, until_at = ? WHERE item_id = ?", json, tz, leads, ch.recipe.until ?? null, occ.item_id)
        : op("INSERT INTO rules (item_id, recipe, tz, lead_days, until_at) VALUES (?, ?, ?, ?, ?)", occ.item_id, json, tz, leads, ch.recipe.until ?? null),
    );
    ops.push(...replaceLeadsOps(occ.item_id, ch.due, ch.leadDays, tz, now));
  } else if (had) {
    ops.push(op("DELETE FROM rules WHERE item_id = ?", occ.item_id), ...replaceLeadsOps(occ.item_id, ch.due, [], tz, now));
  }
  ops.push(event(now, "edit_when", occ.id));
  return ops;
}

/**
 * Закрыть ещё не сработавшие повторения ряда (кроме самого `occ`) вместе с их «заранее»: они созданы по прежнему правилу.
 * Сработавшие, отложенные и пропущенные записи не трогаем: каждое повторение — отдельная запись, пропущенное не стирается.
 * `withOwnLeads` — закрыть и «заранее» самого `occ`, если он ещё не сработал (его срок будет переставлен).
 */
export function dropFutureOps(occ: OccView, now: number, withOwnLeads: boolean): Op[] {
  const planned = `SELECT due_at FROM occurrences WHERE item_id = ? AND kind = 'main' AND state = 'planned'${withOwnLeads ? "" : " AND id != ?"}`;
  return [
    op(
      `UPDATE occurrences SET state = 'cancelled', closed_at = ?, closed_reason = 'edit', next_fire_at = NULL, lock_until = NULL, lock_token = NULL
       WHERE item_id = ? AND kind = 'lead' AND state IN (${OPEN}) AND due_at IN (${planned})`,
      now, occ.item_id, occ.item_id, ...(withOwnLeads ? [] : [occ.id]),
    ),
    op(
      `UPDATE occurrences SET state = 'cancelled', closed_at = ?, closed_reason = 'edit', next_fire_at = NULL, lock_until = NULL, lock_token = NULL
       WHERE item_id = ? AND kind = 'main' AND state = 'planned' AND id != ?`,
      now, occ.item_id, occ.id,
    ),
  ];
}

/**
 * Снять повтор, не трогая срок: правило удаляется, это срабатывание и его «заранее» остаются (закрываются обычным образом),
 * а следующее повторение, если оно уже создано и не сработало, закрывается: серия дальше не идёт.
 */
export function dropRepeatOps(occ: OccView, now: number): Op[] {
  return [op("DELETE FROM rules WHERE item_id = ?", occ.item_id), ...dropFutureOps(occ, now, false), touchOps(occ.item_id, now), event(now, "repeat_dropped", occ.id)];
}

/**
 * Поменять только правило повтора («Изменить» в боте): `ch.due` — ближайшее срабатывание по новому правилу, посчитанное от «сейчас».
 * Само это срабатывание (`occ`) не теряется и не дублируется:
 *  - оно ещё не началось (запланировано или без срока) — переезжает на `ch.due`;
 *  - оно уже сработало, отложено или висит — остаётся как есть и закрывается обычным образом, а ряд продолжается новой записью на `ch.due`.
 * Ещё не сработавшие повторения по прежнему правилу закрываются (причина «edit»), чтобы не было двух рядов; созданные и пропущенные не трогаем.
 * Таймеры («каждые 20 минут») сюда не попадают.
 */
export function changeRepeatOps(occ: OccView, ch: WhenChange & { recipe: Recipe }, tz: string, now: number): Op[] {
  const json = JSON.stringify(ch.recipe);
  const leads = ch.leadDays.length ? JSON.stringify(ch.leadDays) : null;
  const ops: Op[] = [
    op("UPDATE rules SET recipe = ?, tz = ?, lead_days = ?, until_at = ? WHERE item_id = ?", json, tz, leads, ch.recipe.until ?? null, occ.item_id),
    ...dropFutureOps(occ, now, true),
  ];
  if (occ.state === "planned" || occ.state === "draft") ops.push(...rescheduleOps(occ, ch.due, now));
  else ops.push(insertOccurrenceOnce(occ.item_id, { kind: "main", dueAt: ch.due, baseAt: ch.due, state: "planned", nextFireAt: ch.due, createdAt: now }));
  ops.push(...leadOps(occ.item_id, ch.due, ch.leadDays, tz, now), event(now, "edit_repeat", occ.id));
  return ops;
}

/** Задать (или поменять) срок: черновик становится запланированным, лестница начинается с нуля. */
export function rescheduleOps(occ: OccView, due: number, now: number): Op[] {
  return [
    updateOcc(occ.id, {
      touched_at: now,
      state: "planned",
      due_at: due,
      base_at: due,
      next_fire_at: due,
      fire_count: 0,
      lock_until: null,
      lock_token: null,
    }),
    event(now, "reschedule", occ.id),
  ];
}

export function setLadderOps(itemId: number, spec: LadderSpec | null): Op {
  return op("UPDATE items SET ladder = ? WHERE id = ?", spec ? JSON.stringify(spec) : null, itemId);
}

/** Метка веса дела: 0 — решает бот, 1 — мелочь, 2 — главное. */
export function setWeightOps(itemId: number, mark: 0 | 1 | 2): Op {
  return op("UPDATE items SET weight = ? WHERE id = ?", mark, itemId);
}

export function setPlainOps(itemId: number, plain: boolean): Op {
  return op("UPDATE items SET plain = ? WHERE id = ?", plain ? 1 : 0, itemId);
}

export function setTitleOps(itemId: number, title: string): Op {
  return op("UPDATE items SET title = ? WHERE id = ?", title, itemId);
}

/** Хозяин тронул дело (поменял название, настойчивость, стиль): оно не «давнее» и не заморозится ещё 30 дней. */
export const touchOps = (itemId: number, now: number): Op =>
  op(`UPDATE occurrences SET touched_at = ? WHERE item_id = ? AND state IN (${OPEN})`, now, itemId);

/**
 * Заморозить (этап 3, B7): дело остаётся в базе как есть, просто не напоминает и не показывается в «Висит».
 * Это состояние «cancelled» с причиной «frozen»; все остальные поля (срок, счётчики) не меняются, чтобы «Вернуть» восстановило дело как было.
 */
export function freezeOps(occ: OccView, now: number): Op[] {
  return [
    updateOcc(occ.id, { state: "cancelled", closed_at: now, closed_reason: "frozen", next_fire_at: null, lock_until: null, lock_token: null }),
    event(now, "frozen", occ.id),
  ];
}

/** «Вернуть»: дело снова «висит» как было (срок, счётчики те же), отсчёт 30 дней начинается заново, лестница сама не стартует. */
export function unfreezeOps(occ: OccView, now: number): Op[] {
  return [
    updateOcc(occ.id, { state: "overdue", closed_at: null, closed_reason: null, next_fire_at: null, touched_at: now }),
    event(now, "unfrozen", occ.id),
  ];
}

/**
 * «Не нужно» в разборе: закрывает именно это срабатывание. Не повторяющееся дело уходит в архив, а у повторяющегося
 * ряд живёт дальше (в отличие от «Удалить», которое убирает всю серию).
 */
export function notNeededOps(occ: OccView, now: number): Op[] {
  const ops = [
    updateOcc(occ.id, { state: "cancelled", closed_at: now, closed_reason: "not_needed", next_fire_at: null, lock_until: null, lock_token: null }),
    event(now, "not_needed", occ.id),
  ];
  if (!occ.rule_recipe) ops.push(op("UPDATE items SET archived_at = ? WHERE id = ?", now, occ.item_id));
  return ops;
}

/** Стереть текст закрытых дел старше 90 дней: остаются счётчики и даты. */
export function scrubOps(now: number): Op[] {
  const cutoff = now - 90 * 24 * 60 * MINUTE;
  return [
    op(
      `UPDATE items SET title = '(стёрто)', body = NULL, scrubbed_at = ?
       WHERE scrubbed_at IS NULL AND id IN (
         SELECT i.id FROM items i WHERE NOT EXISTS (SELECT 1 FROM occurrences o WHERE o.item_id = i.id AND (o.state IN (${OPEN}) OR (o.state = 'cancelled' AND o.closed_reason = 'frozen')))
           AND COALESCE((SELECT MAX(closed_at) FROM occurrences o WHERE o.item_id = i.id), i.archived_at, i.created_at) < ?)`,
      now, cutoff,
    ),
    // id прежних копий напоминаний нужны для ответов (Reply) только пока копии могут быть у пользователя на виду
    op("DELETE FROM occ_messages WHERE sent_at < ?", now - 30 * 24 * 60 * MINUTE),
  ];
}
