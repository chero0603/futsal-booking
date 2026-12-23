// お客さんが、イベントに申し込む（docs/booking.md「イベントの申し込み」）。選んだ人数（features/facility）の、名前と金額を確かめて
// 確定する。申し込んだ後の画面と、一覧・取り消しは、コートの予約と同じ
import { Hono } from "hono";
import { bookedMail } from "../../domain/booking-mail.ts";
import { checkEntry, countsText, entryKinds } from "../../domain/entry.ts";
import type { Counts } from "../../domain/event-price.ts";
import { placeText } from "../../domain/schedule.ts";
import { visitorActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { askedCounts, entryPath, eventEntryPath } from "../../http/entry.ts";
import type { Event } from "../../http/events.ts";
import { type Facility, onFacility } from "../../http/facility.ts";
import { checkValues, sentValues } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { RESERVATIONS } from "../../http/session.ts";
import { messageBody } from "../../http/views/pages.ts";
import { type Applicant, applicantOf, confirmPage, contactForm, lastContact, limitPage } from "./confirm.ts";

export const entry = new Hono<AppEnv>();

const TITLE = "イベントの申し込み";
const PATH = "/f/:slug/events/:eventId/entry";
const CHANGED =
  "料金かキャンセル料が変わりました。新しい金額を確かめて、もう一度「申し込みを確定する」を押してください。";

/** 開いたイベントと、選んだ人数 */
type Opened = { facility: Facility; event: Event; counts: Counts };

const findEvent = (c: C, { tenantId }: Facility) => c.var.store.events.find(tenantId, c.req.param("eventId") ?? "");
/** もう申し込んでいれば、その申し込み */
const entered = (c: C, { facility, event }: Opened, who: Applicant) =>
  c.var.store.ownBookings.entered(facility.tenantId, event.id, who);

/** URL のイベントを開いて、run に進む。無いイベントは 404 */
const onEntry = (run: (c: C, o: Opened, who: Applicant) => Promise<Response>) =>
  onFacility(async (c, facility) => {
    const event = await findEvent(c, facility);
    if (!event) return c.notFound();
    const counts = askedCounts(c, entryKinds(event, facility.kinds));
    const who = await applicantOf(c, facility, entryPath(facility, event, counts));
    return who instanceof Response ? who : run(c, { facility, event, counts }, who);
  });

/** 確定できるときの、料金とキャンセル料 */
type Offer = Extract<ReturnType<typeof checkEntry>, { price: number }>;

/** 申し込めなかったわけと、イベントのページで出す知らせ（features/facility/events.ts の LOST） */
const LOST = { canceled: "closed", closed: "closed", full: "taken", short: "taken" } as const;
/** 人数を選ぶ所に戻す */
const lost = (c: C, { facility, event, counts }: Opened, error: "taken" | "closed") =>
  c.redirect(eventEntryPath(facility, event, counts, { error }));

/** 申し込めるかを確かめる。申し込めなければ、そのときの画面を返す。shown は、確かめる画面で見せた金額 */
async function offerOf(c: C, o: Opened, who: Applicant, shown?: string): Promise<Offer | Response> {
  const { facility, event, counts } = o;
  const now = new Date();
  const ahead = await c.var.store.ownBookings.ahead(facility.tenantId, who, now);
  const asked = { counts, memberUntil: who.member?.memberUntil ?? null };
  const check = checkEntry(event, asked, { fees: facility.eventFees, ahead, shown }, now);
  if ("price" in check) return check;
  return check.result === "limit"
    ? limitPage(c, TITLE, { href: eventEntryPath(facility, event, counts), link: "イベントに戻る" })
    : lost(c, o, LOST[check.result]);
}

function entryPage(c: C, o: Opened, who: Applicant, offer: Offer, filled: Parameters<typeof confirmPage>[4]) {
  const { facility, event, counts } = o;
  const page = {
    title: TITLE,
    path: entryPath(facility, event, counts),
    period: event,
    what: [event.name],
    people: countsText(event, facility.kinds, counts),
    fees: facility.eventFees,
    back: eventEntryPath(facility, event, counts),
    ...offer,
  };
  return confirmPage(c, facility, who, page, filled);
}

entry.get(
  PATH,
  onEntry(async (c, o, who) => {
    if (await entered(c, o, who)) {
      const text = "同じイベントに申し込めるのは、1 件だけです。";
      const link = { href: RESERVATIONS, link: "予約の一覧を見る" };
      return render(c, TITLE, messageBody({ heading: "このイベントには、申し込み済みです", text, ...link }));
    }
    const offer = await offerOf(c, o, who);
    return offer instanceof Response ? offer : entryPage(c, o, who, offer, { values: await lastContact(c, who) });
  }),
);

entry.post(
  PATH,
  onEntry(async (c, o, who) => {
    const { facility, event, counts } = o;
    // もう申し込んでいれば（二重に送られたか、確定の後で前の画面に戻った）、それを見せる
    const booked = (id: string) => c.redirect(`${facility.path}/booked/${id}`);
    const mine = await entered(c, o, who);
    if (mine) return booked(mine.id);
    const sent = await sentValues(c);
    // メンバーの名前と電話番号は、送られたものを使わない
    const v = checkValues(contactForm, { ...sent, ...who.member });
    const offer = await offerOf(c, o, who, sent["terms"]);
    if (offer instanceof Response) return offer;
    const notice = offer.result === "changed" ? CHANGED : null;
    if (!v.ok) return entryPage(c, o, who, offer, { values: sent, errors: v.errors, notice });
    if (notice) return entryPage(c, o, who, offer, { values: sent, notice });
    const { userId, email } = who;
    const { price } = offer;
    const fees = facility.eventFees;
    const people = countsText(event, facility.kinds, counts);
    const place = { facility: facility.name, phone: facility.phone, event: `${event.name}（${people}）` };
    const id = await c.var.store.entries.add(
      facility.tenantId,
      { eventId: event.id, customer: { userId, email, ...v.data }, counts, price, fees },
      { actor: visitorActor(c, userId), detail: `${placeText(event.courts.join("・"), event)}、${people}` },
      (code) => (email ? bookedMail(c.env.config, { ...place, to: email }, [{ ...event, code, price }], fees) : null),
    );
    if (id) {
      c.var.sendQueuedMails();
      return booked(id);
    }
    // 確かめた後に、ほかの人か、自分の別の端末が先に申し込んだ
    const twin = await entered(c, o, who);
    if (twin) return booked(twin.id);
    const again = await offerOf(c, { ...o, event: (await findEvent(c, facility)) ?? event }, who);
    return again instanceof Response ? again : lost(c, o, "taken");
  }),
);
