// «Смотрю» и вышедшие серии: когда бот спрашивает «посмотрели?», про какую серию, не про отмеченную ли, не повторяет ли вопрос.
// Разбор 2026-12-06 по просьбе координатора. Боевой случай: 2026-11-30 четырём тайтлам вручную поставили watched = asked_ep = N
// (серии 8–9), расписание подтянулось ночью, вышли новые серии. Все тайтлы и названия выдуманные.
import { beforeEach, describe, expect, it } from "vitest";
import type { Anime } from "../src/anime/core.ts";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { HOUR } from "../src/time/tz.ts";
import { kyiv } from "./helpers.ts";
import { CH_REMIND, OWNER, World } from "./world.ts";

const DAY = 24 * HOUR;
/** День d ноября 2026 (d больше 30 — декабрь: в это время года перевода часов нет, сутки ровно 24 часа). */
const T = (d: number, h: number, mi = 0) => kyiv(2026, 11, 1, h, mi) + (d - 1) * DAY;
const iso = (ms: number) => new Date(ms).toISOString();
const shiki = (id: number, ru: string, o: Record<string, unknown> = {}) => ({ id, russian: ru, name: `Orig ${id}`, kind: "tv", status: "ongoing", episodes: 24, aired_on: "2026-10-08", ...o });

type R = { type: number; data?: any };
let w: World;
let seq = 0;
let nowCall = T(10, 12);

async function call(i: Partial<Interaction>): Promise<R> {
  const pending: Promise<unknown>[] = [];
  const r = await handleInteraction(
    { id: String(++seq), token: "tok", application_id: "app1", guild_id: "g1", channel_id: "c-other", member: { user: { id: OWNER } }, type: 3, message: { id: "m1" }, ...i } as Interaction,
    { repo: w.repo(), api: w.discord, now: nowCall, env: {}, defer: (p) => void pending.push(p), fetchFn: (async () => new Response("x", { status: 503 })) as unknown as typeof fetch },
  );
  await Promise.all(pending);
  return r as R;
}
const click = (custom_id: string, at = nowCall) => {
  nowCall = at;
  return call({ data: { custom_id } });
};
const rows = () => w.d1.q<Anime>("SELECT * FROM anime ORDER BY id");
const row = (id: number) => rows().find((r) => r.id === id) as Anime;
const meta = (k: string) => w.d1.q<{ value: string }>("SELECT value FROM meta WHERE key = ?", k)[0]?.value;
const asks = () => w.discord.posted.filter((p) => p.channel === CH_REMIND && p.body.content?.includes("Новые серии"));
const btnIds = (p: { body: { components?: { components: { custom_id?: string }[] }[] } }) => (p.body.components ?? []).flatMap((r) => r.components.map((c) => c.custom_id));

/** Тайтл «Смотрю» как в базе: отметка серии, вышедшая серия (по сохранённому расписанию), следующая серия. */
function add(id: number, o: { watched: number; asked?: number; aired?: number; nextEp?: number | null; nextAt?: number | null; notify?: number; status?: string; title?: string; moved?: number; addedAt?: number }): void {
  w.d1.sqlite.exec(
    `INSERT INTO anime (id, mal_id, title_ru, status, watched, episodes, src_status, next_ep, next_at, aired_ep, asked_ep, notify, added_at, updated_at, last_move_at)
     VALUES (${id}, ${1000 + id}, '${o.title ?? `Тайтл ${id}`}', '${o.status ?? "watching"}', ${o.watched}, 24, 'RELEASING', ${o.nextEp ?? "NULL"}, ${o.nextAt ?? "NULL"}, ${o.aired ?? 0}, ${o.asked ?? o.watched}, ${o.notify ?? 1}, ${o.addedAt ?? 0}, 0, ${o.moved ?? "NULL"})`,
  );
}
/** Календарь Shikimori: у тайтла вышло `aired` серий, следующая — `aired + 1` в момент `nextAt`. */
const cal = (id: number, aired: number, nextAt: number, title = `Тайтл ${id}`) => ({ next_episode: aired + 1, next_episode_at: iso(nextAt), anime: shiki(1000 + id, title, { episodes_aired: aired }) });

/** Сутки d: ночное обновление расписания, утренняя сводка, вопрос «посмотрели?» (как в существующих тестах: 03:05, 09:05, 09:06). */
async function day(d: number): Promise<void> {
  await w.run(T(d, 3, 5));
  await w.run(T(d, 9, 5));
  await w.run(T(d, 9, 6));
}

