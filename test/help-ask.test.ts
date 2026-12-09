// M1 разбора простоты (решение владельца 2026-12-09): «помощь» и «что ты умеешь» обычным текстом в канале «бот» — короткая подсказка
// (пять команд и три примера), без новой команды; пример фразы и строка про Хару в ответе /setup; ссылка на сайт в /settings.
import { beforeEach, describe, expect, it } from "vitest";
import { setMeta } from "../src/db/repo.ts";
import { COMMANDS } from "../src/discord/commands.ts";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { settingsHomeMessage } from "../src/discord/menu.ts";
import { HELP_TEXT, isHelpQuestion } from "../src/helpAsk.ts";
import { readSettings } from "../src/settings.ts";
import { MINUTE } from "../src/time/tz.ts";
import { kyiv } from "./helpers.ts";
import { CH_BOT, OWNER, World } from "./world.ts";

describe("isHelpQuestion: какие фразы узнаём", () => {
  it.each(["помощь", "Помощь!", "что ты умеешь", "Что ты умеешь?", "что умеешь", "Хару, что ты умеешь", "бот помощь", "help", "хелп", "помоги", "как пользоваться", "что ты умеешь делать", "справка", "команды"])(
    "«%s» — просьба о помощи",
    (t) => expect(isHelpQuestion(t)).toBe(true),
  );

  it.each([
    "помощь маме завтра в 10",
    "купить помощь",
    "позвонить, что ты умеешь",
    "помощь 2",
    "что со светом",
    "привет",
    "",
    "   ",
    "помощь ".repeat(12),
    "завтра помощь",
  ])("«%s» — не просьба (остаётся делом или другим вопросом)", (t) => expect(isHelpQuestion(t)).toBe(false));
});

describe("текст подсказки", () => {
  it("пять команд и три примера, «Meido» латиницей, помещается в сообщение Discord", () => {
    const shown = COMMANDS.filter((c) => c.type === 1 && c.name !== "setup").map((c) => `/${c.name}`);
    expect(shown).toHaveLength(5);
    for (const name of shown) expect(HELP_TEXT).toContain(name);
    expect(HELP_TEXT.split("\n").filter((l) => l.startsWith("• "))).toHaveLength(3);
    expect(HELP_TEXT).toContain("Meido");
    expect(HELP_TEXT).not.toContain("Мэйдо");
    expect(HELP_TEXT.length).toBeLessThan(2000);
  });
});

const D0 = kyiv(2026, 12, 9, 12, 0);
let w: World;
const replies = () => w.discord.posted.filter((p) => p.channel === CH_BOT);

describe("cron: «помощь» вместо дела", () => {
  beforeEach(async () => {
    w = new World();
    await w.seed({ intake: true, settings: { summary_morning: "off", summary_evening: "off", weekly: "off" } });
    await w.run(D0); // первый запуск запоминает конец канала
  });

  it.each(["помощь", "что ты умеешь"])("«%s» — подсказка с кнопкой «Это было дело», дело не заводится", async (t) => {
    w.discord.say(CH_BOT, OWNER, t);
    await w.run(D0 + MINUTE);
    expect(replies()).toHaveLength(1);
    expect(replies()[0].body.content).toBe(HELP_TEXT);
    expect((replies()[0].body.components![0].components[0] as { label: string }).label).toBe("Это было дело");
    expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(0);
  });

  it("обычное дело со словом «помощь» остаётся делом", async () => {
    w.discord.say(CH_BOT, OWNER, "завтра в 10 помощь маме");
    await w.run(D0 + MINUTE);
    expect(w.d1.q("SELECT title FROM items")).toHaveLength(1);
    expect(replies().map((r) => r.body.content).join("\n")).not.toContain("Meido — что я умею");
  });
});

describe("/setup: пример фразы и строка про Хару", () => {
  it("ответ с примером «завтра в 10 купить хлеб», словом «помощь» и одной строкой про Хару", async () => {
    const world = new World();
    await world.seed({});
    const pending: Promise<unknown>[] = [];
    await handleInteraction(
      { id: "1", token: "tok", application_id: "app1", guild_id: "g1", channel_id: CH_BOT, member: { user: { id: OWNER } }, type: 2, data: { name: "setup", type: 1, options: [] } } as Interaction,
      { repo: world.repo(), api: world.discord, now: D0, env: {}, defer: (p) => void pending.push(p) },
    );
    await Promise.all(pending);
    const edits = JSON.stringify(world.discord.originals);
    expect(edits).toContain("завтра в 10 купить хлеб");
    expect(edits).toContain("помощь");
    expect(edits).toContain("Хару — горничная, которая говорит за Meido");
  });
});

describe("/settings: самое нужное и ссылка на сайт", () => {
  const s = readSettings([]);
  const flat = (b: { components?: { components: any[] }[] }) => (b.components ?? []).flatMap((r) => r.components);

  it("со ссылкой — кнопка-ссылка на вкладку «⚙» первой; без неё — подсказка «ссылка на настройки»", () => {
    const withLink = settingsHomeMessage(s, D0, "https://x.workers.dev/site#settings");
    expect(flat(withLink)[0]).toMatchObject({ style: 5, label: "🌐 Настройки на сайте", url: "https://x.workers.dev/site#settings" });
    expect(flat(withLink).map((c) => c.custom_id)).toEqual([undefined, "mn:s:q", "mn:s:a", "mn:home"]);
    const without = settingsHomeMessage(s, D0);
    expect(flat(without).map((c) => c.custom_id)).toEqual(["mn:s:q", "mn:s:a", "mn:home"]);
    expect(without.content).toContain("ссылка на настройки");
  });

  it("команда /settings даёт ссылку, когда сайт включён и адрес бота известен", async () => {
    const world = new World();
    await world.seed({});
    await world.repo().exec([setMeta("public_origin", "https://meido.example.workers.dev")]);
    const r = (await handleInteraction(
      { id: "2", token: "tok", application_id: "app1", guild_id: "g1", channel_id: CH_BOT, member: { user: { id: OWNER } }, type: 2, data: { name: "settings", type: 1, options: [] } } as Interaction,
      { repo: world.repo(), api: world.discord, now: D0, env: { siteOn: true, origin: "https://meido.example.workers.dev" }, defer: () => undefined },
    )) as { data: { components: { components: any[] }[] } };
    expect(r.data.components[0].components[0]).toMatchObject({ style: 5, url: "https://meido.example.workers.dev/site#settings" });
  });
});
