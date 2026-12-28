// 週のまとめのメール（docs/booking-staff.md「数字」）を、送信待ちに入れる。送るのは notification-outbox.ts
import type { AppConfig } from "../config.ts";
import { weeklyMail } from "../domain/mail.ts";
import { spansOf, summaryOf, weeklyDay } from "../domain/stats.ts";
import { facilityStore } from "./db/facilities.ts";
import { statsStore } from "./db/stats.ts";
import { weeklyMailQueue } from "./db/weekly-mails.ts";

/**
 * now（1 分ごとの処理の、決まった時刻）が月曜の 7 時からなら、受け取る人のいる施設を 1 つだけ数えて、その人たちの分を送信待ちに入れる。
 * 「数字」の画面の「先週」と、同じ数え方をする。1 回に 1 つなのは、無料プランの CPU（1 回 10 ms）に収めるため。止められても、ほかのメールが
 * 待たされないように、送った後に動かす（src/index.ts）
 */
export async function enqueueWeeklyMails(db: D1Database, config: AppConfig, now: Date) {
  const day = weeklyDay(now);
  if (!day) return;
  const queue = weeklyMailQueue(db);
  const tenantId = await queue.claim(day.monday, now);
  if (!tenantId) return;
  const spans = spansOf("last-week", now);
  const [facility, counted] = await Promise.all([
    facilityStore(db).find(tenantId),
    statsStore(db).read(tenantId, spans),
  ]);
  if (!facility) return;
  const summary = summaryOf({ period: "last-week", spans, counted, facility, now });
  await queue.enqueue(tenantId, weeklyMail(config, facility.name, summary, now), day, now);
}