beforeEach(async () => {
  w = new World();
  seq = 0;
  nowCall = T(10, 12);
  await w.seed({ intake: true, settings: { summary_morning: "09:00", summary_evening: "20:00", weekly: "off" } });
});

describe("«Смотрю»: вопрос «посмотрели?» про вышедшие серии", () => {
  it("боевой случай 2026-11-30: серии отмечены вручную (watched = asked_ep = 9, в базе вышедших 0) — расписание подтянулось, про отмеченные серии не спрашивает", async () => {
    add(1, { watched: 9, aired: 0 });
    w.shikiCalendar = [cal(1, 9, T(13, 19))]; // вышло 9, десятая — в субботу
    await day(10);
    expect(row(1)).toMatchObject({ aired_ep: 9, asked_ep: 9, watched: 9, next_ep: 10 });
    expect(asks()).toHaveLength(0);
    // и в следующие дни, пока ничего не вышло, тоже тихо
    await day(11);
    await day(12);
    expect(asks()).toHaveLength(0);
  });

  it("вышла новая серия — один вопрос про неё (не про 9-ю); дальше не повторяет ни в тот же день, ни на следующий", async () => {
    add(1, { watched: 9, aired: 9, nextEp: 10, nextAt: T(13, 19) });
    w.shikiCalendar = [cal(1, 10, T(20, 19))]; // к ночи 14-го вышла 10-я, 11-я — через неделю
    await day(14);
    expect(asks()).toHaveLength(1);
    const text = asks()[0].body.content as string;
    expect(text).toContain("**Тайтл 1** — 10-я");
    expect(text).not.toContain("9-я");
    expect(btnIds(asks()[0])).toEqual(["an:sn:all:1", "an:sn:no:1"]);
    expect(row(1)).toMatchObject({ asked_ep: 10, watched: 9 });
    await w.run(T(14, 10, 0));
    await w.run(T(14, 18, 0));
    await day(15); // новой серии нет
    await day(16);
    expect(asks()).toHaveLength(1);
    expect(meta("anime_unanswered")).toBe("1"); // без ответа считается один раз, а не по числу запусков
  });

  it("«Посмотрел» отмечает ту серию, про которую спросили; следующая неделя — новый вопрос только про новую серию", async () => {
    add(1, { watched: 9, aired: 9, nextEp: 10, nextAt: T(13, 19) });
    w.shikiCalendar = [cal(1, 10, T(20, 19))];
    await day(14);
    const r = await click("an:sn:all:1", T(14, 9, 30));
    expect(r.data.content).toContain("Тайтл 1 — 10-я");
    expect(row(1).watched).toBe(10);
    w.shikiCalendar = [cal(1, 11, T(27, 19))];
    await day(21);
    expect(asks()).toHaveLength(2);
    expect(asks()[1].body.content).toContain("**Тайтл 1** — 11-я");
    expect(asks()[1].body.content).not.toContain("10-я");
    expect(meta("anime_unanswered")).toBe("1"); // ответ обнулил счётчик, новый вопрос — снова первый
  });

  it("серию отметил на сайте или кнопкой «Серия +1» до вопроса — о ней не спрашивает (asked_ep ниже, watched выше или равен вышедшей)", async () => {
    add(1, { watched: 9, asked: 8, aired: 9, nextEp: 10, nextAt: T(13, 19) });
    w.shikiCalendar = [cal(1, 9, T(13, 19))];
    await day(10);
    expect(asks()).toHaveLength(0);
    // отметил сразу 10-ю, ещё не дождавшись вопроса: вышла 10-я — тихо
    w.d1.sqlite.exec("UPDATE anime SET watched = 10 WHERE id = 1");
    w.shikiCalendar = [cal(1, 10, T(20, 19))];
    await day(14);
    expect(asks()).toHaveLength(0);
  });

  it("«Не успел»: отметка остаётся, про ту же серию больше не спрашивает; на следующей — вопрос только про новую (про пропущенную молчит), «Посмотрел» отмечает новую целиком", async () => {
    add(1, { watched: 9, aired: 9, nextEp: 10, nextAt: T(13, 19) });
    w.shikiCalendar = [cal(1, 10, T(20, 19))];
    await day(14);
    await click("an:sn:no:1", T(14, 9, 30));
    expect(row(1)).toMatchObject({ watched: 9, asked_ep: 10 });
    await day(15);
    await day(16);
    expect(asks()).toHaveLength(1); // про 10-ю повторно нет
    w.shikiCalendar = [cal(1, 11, T(27, 19))];
    await day(21);
    expect(asks()).toHaveLength(2);
    expect(asks()[1].body.content).toContain("**Тайтл 1** — 11-я");
    expect(asks()[1].body.content).not.toContain("10-я"); // пропущенная серия в вопросе не названа
    // Текущая модель: серия одним числом. «Посмотрел» на 11-ю записывает watched = 11, пропущенная 10-я считается просмотренной.
    // Вопрос вкуса (в отчёте владельцу): писать в вопросе «10–11-я» или отдельно спрашивать про пропуск.
    await click("an:sn:all:1", T(21, 9, 30));
    expect(row(1).watched).toBe(11);
  });

  it("две серии сразу (вышли пачкой между утрами): один вопрос про последнюю, «10-я» в нём не названа; «Посмотрел» ставит 11", async () => {
    add(1, { watched: 9, aired: 9, nextEp: 10, nextAt: T(13, 19) });
    w.shikiCalendar = [cal(1, 11, T(20, 19))]; // к утру вышли и 10-я, и 11-я
    await day(14);
    expect(asks()).toHaveLength(1);
    expect(asks()[0].body.content).toContain("**Тайтл 1** — 11-я");
    expect(asks()[0].body.content).not.toContain("10-я");
    expect(row(1).asked_ep).toBe(11);
    await click("an:sn:all:1", T(14, 9, 30));
    expect(row(1).watched).toBe(11);
  });

  it("серии выходят, ответов нет: три недели подряд по вопросу про новую серию, на четвёртой — один вопрос «продолжать ли?» вместо вопроса про серию", async () => {
    add(1, { watched: 9, aired: 9, nextEp: 10, nextAt: T(13, 19) });
    const wk = [14, 21, 28];
    for (let i = 0; i < wk.length; i++) {
      w.shikiCalendar = [cal(1, 10 + i, T(wk[i] + 6, 19))];
      await day(wk[i]);
      expect(asks()).toHaveLength(i + 1);
      expect(asks()[i].body.content).toContain(`**Тайтл 1** — ${10 + i}-я`);
    }
    expect(row(1).asked_ep).toBe(12);
    w.shikiCalendar = [cal(1, 13, T(41, 19))];
    await day(35);
    expect(asks()).toHaveLength(3);
    expect(w.discord.posted.filter((p) => p.body.content?.includes("Записывать дальше"))).toHaveLength(1);
    expect(row(1).asked_ep).toBe(12); // вопрос про 13-ю не задан и не потерян: после «Продолжай» спросит про последнюю вышедшую
    expect(row(1).watched).toBe(9);
  });

  it("несколько тайтлов: один вопрос, «Только некоторые…» отмечает выбранный, остальные не трогает и о них сегодня не переспрашивает", async () => {
    add(1, { watched: 3, aired: 3, nextEp: 4, nextAt: T(13, 19) });
    add(2, { watched: 7, aired: 7, nextEp: 8, nextAt: T(13, 21) });
    w.shikiCalendar = [cal(1, 4, T(20, 19)), cal(2, 8, T(20, 21))];
    await day(14);
    expect(asks()).toHaveLength(1);
    expect(btnIds(asks()[0])).toEqual(["an:sn:all:1.2", "an:sn:pick:1.2", "an:sn:no:1.2"]);
    const pick = await click("an:sn:pick:1.2", T(14, 9, 30));
    expect(btnIds({ body: pick.data })).toEqual(["an:sn:1:1.2", "an:sn:2:1.2", "an:sn:no:1.2"]);
    await click("an:sn:2:1.2", T(14, 9, 31));
    expect(row(2).watched).toBe(8);
    expect(row(1).watched).toBe(3);
    await day(15);
    expect(asks()).toHaveLength(1); // про тайтл 1 повторно не спрашивает (asked_ep = 4)
    expect(row(1).asked_ep).toBe(4);
  });

  it("уведомления по пяти САМЫМ НЕДАВНИМ тайтлам «Смотрю»: из четырнадцати берутся пять, которые двигали последними (решение Ihor 2026-12-07), остальные не спрашиваются", async () => {
    const recent = [3, 6, 9, 12, 14]; // отметки серий по ним ставили последними
    for (let id = 1; id <= 14; id++) add(id, { watched: 5, aired: 5, nextEp: 6, nextAt: T(13, 19), moved: recent.includes(id) ? T(10, id) : T(2, id) });
    w.shikiCalendar = Array.from({ length: 14 }, (_, i) => cal(i + 1, 6, T(20, 19)));
    await day(14);
    const text = asks()[0].body.content as string;
    const lines = text.split("\n").filter((l) => l.startsWith("▸"));
    expect(lines).toHaveLength(5);
    for (const id of recent) expect(text).toContain(`Тайтл ${id}`);
    for (const id of [1, 2, 4, 5, 7, 8, 10, 11, 13]) expect(row(id).asked_ep, `тайтл ${id}`).toBe(5);
    for (const id of recent) expect(row(id).asked_ep, `тайтл ${id}`).toBe(6);
    await day(15);
    expect(asks()).toHaveLength(1);
  });

  it("четыре тайтла, которые раньше выпадали (номера 6–9 из первых пяти по номеру), теперь спрашиваются, если они недавние", async () => {
    // как у владельца: четырнадцать тайтлов, четыре из них поставили вручную 2026-11-30 (последнее движение — тогда), остальные давно
    for (let id = 1; id <= 13; id++) add(id, { watched: 8, aired: 8, nextEp: 9, nextAt: T(13, 19), moved: id >= 10 ? T(1, 12) : T(1, 1) - id * DAY });
    add(14, { watched: 8, aired: 8, nextEp: 9, nextAt: T(13, 19), moved: T(5, 12) });
    w.shikiCalendar = Array.from({ length: 14 }, (_, i) => cal(i + 1, 9, T(20, 19)));
    await day(14);
    const text = asks()[0].body.content as string;
    for (const id of [10, 11, 12, 13, 14]) expect(text, `тайтл ${id}`).toContain(`Тайтл ${id}`);
    expect(text.split("\n").filter((l) => l.startsWith("▸"))).toHaveLength(5);
  });

  it("отметка серии поднимает тайтл в пятёрку: на следующее утро спрашивают про него, а самый давний выходит", async () => {
    for (let id = 1; id <= 6; id++) add(id, { watched: 5, aired: 5, nextEp: 6, nextAt: T(13, 19), moved: T(2, id) });
    w.shikiCalendar = Array.from({ length: 6 }, (_, i) => cal(i + 1, 6, T(20, 19)));
    await day(14);
    expect((asks()[0].body.content as string)).not.toContain("Тайтл 1"); // самый давний — шестой по недавности
    expect(row(1).asked_ep).toBe(5);
    // хозяин отмечает 5-ю серию тайтла 1 (кнопкой «Серия +1» на сайте — запись с last_move_at) и 6-я у него ещё не отмечена
    w.d1.sqlite.exec(`UPDATE anime SET last_move_at = ${T(14, 20)} WHERE id = 1`);
    for (let id = 2; id <= 6; id++) w.d1.sqlite.exec(`UPDATE anime SET watched = 6, asked_ep = 6 WHERE id = ${id}`);
    w.shikiCalendar = Array.from({ length: 6 }, (_, i) => cal(i + 1, 7, T(27, 19)));
    await day(15);
    expect(asks()).toHaveLength(2);
    const second = asks()[1].body.content as string;
    expect(second).toContain("Тайтл 1");
  });

  it("одинаковое время (список загружен разом, тайтлы не двигали): новее тот, у кого номер больше; колокольчик выключен — тайтл не считается", async () => {
    for (let id = 1; id <= 7; id++) add(id, { watched: 5, aired: 5, nextEp: 6, nextAt: T(13, 19), notify: id === 7 ? 0 : 1 });
    w.shikiCalendar = Array.from({ length: 7 }, (_, i) => cal(i + 1, 6, T(20, 19)));
    await day(14);
    const text = asks()[0].body.content as string;
    for (const id of [2, 3, 4, 5, 6]) expect(text).toContain(`Тайтл ${id}`);
    expect(text).not.toContain("Тайтл 1");
    expect(text).not.toContain("Тайтл 7");
  });

  it("две серии вышли между утрами — вопрос по-прежнему одной строкой про последнюю («11-я»), формулировка не менялась", async () => {
    add(1, { watched: 9, aired: 9, nextEp: 10, nextAt: T(12, 19) });
    w.shikiCalendar = [cal(1, 11, T(20, 19))];
    await day(14);
    expect(asks()[0].body.content).toContain("**Тайтл 1** — 11-я");
    expect(asks()[0].body.content).not.toContain("10-я");
  });

  it("не спрашивает про тайтлы без «колокольчика» и вне «Смотрю» (в планах, бросил, просмотрено)", async () => {
    add(1, { watched: 3, aired: 3, nextEp: 4, nextAt: T(13, 19), notify: 0 });
    add(2, { watched: 3, aired: 3, nextEp: 4, nextAt: T(13, 19), status: "planned" });
    add(3, { watched: 3, aired: 3, nextEp: 4, nextAt: T(13, 19), status: "dropped" });
    add(4, { watched: 3, aired: 3, nextEp: 4, nextAt: T(13, 19), status: "done" });
    w.shikiCalendar = [1, 2, 3, 4].map((id) => cal(id, 4, T(20, 19)));
    await day(14);
    expect(asks()).toHaveLength(0);
  });

  it("расписание не обновилось ночью (Shikimori лежит), но сохранённая дата 10-й серии уже прошла — спросит про неё по сохранённой дате", async () => {
    add(1, { watched: 9, aired: 9, nextEp: 10, nextAt: T(13, 19) });
    w.shikiCalendar = null;
    await day(14);
    expect(asks()).toHaveLength(1);
    expect(asks()[0].body.content).toContain("**Тайтл 1** — 10-я");
    expect(row(1).asked_ep).toBe(10);
  });
});

