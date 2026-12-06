// Точка входа Cloudflare Worker: приём действий из Discord (HTTP) и запуск по расписанию (cron раз в минуту).
import { type CronEnv, FAST_POLL, runCron } from "./cron.ts";
import { Counter, Repo } from "./db/repo.ts";
import { countedApi, createDiscordApi } from "./discord/api.ts";
import { type Interaction, handleInteraction } from "./discord/interactions.ts";
import { verifySignature } from "./discord/verify.ts";
import { handlePower } from "./power.ts";
import { handleSite } from "./web/handler.ts";

import type { AiBinding } from "./llm.ts";

export interface Env {
  DB: D1Database;
  DISCORD_PUBLIC_KEY: string;
  DISCORD_BOT_TOKEN: string;
  DISCORD_APP_ID?: string;
  WATCHDOG_URL?: string;
  OWNER_ID?: string;
  /** пароль сайта-трекера (/site): секрет Cloudflare; нет — сайт выключен */
  SITE_PASSWORD?: string;
  /** Workers AI (привязка [ai] в wrangler.toml) — понимание фраз, шаг 1 языковой модели */
  AI?: AiBinding;
}

/** Предел тела запроса /interactions (байт, до проверки подписи). */
export const INTERACTION_BODY_MAX = 256 * 1024;

const FAIL_REPLY = {
  type: 4,
  data: { content: "Что-то пошло не так. Повторите действие ещё раз.", flags: 64 },
};

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    // Сигнал «свет пропал / появился» от телефона: /power/<ключ>/off и /power/<ключ>/on.
    if (url.pathname.startsWith("/power/")) {
      try {
        return await handlePower(request, {
          repo: new Repo(env.DB, new Counter(1000)),
          api: createDiscordApi(env.DISCORD_BOT_TOKEN),
          now: Date.now(),
          ownerId: env.OWNER_ID ?? null,
        });
      } catch {
        return new Response("error", { status: 500 });
      }
    }
    // Сайт-трекер (аниме и чтение): без пароля отдаёт только форму входа.
    if (url.pathname === "/site" || url.pathname.startsWith("/site/")) {
      try {
        return await handleSite(request, { repo: new Repo(env.DB, new Counter(1000)), now: Date.now(), password: env.SITE_PASSWORD, ownerId: env.OWNER_ID });
      } catch (e) {
        console.error("site error", String(e instanceof Error ? e.message : e).slice(0, 200));
        return new Response("error", { status: 500, headers: { "cache-control": "no-store" } });
      }
    }
    // Снаружи ничего лишнего не показываем.
    if (request.method !== "POST" || url.pathname !== "/interactions") return new Response("ok", { status: url.pathname === "/" ? 200 : 404 });

    // Тело ещё не проверено подписью: огромное не читаем и не подписываем (настоящие запросы Discord — десятки килобайт).
    if (Number(request.headers.get("content-length") ?? 0) > INTERACTION_BODY_MAX) return new Response("payload too large", { status: 413 });
    const body = await request.text();
    if (body.length > INTERACTION_BODY_MAX) return new Response("payload too large", { status: 413 });
    const ok = await verifySignature(
      env.DISCORD_PUBLIC_KEY ?? "",
      request.headers.get("x-signature-ed25519") ?? "",
      request.headers.get("x-signature-timestamp") ?? "",
      body,
    );
    if (!ok) return new Response("bad request signature", { status: 401 });

    let interaction: Interaction;
    try {
      interaction = JSON.parse(body) as Interaction;
    } catch {
      return new Response("bad request", { status: 400 });
    }
    try {
      const repo = new Repo(env.DB, new Counter(1000));
      const api = createDiscordApi(env.DISCORD_BOT_TOKEN);
      const reply = await handleInteraction(interaction, {
        repo,
        api,
        now: Date.now(),
        env: { ownerId: env.OWNER_ID, origin: url.origin, siteOn: !!env.SITE_PASSWORD },
        defer: (p) => ctx.waitUntil(p),
        ai: env.AI,
      });
      return Response.json(reply);
    } catch {
      return Response.json(FAIL_REPLY);
    }
  },

  async scheduled(_event: ScheduledController, env: Env, _ctx: ExecutionContext): Promise<void> {
    // Бесплатный план: 50 подзапросов за запуск — считаем их (D1 и Discord вместе).
    const counter = new Counter(50);
    const repo = new Repo(env.DB, counter);
    const api = countedApi(createDiscordApi(env.DISCORD_BOT_TOKEN), counter);
    const cronEnv: CronEnv = { ownerId: env.OWNER_ID, watchdogUrl: env.WATCHDOG_URL, siteOn: !!env.SITE_PASSWORD };
    // await, а не ctx.waitUntil: запуск живёт до ~55 с (быстрый опрос приёма, FAST_POLL). Для scheduled документация даёт 15 минут
    // на сам обработчик; «30 секунд после возврата» (waitUntil) описаны только для HTTP — на них не полагаемся.
    await runCron({ repo, api, now: Date.now(), env: cronEnv, ai: env.AI, fastPoll: FAST_POLL, log: (line) => console.log(line) });
  },
};
