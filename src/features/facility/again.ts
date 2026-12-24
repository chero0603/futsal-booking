// 施設のページに出す、前と同じ枠（docs/booking.md「前と同じ枠」）
import { againSlot, sameTimes } from "../../domain/again.ts";
import { timeOf } from "../../domain/jst.ts";
import { fullDate, periodParts } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import { bookPath, type Facility, type Visitor } from "../../http/facility.ts";

/** 本人の前の予約と同じ枠で、次に予約できるもの。無ければ null。何週間先まで見ても、データベースへの問い合わせは 3 回まで */
export async function againOf(c: C, found: Facility, who: Visitor, now: Date) {
  const { ownBookings, courtUses } = c.var.store;
  const last = await ownBookings.last(found.tenantId, who);
  const court = found.courts.find(({ id }) => id === last?.courtId);
  if (!last || !court) return null;
  const [uses, ahead] = await Promise.all([
    courtUses.during(found.tenantId, court.parts ?? [court.id], sameTimes(last, found, now)),
    ownBookings.ahead(found.tenantId, who, now),
  ]);
  const { courts, kinds, courtFees } = found;
  const slot = againSlot(last, { courts, kinds, uses, rules: found, now }, { fees: courtFees, ahead });
  if (!slot) return null;
  const { hours } = periodParts({ startAt: timeOf(slot.date, slot.start), endAt: timeOf(slot.date, slot.end) });
  return { day: fullDate(slot.date), hours, court: court.name, href: bookPath(found, slot) };
}
