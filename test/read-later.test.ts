// «Прочитать позже»: ссылка без времени в канале «бот» -> дело-ссылка с названием страницы и один вопрос «когда прочитать?»
// (вечером / в субботу / просто сохранить). Выдуманные адреса и страницы.
import { beforeEach, describe, expect, it } from "vitest";
import { createFromText } from "../src/intake.ts";
import { type Interaction, handleInteraction } from "../src/discord/interactions.ts";
import { domainOf, fetchPageTitle, findLink, readLaterLink, titleFromHtml } from "../src/readLater.ts";
import { quickDue } from "../src/time/quick.ts";
import { NOW, TZ, kyiv } from "./helpers.ts";
import { CH_BOT, CH_REMIND, OWNER, World } from "./world.ts";

const MINUTE = 60_000;
const OPTS = { now: NOW, tz: TZ };
const URL1 = "https://example.com/blog/dolgie-pisma?utm=1";
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>  Долгие   письма &amp; ленивые дела &#8212; блог </title></head><body>x</body></html>`;

let w: World;
let pending: Promise<unknown>[];
let seq = 0;

async function click(custom_id: string, now = NOW): Promise<{ type: number; data?: any }> {
  const r = await handleInteraction(
    { id: String(++seq), token: "tok", application_id: "app1", guild_id: "g1", channel_id: "c-other", member: { user: { id: OWNER } }, type: 3, data: { custom_id }, message: { id: "m1" } } as Interaction,
    { repo: w.repo(), api: w.discord, now, env: {}, defer: (p) => void pending.push(p) },
  );
  await Promise.all(pending.splice(0));
  return r as { type: number; data?: any };
}
const fetchOf = (pages: Record<string, string | null>): typeof fetch =>
  (async (u: unknown) => {
    const html = pages[String(u)];
    if (html === undefined || html === null) return new Response("down", { status: 503 });
    return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  }) as unknown as typeof fetch;

beforeEach(async () => {
  w = new World();
  pending = [];
  await w.seed({ intake: true });
});

describe("ссылка в тексте", () => {
  it("одна ссылка и остальной текст; знаки на конце и скобки <…> не в адресе", () => {
    expect(findLink(`глянуть ${URL1}.`)).toEqual({ url: URL1, rest: "глянуть" });
    expect(findLink(`<${URL1}>`)).toEqual({ url: URL1, rest: "" });
    expect(findLink("(https://example.com/a)")).toEqual({ url: "https://example.com/a", rest: "" });
  });
  it("нет ссылки, две ссылки, не адрес — не ссылка", () => {
    expect(findLink("просто текст")).toBeNull();
    expect(findLink("https://a.example.com/x и https://b.example.com/y")).toBeNull();
    expect(findLink("http://localhost")).toBeNull();
  });
  it("со временем, повтором или таймером — обычное дело; комментарий без времени — «на потом»", () => {
    expect(readLaterLink(`завтра в 10 прочитать ${URL1}`, OPTS)).toBeNull();
    expect(readLaterLink(`каждый день в 9:00 ${URL1}`, OPTS)).toBeNull();
    expect(readLaterLink(`каждые 20 минут ${URL1}`, OPTS)).toBeNull();
    expect(readLaterLink(`интересная статья ${URL1}`, OPTS)?.rest).toBe("интересная статья");
    expect(readLaterLink(`${"очень длинно ".repeat(30)} ${URL1}`, OPTS)).toBeNull();
  });
  it("домен без www", () => {
    expect(domainOf("https://www.example.com/a")).toBe("example.com");
  });
});

