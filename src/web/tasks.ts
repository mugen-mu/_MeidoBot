// Дела и задачи на сайте: те же дела, что видит бот (таблицы items, rules, occurrences), и те же действия — всё через общие функции `service.ts`
// (`doneOps`, `postponeOps`, `changeWhenOps`, `cancelItemOps`, `stopSeriesOps`, `unfreezeOps`) и общий приём дела `createFromText`,
// поэтому дело с сайта в cron ведёт себя так же, как созданное в Discord. Тексты дел не пишем в журнал; «похожее на пароль» не принимаем.
import type { Repo } from "../db/repo.ts";
import { type OccView, type Op, OPEN_STATES } from "../db/types.ts";
import { type Recipe } from "../recur.ts";
import { STATE_SHORT, REPEAT_CHOICES, menuPhrase } from "../discord/menu.ts";
import { EMPTY_REPLY, EMPTY_SERIES_REPLY, NOT_RECURRING_REPLY, SECRET_REPLY, createFromText } from "../intake.ts";
import { MoodSession, makeCtx, recordDone } from "../personality/director.ts";
import { detectSecret } from "../secrets.ts";
import {
  type WhenChange,
  cancelItemOps,
  changeWhenOps,
  doneOps,
  dropRepeatOps,
  parseRecipe,
  postponeOps,
  setTitleOps,
  stopSeriesOps,
  touchOps,
  unfreezeOps,
} from "../service.ts";
import { type AppSettings, timeOpts } from "../settings.ts";
import { describeRecipe, formatWhen } from "../time/format.ts";
import { normalizeEvery, parseWhen, parseWhenRepeat } from "../time/parse.ts";
import { QUICK_OPTIONS, quickDue } from "../time/quick.ts";
import { MINUTE, startOfDay } from "../time/tz.ts";

const OPEN = new Set<string>(OPEN_STATES);
const isOpen = (o: OccView): boolean => OPEN.has(o.state);
const isFrozen = (o: OccView): boolean => o.state === "cancelled" && o.closed_reason === "frozen";
const isBurning = (o: OccView): boolean => o.state === "overdue" || o.state === "fired";

/** Самое длинное название дела (как в окне «Добавить» бота). */
export const TITLE_MAX = 200;
export const NO_REPEAT = /^(?:без\s+повтора|не\s+повторять|убрать\s+повтор|снять\s+повтор)$/iu;

export interface TaskView {
  /** номер срабатывания: по нему идут действия */
  id: number;
  itemId: number;
  title: string;
  state: string;
  /** «висит» или «ждёт «Готово»»: то, что горит */
  hot: boolean;
  /** подпись состояния, как в списках бота («без срока», «отложено до», «висит»…) */
  status: string;
  /** когда (с учётом откладывания): «завтра, 10:00»; null — срока нет */
  when: string | null;
  /** срок в мс (для сортировки на странице) */
  at: number | null;
  /** повтор словами; null — не повторяется */
  repeat: string | null;
  timer: boolean;
  today: boolean;
  week: boolean;
  frozen: boolean;
  snoozes: number;
}

export const taskView = (o: OccView, now: number, tz: string): TaskView => {
  const at = o.state === "snoozed" && o.next_fire_at ? o.next_fire_at : o.due_at;
  const t0 = startOfDay(now, tz);
  const live = !isBurning(o) && o.state !== "draft" && at !== null;
  const recipe = parseRecipe(o);
  return {
    id: o.id,
    itemId: o.item_id,
    title: o.title,
    state: isFrozen(o) ? "frozen" : o.state,
    hot: isBurning(o),
    status: STATE_SHORT[o.state] ?? o.state,
    when: at === null ? null : formatWhen(at, now, tz),
    at,
    repeat: recipe ? describeRecipe(recipe, tz) : null,
    timer: o.item_kind === "timer",
    today: live && (at as number) >= t0 && (at as number) < t0 + 24 * 60 * MINUTE,
    week: live && (at as number) >= t0 && (at as number) < t0 + 7 * 24 * 60 * MINUTE,
    frozen: isFrozen(o),
    snoozes: o.snooze_count,
  };
};

