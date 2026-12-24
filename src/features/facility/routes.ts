// お客さんが見る、施設のページ（docs/booking.md）。ログインは要らない
import { Hono } from "hono";
import { z } from "zod";
import { feeText, sortFees } from "../../domain/cancel-fee.ts";
import { clock, closedDays, DAY_END, daysText, rateLine } from "../../domain/court-rate.ts";
import { addDays, dateOf, timeOf } from "../../domain/jst.ts";
import { dayText, fullDate, lastDay, schedule, startTimes, WEEK, weekOf } from "../../domain/schedule.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { render } from "../../http/render.ts";
import { boardOf, dayId } from "../../http/schedule.ts";
import { guideBody, scheduleBody, slotBody } from "./views.ts";

export const facility = new Hono<AppEnv>();

type Facility = NonNullable<Awaited<ReturnType<C["var"]["store"]["facilities"]["findPublic"]>>>;

const phoneLink = (phone: string) => ({ phone, tel: phone.replaceAll("-", "") });

facility.get("/f/:slug", async (c) => {
  const found = await c.var.store.facilities.findPublic(c.req.param("slug"));
  if (!found) return c.notFound();
  const now = new Date();
  const today = dateOf(now);
  const last = lastDay(found, now);
  const asked = z.iso.date().catch(today).parse(c.req.query("from"));
  const from = asked < today || asked > last ? today : asked;
  const uses = await c.var.store.courtUses.between(found.tenantId, timeOf(from, 0), timeOf(from, WEEK * DAY_END));
  const table = schedule({ courts: found.courts, uses, rules: found, from, now });
  const linkTo = (date: string) => (date > today ? `${c.req.path}?from=${date}` : c.req.path);
  const [previous, next] = [addDays(from, -WEEK), addDays(from, WEEK)];
  const board = boardOf(table, (cell, { date }) => {
    if (cell.use) return { text: cell.use.closed ? "休業" : cell.use.teamName || "予約済み" };
    const slot = new URLSearchParams({ court: cell.courtId, date, start: String(cell.from) });
    return { text: "○", href: `${c.req.path}/slot?${slot}` };
  });
  const body = scheduleBody({
    name: found.name,
    path: c.req.path,
    period: `${dayText(from)}〜${dayText(addDays(from, WEEK - 1))}`,
    previous: from > today ? linkTo(previous) : null,
    next: next <= last ? linkTo(next) : null,
    board,
    last: fullDate(last),
    closeHours: found.closeHours,
  });
  return render(c, found.name, body, { wide: true });
});

/** 表の ○ を押した先（受け取る値の検査） */
const slotQuery = z.object({
  court: z.string(),
  date: z.iso.date(),
  start: z.coerce.number().int().min(0).max(DAY_END),
});

facility.get("/f/:slug/slot", async (c) => {
  const found = await c.var.store.facilities.findPublic(c.req.param("slug"));
  const slot = slotQuery.safeParse(c.req.query());
  const court = found?.courts.find(({ id }) => id === slot.data?.court);
  if (!found || !slot.success || !court) return c.notFound();
  const { date, start } = slot.data;
  const now = new Date();
  const today = dateOf(now);
  const uses = await c.var.store.courtUses.between(found.tenantId, timeOf(date, 0), timeOf(date, DAY_END));
  const path = `/f/${found.slug}`;
  const body = slotBody({
    name: found.name,
    when: `${fullDate(date)} ${clock(start)}から`,
    court: court.name,
    free: startTimes(court, date, { uses, rules: found, now }).includes(start),
    back: `${path}?from=${weekOf(date < today ? today : date, today)}#${dayId(date)}`,
    ...phoneLink(found.phone),
  });
  return render(c, found.name, body);
});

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

facility.get("/f/:slug/guide", async (c) => {
  const found = await c.var.store.facilities.findPublic(c.req.param("slug"));
  if (!found) return c.notFound();
  const { courtFees, eventFees, ...guide } = found;
  const body = guideBody({
    ...guide,
    ...phoneLink(found.phone),
    path: `/f/${found.slug}`,
    rateTables: rateTables(found),
    kindNotes: found.kinds.filter((kind) => kind.note),
    courtFees: sortFees(courtFees).map(feeText),
    eventFees: sortFees(eventFees).map(feeText),
  });
  return render(c, found.name, body, { wide: true });
});
