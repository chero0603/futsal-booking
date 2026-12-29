// Workers の入口。環境変数はここで 1 回だけ検査し、アプリの合成（src/app.ts の handle）には検査済みの設定と秘密だけを渡す（src/config.ts）
import { createLogger } from "./infra/log.ts";
import { handle } from "./app.ts";
import { type Env, loadBindings } from "./config.ts";
import { dateOf } from "./domain/jst.ts";
import { eraseLine, staffLine } from "./domain/retention.ts";
import { CSP_BASE, SECURITY_HEADERS } from "./http/headers.ts";
import { cleanupIcons } from "./infra/icons.ts";
import { cleanup } from "./infra/db/cleanup.ts";
import { eraseCustomers, eraseStaff } from "./infra/db/retention.ts";
import { recordCourtDays } from "./infra/db/court-days.ts";
import { dispatch, EVERY_MINUTE } from "./infra/notification-outbox.ts";
import { enqueueReminders } from "./infra/reminders.ts";
import { senderOf } from "./infra/sender.ts";
import { sweepMembers } from "./infra/unused-members.ts";
import { enqueueWeeklyMails } from "./infra/weekly-mails.ts";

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
      const now = new Date(controller.scheduledTime);
      const config = loadBindings(env)?.config;
      const failed =
        (
          event:
            | "cleanup.failed"
            | "court_day.record_failed"
            | "member.sweep_failed"
            | "customer.erase_failed"
            | "staff.erase_failed",
        ) =>
        () => {
          log.emit({ event });
          throw new Error(event);
        };
      const cleaned = cleanup(env.DB).catch(failed("cleanup.failed"));
      // 控えられなければ、次の日に補う
      const recorded = recordCourtDays(env.DB, now).catch(failed("court_day.record_failed"));
      const swept = Promise.allSettled([cleaned, recorded])
        .then(() => config && sweepMembers(env.DB, config, now, log.emit))
        .catch(failed("member.sweep_failed"));
      // 消した会員の画像も同じ回で消えるように、会員の削除を終えてから行う（削除が失敗しても行う）
      const icons = Promise.allSettled([swept])
        .then(() => cleanupIcons(env.DB, env.ICONS, new Date()))
        .catch(failed("cleanup.failed"));
      for (const work of [cleaned, recorded, swept, icons]) ctx.waitUntil(work);
      // 期限を過ぎたお客さんの情報と、続けて、外れたスタッフ・使えない招待・停止した管理者の情報を消す。途中で止められても（CPU の上限
      // など）、ほかの処理が済んでいるように、終わるのを待ってから始める。消し残しは、次の日に選び直す
      const mode = config?.autoErase ?? "off";
      if (mode === "off") return;
      const customers = Promise.allSettled([icons])
        .then(() => eraseCustomers(env.DB, mode, eraseLine(dateOf(now)), log.emit))
        .catch(failed("customer.erase_failed"));
      const staff = Promise.allSettled([customers])
        .then(() => eraseStaff(env.DB, mode, staffLine(now), log.emit))
        .catch(failed("staff.erase_failed"));
      for (const work of [customers, staff]) ctx.waitUntil(work);
    }
    if (controller.cron === "* * * * *") {
      const bindings = loadBindings(env);
      if (!bindings) return log.emit({ event: "config.invalid" });
      const { config, secrets } = bindings;
      const now = new Date(controller.scheduledTime);
      const failed = () => log.emit({ event: "notification.enqueue_failed" });
      const send = (limit: number) => dispatch(env.DB, senderOf(config, secrets), log, { ...EVERY_MINUTE, limit });
      // お知らせを入れられなくても、ほかのメールは送る。週のまとめは、数えるのが重く、途中で止められることがあるので、送り終えてから入れる
      ctx.waitUntil(
        enqueueReminders(env.DB, config, now)
          .catch(failed)
          .then(() => send(EVERY_MINUTE.limit))
          .then((rest) => enqueueWeeklyMails(env.DB, config, now, { rest, send, failed }))
          .catch(failed),
      );
    }
  },
} satisfies ExportedHandler<Env>;
