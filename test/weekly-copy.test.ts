// Еженедельная копия дел (решение владельца 2026-12-07, «ладно»): по воскресеньям в его «утро» бот сам присылает в личку тот же файл,
// что даёт кнопка «Копия дел». Раз в неделю (метка в meta), пропущенное воскресенье наверстывается в понедельник; не в тихие часы,
// в отъезде не шлёт, закрытая личка — одна запись в журнале без повторов. Все данные выдуманные.
import { beforeEach, describe, expect, it } from "vitest";
import { setMeta, setSetting } from "../src/db/repo.ts";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { sectionMessage } from "../src/discord/menu.ts";
import { readSettings } from "../src/settings.ts";
import { WEEKLY_COPY_KEY } from "../src/weeklyCopy.ts";
import { kyiv } from "./helpers.ts";
import { OWNER, World } from "./world.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// ноябрь 2026: воскресенья 8, 15, 22; понедельники 9, 16
const sun = (d: number, h: number, mi = 0) => kyiv(2026, 11, d, h, mi);
const SUN = sun(8, 9, 0);
const DM = `dm-${OWNER}`;

let w: World;

const files = () => w.discord.files;
const events = (kind: string) => w.d1.q<{ detail: string | null }>("SELECT detail FROM events WHERE kind = ?", kind);
const metaOf = async (k: string) => (await w.repo().loadConfig()).meta.get(k);

beforeEach(async () => {
  w = new World();
  await w.seed({ intake: true, settings: { summary_morning: "09:00", summary_evening: "off", weekly: "off", weekly_copy: "on" } });
  await w.create("15 декабря в 10 купить хлеб", sun(1, 12));
});

describe("еженедельная копия: когда шлёт", () => {
  it("в воскресенье в «утро» из настроек: файл с копией дел уходит в личку; раньше этого времени — нет", async () => {
    await w.run(sun(8, 8, 59));
    expect(files()).toHaveLength(0);
    const r = await w.run(SUN);
    expect(files()).toHaveLength(1);
    const f = files()[0];
    expect(f.channel).toBe(DM);
    expect(f.name).toBe("meido-2026-11-08.json");
    expect(JSON.parse(f.content).дела.some((d: { название: string }) => d.название.includes("хлеб"))).toBe(true);
    expect(f.body.content).toContain("Копия дел");
    expect(f.body.content).toContain("каждое воскресенье");
    expect(r.notes.join("\n")).toContain("копия дел");
    expect(events("weekly_copy")).toHaveLength(1);
    expect(await metaOf(WEEKLY_COPY_KEY)).toBe("2026-11-08");
  });

  it("тот же файл и те же правила, что у кнопки: без секретов, журнала и ключей", async () => {
    w.d1.sqlite.exec(`INSERT INTO items (kind, title, created_at, source, secret_flag, secret_note) VALUES ('note', 'Пароль от банка', ${SUN}, 'dm', 1, 'банк')`);
    w.d1.sqlite.exec(`INSERT INTO events (at, kind, detail) VALUES (${SUN}, 'ЖУРНАЛ-СОБЫТИЕ', 'не должно попасть')`);
    await w.repo().exec([setMeta("power_key", "power-СЕКРЕТ-111")]);
    await w.run(SUN);
    const text = files()[0].content;
    expect(text).not.toContain("Пароль от банка");
    expect(text).not.toContain("ЖУРНАЛ-СОБЫТИЕ");
    expect(text).not.toContain("СЕКРЕТ-111");
  });

  it("«утро» берётся из настроек: утро в 07:30 — в 07:30", async () => {
    await w.repo().exec([setSetting("summary_morning", "07:30")]);
    await w.run(sun(8, 7, 29));
    expect(files()).toHaveLength(0);
    await w.run(sun(8, 7, 30));
    expect(files()).toHaveLength(1);
  });

  it("утренняя сводка выключена — берём 08:00", async () => {
    await w.repo().exec([setSetting("summary_morning", "off")]);
    await w.run(sun(8, 7, 59));
    expect(files()).toHaveLength(0);
    await w.run(sun(8, 8, 0));
    expect(files()).toHaveLength(1);
  });

  it("не в воскресенье, не в понедельник: во вторник и в субботу — ничего", async () => {
    await w.run(kyiv(2026, 11, 10, 12));
    await w.run(kyiv(2026, 11, 14, 12));
    expect(files()).toHaveLength(0);
  });
});

