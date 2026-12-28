// 毎週まとめて作ったイベントの、まとまり（docs/booking-staff.md「イベント」）。イベントの画面（routes.ts）と、直す（edit.ts）・中止する（cancel.ts）
// 画面で、同じものを使う
import { html } from "hono/html";
import { positionOf, weeksAfter } from "../../domain/event-series.ts";
import { dateOf } from "../../domain/jst.ts";
import { fullDate, type Period, periodParts } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import type { Event } from "../../http/events.ts";
import { eventLink } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { whenText } from "../../http/views/whole.ts";

/** まとまりのすべての回。始まる順。毎週まとめて作ったものでなければ、空 */
export const weeksOf = async (c: C, o: OpenedFacility, { seriesId }: Pick<Event, "seriesId">) =>
  seriesId ? c.var.store.eventSeries.weeks(o.tenant.id, seriesId) : [];
/** この回と、その後の、まだ変えられる回。後の回が無ければ、「この回から後」を選べないので null */
export async function laterOf(c: C, o: OpenedFacility, event: Event, now: Date) {
  const weeks = weeksAfter(await weeksOf(c, o, event), event, now);
  return weeks.length > 1 ? weeks : null;
}

/** 画面に出す、回の日付（例: 1月8日（金）） */
export const dayOf = ({ startAt }: Pick<Period, "startAt">) => fullDate(dateOf(startAt));
/** 一覧に出す、回の日時とコート（例: 1月8日（金） 19:00〜21:00 Bコート） */
export const titleOf = (week: Pick<Event, "startAt" | "endAt" | "courts">) =>
  html`${whenText({ day: dayOf(week), hours: periodParts(week).hours })} ${week.courts.join("・")}`;

/** 何回めかと、前と次の回へのリンク。毎週まとめて作ったものでなければ null */
export async function navOf(c: C, o: OpenedFacility, event: Event) {
  const weeks = await weeksOf(c, o, event);
  const { number, total, previous, next } = positionOf(weeks, event.id);
  const linkTo = (label: string, week: (typeof weeks)[number] | undefined) =>
    week ? [{ href: eventLink(o, week.id), label: `${label} ${dayOf(week)}${week.canceledAt ? " 中止" : ""}` }] : [];
  if (!weeks.length) return null;
  return {
    text: `毎週のイベント（全 ${total} 回の ${number} 回め）`,
    links: [...linkTo("前の回", previous), ...linkTo("次の回", next)],
  };
}
