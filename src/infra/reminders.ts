// 前の日のお知らせ（docs/booking.md「前の日のお知らせ」）を、送信待ちに入れる。送るのは notification-outbox.ts
import type { AppConfig } from "../config.ts";
import { remindMail } from "../domain/booking-mail.ts";
import { needsReminder, reminderDay } from "../domain/reminder.ts";
import { reminderStore } from "./db/reminders.ts";
import { EVERY_FIVE_MINUTES } from "./notification-outbox.ts";

/**
 * now（5 分ごとの処理の、決まった時刻）に知らせる予約と申し込みを、送信待ちに入れる。1 回に入れるのは、1 回に送れる数まで（先に入れて
 * おくと、送るまでの間に、書いたキャンセル料が古くなるため）
 */
export async function enqueueReminders(db: D1Database, config: AppConfig, now: Date) {
  const day = reminderDay(now);
  if (!day) return;
  const store = reminderStore(db);
  const reminders = (await store.targets(day.from, day.to))
    .filter((target) => needsReminder(target, day))
    .slice(0, EVERY_FIVE_MINUTES.limit)
    .map((target) => {
      const { facility, phone, access, email: to, what } = target;
      return { target, mail: remindMail(config, { facility, phone, access, to, ...what }, target, now) };
    });
  if (reminders.length) await store.enqueue(reminders, day.from, now);
}
