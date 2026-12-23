// お客さんが見る、施設のページ（docs/booking.md）。ログインは要らない
import { Hono } from "hono";
import { z } from "zod";
import { feeText, sortFees } from "../../domain/cancel-fee.ts";
import { clock, closedDays, DAY_END, daysText, rateLine, SLOT } from "../../domain/court-rate.ts";
import { addDays, dateOf, timeOf } from "../../domain/jst.ts";
import { dayText, lastDay, schedule, startTimes, WEEK, weekdayText, weekOf } from "../../domain/schedule.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { render } from "../../http/render.ts";
import { guideBody, scheduleBody, slotBody } from "./views.ts";

export const facility = new Hono<AppEnv>();

type Facility = NonNullable<Awaited<ReturnType<C["var"]["store"]["facilities"]["findPublic"]>>>;

/** 読み上げる時刻（例: 19時30分） */
const spoken = (minutes: number) => `${Math.floor(minutes / 60)}時${minutes % 60 ? `${minutes % 60}分` : ""}`;
/** 日付（例: 12月25日（金）） */
const fullDate = (date: string) => `${dayText(date)}（${weekdayText(date)}）`;
/** 表の日の見出しの id（日付を押すと、ここへ移る） */
const dayId = (date: string) => `d-${date}`;
const phoneLink = (phone: string) => ({ phone, tel: phone.replaceAll("-", "") });

/** 表を、画面に出す形にする。位置は、15 分を 1 とする番号の class で決める（src/http/views/schedule-css.ts） */
function boardOf(table: ReturnType<typeof schedule>, path: string) {
  const at = (cell: { start: number; end: number }) =>
    `s${(cell.start - table.start) / SLOT} n${(cell.end - cell.start) / SLOT}`;
  return {
    hours: Array.from({ length: (table.end - table.start) / 60 }, (_, i) => table.start / 60 + i),
    courts: table.courts,
    days: table.days.map(({ date, mark, lines }) => ({
      id: dayId(date),
      day: String(Number(date.slice(8))),
      date: dayText(date),
      weekday: weekdayText(date),
      mark,
      lines: lines.map(({ off, cells }) => ({
        off,
        cells: cells.map((cell) =>
          cell.kind === "free"
            ? {
                at: at(cell),
                time: `${spoken(cell.from)}から`,
                href: `${path}/slot?${new URLSearchParams({ court: cell.courtId, date, start: String(cell.from) })}`,
              }
            : {
                at: at(cell),
                time: `${spoken(cell.start)}から${spoken(cell.end)}まで`,
                closed: cell.kind === "closed",
              },
        ),
      })),
    })),
  };
}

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
  const body = scheduleBody({
    name: found.name,
    path: c.req.path,
    period: `${dayText(from)}〜${dayText(addDays(from, WEEK - 1))}`,
    previous: from > today ? linkTo(previous) : null,
    next: next <= last ? linkTo(next) : null,
    board: boardOf(table, c.req.path),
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
  const uses = await c.var.store.courtUses.between(found.tenantId, timeOf(date, 0), timeOf(date, DAY_END));
  const path = `/f/${found.slug}`;
  const body = slotBody({
    name: found.name,
    when: `${fullDate(date)} ${clock(start)}から`,
    court: court.name,
    free: startTimes(court, date, { uses, rules: found, now }).includes(start),
    back: `${path}?from=${weekOf(date, dateOf(now))}#${dayId(date)}`,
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
