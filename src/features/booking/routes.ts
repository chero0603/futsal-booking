// お客さんが、ネットでコートを予約する（docs/booking.md「ネットの予約」）。スケジュール表で選んだ枠（features/facility）の、名前と
// 金額を確かめて確定し（book）、受付番号を受け取る（booked。イベントの申し込み（entry.ts）の後も同じ）
import { Hono } from "hono";
import type { z } from "zod";
import { type BookingDay, checkBooking, codeText } from "../../domain/booking.ts";
import { bookedMail } from "../../domain/booking-mail.ts";
import { chargeText } from "../../domain/cancel-fee.ts";
import { DAY_END, yen } from "../../domain/court-rate.ts";
import { memberText } from "../../domain/customer.ts";
import { dateOf, timeOf } from "../../domain/jst.ts";
import { mapUrl } from "../../domain/place.ts";
import { willRemind } from "../../domain/reminder.ts";
import { periodParts, placeText } from "../../domain/schedule.ts";
import { visitorActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import {
  bookPath,
  dayPath,
  type Facility,
  onFacility,
  readyVisitor,
  type Slot,
  slotQuery,
  weekPath,
} from "../../http/facility.ts";
import { type Checked, checked, checkValues, sentValues, teamName } from "../../http/forms.ts";
import { inApp } from "../../http/in-app.ts";
import { markOf } from "../../http/opened-by.ts";
import { afterBooking } from "../../http/own-booking.ts";
import { pushOf } from "../../http/push.ts";
import { render } from "../../http/render.ts";
import { RESERVATIONS } from "../../http/session.ts";
import {
  type Applicant,
  applicantOf,
  bookedPath,
  contactForm,
  contactOf,
  countConfirm,
  feesText,
  type Filled,
  lastContact,
  limitPage,
  statusOf,
} from "./confirm.ts";
import { entry } from "./entry.ts";
import { bookBody, bookedBody } from "./views.ts";
import { wait } from "./wait.ts";

export const booking = new Hono<AppEnv>();
booking.route("/", entry);
booking.route("/", wait);

const TITLE = "コートの予約";
const CHANGED = "料金かキャンセル料が変わりました。新しい金額を確かめて、もう一度「予約を確定する」を押してください。";

// ---------- 枠 ----------

/** 開いた枠。day は、その日の空き */
type Opened = { facility: Facility; court: Facility["courts"][number]; day: BookingDay; asked: Slot };

const spanOf = ({ date, start, end }: Slot) => ({ startAt: timeOf(date, start), endAt: timeOf(date, end) });

/** URL の枠を開き、本人を確かめて、run に進む。形の違う値と、出していないコートは 404 */
const onBook = (run: (c: C, o: Opened, who: Applicant) => Promise<Response>) =>
  onFacility(async (c, facility) => {
    const { data: asked } = slotQuery.safeParse(c.req.query());
    const court = facility.courts.find(({ id }) => id === asked?.court);
    if (!asked || !court) return c.notFound();
    const who = await applicantOf(c, facility, bookPath(facility, asked));
    if (who instanceof Response) return who;
    const { date } = asked;
    const uses = await c.var.store.courtUses.between(facility.tenantId, timeOf(date, 0), timeOf(date, DAY_END), null);
    const { courts, kinds } = facility;
    const day = { date, courts, kinds, uses, rules: facility, now: new Date() };
    return run(c, { facility, court, asked, day }, who);
  });

// ---------- 確かめて、確定する ----------

/** 確定できるときの、料金とキャンセル料 */
type Offer = Extract<ReturnType<typeof checkBooking>, { price: number }>;
const bookForm = contactForm.extend({ teamName, showName: checked });
/** 確かめる画面から送られた値 */
type Sent = Checked<z.infer<typeof bookForm>>;

/** 上限に達していて確定できないときに、戻る所 */
const backOf = ({ facility, asked }: Opened) => ({ href: dayPath(facility, asked.date), link: "スケジュールに戻る" });

/**
 * 枠が取れなかったとき。同じ枠に本人の予約があれば（二重に送られたか、確定の後で前の画面に戻った）、それを見せる。後から送られた
 * 内容が違うか、前に使っていた人の画面から送られたものなら、反映していないことも知らせる。スタッフが入れたか直した予約（isOwn でない）では、
 * 内容が同じでも違っても、いつも知らせる（docs/booking.md「ネットの予約」）。アプリの画面には、チーム名を表に出すかの欄が無いので、それは
 * 比べない。無ければ、取れなかったわけを知らせる
 */
async function lost(c: C, o: Opened, who: Applicant, error: "taken" | "closed" | "full", sent?: Sent) {
  const { facility, court, asked } = o;
  const slot = { courtId: court.id, ...spanOf(asked) };
  const twin = await c.var.store.ownBookings.twin(facility.tenantId, slot, who);
  if (twin) {
    const { id, isOwn, ...content } = twin;
    const chosen = inApp(c) && { showName: content.showName };
    const v: Record<string, unknown> = { ...(sent?.ok && { ...sent.data, ...chosen }), kind: asked.kind };
    const isSame = sent ? isOwn && Object.entries(content).every(([key, value]) => v[key] === value) : !who.switched;
    return c.redirect(bookedPath(facility, id, isSame));
  }
  return error === "full"
    ? limitPage(c, TITLE, backOf(o))
    : c.redirect(weekPath(facility, asked.date, { error, date: asked.date }));
}

/** 確定できるかを確かめる。できなければ、そのときの画面を返す。sent は、確定するときに送られた値（見せた金額も入っている） */
async function offerOf(c: C, o: Opened, who: Applicant, sent?: Sent): Promise<Offer | Response> {
  const { facility, court, day, asked } = o;
  const memberUntil = who.member?.memberUntil ?? null;
  const ahead = await c.var.store.ownBookings.ahead(facility.tenantId, who, day.now);
  const given = { fees: facility.courtFees, ahead, shown: sent?.sent["terms"] };
  const check = checkBooking(day, court, { ...asked, memberUntil }, given);
  return check.result === "ok" || check.result === "changed" ? check : lost(c, o, who, check.result, sent);
}

function bookPage(c: C, o: Opened, who: Applicant, offer: Offer, filled: Filled) {
  const { facility, court, asked } = o;
  const kind = facility.kinds.length > 1 ? facility.kinds.find(({ id }) => id === asked.kind)?.name : undefined;
  const body = bookBody({
    ...contactOf(facility, who, bookPath(facility, asked), filled),
    ...periodParts(spanOf(asked)),
    place: [facility.name, court.name, ...(kind ? [kind] : [])].join("・"),
    price: yen(offer.price),
    memberNote: who.member ? memberText(who.member.memberUntil, asked.date) : "",
    fees: feesText(facility.courtFees),
    cancel: chargeText(offer.cancel),
    terms: offer.terms,
    app: inApp(c),
    back: dayPath(facility, asked.date),
  });
  return render(c, TITLE, body, { form: true, status: statusOf(c) });
}

booking.get(
  "/f/:slug/book",
  onBook(async (c, o, who) => {
    const offer = await offerOf(c, o, who);
    if (offer instanceof Response) return offer;
    return bookPage(c, o, who, offer, {
      values: { ...(await lastContact(c, who)), showName: o.facility.showTeam ? "1" : "" },
    });
  }),
);

booking.post(
  "/f/:slug/book",
  onBook(async (c, o, who) => {
    const sent = await sentValues(c);
    // メンバーの名前と電話番号は、送られたものを使わない。アプリからの予約は、何が送られても、チーム名を表に出さない
    // （docs/booking.md「名前の出し方」）
    const v = checkValues(bookForm, { ...sent, ...who.member, ...(inApp(c) && { showName: "" }) });
    const offer = await offerOf(c, o, who, v);
    if (offer instanceof Response) return offer;
    const notice = offer.result === "changed" ? CHANGED : null;
    if (!v.ok || notice) return bookPage(c, o, who, offer, { values: sent, errors: v.ok ? [] : v.errors, notice });
    const { facility, court, asked } = o;
    const over = await countConfirm(c, facility, TITLE, backOf(o));
    if (over) return over;
    const { courtFees: fees } = facility;
    const { name, phone, ...team } = v.data;
    const { userId, email } = who;
    const time = { ...spanOf(asked), price: offer.price };
    const place = { facility: facility.name, phone: facility.phone, court: court.name };
    const saved = await c.var.store.bookings.reserve(
      facility.tenantId,
      {
        courtId: court.id,
        customer: { userId, email, name, phone },
        kind: asked.kind,
        fees,
        ...team,
        memo: "",
        times: [{ ...time, detail: placeText(court.name, time) }],
      },
      { actor: visitorActor(c, userId) },
      ([code = ""]) =>
        email
          ? bookedMail(c.env.config, { ...place, to: email, isGuest: userId === null }, [{ ...time, code }], fees)
          : null,
    );
    // 確かめた後に、ほかの人が先に入れたか、自分の別の予約で上限に達した
    if (typeof saved === "string") return lost(c, o, who, saved, v);
    c.var.sendQueuedMails();
    return c.redirect(bookedPath(facility, saved.id));
  }),
);

// ---------- 予約が入った後 ----------

booking.get(
  "/f/:slug/booked/:id",
  onFacility(async (c, facility) => {
    const who = await readyVisitor(c, c.req.path);
    if (who instanceof Response) return who;
    const isGuest = who.userId === null;
    const booked = await c.var.store.ownBookings.find(c.req.param("id") ?? "", who);
    if (booked?.tenantId !== facility.tenantId) return c.notFound();
    // 取り消した後に、戻って開いたとき
    if (booked.status === "canceled") return c.redirect(RESERVATIONS);
    const isEvent = booked.eventId !== null;
    const again = c.req.query("again") === "1";
    const title = isEvent ? "申し込みました" : "予約できました";
    const body = bookedBody({
      heading: again ? "予約済みです" : title,
      ...periodParts(booked),
      place: `${facility.name}・${booked.what}`,
      price: yen(booked.price),
      fees: feesText(booked.fees),
      code: codeText(booked.code),
      again,
      fixed: isEvent ? "人数" : "日時",
      mailed: who.email !== null,
      reminds: who.email !== null && willRemind(booked, new Date()),
      isGuest,
      mark: await markOf(c, who),
      isCourt: booked.eventId === null,
      after: afterBooking(c, booked, new Date()),
      map: mapUrl(facility),
      canScan: inApp(c),
      push: await pushOf(c, c.req.path),
      phone: facility.phone,
      list: RESERVATIONS,
      back: weekPath(facility, dateOf(booked.startAt)),
    });
    return render(c, title, body, { form: isGuest });
  }),
);
