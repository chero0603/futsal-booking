// 満員のイベントで、キャンセル待ちに登録する（docs/booking.md「キャンセル待ち」）。選んだ人数（features/facility）の、名前と電話番号を
// 聞いて登録する。空きが出てから申し込む所は entry.ts、待っているものを見て、やめる所は features/reservations
import { Hono } from "hono";
import { checkWait, countsText } from "../../domain/entry.ts";
import { visitorActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { eventEntryPath, WAIT_NOTE, waitPath } from "../../http/entry.ts";
import { checkValues, sentValues } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { RESERVATIONS } from "../../http/session.ts";
import { type Applicant, contactForm, type Filled, formOf, lastContact, statusOf } from "./confirm.ts";
import { entered, findEvent, onEvent, type Opened, pickAgain } from "./event.ts";
import { waitBody } from "./views.ts";

export const wait = new Hono<AppEnv>();

const PATH = "/f/:slug/events/:eventId/wait";

/** 待てないときに、人数を選ぶ所で出す知らせ。選べない人数なら、そのわけは、選ぶ所がいつも出している */
const REFUSED = { open: "opened", canceled: "closed", closed: "closed", short: undefined } as const;
/** 待てなければ、人数を選ぶ所に戻す（申し込み済みなら、そこで、そう知らせる）。待てれば null */
async function refused(c: C, o: Opened, who: Applicant) {
  if (await entered(c, o, who)) return pickAgain(c, o);
  const check = checkWait(o.event, o.counts, new Date());
  return check === "ok" ? null : pickAgain(c, o, REFUSED[check]);
}

function waitPage(c: C, { facility, event, counts }: Opened, who: Applicant, filled: Filled) {
  const page = {
    path: waitPath(facility, event, counts),
    period: event,
    what: [event.name],
    back: eventEntryPath(facility, event, counts),
  };
  const people = countsText(event, facility.kinds, counts);
  const body = waitBody({ ...formOf(facility, who, page, filled), people, note: WAIT_NOTE });
  return render(c, "キャンセル待ち", body, { form: true, status: statusOf(filled) });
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
    if (!v.ok) return waitPage(c, o, who, { values: sent, errors: v.errors });
    const { userId, email } = who;
    const added = await c.var.store.waits.add(
      facility.tenantId,
      { eventId: event.id, customer: { userId, email, ...v.data }, counts },
      { actor: visitorActor(c, userId), detail: countsText(event, facility.kinds, counts) },
    );
    if (added) return c.redirect(`${RESERVATIONS}?done=waiting`);
    // 確かめた後に、空きが出たか、中止になったか、自分の別の端末が先に申し込んだ
    const latest = { ...o, event: (await findEvent(c, facility)) ?? event };
    return (await refused(c, latest, who)) ?? pickAgain(c, o);
  }),
);
