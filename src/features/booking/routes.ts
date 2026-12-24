// お客さんが、ネットでコートを予約する（docs/booking.md「ネットの予約」）。スケジュール表の ○ から枠を選び（slot）、名前と金額を
// 確かめて確定し（book）、受付番号を受け取る（booked）。選んで料金を見る所までは、だれでも進める。その先は、ログインするか、
// メールアドレスを確かめた人だけ
import { Hono } from "hono";
import { z } from "zod";
import { type BookingDay, checkBooking, codeText, MAX_AHEAD, pressedSlot } from "../../domain/booking.ts";
import { bookedMail } from "../../domain/booking-mail.ts";
import { type CancelFee, feeAt, feeText, sortFees } from "../../domain/cancel-fee.ts";
import { clock, DAY_END, yen } from "../../domain/court-rate.ts";
import { maskEmail } from "../../domain/email.ts";
import { duration } from "../../domain/facility.ts";
import { dateOf, timeOf } from "../../domain/jst.ts";
import { fullDate, periodParts, placeText } from "../../domain/schedule.ts";
import { actorOf } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { type Facility, onFacility, phoneLink, type Visitor, visitorOf, weekPath } from "../../http/facility.ts";
import type { FieldError } from "../../http/fields.ts";
import { type Checked, checked, checkForm, customerName, customerPhone, teamName } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { dayId } from "../../http/schedule.ts";
import { withNext } from "../../http/session.ts";
import { messageBody } from "../../http/views/pages.ts";
import { bookBody, bookedBody, type Picks, slotBody } from "./views.ts";

export const booking = new Hono<AppEnv>();

const TITLE = "コートの予約";
const CHANGED = "料金かキャンセル料が変わりました。新しい金額を確かめて、もう一度「予約を確定する」を押してください。";

// ---------- 枠 ----------

/** 枠を表す URL の値。時刻は、0 時からの分。○ を押したときは、end と kind が無い */
const minutes = z.coerce.number().int().min(0).max(DAY_END);
const slotQuery = z.object({
  court: z.string(),
  date: z.iso.date(),
  start: minutes,
  end: minutes.catch(0),
  kind: z.string().catch(""),
});
type SlotQuery = z.infer<typeof slotQuery>;
/** 開いた枠。day は、その日の空き */
type Opened = { facility: Facility; court: Facility["courts"][number]; day: BookingDay; asked: SlotQuery };
type Slot = NonNullable<ReturnType<typeof pressedSlot>>;

const slotPath = ({ path }: Facility, page: "slot" | "book", v: SlotQuery) =>
  `${path}/${page}?${new URLSearchParams({ ...v, start: String(v.start), end: String(v.end) })}`;
const spanOf = ({ date, start, end }: SlotQuery) => ({ startAt: timeOf(date, start), endAt: timeOf(date, end) });
const backTo = ({ facility, day }: Opened) => `${weekPath(facility, day.date)}#${dayId(day.date)}`;
const feesText = (fees: CancelFee[]) => sortFees(fees).map(feeText).join("、") || "かかりません";
/** いま取り消すときのキャンセル料（例: 9,000円（50%））。かからなければ null */
const cancelText = ({ fee, percent }: ReturnType<typeof feeAt>) => (fee ? `${yen(fee)}（${percent}%）` : null);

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

/** 選択肢。どれかを選ぶと、ほかの選んだものを保ったまま、枠を開き直す。はじまりを替えたら、長さを保つ */
function picksOf({ facility, court, asked }: Opened, slot: Slot): Picks[] {
  const { start, end, kind } = slot;
  const to = (over: Partial<SlotQuery>) => slotPath(facility, "slot", { ...asked, start, end, kind, ...over });
  const kinds = slot.kinds.map(({ id, name, price }) => ({
    label: name,
    note: price === null ? "この時間は選べません" : yen(price),
    href: price === null ? null : to({ kind: id }),
    current: id === kind,
  }));
  return [
    {
      id: "start",
      label: "はじまり",
      options: slot.starts.map((at) => ({
        label: clock(at),
        href: to({ start: at, end: at + end - start }),
        current: at === start,
      })),
    },
    {
      id: "end",
      label: "おわり",
      options: slot.ends.map((at) => ({
        label: clock(at),
        note: duration(at - start),
        href: to({ end: at }),
        current: at === end,
      })),
    },
    {
      id: "court",
      label: "コート",
      options: slot.courts.map(({ id, name, free }) => ({
        label: name,
        note: free ? "" : "空いていません",
        href: free ? to({ court: id }) : null,
        current: id === court.id,
      })),
    },
    ...(kinds.length > 1 ? [{ id: "kind", label: "料金の種類", options: kinds }] : []),
  ];
}