/** Открытые и замороженные дела (как «Все дела» и «Заморожено» в меню бота) и справочники для кнопок страницы. */
export async function loadTasks(repo: Repo, now: number, tz: string) {
  const open = await repo.openMain(300);
  const frozen = await repo.frozenMain(100);
  return {
    open: open.map((o) => taskView(o, now, tz)),
    frozen: frozen.map((o) => taskView(o, now, tz)),
    quick: QUICK_OPTIONS,
    repeat: REPEAT_CHOICES.map((r) => ({ value: r.value, label: r.label })),
  };
}

export interface TaskCtx {
  repo: Repo;
  now: number;
  settings: AppSettings;
  /** id хозяина (для настроения горничной при «Готово»); нет — настроение не трогаем */
  ownerId: string | null;
}

export type Failure = { error: string };
const bad = (error: string): Failure => ({ error });
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Добавить дело: тот же путь, что окно «Добавить дело» в меню бота (`menuPhrase` + `createFromText`); срока в тексте нет — дело «без срока». */
export async function addTask(c: TaskCtx, body: Record<string, unknown>): Promise<{ task: TaskView; draft: boolean } | Failure> {
  const what = str(body.what);
  if (!what) return bad("Напишите, что нужно сделать.");
  if (what.length > TITLE_MAX * 2) return bad("Слишком длинно: сократите текст.");
  const m = menuPhrase({ what, when: str(body.when).slice(0, 60), repeat: str(body.repeat) });
  const r = await createFromText({ repo: c.repo, settings: c.settings, now: c.now }, m.recurring ? normalizeEvery(m.text) : m.text, "menu", { requireRecurring: m.recurring });
  if (r.kind === "secret") return bad(SECRET_REPLY);
  if (r.kind === "empty") return bad(EMPTY_REPLY);
  if (r.kind === "empty_series") return bad(EMPTY_SERIES_REPLY);
  if (r.kind === "not_recurring") return bad(NOT_RECURRING_REPLY);
  const occ = await c.repo.getOcc(r.occId);
  return occ ? { task: taskView(occ, c.now, c.settings.tz), draft: r.draft } : bad("Записала, но не смогла показать: обновите страницу.");
}

/** Что дальше с делом после действия: свежая карточка или «дела больше нет в списке». */
export type TaskResult = { task: TaskView } | { removed: true } | Failure;

/** Время для «Отложить» / «Назначить срок»: быстрый вариант (`quick`) или фраза (`when`), как в окне «На…» бота. */
function dueFrom(c: TaskCtx, body: Record<string, unknown>): number | Failure {
  const s = c.settings;
  if (typeof body.quick === "string") {
    const due = quickDue(body.quick, c.now, s.tz, s.wordMorning, s.wordEvening);
    return due ?? bad("Не поняла вариант времени.");
  }
  const text = str(body.when);
  if (!text) return bad("Выберите вариант или впишите время, например «завтра 10:30».");
  const w = parseWhen(text, { now: c.now, ...timeOpts(s) });
  if (!w) return bad("Не поняла время. Пример: «завтра 10:30» или «через 2 часа».");
  if (w.past) return bad("Это время уже прошло.");
  return w.due;
}

/** Срок и повтор из фразы для «Изменить»: правила те же, что у `parseInput` бота; null в `change` — повтор снят без смены срока. */
function whenChange(c: TaskCtx, occ: OccView, text: string): { change: WhenChange } | { dropRepeat: true } | Failure {
  const had = occ.rule_recipe !== null;
  if (NO_REPEAT.test(text)) return had ? { dropRepeat: true } : bad("У этого дела и так нет повтора.");
  const p = parseWhenRepeat(text, { now: c.now, ...timeOpts(c.settings) });
  if (!p) return bad("Не поняла срок. Пример: «завтра 10:30», «каждый день в 23:00» или «без повтора».");
  if (p.seriesEmpty) return bad(EMPTY_SERIES_REPLY);
  if (p.timer) return bad("Таймер «каждые N минут» здесь не поменять: создайте новое дело или удалите это.");
  if (p.past || p.due === null) return bad("Это время уже прошло.");
  // у повторяющегося дела просто «завтра 10:30» — это перенос одного срабатывания: для него есть «Отложить»; повтор меняют фразой «каждый …»
  if (had && !p.recipe) return bad("У дела есть повтор. Впишите новый повтор («каждый день в 23:00»), «без повтора», или перенесите это срабатывание кнопкой «Отложить».");
  return { change: { due: p.due, recipe: p.recipe as Recipe | null, leadDays: p.leadDays } };
}