describe("«Смотрю»: ответ «Посмотрел» не должен отмечать то, о чём не спрашивали", () => {
  it("вопрос утром про 10-ю; вечером вышла 11-я; «Посмотрел» вечером отмечает 10-ю, а не 11-ю", async () => {
    add(1, { watched: 9, aired: 9, nextEp: 10, nextAt: T(13, 19) });
    w.shikiCalendar = [cal(1, 10, T(14, 19))]; // 11-я выйдет в тот же день в 19:00 (две серии подряд за сутки)
    await day(14);
    expect(asks()[0].body.content).toContain("**Тайтл 1** — 10-я");
    const r = await click("an:sn:all:1", T(14, 22, 0)); // 11-я уже вышла (next_at 19:00 прошло), а ответ нажат вечером
    expect(r.data.content).toContain("Тайтл 1 — 10-я");
    expect(row(1).watched).toBe(10);
  });

  it("то же для ответа на одном тайтле из «Только некоторые…»", async () => {
    add(1, { watched: 3, aired: 3, nextEp: 4, nextAt: T(13, 19) });
    add(2, { watched: 7, aired: 7, nextEp: 8, nextAt: T(13, 21) });
    w.shikiCalendar = [cal(1, 4, T(14, 19)), cal(2, 8, T(20, 21))];
    await day(14);
    await click("an:sn:1:1.2", T(14, 22, 0));
    expect(row(1).watched).toBe(4);
  });

  it("устаревшая кнопка не уменьшает отметку: серию выше вопроса уже поставили на сайте", async () => {
    add(1, { watched: 9, aired: 9, nextEp: 10, nextAt: T(13, 19) });
    w.shikiCalendar = [cal(1, 10, T(20, 19))];
    await day(14);
    w.d1.sqlite.exec("UPDATE anime SET watched = 12 WHERE id = 1"); // сайт: уже на 12-й (смотрел с запасом)
    await click("an:sn:all:1", T(14, 22, 0));
    expect(row(1).watched).toBe(12);
    await click("an:sn:1:1", T(14, 23, 0));
    expect(row(1).watched).toBe(12);
  });

  it("старая кнопка после того, как отметка уже догнала вопрос: ничего нового не отмечает", async () => {
    add(1, { watched: 9, aired: 9, nextEp: 10, nextAt: T(13, 19) });
    w.shikiCalendar = [cal(1, 10, T(14, 19))];
    await day(14);
    w.d1.sqlite.exec("UPDATE anime SET watched = 10 WHERE id = 1"); // отметил 10-ю сам
    await click("an:sn:all:1", T(14, 22, 0)); // 11-я уже вышла, но про неё не спрашивали
    expect(row(1).watched).toBe(10);
  });
});
