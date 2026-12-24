// お客さんが、ネットでコートを予約する（docs/booking.md「ネットの予約」）。スケジュール表で選んだ枠（features/facility）の、名前と
// 金額を確かめて確定し（book）、受付番号を受け取る（booked）。進めるのは、ログインするか、メールアドレスを確かめた人だけ
import { Hono } from "hono";
import { z } from "zod";
import { type BookingDay, checkBooking, codeText, MAX_AHEAD } from "../../domain/booking.ts";
import { bookedMail } from "../../domain/booking-mail.ts";
import { type CancelFee, chargeText, feeText, sortFees } from "../../domain/cancel-fee.ts";
import { DAY_END, yen } from "../../domain/court-rate.ts";
import { memberText } from "../../domain/customer.ts";
import { maskEmail } from "../../domain/email.ts";
import { dateOf, timeOf } from "../../domain/jst.ts";
import { periodParts, placeText } from "../../domain/schedule.ts";
import { visitorActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import {
  bookPath,
  dayPath,
  type Facility,
  memberOf,
  onFacility,
  phoneLink,
  RESERVATIONS_LOGIN,
  type Slot,
  slotQuery,
  type Visitor,
  visitorOf,
  weekPath,
} from "../../http/facility.ts";
import type { FieldError } from "../../http/fields.ts";
import {
  type Checked,
  checked,
  checkValues,
  customerName,
  customerPhone,
  sentValues,
  teamName,
} from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { RESERVATIONS, withNext } from "../../http/session.ts";
import { messageBody } from "../../http/views/pages.ts";
import { bookBody, bookedBody } from "./views.ts";

export const booking = new Hono<AppEnv>();

const TITLE = "コートの予約";
const CHANGED = "料金かキャンセル料が変わりました。新しい金額を確かめて、もう一度「予約を確定する」を押してください。";

// ---------- 枠 ----------

/** 開いた枠。day は、その日の空き */
type Opened = { facility: Facility; court: Facility["courts"][number]; day: BookingDay; asked: Slot };

const spanOf = ({ date, start, end }: Slot) => ({ startAt: timeOf(date, start), endAt: timeOf(date, end) });
const feesText = (fees: CancelFee[]) => sortFees(fees).map(feeText).join("、") || "かかりません";

/** URL の枠を開いて、run に進む。形の違う値と、出していないコートは 404 */
const onSlot = (run: (c: C, o: Opened) => Response | Promise<Response>) =>
  onFacility(async (c, facility) => {
    const { data: asked } = slotQuery.safeParse(c.req.query());
    const court = facility.courts.find(({ id }) => id === asked?.court);
    if (!asked || !court) return c.notFound();
    const { date } = asked;
    const uses = await c.var.store.courtUses.between(facility.tenantId, timeOf(date, 0), timeOf(date, DAY_END), null);
    const { courts, kinds } = facility;
    return run(c, { facility, court, asked, day: { date, courts, kinds, uses, rules: facility, now: new Date() } });
  });

// ---------- 確かめて、確定する ----------

/** 確定できるときの、料金とキャンセル料 */
type Offer = Extract<ReturnType<typeof checkBooking>, { price: number }>;
/** 予約する本人。member は、施設のメンバーなら、施設に登録してある名前・電話番号・期限 */
type Applicant = Visitor & { member: Awaited<ReturnType<typeof memberOf>> };
const bookForm = z.object({ name: customerName, phone: customerPhone, teamName, showName: checked });
/** 確かめる画面から送られた値 */
type Sent = Checked<z.infer<typeof bookForm>>;

/** 先の予約が、上限に達しているとき */
const full = (c: C, o: Opened) =>
  render(
    c,
    TITLE,
    messageBody({
      heading: "これ以上は、予約できません",
      text: `先の予約は、1 つの施設で ${MAX_AHEAD} 件までです。どれかが終わるか、取り消すと、また予約できます。`,
      href: dayPath(o.facility, o.asked.date),
      link: "スケジュールに戻る",
    }),
  );

/**
 * 枠が取れなかったとき。同じ枠に本人の予約があれば（二重に送られたか、確定の後で前の画面に戻った）、それを見せる。後から送られた
 * 内容が違えば、反映していないことも知らせる。無ければ、取れなかったわけを知らせる
 */
async function lost(c: C, o: Opened, who: Visitor, error: "taken" | "closed" | "full", sent?: Sent) {
  const { facility, court, asked } = o;
  const slot = { courtId: court.id, ...spanOf(asked) };
  const twin = await c.var.store.ownBookings.twin(facility.tenantId, slot, who);
  if (twin) {
    const { id, ...content } = twin;
    const v: Record<string, unknown> = { ...(sent?.ok && sent.data), kind: asked.kind };
    const isSame = !sent || Object.entries(content).every(([key, value]) => v[key] === value);
    return c.redirect(`${facility.path}/booked/${id}${isSame ? "" : "?again=1"}`);
  }
  return error === "full" ? full(c, o) : c.redirect(weekPath(facility, asked.date, { error, date: asked.date }));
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

/** 本人の確認の後に、同じ枠の画面へ戻る、ログイン画面の URL */
const loginPath = ({ facility, asked }: Opened) => withNext("/login", bookPath(facility, asked));

type Filled = { values: Record<string, string>; errors?: FieldError[]; notice?: string | null };
function bookPage(
  c: C,
  o: Opened,
  { member, ...who }: Applicant,
  { price, cancel, terms }: Offer,
  { values, errors = [], notice = null }: Filled,
) {
  const { facility, court, asked } = o;
  const kind = facility.kinds.length > 1 ? facility.kinds.find(({ id }) => id === asked.kind)?.name : undefined;
  const body = bookBody({
    guest: who.userId === null ? { email: maskEmail(who.email), change: loginPath(o) } : null,
    isMember: member !== null,
    ...phoneLink(facility),
    action: bookPath(facility, asked),
    ...periodParts(spanOf(asked)),
    place: [facility.name, court.name, ...(kind ? [kind] : [])].join("・"),
    price: yen(price),
    memberNote: member ? memberText(member.memberUntil, asked.date) : "",
    fees: feesText(facility.courtFees),
    cancel: chargeText(cancel),
    terms,
    values,
    errors,
    notice,
    back: dayPath(facility, asked.date),
  });
  return render(c, TITLE, body, { form: true, status: errors.length || notice ? 400 : 200 });
}

/** 本人を確かめていなければ、確かめた後に、同じ枠の画面へ戻ってもらう */
const onBook = (run: (c: C, o: Opened, who: Applicant) => Promise<Response>) =>
  onSlot(async (c, o) => {
    const who = await visitorOf(c);
    return who ? run(c, o, { ...who, member: await memberOf(c, o.facility, who) }) : c.redirect(loginPath(o));
  });

booking.get(
  "/f/:slug/book",
  onBook(async (c, o, who) => {
    const offer = await offerOf(c, o, who);
    if (offer instanceof Response) return offer;
    const last = await c.var.store.ownBookings.contact(who);
    return bookPage(c, o, who, offer, {
      values: {
        name: who.name || (last?.name ?? ""),
        phone: who.phone ?? last?.phone ?? "",
        showName: o.facility.showTeam ? "1" : "",
      },
    });
  }),
);

booking.post(
  "/f/:slug/book",
  onBook(async (c, o, who) => {
    const sent = await sentValues(c);
    // メンバーの名前と電話番号は、送られたものを使わない
    const v = checkValues(bookForm, { ...sent, ...who.member });
    const offer = await offerOf(c, o, who, v);
    if (offer instanceof Response) return offer;
    const notice = offer.result === "changed" ? CHANGED : null;
    if (!v.ok) return bookPage(c, o, who, offer, { values: sent, errors: v.errors, notice });
    if (notice) return bookPage(c, o, who, offer, { values: sent, notice });
    const { facility, court, asked } = o;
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
      ([code = ""]) => (email ? bookedMail(c.env.config, { ...place, to: email }, [{ ...time, code }], fees) : null),
    );
    // 確かめた後に、ほかの人が先に入れたか、自分の別の予約で上限に達した
    if (typeof saved === "string") return lost(c, o, who, saved, v);
    c.var.sendQueuedMails();
    return c.redirect(`${facility.path}/booked/${saved.id}`);
  }),
);

// ---------- 予約が入った後 ----------

booking.get(
  "/f/:slug/booked/:id",
  onFacility(async (c, facility) => {
    const who = await visitorOf(c);
    if (!who) return c.redirect(RESERVATIONS_LOGIN);
    const isGuest = who.userId === null;
    const booked = await c.var.store.ownBookings.find(c.req.param("id") ?? "", who);
    if (booked?.tenantId !== facility.tenantId) return c.notFound();
    // 取り消した後に、戻って開いたとき
    if (booked.status === "canceled") return c.redirect(RESERVATIONS);
    const body = bookedBody({
      ...periodParts(booked),
      place: `${facility.name}・${booked.court}`,
      price: yen(booked.price),
      fees: feesText(booked.fees),
      code: codeText(booked.code),
      again: c.req.query("again") === "1",
      mailed: who.email !== null,
      isGuest,
      ...phoneLink(facility),
      list: RESERVATIONS,
      back: weekPath(facility, dateOf(booked.startAt)),
    });
    return render(c, TITLE, body, { form: isGuest });
  }),
);
