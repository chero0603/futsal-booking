// 満員のイベントで、キャンセル待ちに登録する（docs/booking.md「キャンセル待ち」）。1 つの画面で、人数を選び、名前と電話番号を確かめて
// 登録する。空きが出てから申し込む所は entry.ts、待っているものを見て、やめる所は features/reservations
import { Hono } from "hono";
import { checkWait, countsText, forWaiting } from "../../domain/entry.ts";
import { visitorActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { waitPath } from "../../http/entry.ts";
import { checkValues, sentValues } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { WAITING } from "../../http/session.ts";
import { type Applicant, contactForm, type Filled, lastContact, statusOf } from "./confirm.ts";
import { askOf, entered, findEvent, onEvent, type Opened, toEvent, totalPeople } from "./event.ts";
import { waitBody } from "./views.ts";

export const wait = new Hono<AppEnv>();

const PATH = "/f/:slug/events/:eventId/wait";

/** 待てないわけと、イベントのページで出す知らせ */
const REFUSED = { open: "opened", canceled: "closed", closed: "closed" } as const;
/** 待てなければ、イベントのページに戻す（申し込み済みなら、そこで、そう知らせる）。人数は、同じ画面で選び直せるので、null */
async function refused(c: C, o: Opened, who: Applicant) {
  if (await entered(c, o, who)) return toEvent(c, o);
  const check = checkWait(o.event, o.counts, new Date());
  return check === "ok" || check === "short" ? null : toEvent(c, o, REFUSED[check]);
}

function waitPage(c: C, o: Opened, who: Applicant, filled: Filled) {
  const ask = askOf(o, who, { event: forWaiting(o.event), pathOf: waitPath, showPrice: false }, filled);
  const body = waitBody({ ...ask, total: totalPeople(o) });
  return render(c, "キャンセル待ち", body, { form: true, entry: true, status: statusOf(c) });
}

wait.get(
  PATH,
  onEvent(
    waitPath,
    async (c, o, who) => (await refused(c, o, who)) ?? waitPage(c, o, who, { values: await lastContact(c, who) }),
  ),
);

wait.post(
  PATH,
  onEvent(waitPath, async (c, o, who) => {
    const { facility, event, counts } = o;
    const sent = await sentValues(c);
    // メンバーの名前と電話番号は、送られたものを使わない
    const v = checkValues(contactForm, { ...sent, ...who.member });
    const back = await refused(c, o, who);
    if (back) return back;
    const isShort = checkWait(event, counts, new Date()) === "short";
    if (!v.ok || o.isGone || isShort) return waitPage(c, o, who, { values: sent, errors: v.ok ? [] : v.errors });
    const { userId, email } = who;
    const added = await c.var.store.waits.add(
      facility.tenantId,
      { eventId: event.id, customer: { userId, email, ...v.data }, counts },
      { actor: visitorActor(c, userId), detail: countsText(event, facility.kinds, counts) },
    );
    if (added) return c.redirect(WAITING);
    // 確かめた後に、空きが出たか、中止になったか、自分の別の端末が先に申し込んだ
    const latest = { ...o, event: (await findEvent(c, facility)) ?? event };
    return (await refused(c, latest, who)) ?? toEvent(c, o);
  }),
);
