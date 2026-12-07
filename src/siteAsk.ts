// Просьба дать ссылку на сайт с делами и списками («ссылка на дела», «ссылка на список аниме», «где мой список», «сайт»): отвечаем ссылкой, а не заводим дело.
// Правило до разбора напоминания, без языковой модели (решение 2026-11-29). Осторожность та же, что у вопросов про свет и дела (`ask.ts`):
// всё сообщение из слов просьбы и хотя бы одно ключевое слово; лишнее слово или цифра — это обычное дело. Для промаха под ответом есть кнопка «Это было дело».
import { ASK_COMMON, ASK_MAX_CHARS, type AskSpec, askWords, matchAsk } from "./ask.ts";
import { LIGHT_ASK_BUTTON_PREFIX } from "./lightAsk.ts";
import type { MessageBody } from "./discord/types.ts";

/** Адрес сайта по адресу Worker: «https://….workers.dev/site». */
export const siteUrl = (origin: string): string => `${origin.replace(/\/+$/, "")}/site`;

/** Слова просьбы рядом с ключевым: «дай», «где», «мой», объекты (список, аниме, манга, ранобэ, чтение). */
const FILLER = new Set([
  ...ASK_COMMON,
  "где", "куда", "мой", "моя", "моё", "мое", "мои", "моего", "мою", "моей", "мне", "нужна", "нужен", "нужно", "открой", "открыть", "зайти", "войти", "этот", "эту", "ту", "тот",
  "список", "списка", "списку", "списки", "списков", "списком", "аниме", "тайтлы", "тайтлов", "манга", "манги", "мангу", "ранобэ", "ранобе", "чтение", "чтения", "чтению", "отметок", "отметки",
  "настройки", "настроек", "настройкам", "настройками", "настройках", "настройка",
  "отмечать", "отметить", "тыкать", "дел", "делами", "делам", "делах", "задачи", "задач", "задачам", "задачами", "задачах", "задача", "посмотреть", "смотреть", "почитать", "читать", "своё", "свое", "свой", "всё", "все",
]);

/** Сильные слова: хватает и одного («сайт», «трекер»). */
const STRONG = /^(?:сайт(?:а|у|ом|е)?|трекер(?:а|у|ом|е)?)$/u;
/** Слабые слова: нужно хотя бы ещё одно слово рядом («дай ссылку»), само «ссылка» — не вопрос. */
const WEAK = /^(?:ссылк(?:а|у|и|е|ой)|страниц(?:а|у|ы|е|ей)|страничк(?:а|у|и|е|ой))$/u;
const LIST_WORD = /^(?:список|списка|списку|списки|списков|дела|дел|задачи|задач)$/u;

const SPEC: AskSpec = { key: STRONG, weakKey: WEAK, filler: FILLER };

/** Это просьба дать ссылку на сайт со списками? Ещё — «где мой список» (с «где» и словом «список», без других слов, кроме «аниме/манга/…»). */
export function isSiteQuestion(text: string): boolean {
  if (matchAsk(text, SPEC)) return true;
  const t = text.trim();
  if (!t || t.length > ASK_MAX_CHARS || /\d/.test(t)) return false;
  const ws = askWords(t);
  return ws.length >= 2 && ws.length <= 6 && ws.includes("где") && ws.some((w) => LIST_WORD.test(w)) && ws.every((w) => FILLER.has(w));
}

/** Какую вкладку сайта просят: «ссылка на дела» — дела, «на список аниме» — аниме и т. д.; null — без уточнения (откроется последняя). */
export type SiteTab = "tasks" | "anime" | "manga" | "ranobe" | "settings";
export function siteTabOf(text: string): SiteTab | null {
  const ws = askWords(text);
  if (ws.some((w) => /^(?:дела|дел|делами|делам|делах|задачи|задач|задачам|задачами|задачах|задача)$/u.test(w))) return "tasks";
  if (ws.some((w) => /^(?:настройки|настроек|настройкам|настройками|настройках|настройка)$/u.test(w))) return "settings";
  if (ws.includes("аниме")) return "anime";
  if (ws.some((w) => /^(?:манга|манги|мангу)$/u.test(w))) return "manga";
  if (ws.some((w) => /^(?:ранобэ|ранобе)$/u.test(w))) return "ranobe";
  return null;
}

/** Ответ: ссылка (кнопка и текст) и кнопка «Это было дело». `url` нет — адрес бота ещё не известен; `siteOn` ложь — пароль на сайте не задан. */
export function siteAskMessage(url: string | null, siteOn: boolean, original: string): MessageBody {
  const button = { type: 2 as const, style: 2 as const, label: "Это было дело", custom_id: `${LIGHT_ASK_BUTTON_PREFIX}${original.trim().slice(0, ASK_MAX_CHARS)}` };
  if (!siteOn) {
    return { content: "Сайт со списками ещё не включён: ему нужен пароль (README, раздел «Сайт со списками»).", components: [{ type: 1, components: [button] }], allowed_mentions: { parse: [] } };
  }
  if (!url) {
    return { content: "Адрес сайта я пока не знаю. Нажмите любую кнопку бота (например, «🎬 Аниме» в меню), и я его запомню.", components: [{ type: 1, components: [button] }], allowed_mentions: { parse: [] } };
  }
  const tab = siteTabOf(original);
  const link = tab ? `${url}#${tab}` : url;
  const what = tab === "tasks" ? "Ваши дела" : tab === "settings" ? "Настройки бота" : tab ? "Ваш список" : "Дела и списки (аниме, манга, ранобэ)";
  return {
    content: `${what} на сайте: <${link}>\nПароль спросит один раз на новом устройстве, потом запомнит.`,
    components: [{ type: 1, components: [{ type: 2, style: 5, label: tab === "tasks" ? "🌐 Дела на сайте" : tab === "settings" ? "🌐 Настройки на сайте" : "🌐 Список на сайте", url: link }, button] }],
    allowed_mentions: { parse: [] },
  };
}
