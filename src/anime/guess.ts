// Аниме: кнопка «Да» под вопросом «Так?» (решение Ihor, анкета вкусов, волна 5, 2026-11-21).
// Когда модель не уверена, а тайтл в списке есть, бот спрашивает «Так? **Название** — понравилось.» и даёт одну кнопку «Да»:
// нажатие делает то же, что фраза «бот …» (те же обработчики), без ввода.
// Состояние действия лежит прямо в `custom_id` (лимит Discord — 100 знаков, здесь меньше 25), базы не нужно:
//   an:gs:e:<id>:<N>   серия: N — номер серии (0 — номера нет: просто «смотрю»);
//   an:gs:s:<id>:<w|p|d|x>   статус (код как в STATUS_CODE);
//   an:gs:r:<id>:<2|1|-1|-2>   отметка (в восторге / понравилось / так себе / не зашло).
// <id> — номер записи в списке: сезон не нужен, запись уже выбрана. Номер серии считается в момент вопроса (а не нажатия),
// поэтому повторное нажатие записывает то же самое, а не «ещё одну серию». Чистые функции, без базы и сети.
import { CODE_STATUS, STATUS_CODE, type AnimeStatus } from "./core.ts";
import type { Liked } from "./mark.ts";

export type Guess = { act: "e"; id: number; ep: number } | { act: "s"; id: number; status: AnimeStatus } | { act: "r"; id: number; liked: Liked };

/** Самый длинный custom_id кнопки в Discord. */
export const CUSTOM_ID_MAX = 100;

export const guessId = (g: Guess): string => `an:gs:${g.act}:${g.id}:${g.act === "e" ? g.ep : g.act === "s" ? STATUS_CODE[g.status] : g.liked}`;

const LIKED: ReadonlySet<number> = new Set([2, 1, -1, -2]);
const nat = (s: string | undefined, max: number): number | null => (s !== undefined && /^\d{1,9}$/.test(s) && Number(s) <= max ? Number(s) : null);

/** Разобрать части custom_id (`id.split(":")`): null — это не наша кнопка или она повреждена («Эта кнопка устарела»). */
export function parseGuess(parts: string[]): Guess | null {
  if (parts[0] !== "an" || parts[1] !== "gs" || parts.length !== 5) return null;
  const id = nat(parts[3], 999_999_999);
  if (id === null || id < 1) return null;
  const arg = parts[4];
  if (parts[2] === "e") {
    const ep = nat(arg, 9999);
    return ep === null ? null : { act: "e", id, ep };
  }
  if (parts[2] === "s") {
    return Object.prototype.hasOwnProperty.call(CODE_STATUS, arg) ? { act: "s", id, status: CODE_STATUS[arg] } : null;
  }
  if (parts[2] === "r") {
    const n = /^-?\d$/.test(arg) ? Number(arg) : NaN;
    return LIKED.has(n) ? { act: "r", id, liked: n as Liked } : null;
  }
  return null;
}
