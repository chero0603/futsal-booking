// お客さんが、イベントに申し込む（docs/booking.md「イベントの申し込み」）。1 つの画面で、人数を選び、名前と金額を確かめて申し込む。
// 申し込んだ後の画面と、一覧・取り消しは、コートの予約と同じ
import { Hono } from "hono";
import type { z } from "zod";
import { bookedMail } from "../../domain/booking-mail.ts";
import { chargeText } from "../../domain/cancel-fee.ts";
import { yen } from "../../domain/court-rate.ts";
import { checkEntry, countsText, entryOffer, memberNote } from "../../domain/entry.ts";
import { isSameCounts } from "../../domain/event-price.ts";
import { placeText } from "../../domain/schedule.ts";
import { visitorActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { entryPath, eventPath } from "../../http/entry.ts";
import { type Checked, checkValues, sentValues } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { RESERVATIONS } from "../../http/session.ts";
import { messageBody } from "../../http/views/pages.ts";
import {
  type Applicant,
  bookedPath,
  contactForm,
  countConfirm,
  feesText,
  type Filled,
  lastContact,
  limitPage,
  statusOf,
} from "./confirm.ts";
import { askOf, entered, findEvent, onEvent, type Opened, toEvent } from "./event.ts";
import { entryBody } from "./views.ts";

export const entry = new Hono<AppEnv>();

const TITLE = "イベントの申し込み";
const PATH = "/f/:slug/events/:eventId/entry";
/** 送ったのに、申し込まなかったときの知らせ（ok なら申し込む） */
const NOTICES = {
  ok: null,
  changed:
    "日時・コート・料金・キャンセル料のどれかが変わりました。新しい内容を確かめて、もう一度「申し込む」を押してください。",
  short: "先に申し込みが入って、空きが足りなくなりました。まだ申し込んでいません。",
};

/** この画面で見せる、料金とキャンセル料。short は、選んだ人数では申し込めない */
type Offer = ReturnType<typeof entryOffer> & { result: keyof typeof NOTICES };

/** もう申し込めないわけと、イベントのページで出す知らせ */
const LOST = { canceled: "closed", closed: "closed", full: "taken" } as const;

/** 上限に達していて申し込めないときに、戻る所 */
const backOf = ({ facility, event }: Opened) => ({ href: eventPath(facility, event), link: "イベントに戻る" });

/** 申し込めるかを確かめる。この画面では申し込めなければ、そのときの画面を返す。shown は、画面で見せた日時・コート・金額 */
async function offerOf(c: C, o: Opened, who: Applicant, shown?: string): Promise<Offer | Response> {
  const { facility, event, counts } = o;
  const now = new Date();
  const ahead = await c.var.store.ownBookings.ahead(facility.tenantId, who, now);
  const asked = { counts, memberUntil: who.member?.memberUntil ?? null };
  const fees = facility.eventFees;
  const check = checkEntry(event, asked, { fees, ahead, shown }, now);
  if ("price" in check) return check;
  // 人数は、同じ画面で選び直せる
  if (check.result === "short") return { ...check, ...entryOffer(event, asked, fees, now) };
  return check.result === "limit" ? limitPage(c, TITLE, backOf(o)) : toEvent(c, o, LOST[check.result]);
}

function entryPage(c: C, o: Opened, who: Applicant, offer: Offer, filled: Filled) {
  const { facility, event, counts } = o;
  const kindNotes = facility.kinds.flatMap(({ id, note }) => (counts[id] && note ? [note] : []));
  const body = entryBody({
    ...askOf(o, who, { event, pathOf: entryPath, showPrice: true }, filled),
    notes: [...kindNotes, memberNote(event, counts, who.member?.memberUntil ?? null)].filter(Boolean),
    price: yen(offer.price),
    cancel: chargeText(offer.cancel),
    fees: feesText(facility.eventFees),
    terms: offer.terms,
  });
  return render(c, TITLE, body, { form: true, entry: true, status: statusOf(c) });
}

entry.get(
  PATH,
  onEvent(entryPath, async (c, o, who) => {
    if (await entered(c, o, who)) {
      const text = "同じイベントに申し込めるのは、1 件だけです。";
      const link = { href: RESERVATIONS, link: "予約の一覧を見る" };
      return render(c, TITLE, messageBody({ heading: "このイベントには、申し込み済みです", text, ...link }));
    }
    const offer = await offerOf(c, o, who);
    return offer instanceof Response ? offer : entryPage(c, o, who, offer, { values: await lastContact(c, who) });
  }),
);

/**
 * もう申し込んでいれば（二重に送られたか、申し込んだ後で前の画面に戻った）、それを見せる。後から送られた内容 v が違えば、反映していない
 * ことも知らせる。スタッフが入れたか直した申し込みでは、内容が同じでも違っても、いつも知らせる。申し込んでいなければ null
 */
async function enteredPage(c: C, o: Opened, who: Applicant, v: Checked<z.infer<typeof contactForm>>) {
  const mine = await entered(c, o, who);
  if (!mine) return null;
  const isSamePeople = isSameCounts(o.event.prices, o.asked, mine.counts);
  const isSame = mine.isOwn && v.ok && v.data.name === mine.name && v.data.phone === mine.phone && isSamePeople;
  return c.redirect(bookedPath(o.facility, mine.id, isSame));
}

entry.post(
  PATH,
  onEvent(entryPath, async (c, o, who) => {
    const { facility, event, counts } = o;
    const sent = await sentValues(c);
    // メンバーの名前と電話番号は、送られたものを使わない
    const v = checkValues(contactForm, { ...sent, ...who.member });
    const mine = await enteredPage(c, o, who, v);
    if (mine) return mine;
    const offer = await offerOf(c, o, who, sent["terms"]);
    if (offer instanceof Response) return offer;
    const notice = NOTICES[offer.result];
    if (!v.ok || o.isGone || notice)
      return entryPage(c, o, who, offer, { values: sent, errors: v.ok ? [] : v.errors, notice });
    const over = await countConfirm(c, facility, TITLE, backOf(o));
    if (over) return over;
    const { userId, email } = who;
    const { price } = offer;
    const fees = facility.eventFees;
    const people = countsText(event, facility.kinds, counts);
    const what = { event: event.name, entered: `${event.name}（${people}）` };
    const place = { facility: facility.name, phone: facility.phone, ...what };
    const id = await c.var.store.entries.add(
      facility.tenantId,
      { event, customer: { userId, email, ...v.data }, counts, price, fees },
      { actor: visitorActor(c, userId), detail: `${placeText(event.courts.join("・"), event)}、${people}` },
      (code) => {
        const to = email && { ...place, to: email, isGuest: userId === null };
        return to ? bookedMail(c.env.config, to, [{ ...event, code, price }], fees) : null;
      },
    );
    if (id) {
      c.var.sendQueuedMails();
      return c.redirect(bookedPath(facility, id));
    }
    // 確かめた後に、ほかの人か、自分の別の端末が先に申し込んだか、施設が日時かコートを変えた
    const twin = await enteredPage(c, o, who, v);
    if (twin) return twin;
    const latest = { ...o, event: (await findEvent(c, facility)) ?? event };
    const again = await offerOf(c, latest, who);
    if (again instanceof Response) return again;
    return entryPage(c, latest, who, again, { values: sent, notice: NOTICES[again.result] });
  }),
);
