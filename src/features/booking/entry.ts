// お客さんが、イベントに申し込む（docs/booking.md「イベントの申し込み」）。選んだ人数（features/facility）の、名前と金額を確かめて
// 確定する。申し込んだ後の画面と、一覧・取り消しは、コートの予約と同じ
import { Hono } from "hono";
import type { z } from "zod";
import { bookedMail } from "../../domain/booking-mail.ts";
import { checkEntry, countsText, memberNote } from "../../domain/entry.ts";
import { isSameCounts } from "../../domain/event-price.ts";
import { placeText } from "../../domain/schedule.ts";
import { visitorActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { entryPath, eventEntryPath } from "../../http/entry.ts";
import { type Checked, checkValues, sentValues } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { RESERVATIONS } from "../../http/session.ts";
import { messageBody } from "../../http/views/pages.ts";
import {
  type Applicant,
  bookedPath,
  confirmPage,
  contactForm,
  countConfirm,
  type Filled,
  lastContact,
  limitPage,
} from "./confirm.ts";
import { entered, findEvent, onEvent, type Opened, pickAgain } from "./event.ts";

export const entry = new Hono<AppEnv>();

const TITLE = "イベントの申し込み";
const PATH = "/f/:slug/events/:eventId/entry";
const CHANGED =
  "日時・コート・料金・キャンセル料のどれかが変わりました。新しい内容を確かめて、もう一度「申し込みを確定する」を押してください。";

/** 確定できるときの、料金とキャンセル料 */
type Offer = Extract<ReturnType<typeof checkEntry>, { price: number }>;

/** 申し込めなかったわけと、人数を選ぶ所で出す知らせ */
const LOST = { canceled: "closed", closed: "closed", full: "taken", short: "taken" } as const;

/** 上限に達していて申し込めないときに、戻る所 */
const backOf = ({ facility, event, counts }: Opened) => ({
  href: eventEntryPath(facility, event, counts),
  link: "イベントに戻る",
});

/** 申し込めるかを確かめる。申し込めなければ、そのときの画面を返す。shown は、確かめる画面で見せた日時・コート・金額 */
async function offerOf(c: C, o: Opened, who: Applicant, shown?: string): Promise<Offer | Response> {
  const { facility, event, counts } = o;
  const now = new Date();
  const ahead = await c.var.store.ownBookings.ahead(facility.tenantId, who, now);
  const asked = { counts, memberUntil: who.member?.memberUntil ?? null };
  const check = checkEntry(event, asked, { fees: facility.eventFees, ahead, shown }, now);
  if ("price" in check) return check;
  return check.result === "limit" ? limitPage(c, TITLE, backOf(o)) : pickAgain(c, o, LOST[check.result]);
}

function entryPage(c: C, o: Opened, who: Applicant, offer: Offer, filled: Filled) {
  const { facility, event, counts } = o;
  const page = {
    title: TITLE,
    path: entryPath(facility, event, counts),
    period: event,
    what: [event.name, ...event.courts],
    people: countsText(event, facility.kinds, counts),
    memberNote: memberNote(event, counts, who.member?.memberUntil ?? null),
    fees: facility.eventFees,
    back: eventEntryPath(facility, event, counts),
    ...offer,
  };
  return confirmPage(c, facility, who, page, filled);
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
 * もう申し込んでいれば（二重に送られたか、確定の後で前の画面に戻った）、それを見せる。後から送られた内容 v が違えば、反映していない
 * ことも知らせる。申し込んでいなければ null
 */
async function enteredPage(c: C, o: Opened, who: Applicant, v: Checked<z.infer<typeof contactForm>>) {
  const mine = await entered(c, o, who);
  if (!mine) return null;
  const isSamePeople = isSameCounts(o.event.prices, o.counts, mine.counts);
  const isSame = v.ok && v.data.name === mine.name && v.data.phone === mine.phone && isSamePeople;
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
    const notice = offer.result === "changed" ? CHANGED : null;
    if (!v.ok) return entryPage(c, o, who, offer, { values: sent, errors: v.errors, notice });
    if (notice) return entryPage(c, o, who, offer, { values: sent, notice });
    const over = await countConfirm(c, facility, TITLE, backOf(o));
    if (over) return over;
    const { userId, email } = who;
    const { price } = offer;
    const fees = facility.eventFees;
    const people = countsText(event, facility.kinds, counts);
    const place = { facility: facility.name, phone: facility.phone, event: `${event.name}（${people}）` };
    const id = await c.var.store.entries.add(
      facility.tenantId,
      { event, customer: { userId, email, ...v.data }, counts, price, fees },
      { actor: visitorActor(c, userId), detail: `${placeText(event.courts.join("・"), event)}、${people}` },
      (code) => (email ? bookedMail(c.env.config, { ...place, to: email }, [{ ...event, code, price }], fees) : null),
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
    return again instanceof Response ? again : entryPage(c, latest, who, again, { values: sent, notice: CHANGED });
  }),
);
