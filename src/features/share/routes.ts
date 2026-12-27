// 予約のカレンダーのファイルと、共有（docs/booking.md「カレンダーと共有」）。コートの予約の共有を始めて、止められるのは、予約した
// 本人だけ。リンク（/r/<合い言葉>）は、ログインしていなくても開ける。イベントでは、イベントのページのリンクを送る
import { Hono } from "hono";
import { courtEvent } from "../../domain/calendar-file.ts";
import { mapUrl } from "../../domain/place.ts";
import { periodParts } from "../../domain/schedule.ts";
import { newShareKey, shareState, shareText } from "../../domain/share.ts";
import { visitorActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import type { Visitor } from "../../http/facility.ts";
import {
  calendarEventOf,
  calendarOf,
  calendarResponse,
  friendPath,
  onOwn,
  type Own,
  sharePath,
} from "../../http/own-booking.ts";
import { topLink } from "../../http/in-app.ts";
import { render } from "../../http/render.ts";
import { RESERVATIONS } from "../../http/session.ts";
import { messageBody } from "../../http/views/pages.ts";
import { friendBody, sharedBody, shareBody } from "./views.ts";

export const share = new Hono<AppEnv>();

// ---------- 予約した本人 ----------

const OWN = `${RESERVATIONS}/:id`;

share.get(
  `${OWN}/calendar.ics`,
  onOwn((c, own) => {
    const event = calendarEventOf(own);
    return event ? calendarResponse(c, event) : c.notFound();
  }),
);

/** コートの予約を、チームに共有する画面 */
function teamPage(c: C, booking: Own) {
  const path = sharePath(booking);
  const state = shareState(booking);
  const url = `${c.env.config.baseUrl}/r/${booking.shareKey}`;
  const body = shareBody({
    ...periodParts(booking),
    place: `${booking.facility}・${booking.what}`,
    notice: c.req.query("done") === "stopped" ? "共有を止めました。前のリンクは、もう開けません。" : null,
    state,
    link: state === "shared" ? { url, text: shareText(booking) } : null,
    start: path,
    stop: `${path}/stop`,
    back: RESERVATIONS,
  });
  return render(c, "チームに共有", body, { share: state === "shared" });
}

/** イベントを、友だちに教える画面。what は、イベントの名前（申し込んだ人数は出さない） */
function friendPage(c: C, own: Own, what: string) {
  const path = friendPath(own, new Date());
  const body = friendBody({
    ...periodParts(own),
    place: `${own.facility}・${what}`,
    link: path === null ? null : { url: `${c.env.config.baseUrl}${path}`, text: shareText({ ...own, what }) },
    back: RESERVATIONS,
  });
  return render(c, "友だちに教える", body, { share: path !== null });
}

share.get(
  `${OWN}/share`,
  onOwn((c, own) => (own.event ? friendPage(c, own, own.event.name) : teamPage(c, own))),
);

/** URL の、コートの予約を開いて、run に進む。イベントの申し込みと、ほかの人の予約と、無い予約は 404 */
const onCourt = (run: (c: C, booking: Own, who: Visitor) => Promise<Response>) =>
  onOwn((c, own, who) => (own.event ? c.notFound() : run(c, own, who)));

share.post(
  `${OWN}/share`,
  onCourt(async (c, booking, who) => {
    await c.var.store.shares.start(booking.id, newShareKey(), who, visitorActor(c, who.userId));
    return c.redirect(sharePath(booking));
  }),
);

share.post(
  `${OWN}/share/stop`,
  onCourt(async (c, booking, who) => {
    await c.var.store.shares.stop(booking.id, who, visitorActor(c, who.userId));
    return c.redirect(`${sharePath(booking)}?done=stopped`);
  }),
);

// ---------- リンクを受け取った人 ----------

type Shared = NonNullable<Awaited<ReturnType<C["var"]["store"]["shares"]["find"]>>>;

/** URL の合い言葉の予約を開いて、run に進む。無い合い言葉と、共有を止めた予約は、どちらも同じ 404 */
const onShared = (run: (c: C, booking: Shared, path: string) => Response | Promise<Response>) => async (c: C) => {
  c.set("secretUrl", true);
  const key = c.req.param("key") ?? "";
  const booking = await c.var.store.shares.find(key);
  if (booking) return run(c, booking, `/r/${key}`);
  const body = messageBody({
    heading: "このリンクは、もう使えません",
    text: "共有が止められたか、リンクが途中で切れています。送ってくれた人に、新しいリンクを聞いてください。",
    ...topLink(c),
  });
  return render(c, "このリンクは、もう使えません", body, { status: 404 });
};

share.get(
  "/r/:key",
  onShared((c, booking, path) => {
    const { facility, court, access, status } = booking;
    const body = sharedBody({
      ...periodParts(booking),
      place: `${facility}・${court}`,
      open:
        status === "canceled"
          ? null
          : { access, map: mapUrl(booking), calendar: calendarOf(c, courtEvent(booking), `${path}/calendar.ics`) },
    });
    return render(c, "フットサルの予定", body);
  }),
);

share.get(
  "/r/:key/calendar.ics",
  onShared((c, booking) => (booking.status === "canceled" ? c.notFound() : calendarResponse(c, courtEvent(booking)))),
);
