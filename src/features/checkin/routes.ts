// 店頭の QR での受付（docs/booking-staff.md「店頭の QR での受付」）。お客さんが、紙の QR を読んで開く画面。紙を出す設定の画面は poster.ts
import { Hono } from "hono";
import { z } from "zod";
import { checkinOf } from "../../domain/checkin.ts";
import { yen } from "../../domain/court-rate.ts";
import { periodParts } from "../../domain/schedule.ts";
import { visitorActor } from "../../http/actor.ts";
import { CHECKIN_GUIDE } from "../../http/checkin.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { type Facility, guestOf, onFacility, reviewOnlyPage, type Visitor, visitorOf } from "../../http/facility.ts";
import { readForm } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { RESERVATIONS, withNext } from "../../http/session.ts";
import { poster } from "./poster.ts";
import { checkinBody, goneBody, guideBody } from "./views.ts";

export const checkin = new Hono<AppEnv>();
checkin.route("/", poster);

/** ブラウザで「受付」を押したとき。だれの予約も出さないので、本人は確かめない */
checkin.get(CHECKIN_GUIDE, (c) => render(c, "受付", guideBody(RESERVATIONS)));

const CHECKIN = "/f/:slug/in/:key";

type Opened = { facility: Facility; who: Visitor; path: string };
/** いま使える QR で開いていて、本人を確かめていれば、run に進む。前の QR は 404。確かめていなければ、確かめた後にここへ戻す */
const onCheckin = (run: (c: C, o: Opened) => Promise<Response>) =>
  onFacility(async (c, facility) => {
    if (!facility.bookable) return reviewOnlyPage(c);
    const key = await c.var.store.checkins.key(facility.tenantId);
    if (key === null || c.req.param("key") !== key) {
      return render(c, "この QR は、もう使えません", goneBody(facility.path), { status: 404 });
    }
    const path = `${facility.path}/in/${key}`;
    const who = await visitorOf(c);
    return who ? run(c, { facility, who, path }) : c.redirect(withNext("/login", path));
  });

/** 本人の、きょうの予約とイベントの申し込みと、受付の状態 */
async function bookingsOf(c: C, { facility, who }: Opened, now: Date) {
  const bookings = await c.var.store.checkins.today(facility.tenantId, who, now);
  return bookings.flatMap((booking) => {
    const state = checkinOf(booking, who, now);
    return state ? [{ ...booking, state }] : [];
  });
}

checkin.get(
  CHECKIN,
  onCheckin(async (c, o) => {
    const { facility, who, path } = o;
    const bookings = await bookingsOf(c, o, new Date());
    const body = checkinBody({
      facility: facility.name,
      guest: guestOf(who, path),
      action: path,
      rows: bookings.map(({ table, id, what, price, state, ...period }) => {
        const { hours } = periodParts(period);
        return { id, hours, what, isEvent: table === "eventEntry", price: yen(price), state };
      }),
      list: RESERVATIONS,
    });
    return render(c, "受付", body);
  }),
);

const bookingForm = z.object({ booking: z.string().catch("") });

// 二重に送られたとき、スタッフが先に受け付けたか取り消したとき、ほかの人の予約の番号が送られたときは、何もせずに、いまの状態を見せる
checkin.post(
  CHECKIN,
  onCheckin(async (c, o) => {
    const now = new Date();
    const { booking: id } = await readForm(c, bookingForm);
    const booking = (await bookingsOf(c, o, now)).find((b) => b.id === id && b.state === "ready");
    if (booking) {
      const actor = visitorActor(c, o.who.userId);
      await c.var.store.checkins.arrive(o.facility.tenantId, booking, actor, now);
    }
    return c.redirect(o.path);
  }),
);