describe("название страницы", () => {
  it("title с пробелами и символами HTML; og:title главнее", () => {
    expect(titleFromHtml(PAGE)).toBe("Долгие письма & ленивые дела — блог");
    expect(titleFromHtml(`<head><title>Старое</title><meta property="og:title" content="Новое &quot;имя&quot;"></head>`)).toBe('Новое "имя"');
    expect(titleFromHtml("<html>без названия</html>")).toBeNull();
    expect(titleFromHtml("<title>   </title>")).toBeNull();
  });
  it("длинное название обрезается", () => {
    expect(titleFromHtml(`<title>${"а".repeat(400)}</title>`)!.length).toBeLessThanOrEqual(150);
  });
  it("запрос: успех; не 200, не HTML, сбой сети, адрес-число — null", async () => {
    expect(await fetchPageTitle(fetchOf({ [URL1]: PAGE }), URL1)).toBe("Долгие письма & ленивые дела — блог");
    expect(await fetchPageTitle(fetchOf({}), URL1)).toBeNull();
    const pdf = (async () => new Response("%PDF", { headers: { "content-type": "application/pdf" } })) as unknown as typeof fetch;
    expect(await fetchPageTitle(pdf, URL1)).toBeNull();
    const boom = (async () => {
      throw new Error("net");
    }) as unknown as typeof fetch;
    expect(await fetchPageTitle(boom, URL1)).toBeNull();
    let called = 0;
    const spy = (async () => (called++, new Response(PAGE))) as unknown as typeof fetch;
    expect(await fetchPageTitle(spy, "http://192.168.0.1/admin")).toBeNull();
    expect(await fetchPageTitle(spy, "http://localhost/x")).toBeNull();
    expect(await fetchPageTitle(spy, "https://mangalib.me/ru/manga/1--neizvestno")).toBeNull(); // сайты чтения бот не открывает
    expect(called).toBe(0);
  });
  it("долго молчащая страница не держит бота: обрыв по времени", async () => {
    const hang = ((_u: unknown, init: RequestInit) =>
      new Promise((_res, rej) => {
        init.signal?.addEventListener("abort", () => rej(new Error("abort")));
      })) as unknown as typeof fetch;
    const t0 = Date.now();
    expect(await fetchPageTitle(hang, URL1, 50)).toBeNull();
    expect(Date.now() - t0).toBeLessThan(1000);
  });
  it("читает только начало страницы: огромное тело не нужно целиком", async () => {
    const big = `<title>Раннее название</title>${"x".repeat(5_000_000)}`;
    expect(await fetchPageTitle(fetchOf({ [URL1]: big }), URL1)).toBe("Раннее название");
  });
});

describe("создание дела-ссылки", () => {
  const ctx = (fetchFn?: typeof fetch) => ({ repo: w.repo(), now: NOW, fetchFn });

  it("название страницы, вид «ссылка», ссылка в пояснении, черновик и три кнопки; адреса в сообщении нет", async () => {
    const s = await w.settings();
    const r = await createFromText({ ...ctx(fetchOf({ [URL1]: PAGE })), settings: s }, URL1, "channel");
    expect(r.kind).toBe("created");
    if (r.kind !== "created") return;
    expect(r.draft).toBe(true);
    const item = w.d1.q<Record<string, unknown>>("SELECT kind, title, body, source FROM items")[0];
    expect(item).toEqual({ kind: "link", title: "Долгие письма & ленивые дела — блог", body: URL1, source: "channel" });
    expect(w.d1.q("SELECT state FROM occurrences")).toEqual([{ state: "draft" }]);
    const m = r.message;
    expect(m.content).toContain("когда прочитать?");
    expect(m.content).toContain("Долгие письма");
    expect(m.content).toContain("example.com");
    expect(m.content).not.toContain("https://");
    const btns = m.components!.flatMap((x) => x.components) as { label: string; custom_id: string }[];
    expect(btns.map((b) => b.label)).toEqual(["Вечером", "В субботу", "Просто сохранить"]);
    expect(btns.map((b) => b.custom_id)).toEqual([`when:${r.occId}:eve`, `when:${r.occId}:sat`, `nosd:${r.occId}`]);
  });

  it("страница не открылась: название — домен; с комментарием — комментарий", async () => {
    const s = await w.settings();
    await createFromText({ ...ctx(fetchOf({})), settings: s }, "https://www.example.org/x/y", "channel");
    await createFromText({ ...ctx(fetchOf({})), settings: s }, "прочитать про налоги https://www.example.org/n", "channel");
    expect(w.d1.q("SELECT title, body FROM items ORDER BY id")).toEqual([
      { title: "example.org", body: "https://www.example.org/x/y" },
      { title: "прочитать про налоги", body: "https://www.example.org/n" },
    ]);
  });

  it("и название страницы, и комментарий: название страницы в заголовке, комментарий в пояснении над ссылкой", async () => {
    const s = await w.settings();
    await createFromText({ ...ctx(fetchOf({ [URL1]: PAGE })), settings: s }, `для отпуска ${URL1}`, "channel");
    expect(w.d1.q<{ body: string }>("SELECT body FROM items")[0].body).toBe(`для отпуска\n${URL1}`);
  });

  it("без запроса страниц (slash, меню): название — домен, дело всё равно создаётся", async () => {
    const s = await w.settings();
    await createFromText({ ...ctx(undefined), settings: s }, URL1, "slash");
    expect(w.d1.q("SELECT kind, title FROM items")).toEqual([{ kind: "link", title: "example.com" }]);
  });

  it("со временем — обычное напоминание со ссылкой в названии; /every со ссылкой — не «ссылка на потом»", async () => {
    const s = await w.settings();
    const r = await createFromText({ ...ctx(fetchOf({ [URL1]: PAGE })), settings: s }, `завтра в 10 прочитать ${URL1}`, "channel");
    expect(r.kind === "created" && !r.draft).toBe(true);
    expect(w.d1.q("SELECT kind FROM items")).toEqual([{ kind: "reminder" }]);
    const e = await createFromText({ ...ctx(), settings: s }, URL1, "slash", { requireRecurring: true });
    expect(e.kind).toBe("not_recurring");
  });

  it("секрет в адресе не сохраняется", async () => {
    const s = await w.settings();
    const r = await createFromText({ ...ctx(fetchOf({})), settings: s }, "https://example.com/?k=ghp_abcdefghijklmnopqrstuvwxyz0123456789", "channel");
    expect(r.kind).toBe("secret");
    expect(w.d1.q("SELECT 1 FROM items")).toHaveLength(0);
  });
});

