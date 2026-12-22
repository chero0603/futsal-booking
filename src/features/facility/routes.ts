// お客さんが見る、施設のページ（docs/booking.md）。ログインは要らない
import { Hono } from "hono";
import { feeText } from "../../domain/cancel-fee.ts";
import type { AppEnv } from "../../http/context.ts";
import { render } from "../../http/render.ts";
import { facilityBody } from "./views.ts";

export const facility = new Hono<AppEnv>();

facility.get("/f/:slug", async (c) => {
  const found = await c.var.store.facilities.findPublic(c.req.param("slug"));
  if (!found) return c.notFound();
  const { courtFees, eventFees, ...guide } = found;
  const body = facilityBody({ ...guide, courtFees: courtFees.map(feeText), eventFees: eventFees.map(feeText) });
  return render(c, found.name, body);
});