/** 選んだ枠と、その料金 */
function slotView(o: Opened, slot: Slot) {
  const { facility, day, asked } = o;
  const { start, end, kind, price } = slot;
  const booked = { price, fees: facility.courtFees, startAt: timeOf(day.date, start) };
  return {
    picks: picksOf(o, slot),
    kindNote: day.kinds.find(({ id }) => id === kind)?.note ?? "",
    hours: `${clock(start)}〜${clock(end)}`,
    price: yen(price),
    cancel: cancelText(feeAt(booked, day.now)),
    next: slotPath(facility, "book", { ...asked, start, end, kind }),
  };
}

booking.get(
  "/f/:slug/slot",
  onSlot((c, o) => {
    const { facility, court, day, asked } = o;
    const slot = pressedSlot(day, court, asked);
    const body = slotBody({
      name: facility.name,
      title: `${fullDate(day.date)} ${court.name}`,
      back: backTo(o),
      slot: slot && slotView(o, slot),
    });
    return render(c, facility.name, body);
  }),
);

// ---------- 確かめて、確定する ----------

/** 確定できるときの、料金とキャンセル料 */
type Offer = Extract<ReturnType<typeof checkBooking>, { price: number }>;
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
      href: backTo(o),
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
async function offerOf(c: C, o: Opened, who: Visitor, sent?: Sent): Promise<Offer | Response> {
  const { facility, court, day, asked } = o;
  const ahead = await c.var.store.ownBookings.ahead(facility.tenantId, who, day.now);
  const check = checkBooking(day, court, asked, { fees: facility.courtFees, ahead, shown: sent?.sent["terms"] });
  return check.result === "ok" || check.result === "changed" ? check : lost(c, o, who, check.result, sent);
}

/** 本人の確認の後に、同じ枠の画面へ戻る、ログイン画面の URL */
const loginPath = ({ facility, asked }: Opened) => withNext("/login", slotPath(facility, "book", asked));

type Filled = { values: Record<string, string>; errors?: FieldError[]; notice?: string | null };
function bookPage(
  c: C,
  o: Opened,
  who: Visitor,
  { price, cancel, terms }: Offer,
  { values, errors = [], notice = null }: Filled,
) {
  const { facility, court, asked } = o;
  const kind = facility.kinds.length > 1 ? facility.kinds.find(({ id }) => id === asked.kind)?.name : undefined;
  const body = bookBody({
    guest: who.userId === null ? { email: maskEmail(who.email), change: loginPath(o) } : null,
    action: slotPath(facility, "book", asked),
    ...periodParts(spanOf(asked)),
    place: [facility.name, court.name, ...(kind ? [kind] : [])].join("・"),
    price: yen(price),
    fees: feesText(facility.courtFees),
    cancel: cancelText(cancel),
    terms,
    values,
    errors,
    notice,
    back: backTo(o),
  });
  return render(c, TITLE, body, { form: true, status: errors.length || notice ? 400 : 200 });
}

/** 本人を確かめていなければ、確かめた後に、同じ枠の画面へ戻ってもらう */
const onBook = (run: (c: C, o: Opened, who: Visitor) => Promise<Response>) =>
  onSlot(async (c, o) => {
    const who = await visitorOf(c);
    return who ? run(c, o, who) : c.redirect(loginPath(o));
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
    const v = await checkForm(c, bookForm);
    const offer = await offerOf(c, o, who, v);
    if (offer instanceof Response) return offer;
    const notice = offer.result === "changed" ? CHANGED : null;
    if (!v.ok) return bookPage(c, o, who, offer, { values: v.sent, errors: v.errors, notice });
    if (notice) return bookPage(c, o, who, offer, { values: v.sent, notice });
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
      { actor: userId === null ? actorOf(c, "guest", "") : actorOf(c, "member", userId) },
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
    if (!who) return c.redirect(withNext("/login", c.req.path));
    const isGuest = who.userId === null;
    const booked = await c.var.store.ownBookings.find(facility.tenantId, c.req.param("id") ?? "", who);
    if (!booked) return c.notFound();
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
      back: weekPath(facility, dateOf(booked.startAt)),
    });
    return render(c, TITLE, body, { form: isGuest });
  }),
);
