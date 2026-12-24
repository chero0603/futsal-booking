// お客さんが見る、施設のページ（docs/booking.md）。ログインは要らない
import { Hono } from "hono";
import { z } from "zod";
import { feeText, sortFees } from "../../domain/cancel-fee.ts";
import { statusText } from "../../domain/event-status.ts";
import { closedDays, DAY_END, daysText, isMember, rateLine } from "../../domain/court-rate.ts";
import { memberText } from "../../domain/customer.ts";
import { addDays, dateOf, timeOf } from "../../domain/jst.ts";
import { pointText } from "../../domain/place.ts";
import { dayText, fullDate, lastDay, schedule, WEEK } from "../../domain/schedule.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { eventSlotPath } from "../../http/entry.ts";
import type { Event } from "../../http/events.ts";
import { type Facility, memberUntilOf, onFacility, phoneLink, slotPath, visitorOf } from "../../http/facility.ts";
import { render } from "../../http/render.ts";
import { boardOf, dayId } from "../../http/schedule.ts";
import { askedEvent, chosenEvent } from "./entry.ts";
import { events } from "./events.ts";
import { askedSlot, chosenSlot } from "./slot.ts";
import { guideBody, scheduleBody } from "./views.ts";

export const facility = new Hono<AppEnv>();
facility.route("/", events);

/** 選んだ枠が取れずに、表に戻ったときの知らせ（URL の error。date は、その枠の日。src/features/booking） */
const LOST = { taken: "先に予約が入りました。", closed: "選んだ時間は、いまは予約できません。" };
const lostQuery = z.object({ error: z.enum(["taken", "closed"]), date: z.iso.date() });
function lostOf(c: C) {
  const lost = lostQuery.safeParse(c.req.query()).data;
  return lost ? { text: LOST[lost.error], date: fullDate(lost.date), href: `#${dayId(lost.date)}` } : null;
}

type Store = C["var"]["store"];
type Use = Awaited<ReturnType<Store["courtUses"]["between"]>>[number];
/**
 * ふさがっているマスに出すもの。events は、名前を出すイベント（出さないものは「予約済み」になる）で、chosen は、いま選んでいる
 * イベントの ID。自分の予約は、チーム名を出すかによらず、自分のものと分かるようにする
 */
function takenCell(
  found: Facility,
  { closed, mine, teamName, eventId }: Use,
  { events, chosen, now }: { events: Event[]; chosen: string | undefined; now: Date },
) {
  const event = events.find(({ id }) => id === eventId);
  if (event)
    return {
      text: event.name,
      note: statusText(event, now),
      href: eventSlotPath(found, event),
      event: true,
      current: event.id === chosen,
    };
  if (closed) return { text: "休業" };
  return { text: mine ? "あなたの予約" : teamName || "予約済み", mine };
}

/**
 * 表の先頭の日。枠かイベントを選んでいれば、その日（chosen）にする（1 日ずつ出すスマホでも、選んだ日がはじめに見える）。URL の from は、
 * 見ている表の先頭の日で、選んだ日がその 7 日に入れば、こちらを使う（/assets/schedule.js が、窓を開くときに付ける）。表の終わりの週には、
 * 受ける期間より後の日も並ぶので、そこのイベントなら、最後の日（last）からにする
 */
function firstDay(c: C, chosen: string | undefined, { today, last }: { today: string; last: string }) {
  const from = z.iso
    .date()
    .catch(chosen ?? today)
    .parse(c.req.query("from"));
  const first = chosen && (chosen < from || addDays(from, WEEK) <= chosen) ? chosen : from;
  if (first > last && first === chosen && first < addDays(last, WEEK)) return last;
  return first < today || first > last ? today : first;
}

facility.get(
  "/f/:slug",
  onFacility(async (c, found) => {
    const now = new Date();
    const today = dateOf(now);
    const last = lastDay(found, now);
    const asked = askedSlot(c);
    const event = askedEvent(c);
    const from = firstDay(c, (event ?? asked)?.date, { today, last });
    const who = await visitorOf(c);
    const { courtUses, events: eventStore } = c.var.store;
    const [start, end] = [timeOf(from, 0), timeOf(from, WEEK * DAY_END)];
    const [uses, shown] = await Promise.all([
      courtUses.between(found.tenantId, start, end, who),
      eventStore.shown(found.tenantId, start, end),
    ]);
    const chosen = event
      ? await chosenEvent(c, found, event, { uses, events: shown, now })
      : asked && chosenSlot(found, asked, { uses, now, memberUntil: await memberUntilOf(c, found, who) });
    const table = schedule({ courts: found.courts, uses, rules: found, from, now });
    const linkTo = (date: string) => (date > today ? `${found.path}?from=${date}` : found.path);
    const [previous, next] = [addDays(from, -WEEK), addDays(from, WEEK)];
    const board = boardOf(
      table,
      (cell, { date }) =>
        cell.use
          ? takenCell(found, cell.use, { events: shown, chosen: event?.event, now })
          : { text: "○", href: slotPath(found, { court: cell.courtId, date, start: cell.from }) },
      chosen?.frame,
    );
    const body = scheduleBody({
      name: found.name,
      path: found.path,
      lost: lostOf(c),
      slot: chosen?.panel ?? null,
      period: `${dayText(from)}〜${dayText(addDays(from, WEEK - 1))}`,
      previous: from > today ? linkTo(previous) : null,
      next: next <= last ? linkTo(next) : null,
      board,
      hasEvents: shown.length > 0,
      last: fullDate(last),
      closeHours: found.closeHours,
    });
    return render(c, found.name, body, { wide: true, schedule: true });
  }),
);

/** 料金表。料金がまったく同じコートは、1 つの表にまとめる */
function rateTables({ courts, kinds }: Facility) {
  const tables = new Map<string, { courts: string[]; closed: string; rates: ReturnType<typeof rateLine>[] }>();
  for (const { name, rates } of courts) {
    const lines = rates.map((rate) => rateLine(rate, kinds));
    const key = JSON.stringify(lines);
    const same = tables.get(key);
    if (same) same.courts.push(name);
    else tables.set(key, { courts: [name], closed: daysText(closedDays(rates)), rates: lines });
  }
  return [...tables.values()];
}

/** 料金表に出す料金と、その案内。本人を確かめていれば、その人の料金だけにする */
async function pricesFor(c: C, found: Facility) {
  const memberUntil = await memberUntilOf(c, found, await visitorOf(c));
  if (memberUntil === undefined) return { prices: ["visitor", "member"] as const, memberNote: "" };
  const today = dateOf(new Date());
  return {
    prices: [isMember(memberUntil, today) ? "member" : "visitor"] as const,
    memberNote: memberUntil ? memberText(memberUntil, today) : "",
  };
}

facility.get(
  "/f/:slug/guide",
  onFacility(async (c, found) => {
    const { courtFees, eventFees, ...guide } = found;
    const place = found.point ? pointText(found.point) : found.address;
    const body = guideBody({
      ...guide,
      ...phoneLink(found),
      mapUrl: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`,
      rateTables: rateTables(found),
      ...(await pricesFor(c, found)),
      kindNotes: found.kinds.filter((kind) => kind.note),
      courtFees: sortFees(courtFees).map(feeText),
      eventFees: sortFees(eventFees).map(feeText),
    });
    return render(c, found.name, body, { wide: true });
  }),
);
