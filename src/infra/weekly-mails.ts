// 週のまとめのメール（docs/booking-staff.md「数字」）を、送信待ちに入れる。送るのは notification-outbox.ts
import type { AppConfig } from "../config.ts";
import { weeklyMail } from "../domain/mail.ts";
import { nextDays, spansOf, summaryOf, type WeeklyDay, weeklyDay } from "../domain/stats.ts";
import { courtUseStore } from "./db/court-uses.ts";
import { facilityStore } from "./db/facilities.ts";
import { statsStore } from "./db/stats.ts";
import { weeklyMailQueue } from "./db/weekly-mails.ts";

/** 処理の間隔（wrangler.jsonc の triggers） */
const INTERVAL_MS = 60_000;
/** 数え始めてから、落ちたとみなして、もう一度数えるまで */
const RETRY_MS = 60 * INTERVAL_MS;

/** ほかのメールを送った後の、同じ回の続き。rest は、まだ送れる数。send は、送信待ちのメールを limit 通まで送り、残りの数を返す */
type Rest = { rest: number; send: (limit: number) => Promise<number>; failed: () => void };

/**
 * now（1 分ごとの処理の、決まった時刻）が月曜の 7 時からなら、受け取る人のいる施設を 1 つだけ数えて、その人たちの分を送信待ちに入れる。
 * 「数字」の画面の「先週」と、同じ数え方をする。1 回に 1 つで、送るのも次の回なのは、無料プランの CPU（1 回 10 ms）に収めるため。止められても、
 * ほかのメールが待たされないように、送った後に動かす（src/index.ts）。
 * その日の最後の回だけは、次の回では日付が変わって送れないので、残りの施設を、送れる数まで続ける。途中で止められても、そこまでの分が届くように、
 * 1 つ入れるたびに送る。前の回で落ちた施設も、1 時間を待たずに数え直す（二重に入れないことは、enqueue が確かめる）
 */
export async function enqueueWeeklyMails(db: D1Database, config: AppConfig, now: Date, { rest, send, failed }: Rest) {
  const day = weeklyDay(now);
  if (!day) return;
  const isLast = now.getTime() + INTERVAL_MS >= day.until.getTime();
  const triedBefore = new Date(now.getTime() - (isLast ? INTERVAL_MS : RETRY_MS));
  const claim = () => weeklyMailQueue(db).claim(day.monday, now, triedBefore);
  if (!isLast) {
    const tenantId = await claim();
    if (tenantId) await enqueueFor(db, config, tenantId, day, now);
    return;
  }
  for (let left = rest; left > 0; left = await send(left)) {
    const tenantId = await claim();
    if (!tenantId) return;
    await enqueueFor(db, config, tenantId, day, now).catch(failed);
  }
}

/** 施設 tenantId の先週を数えて、受け取る人の全員分を送信待ちに入れる */
async function enqueueFor(db: D1Database, config: AppConfig, tenantId: string, day: WeeklyDay, now: Date) {
  const spans = spansOf("last-week", now);
  const [facility, counted] = await Promise.all([
    facilityStore(db).find(tenantId),
    statsStore(db).read(tenantId, spans),
  ]);
  if (!facility) return;
  const courtIds = facility.courts.map(({ id }) => id);
  const uses = await courtUseStore(db).during(tenantId, courtIds, [nextDays(now)]);
  const summary = summaryOf({ period: "last-week", spans, counted, facility, uses, now });
  await weeklyMailQueue(db).enqueue(tenantId, weeklyMail(config, facility.name, summary, now), day);
}