describe("еженедельная копия: не чаще раза в неделю", () => {
  it("повторные запуски cron в то же воскресенье и в понедельник после него — второго файла нет", async () => {
    await w.run(SUN);
    await w.run(SUN + MINUTE);
    await w.run(SUN + 5 * HOUR);
    await w.run(kyiv(2026, 11, 9, 12));
    expect(files()).toHaveLength(1);
  });

  it("через неделю — новая копия, снова одна", async () => {
    await w.run(SUN);
    await w.run(sun(15, 9, 0));
    await w.run(sun(15, 9, 1));
    expect(files()).toHaveLength(2);
    expect(files()[1].name).toBe("meido-2026-11-15.json");
    expect(await metaOf(WEEKLY_COPY_KEY)).toBe("2026-11-15");
  });
});

describe("еженедельная копия: выключена, отъезд, тихие часы", () => {
  it("выключена в настройках — не шлёт; включили в то же воскресенье — шлёт", async () => {
    await w.repo().exec([setSetting("weekly_copy", "off")]);
    await w.run(SUN);
    await w.run(kyiv(2026, 11, 9, 12));
    expect(files()).toHaveLength(0);
    expect(events("weekly_copy")).toHaveLength(0);
    await w.repo().exec([setSetting("weekly_copy", "on")]);
    await w.run(sun(15, 9, 0));
    expect(files()).toHaveLength(1);
  });

  it("«я в отъезде» — не шлёт; вернулся в понедельник — пропущенное наверстывается", async () => {
    await w.repo().exec([setSetting("away_until", String(kyiv(2026, 11, 9, 6)))]);
    await w.run(SUN);
    await w.run(sun(8, 20, 0));
    expect(files()).toHaveLength(0);
    await w.run(kyiv(2026, 11, 9, 7)); // отъезд кончился; первый запуск только снимает его, потом всё как обычно
    await w.run(kyiv(2026, 11, 9, 7, 5));
    expect(files()).toHaveLength(1);
    expect(files()[0].name).toBe("meido-2026-11-09.json"); // имя — по дню отправки
    expect(await metaOf(WEEKLY_COPY_KEY)).toBe("2026-11-08"); // метка — воскресенье, за которое наверстали
  });

  it("тихие часы: ждёт их конца в тот же день", async () => {
    await w.repo().exec([setSetting("quiet_enabled", "1"), setSetting("quiet_from", "08:00"), setSetting("quiet_to", "11:00")]);
    await w.run(SUN);
    expect(files()).toHaveLength(0);
    await w.run(sun(8, 11, 0));
    expect(files()).toHaveLength(1);
  });
});

describe("еженедельная копия: наверстывание", () => {
  it("воскресенье пропущено (бот не работал) — в понедельник придёт, имя файла по воскресенью-цели; во вторник уже нет", async () => {
    await w.run(kyiv(2026, 11, 9, 14));
    expect(files()).toHaveLength(1);
    expect(files()[0].name).toBe("meido-2026-11-09.json"); // содержимое на момент отправки, дата файла — день создания
    expect(await metaOf(WEEKLY_COPY_KEY)).toBe("2026-11-08");
    await w.run(kyiv(2026, 11, 9, 15));
    expect(files()).toHaveLength(1);
  });

  it("не отправленное до конца понедельника ждёт следующего воскресенья", async () => {
    await w.run(kyiv(2026, 11, 10, 12));
    expect(files()).toHaveLength(0);
    await w.run(sun(15, 9, 0));
    expect(files()).toHaveLength(1);
    expect(await metaOf(WEEKLY_COPY_KEY)).toBe("2026-11-15");
  });
});