describe("кнопки вопроса", () => {
  async function made(): Promise<number> {
    const s = await w.settings();
    const r = await createFromText({ repo: w.repo(), settings: s, now: NOW, fetchFn: fetchOf({ [URL1]: PAGE }) }, URL1, "channel");
    if (r.kind !== "created") throw new Error("нет");
    return r.occId;
  }

  it("«Вечером»: сегодня в 19:00", async () => {
    const occ = await made();
    const r = await click(`when:${occ}:eve`);
    expect(r.data.content).toContain("Долгие письма");
    expect(w.d1.q<{ due_at: number; state: string }>("SELECT due_at, state FROM occurrences")[0]).toEqual({ due_at: kyiv(2026, 11, 7, 19, 0), state: "planned" });
  });

  it("«В субботу»: следующая суббота утром (сегодня суббота, утро прошло)", async () => {
    const occ = await made();
    await click(`when:${occ}:sat`);
    expect(w.d1.q<{ due_at: number }>("SELECT due_at FROM occurrences")[0].due_at).toBe(kyiv(2026, 11, 14, 9, 0));
  });

  it("«Просто сохранить»: остаётся без срока", async () => {
    const occ = await made();
    const r = await click(`nosd:${occ}`);
    expect(r.data.content).toContain("Сохранено без срока");
    expect(w.d1.q("SELECT state FROM occurrences")).toEqual([{ state: "draft" }]);
  });

  it("«В субботу» считается от дня недели: пн, суббота до и после утра, воскресенье", () => {
    expect(quickDue("sat", kyiv(2026, 11, 9, 12, 0), TZ)).toBe(kyiv(2026, 11, 14, 9, 0)); // понедельник
    expect(quickDue("sat", kyiv(2026, 11, 7, 7, 0), TZ)).toBe(kyiv(2026, 11, 7, 9, 0)); // суббота рано
    expect(quickDue("sat", kyiv(2026, 11, 7, 12, 0), TZ)).toBe(kyiv(2026, 11, 14, 9, 0)); // суббота после утра
    expect(quickDue("sat", kyiv(2026, 11, 8, 12, 0), TZ)).toBe(kyiv(2026, 11, 14, 9, 0)); // воскресенье
  });
});

describe("в канале «бот» (cron)", () => {
  it("ссылка -> вопрос; страницу запросили один раз; потом напоминание приносит ссылку", async () => {
    w.pages[URL1] = PAGE;
    await w.run(NOW);
    w.discord.say(CH_BOT, OWNER, URL1);
    const r = await w.run(NOW + MINUTE);
    expect(r.intake).toBe(1);
    expect(w.pageFetches).toEqual([URL1]);
    const ask = w.discord.live(CH_BOT)[0];
    expect(ask.body.content).toContain("когда прочитать?");
    await click(`when:${w.d1.q<{ id: number }>("SELECT id FROM occurrences")[0].id}:eve`, NOW + MINUTE);
    await w.run(kyiv(2026, 11, 7, 19, 1));
    const fired = w.discord.live(CH_REMIND).map((p) => p.body.content ?? "").join("\n");
    expect(fired).toContain(URL1);
    expect(fired).toContain("Долгие письма");
  });

  it("страница не отвечает: дело всё равно создано, название — домен, запуск укладывается в бюджет подзапросов", async () => {
    w.pages[URL1] = null;
    await w.run(NOW);
    w.discord.say(CH_BOT, OWNER, URL1);
    const r = await w.run(NOW + MINUTE);
    expect(r.intake).toBe(1);
    expect(w.d1.q("SELECT kind, title FROM items")).toEqual([{ kind: "link", title: "example.com" }]);
  });

  it("обычный текст без ссылки идёт прежним путём", async () => {
    await w.run(NOW);
    w.discord.say(CH_BOT, OWNER, "позвонить в налоговую");
    await w.run(NOW + MINUTE);
    expect(w.d1.q("SELECT kind FROM items")).toEqual([{ kind: "reminder" }]);
    expect(w.pageFetches).toEqual([]);
  });
});
