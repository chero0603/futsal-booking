// Workers の入口。環境変数はここで 1 回だけ検査し、アプリの合成（src/app.ts の handle）には検査済みの設定と秘密だけを渡す（src/config.ts）
import { createLogger } from "./infra/log.ts";
import { handle } from "./app.ts";
import { type Env, loadBindings } from "./config.ts";
import { CSP_BASE, SECURITY_HEADERS } from "./http/headers.ts";
import { cleanupIcons } from "./infra/icons.ts";
import { cleanup } from "./infra/db/cleanup.ts";
import { recordCourtDays } from "./infra/db/court-days.ts";
import { dispatch, EVERY_MINUTE } from "./infra/notification-outbox.ts";
import { enqueueReminders } from "./infra/reminders.ts";
import { senderOf } from "./infra/sender.ts";

export default {
  fetch: (req, env, ctx) => {
    const log = createLogger("http");
    const bindings = loadBindings(env, req);
    if (bindings) return handle(req, bindings, ctx, log);
    log.emit({ event: "config.invalid" });
    // 設定を読めないので HSTS は付けない（BASE_URL が https かどうか分からないため）
    return new Response("エラーが発生しました。時間をおいて、もう一度お試しください。", {
      status: 500,
      headers: {
        ...SECURITY_HEADERS,
        "Content-Security-Policy": CSP_BASE,
        "Cache-Control": "no-store",
        "content-type": "text/plain; charset=utf-8",
      },
    });
  },
  scheduled: (controller, env, ctx) => {
    const log = createLogger("cron");
    if (controller.cron === "23 18 * * *") {
      ctx.waitUntil(
        Promise.all([cleanup(env.DB), cleanupIcons(env.DB, env.ICONS, new Date())]).catch(() => {
          log.emit({ event: "cleanup.failed" });
          throw new Error("cleanup.failed");
        }),
      );
      // 控えられなければ、次の日に補う
      ctx.waitUntil(
        recordCourtDays(env.DB, new Date(controller.scheduledTime)).catch(() => {
          log.emit({ event: "court_day.record_failed" });
          throw new Error("court_day.record_failed");
        }),
      );
    }
    if (controller.cron === "* * * * *") {
      const bindings = loadBindings(env);
      if (!bindings) return log.emit({ event: "config.invalid" });
      const { config, secrets } = bindings;
      // お知らせを入れられなくても、ほかのメールは送る
      ctx.waitUntil(
        enqueueReminders(env.DB, config, new Date(controller.scheduledTime))
          .catch(() => log.emit({ event: "notification.enqueue_failed" }))
          .then(() => dispatch(env.DB, senderOf(config, secrets), log, EVERY_MINUTE)),
      );
    }
  },
} satisfies ExportedHandler<Env>;
