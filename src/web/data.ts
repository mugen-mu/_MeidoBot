// Данные сайта-трекера: те же таблицы `anime` и `reading`, что у бота; запись — теми же правилами (общие функции из `anime/core.ts` и `reading/handlers.ts`).
// Сайт ничего не заводит и не удаляет: только отметки (серии, главы и тома, оценка, статус).
import { setMeta, type Repo } from "../db/repo.ts";
import type { Op } from "../db/types.ts";
import { type Anime, type AnimeStatus, STATUS_ORDER, effective, episodePatch, progressText as animeProgress, statusPatch } from "../anime/core.ts";
import { touchOps } from "../anime/handlers.ts";
import { getAnime, listAnime, patchOp as animePatchOp } from "../anime/store.ts";
import { sortRows } from "../anime/ui.ts";
import { type ReadStatus, type ReadUnit, type Reading, availOf, readOf, totalOf } from "../reading/core.ts";
import { statusAfterRead } from "../reading/handlers.ts";
import { getReading, listReading, patchOp as readPatchOp } from "../reading/store.ts";
import { progressText as readProgress } from "../reading/ui.ts";

export const ANIME_STATUSES: AnimeStatus[] = STATUS_ORDER;
export const READ_STATUSES: ReadStatus[] = ["reading", "waiting", "planned", "done", "dropped"];
/** Оценка: 2 в восторге, 1 понравилось, -1 так себе, -2 не зашло, 0 — без оценки (как у бота). */
export const LIKED_VALUES = [2, 1, 0, -1, -2];

export interface AnimeView {
  id: number;
  title: string;
  orig: string | null;
  status: AnimeStatus;
  watched: number;
  /** сколько серий всего (null — неизвестно) */
  episodes: number | null;
  /** сколько серий уже вышло сейчас */
  aired: number;
  liked: number;
  /** строка-итог, как в списке бота («серия 3 · вышла 5-я · 6-я: пт 19:30») */
  line: string;
}

export interface ReadView {
  id: number;
  kind: "manga" | "ranobe";
  title: string;
  orig: string | null;
  status: ReadStatus;
  unit: ReadUnit;
  /** прочитано в текущей единице (null — не говорили) */
  read: number | null;
  readCh: number | null;
  readVol: number | null;
  /** сколько вышло по-русски в текущей единице (0 — не знаем) */
  avail: number;
  total: number | null;
  liked: number;
  line: string;
  /** ссылка «читать» (только https) */
  url: string | null;
}

export const animeView = (a: Anime, now: number, tz: string): AnimeView => {
  const e = effective(a, now);
  return {
    id: a.id,
    title: a.title_ru,
    orig: a.title_orig && a.title_orig !== a.title_ru ? a.title_orig : null,
    status: a.status,
    watched: a.watched,
    episodes: a.episodes,
    aired: e.airedEp,
    liked: a.liked,
    line: animeProgress(a, now, tz),
  };
};

export const readView = (r: Reading): ReadView => {
  const url = r.site_url || r.src_url || "";
  return {
    id: r.id,
    kind: r.kind,
    title: r.title_ru,
    orig: r.title_orig && r.title_orig !== r.title_ru ? r.title_orig : null,
    status: r.status,
    unit: r.unit,
    read: readOf(r),
    readCh: r.read_ch,
    readVol: r.read_vol,
    avail: availOf(r),
    total: totalOf(r),
    liked: r.liked,
    line: readProgress(r),
    url: /^https:\/\//i.test(url) ? url : null,
  };
};

/** Всё для страницы: аниме в порядке бота (по статусам; «Смотрю» — по ближайшему выходу) и чтение (последние отметки сверху). */
export async function loadAll(repo: Repo, now: number, tz: string): Promise<{ anime: AnimeView[]; reading: ReadView[] }> {
  const [anime, reading] = [await listAnime(repo), await listReading(repo)];
  const moved = (r: Reading): number => r.last_move_at ?? r.updated_at;
  const readOrder = (r: Reading): number => READ_STATUSES.indexOf(r.status);
  return {
    anime: ANIME_STATUSES.flatMap((s) => sortRows(anime, s, now)).map((a) => animeView(a, now, tz)),
    reading: [...reading].sort((x, y) => readOrder(x) - readOrder(y) || moved(y) - moved(x) || x.id - y.id).map(readView),
  };
}

