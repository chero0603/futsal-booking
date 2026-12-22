// お客さんが見る、施設のページ（docs/booking.md）。ログインは要らない
import { Hono } from "hono";
import { feeText } from "../../domain/cancel-fee.ts";
import { closedDays, daysText, rateLine } from "../../domain/court-rate.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { render } from "../../http/render.ts";
import { facilityBody } from "./views.ts";

export const facility = new Hono<AppEnv>();

type Facility = NonNullable<Awaited<ReturnType<C["var"]["store"]["facilities"]["findPublic"]>>>;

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

facility.get("/f/:slug", async (c) => {
  const found = await c.var.store.facilities.findPublic(c.req.param("slug"));
  if (!found) return c.notFound();
  const { courtFees, eventFees, ...guide } = found;
  const body = facilityBody({
    ...guide,
    path: c.req.path,
    rateTables: rateTables(found),
    kindNotes: found.kinds.filter((kind) => kind.note),
    courtFees: courtFees.map(feeText),
    eventFees: eventFees.map(feeText),
  });
  return render(c, found.name, body);
});
