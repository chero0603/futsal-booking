// 「今日」の画面の一番上に出す、やること（docs/booking-staff.md「やること」）。済ませると、次に読むときには出ない（済ませた印は持たない）。
// 出すのは、施設の中の人にだけ
import { expiringDays } from "../../domain/customer.ts";
import { countText, isShort, NOTICE_DAYS, shortText } from "../../domain/event-status.ts";
import { addDays, dateOf, timeOf } from "../../domain/jst.ts";
import { fullDate, periodParts } from "../../domain/schedule.ts";
import { daysLeft, daysLeftText, isExpiring, isManager } from "../../domain/tenant.ts";
import { UNMARKED_DAYS } from "../../domain/visit.ts";
import type { C } from "../../http/context.ts";
import { dayLink, eventLink } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import type { Todo } from "./views.ts";

/** もうすぐ始まるのに、最少の開催人数に足りず、開催が決まっていないイベント。1 回ごとに 1 件 */
async function shortEvents(c: C, o: OpenedFacility, now: Date): Promise<Todo[]> {
  const until = timeOf(addDays(dateOf(now), NOTICE_DAYS + 1), 0);
  const events = await c.var.store.events.between(o.tenant.id, now, until);
  return events
    .filter((event) => isShort(event, now))
    .map((event) => ({
      id: event.id,
      text: `${fullDate(dateOf(event.startAt))} ${periodParts(event).hours} の「${event.name}」は、${shortText(event)}です（申し込み ${countText(event)}）。`,
      href: eventLink(o, event.id),
      label: "イベントを開く",
    }));
}

/** 昨日までの、受付の付け忘れ。受付を付ける画面が 1 日ずつなので、日ごとに 1 件 */
async function unmarkedDays(c: C, o: OpenedFacility, today: string): Promise<Todo[]> {
  const from = timeOf(addDays(today, -UNMARKED_DAYS), 0);
  const days = await c.var.store.visits.unmarked(o.tenant.id, from, timeOf(today, 0));
  return days.map(({ date, bookings, entries }) => {
    const parts = [bookings && `予約 ${bookings} 件`, entries && `イベントの申し込み ${entries} 件`];
    return {
      id: date,
      text: `${fullDate(date)}の受付が、まだ ${bookings + entries} 件残っています（${parts.filter(Boolean).join("・")}）。`,
      href: `${dayLink(o, date)}#day`,
      label: "受付をつける",
    };
  });
}

/** もうすぐ使えなくなるスタッフと、もう止まっているスタッフ。知らせるのは、続けられる人（代表者と管理者）にだけ */
async function expiringStaff(c: C, o: OpenedFacility, now: Date): Promise<Todo[]> {
  if (!isManager(o.role)) return [];
  const members = await c.var.store.tenants.members(o.tenant.id);
  const names = members
    .map((member) => ({ name: member.name, days: daysLeft(member, now) }))
    .filter(({ days }) => isExpiring(days))
    .map(({ name, days }) => `${name}（${daysLeftText(days)}）`);
  if (!names.length) return [];
  const text = `使い続けるかの確認が要るスタッフがいます：${names.join("、")}。`;
  return [{ id: "staff", text, href: `/staff/t/${o.tenant.id}/settings/staff`, label: "スタッフを確かめる" }];
}

/** 今月で期限が切れるメンバー。名前は、開いた先の一覧に出す */
async function expiringMembers(c: C, o: OpenedFacility, today: string): Promise<Todo[]> {
  const count = await c.var.store.customers.expiring(o.tenant.id, expiringDays(today));
  if (!count) return [];
  const text = `今月で期限が切れるメンバーが、${count} 人います。`;
  return [{ id: "members", text, href: `/staff/t/${o.tenant.id}/customers?expiring=1`, label: "お客さんを見る" }];
}

/** やること。急ぐものから順に出す */
export async function todosOf(c: C, o: OpenedFacility, now: Date): Promise<Todo[]> {
  const today = dateOf(now);
  const lists = await Promise.all([
    shortEvents(c, o, now),
    unmarkedDays(c, o, today),
    expiringStaff(c, o, now),
    expiringMembers(c, o, today),
  ]);
  return lists.flat();
}
