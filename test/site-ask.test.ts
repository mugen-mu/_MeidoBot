// Ссылка на сайт со списками: просьба обычным текстом в канале «бот» («ссылка на список аниме», «где мой список», «сайт») и кнопка в «⋯ Ещё».
import { beforeEach, describe, expect, it } from "vitest";
import { setMeta } from "../src/db/repo.ts";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { moreMessage } from "../src/discord/menu.ts";
import { isSiteQuestion, siteAskMessage, siteTabOf, siteUrl } from "../src/siteAsk.ts";
import { parseTasksQuestion } from "../src/tasksAsk.ts";
import { isLightQuestion } from "../src/lightAsk.ts";
import { MINUTE } from "../src/time/tz.ts";
import { kyiv } from "./helpers.ts";
import { CH_BOT, OWNER, World } from "./world.ts";

describe("просьба дать ссылку: какие фразы узнаём", () => {
  it.each([
    "ссылка на список аниме",
    "Ссылка на список аниме!",
    "дай ссылку на сайт",
    "дай ссылку",
    "бот, ссылку на список",
    "ссылка на мой список",
    "ссылка на страничку",
    "ссылка на страницу со списком",
    "сайт",
    "Сайт?",
    "где сайт",
    "где мой сайт",
    "где мой список",
    "где мой список аниме",
    "где список манги",
    "где мои списки",
    "где трекер",
    "покажи сайт со списком аниме",
    "пришли ссылку на список чтения",
    "где мой список ранобэ",
    "ссылка на дела",
    "ссылка на задачи",
    "дай ссылку на сайт с делами",
    "где мои дела",
    "где мои задачи",
    "где список дел",
    "сайт с делами",
  ])("«%s» — просьба о ссылке", (t) => {
    expect(isSiteQuestion(t)).toBe(true);
  });

  it.each([
    "ссылка", // одно слабое слово — не вопрос
    "список",
    "мой список",
    "какие у меня дела",
    "мои дела",
    "дела",
    "что у меня горит",
    "что я смотрю",
    "что я читаю",
    "что вышло нового",
    "сделать сайт для мамы",
    "сайт завтра в 10:00 проверить",
    "оплатить сайт",
    "отправить ссылку Ивану",
    "ссылка на оплату света",
    "дай ссылку на фильм вечером в 19:00",
    "что со светом",
    "где мой пароль",
    "привет",
  ])("«%s» — не просьба о ссылке (остаётся делом или другим вопросом)", (t) => {
    expect(isSiteQuestion(t)).toBe(false);
  });

  it("не отнимает фразы у других вопросов: дела, свет", () => {
    expect(parseTasksQuestion("какие у меня дела")).toBe("all");
    expect(parseTasksQuestion("мой список")).toBe("all");
    expect(isLightQuestion("что со светом")).toBe(true);
    expect(isSiteQuestion("что со светом")).toBe(false);
  });

  it("длинное сообщение и сообщение с цифрами — не вопрос", () => {
    expect(isSiteQuestion("ссылка на список аниме ".repeat(5))).toBe(false);
    expect(isSiteQuestion("сайт 2")).toBe(false);
  });
});

describe("siteAskMessage: ответ", () => {
  it("со ссылкой: адрес в тексте (без предпросмотра) и кнопка-ссылка, плюс «Это было дело»", () => {
    const m = siteAskMessage("https://meido.example.workers.dev/site", true, "где мой список");
    expect(m.content).toContain("<https://meido.example.workers.dev/site>");
    const [link, miss] = m.components![0].components as any[];
    expect(link).toMatchObject({ type: 2, style: 5, label: "🌐 Список на сайте", url: "https://meido.example.workers.dev/site" });
    expect(link.custom_id).toBeUndefined();
    expect(miss).toMatchObject({ label: "Это было дело", custom_id: "ldo:где мой список" });
    expect(m.content).not.toMatch(/парол[ьяю]\s*[:—-]/i); // самого пароля в ответе нет
  });

  it("вкладка по просьбе: «ссылка на дела» ведёт на дела, «на список аниме» — на аниме; без уточнения — без вкладки", () => {
    expect(siteTabOf("ссылка на дела")).toBe("tasks");
    expect(siteTabOf("где мои задачи")).toBe("tasks");
    expect(siteTabOf("ссылка на список аниме")).toBe("anime");
    expect(siteTabOf("где список манги")).toBe("manga");
    expect(siteTabOf("где мой список ранобэ")).toBe("ranobe");
    expect(siteTabOf("ссылка на настройки")).toBe("settings");
    expect(isSiteQuestion("ссылка на настройки")).toBe(true);
    expect(isSiteQuestion("где настройки на сайте")).toBe(true);
    expect(isSiteQuestion("настройки")).toBe(false); // одно слово без «ссылка» или «сайт» — не просьба
    const st = siteAskMessage("https://x.workers.dev/site", true, "ссылка на настройки");
    expect(st.content).toContain("<https://x.workers.dev/site#settings>");
    expect((st.components![0].components[0] as any).label).toBe("🌐 Настройки на сайте");
    expect(siteTabOf("где мой список")).toBeNull();
    expect(siteTabOf("сайт")).toBeNull();
    const t = siteAskMessage("https://x.workers.dev/site", true, "ссылка на дела");
    expect(t.content).toContain("<https://x.workers.dev/site#tasks>");
    expect((t.components![0].components[0] as any).url).toBe("https://x.workers.dev/site#tasks");
    expect((t.components![0].components[0] as any).label).toBe("🌐 Дела на сайте");
    expect((siteAskMessage("https://x.workers.dev/site", true, "ссылка на список аниме").components![0].components[0] as any).url).toBe("https://x.workers.dev/site#anime");
    expect((siteAskMessage("https://x.workers.dev/site", true, "сайт").components![0].components[0] as any).url).toBe("https://x.workers.dev/site");
  });

  it("пароль на сайте не задан — честно говорим; адреса ещё нет — тоже", () => {
    expect(siteAskMessage("https://x/site", false, "сайт").content).toContain("ещё не включён");
    expect(siteAskMessage(null, true, "сайт").content).toContain("пока не знаю");
    expect(siteAskMessage(null, true, "сайт").components![0].components).toHaveLength(1);
  });

  it("адрес сайта — адрес Worker + /site, без двойной косой", () => {
    expect(siteUrl("https://a.workers.dev")).toBe("https://a.workers.dev/site");
    expect(siteUrl("https://a.workers.dev/")).toBe("https://a.workers.dev/site");
  });
});