// ---------- запись ----------

export type Failure = { error: string };
const bad = (error: string): Failure => ({ error });
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** Номер серии, главы или тома: `to` — точное число, `delta` — шаг от текущего (±1 и т. п.). null — запрос непонятен. */
function target(body: Record<string, unknown>, current: number): number | null {
  if (isInt(body.to, 0, 9999)) return body.to;
  if (isInt(body.delta, -50, 50)) return Math.min(9999, Math.max(0, current + body.delta));
  return null;
}

/** Действие над аниме: `ep` (серия), `status`, `liked`. Возвращает свежую карточку или причину отказа. */
export async function applyAnime(repo: Repo, id: number, body: Record<string, unknown>, now: number, tz: string): Promise<AnimeView | Failure | null> {
  const a = await getAnime(repo, id);
  if (!a) return null;
  const ops: Op[] = [];
  let patch: Partial<Pick<Anime, "status" | "watched" | "liked">>;
  if (body.op === "ep") {
    const n = target(body, a.watched);
    if (n === null) return bad("Не поняла номер серии.");
    patch = episodePatch(a, n);
    // отметил серию у тайтла «В планах» или «Бросил» — значит, смотрит (бот в таких случаях статус не трогает, а сайт — естественный путь «начал смотреть»)
    if (n >= 1 && (a.status === "planned" || a.status === "dropped")) {
      const done = a.episodes !== null && patch.watched !== undefined && patch.watched >= a.episodes && a.src_status === "FINISHED";
      patch.status = done ? "done" : "watching";
    }
    ops.push(animePatchOp(a.id, patch, now), ...touchOps());
  } else if (body.op === "status") {
    if (typeof body.value !== "string" || !ANIME_STATUSES.includes(body.value as AnimeStatus)) return bad("Не поняла статус.");
    patch = statusPatch(a, body.value as AnimeStatus);
    ops.push(animePatchOp(a.id, patch, now), ...touchOps());
  } else if (body.op === "liked") {
    if (typeof body.value !== "number" || !LIKED_VALUES.includes(body.value)) return bad("Не поняла оценку.");
    patch = { liked: body.value };
    ops.push(animePatchOp(a.id, patch, now));
  } else return bad("Не поняла действие.");
  await repo.exec(ops);
  return animeView({ ...a, ...patch }, now, tz);
}

/** Действие над чтением: `read` (глава или том), `unit`, `status`, `liked`. Статус после «прочитал» считается как у бота (`statusAfterRead`). */
export async function applyReading(repo: Repo, id: number, body: Record<string, unknown>, now: number): Promise<ReadView | Failure | null> {
  const r = await getReading(repo, id);
  if (!r) return null;
  const mark: Op[] = [setMeta("reading_on", "1")];
  let patch: Partial<Pick<Reading, "status" | "unit" | "read_ch" | "read_vol" | "liked">>;
  if (body.op === "read") {
    const unit: ReadUnit = body.unit === "vol" ? "vol" : body.unit === "ch" ? "ch" : r.unit;
    const current = readOf(r, unit);
    const wanted = target(body, current ?? 0);
    if (wanted === null) return bad("Не поняла число.");
    const total = totalOf(r, unit);
    const value = total !== null && wanted > total ? total : wanted;
    // «минус» у тайтла, где ещё ничего не отмечено, — ничего не меняем
    if (current === null && body.delta !== undefined && value === 0 && (body.delta as number) < 0) return readView(r);
    patch = { [unit === "ch" ? "read_ch" : "read_vol"]: value, unit, status: statusAfterRead(r, unit, value) };
  } else if (body.op === "unit") {
    if (body.value !== "ch" && body.value !== "vol") return bad("Не поняла единицу.");
    patch = { unit: body.value };
  } else if (body.op === "status") {
    if (typeof body.value !== "string" || !READ_STATUSES.includes(body.value as ReadStatus)) return bad("Не поняла статус.");
    patch = { status: body.value as ReadStatus };
  } else if (body.op === "liked") {
    if (typeof body.value !== "number" || !LIKED_VALUES.includes(body.value)) return bad("Не поняла оценку.");
    patch = { liked: body.value };
  } else return bad("Не поняла действие.");
  await repo.exec([readPatchOp(r.id, patch, now), ...mark]);
  return readView({ ...r, ...patch } as Reading);
}