/**
 * Действие над делом по номеру срабатывания: `done`, `snooze` (quick | when), `edit` (title, when), `delete`, `stop`, `unfreeze`.
 * null — такого дела уже нет, закрыто или удалено (страница обновит список).
 */
export async function applyTask(c: TaskCtx, occId: number, body: Record<string, unknown>): Promise<TaskResult | null> {
  const occ = await c.repo.getOcc(occId);
  if (!occ || occ.kind !== "main") return null;
  const { now, settings: s } = c;
  const fresh = async (): Promise<TaskResult> => {
    const o = await c.repo.getOcc(occId);
    return o && (isOpen(o) || isFrozen(o)) ? { task: taskView(o, now, s.tz) } : { removed: true };
  };

  switch (body.op) {
    case "done": {
      if (!isOpen(occ)) return null;
      const ops: Op[] = doneOps(occ, now);
      // настроение горничной: «Готово» на сайте считается так же, как в Discord (реплику не показываем — она только для Discord)
      if (s.moodOn && c.ownerId) {
        const mood = new MoodSession({ repo: c.repo, userId: c.ownerId, ctx: makeCtx(now, s), style: s.style, live: null });
        await mood.load();
        await recordDone(mood, occ);
        ops.push(...mood.ops());
      }
      await c.repo.exec(ops);
      return { removed: true };
    }
    case "snooze": {
      if (!isOpen(occ)) return null;
      const due = dueFrom(c, body);
      if (typeof due !== "number") return due;
      await c.repo.exec(postponeOps(occ, due, now));
      return fresh();
    }
    case "edit": {
      if (!isOpen(occ)) return null;
      const ops: Op[] = [];
      if (body.title !== undefined) {
        const title = str(body.title);
        if (!title) return bad("Название не может быть пустым.");
        if (title.length > TITLE_MAX) return bad(`Название длиннее ${TITLE_MAX} знаков.`);
        if (detectSecret(title).secret) return bad(SECRET_REPLY);
        if (title !== occ.title) ops.push(setTitleOps(occ.item_id, title));
      }
      const text = str(body.when);
      if (text) {
        if (occ.item_kind === "timer") return bad("У таймера можно поменять только название.");
        const w = whenChange(c, occ, text);
        if ("error" in w) return w;
        ops.push(...("dropRepeat" in w ? dropRepeatOps(occ, now) : changeWhenOps(occ, w.change, s.tz, now)));
      }
      if (!ops.length) return fresh();
      ops.push(touchOps(occ.item_id, now)); // хозяин тронул дело: не «давнее» и не заморозится ещё 30 дней
      await c.repo.exec(ops);
      return fresh();
    }
    case "delete": {
      if (!isOpen(occ) && !isFrozen(occ)) return null;
      await c.repo.exec(cancelItemOps(occ.item_id, now, "delete"));
      return { removed: true };
    }
    case "stop": {
      if (!isOpen(occ) && !isFrozen(occ)) return null;
      if (occ.rule_recipe === null && occ.item_kind !== "timer") return bad("У этого дела нет повтора.");
      await c.repo.exec(stopSeriesOps(occ.item_id, now));
      return { removed: true };
    }
    case "unfreeze": {
      if (!isFrozen(occ)) return null;
      await c.repo.exec(unfreezeOps(occ, now));
      return fresh();
    }
    default:
      return bad("Не поняла действие.");
  }
}