const D0 = kyiv(2026, 11, 29, 12, 0);
let w: World;
const replies = () => w.discord.posted.filter((p) => p.channel === CH_BOT);
async function say(text: string, env: { siteOn?: boolean } = { siteOn: true }, at = D0 + MINUTE): Promise<void> {
  w.discord.say(CH_BOT, OWNER, text);
  await w.run(at, env);
}

describe("cron: ссылка вместо дела", () => {
  beforeEach(async () => {
    w = new World();
    await w.seed({ intake: true, settings: { summary_morning: "off", summary_evening: "off", weekly: "off" } });
    await w.repo().exec([setMeta("public_origin", "https://meido.example.workers.dev")]);
    await w.run(D0); // первый запуск запоминает конец канала
  });

  it("«ссылка на список аниме» — ссылка на /site, дело не заводится", async () => {
    await say("ссылка на список аниме");
    expect(replies()).toHaveLength(1);
    expect(replies()[0].body.content).toContain("<https://meido.example.workers.dev/site#anime>");
    expect((replies()[0].body.components![0].components[0] as any).url).toBe("https://meido.example.workers.dev/site#anime");
    expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(0);
  });

  it("«ссылка на дела» — ссылка сразу на вкладку «Дела», дело не заводится", async () => {
    await say("ссылка на дела");
    expect(replies().at(-1)?.body.content).toContain("<https://meido.example.workers.dev/site#tasks>");
    expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(0);
  });

  it.each(["где мой список", "сайт", "дай ссылку на сайт"])("«%s» — тоже", async (t) => {
    await say(t);
    expect(replies().at(-1)?.body.content).toContain("/site>");
    expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(0);
  });

  it("пароль на сайте не задан — бот говорит, что сайт не включён, ссылку не даёт", async () => {
    await say("сайт", {});
    expect(replies().at(-1)?.body.content).toContain("ещё не включён");
    expect(replies().at(-1)?.body.content).not.toContain("/site>");
  });

  it("адрес бота не запомнен — просит нажать любую кнопку", async () => {
    await w.repo().exec([{ sql: "DELETE FROM meta WHERE key = 'public_origin'", params: [] }]);
    await say("сайт");
    expect(replies().at(-1)?.body.content).toContain("пока не знаю");
  });

  it("обычное дело со словом «сайт» остаётся делом", async () => {
    await say("сделать сайт для мамы завтра в 10:00");
    expect(w.d1.q("SELECT title FROM items")).toHaveLength(1);
    expect(replies().map((r) => r.body.content).join("\n")).not.toContain("/site>");
  });
});

describe("«⋯ Ещё»: кнопка «🌐 Список на сайте»", () => {
  const flat = (b: { components?: { components: any[] }[] }) => (b.components ?? []).flatMap((r) => r.components);

  it("есть, когда ссылка известна (кнопка-ссылка); нет — когда пароль не задан; остальные кнопки на месте", () => {
    const withLink = flat(moreMessage("mn", 0, "https://meido.example.workers.dev/site"));
    const link = withLink.find((c) => c.style === 5);
    expect(link).toMatchObject({ label: "🌐 Список на сайте", url: "https://meido.example.workers.dev/site" });
    expect(link.custom_id).toBeUndefined();
    const without = flat(moreMessage("mn", 0));
    expect(without.some((c) => c.style === 5)).toBe(false);
    expect(withLink.filter((c) => c.style !== 5).map((c) => c.custom_id)).toEqual(without.map((c) => c.custom_id));
  });

  it("не больше пяти кнопок в ряду, даже с «Заморожено»", () => {
    for (const row of moreMessage("mn", 3, "https://x/site").components!) expect(row.components.length).toBeLessThanOrEqual(5);
  });

  it("нажатие «⋯ Ещё» в Discord: ссылка есть при включённом сайте и адресе; без пароля — нет", async () => {
    w = new World();
    await w.seed({ intake: true });
    const press = async (env: Record<string, unknown>) => {
      const r = await handleInteraction(
        { id: "1", token: "t", application_id: "a", guild_id: "g", channel_id: "c", member: { user: { id: OWNER } }, type: 3, message: { id: "m" }, data: { custom_id: "mn:more" } } as Interaction,
        { repo: w.repo(), api: w.discord, now: D0, env: env as any, defer: () => {} },
      );
      return flat((r as any).data);
    };
    const on = await press({ origin: "https://meido.example.workers.dev", siteOn: true });
    expect(on.find((c) => c.style === 5)?.url).toBe("https://meido.example.workers.dev/site");
    const off = await press({ origin: "https://meido.example.workers.dev" });
    expect(off.some((c) => c.style === 5)).toBe(false);
  });
});