describe("еженедельная копия: личка закрыта и другие сбои", () => {
  it("Discord не принял файл (личка закрыта): одна запись в журнале, в ту же неделю больше не пробует, на следующей неделе пробует снова", async () => {
    await w.repo().exec([setSetting("summary_morning", "off")]); // без утренней сводки: сбой Discord достаётся только копии
    w.discord.failPost = { status: 403, times: 100 };
    let attempts = 0;
    const orig = w.discord.postFile.bind(w.discord);
    w.discord.postFile = (...a: Parameters<typeof orig>) => (attempts++, orig(...a));
    const r = await w.run(SUN);
    expect(files()).toHaveLength(0);
    expect(events("weekly_copy_failed")).toHaveLength(1);
    expect(events("weekly_copy_failed")[0].detail).toBe("403");
    expect(events("weekly_copy")).toHaveLength(0);
    expect(r.failed).toBe(0);
    expect(attempts).toBe(1);
    await w.run(SUN + MINUTE);
    await w.run(SUN + 2 * MINUTE);
    await w.run(kyiv(2026, 11, 9, 12));
    expect(events("weekly_copy_failed")).toHaveLength(1);
    expect(attempts).toBe(1); // ни одной новой попытки отправить файл
    w.discord.failPost = null;
    await w.run(sun(15, 9, 0));
    expect(files()).toHaveLength(1);
  });

  it("запуск, которому не хватило подзапросов, ничего не отмечает: копия уйдёт в следующий запуск", async () => {
    await w.run(SUN, {}, 4);
    expect(files()).toHaveLength(0);
    expect(events("weekly_copy_failed")).toHaveLength(0);
    expect(await metaOf(WEEKLY_COPY_KEY)).toBeUndefined();
    await w.run(SUN + MINUTE);
    expect(files()).toHaveLength(1);
  });

  it("временный сбой Discord (500): пробует снова не раньше чем через полчаса, журнал о сбое не пишет; потом отправляет", async () => {
    await w.repo().exec([setSetting("summary_morning", "off")]);
    w.discord.failPost = { status: 500, times: 1 };
    await w.run(SUN);
    expect(files()).toHaveLength(0);
    expect(events("weekly_copy_failed")).toHaveLength(0);
    expect(await metaOf(WEEKLY_COPY_KEY)).toBeUndefined();
    await w.run(SUN + 29 * MINUTE);
    expect(files()).toHaveLength(0);
    await w.run(SUN + 30 * MINUTE);
    expect(files()).toHaveLength(1);
    expect(await metaOf(WEEKLY_COPY_KEY)).toBe("2026-11-08");
  });

  it("известный канал личной переписки берётся из меты без лишнего createDm", async () => {
    await w.repo().exec([setMeta("dm_channel_id", "555")]);
    await w.run(SUN);
    expect(files()[0].channel).toBe("555");
  });
});

describe("еженедельная копия: переключатель в «⋯ Ещё»", () => {
  let seq = 0;
  async function click(custom_id: string): Promise<{ type: number; data?: any }> {
    return (await handleInteraction(
      { id: String(++seq), token: "tok", application_id: "app1", guild_id: "g1", channel_id: "c-other", member: { user: { id: OWNER } }, type: 3, data: { custom_id }, message: { id: "m1" } } as Interaction,
      { repo: w.repo(), api: w.discord, now: SUN, env: {}, defer: () => {} },
    )) as { type: number; data?: any };
  }
  const labels = (m: { components?: any[] }): string[] => (m.components ?? []).flatMap((r: any) => r.components.map((c: any) => String(c.label)));

  it("по умолчанию включена; кнопка в «Ещё» без нового ряда (не больше пяти рядов и пяти кнопок в ряду), текст не длиннее лимита Discord", () => {
    expect(readSettings([]).weeklyCopy).toBe(true);
    expect(readSettings([{ key: "weekly_copy", value: "off" }]).weeklyCopy).toBe(false);
    const m = sectionMessage(readSettings([]), "a", SUN, false);
    expect(labels(m)).toContain("Еженедельная копия: вкл");
    expect(m.content).toContain("Еженедельная копия");
    expect((m.components ?? []).length).toBeLessThanOrEqual(5);
    for (const r of m.components ?? []) expect(r.components.length).toBeLessThanOrEqual(5);
    expect((m.content ?? "").length).toBeLessThanOrEqual(2000);
  });

  it("нажатие выключает и включает обратно", async () => {
    const off = await click("mn:tg:wc:a");
    expect(JSON.stringify(off)).toContain("Еженедельная копия: выкл");
    expect((await w.settings()).weeklyCopy).toBe(false);
    const on = await click("mn:tg:wc:a");
    expect(JSON.stringify(on)).toContain("Еженедельная копия: вкл");
    expect((await w.settings()).weeklyCopy).toBe(true);
  });
});
