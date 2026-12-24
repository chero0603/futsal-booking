// 名前と金額を確かめて、確定する画面（docs/booking.md「ネットの予約」の 2〜4）。コートの予約（routes.ts）・イベントの申し込み
// （entry.ts）・キャンセル待ち（wait.ts）で、いっしょに使う所。進めるのは、ログインするか、メールアドレスを確かめた人だけ
import { z } from "zod";
import { MAX_AHEAD } from "../../domain/booking.ts";
import { type CancelFee, chargeText, feeText, sortFees } from "../../domain/cancel-fee.ts";
import { yen } from "../../domain/court-rate.ts";
import { type Period, periodParts } from "../../domain/schedule.ts";
import { resumeTime } from "../../domain/ua.ts";
import type { C } from "../../http/context.ts";
import { type Facility, guestOf, memberOf, phoneLink, type Visitor, visitorOf } from "../../http/facility.ts";
import type { FieldError } from "../../http/fields.ts";
import { customerName, customerPhone } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { clientIp } from "../../http/send-code.ts";
import { withNext } from "../../http/session.ts";
import { messageBody } from "../../http/views/pages.ts";
import { bookBody, connectionLimitText } from "./views.ts";

/** 予約する本人。member は、施設のメンバーなら、施設に登録してある名前・電話番号・期限 */
export type Applicant = Visitor & { member: Awaited<ReturnType<typeof memberOf>> };
/** 本人を確かめていなければ、確かめた後に、この画面（path）へ戻ってもらう */
export async function applicantOf(c: C, facility: Facility, path: string): Promise<Applicant | Response> {
  const who = await visitorOf(c);
  return who ? { ...who, member: await memberOf(c, facility, who) } : c.redirect(withNext("/login", path));
}

/** 名前と電話番号の欄。メンバーなら、施設に登録してあるものを使い、送られたものは使わない */
export const contactForm = z.object({ name: customerName, phone: customerPhone });
/** はじめて開いたときに、欄に入れておくもの */
export async function lastContact(c: C, who: Applicant) {
  const last = await c.var.store.ownBookings.contact(who);
  return { name: who.name || (last?.name ?? ""), phone: who.phone ?? last?.phone ?? "" };
}

export const feesText = (fees: CancelFee[]) => sortFees(fees).map(feeText).join("、") || "かかりません";

export type Filled = { values: Record<string, string>; errors?: FieldError[]; notice?: string | null };
export const statusOf = ({ errors = [], notice }: Filled) => (errors.length || notice ? 400 : 200);
/** 確かめる画面。path は、この画面の URL、what は、コートかイベントの名前など（施設の名前に続けて出す）、back は、選ぶ所 */
type Page = { path: string; period: Period; what: string[]; back: string };
/** 名前と電話番号の欄と、いっしょに出すもの */
export const formOf = (
  facility: Facility,
  who: Applicant,
  v: Page,
  { values, errors = [], notice = null }: Filled,
) => ({
  guest: guestOf(who, v.path),
  isMember: who.member !== null,
  ...phoneLink(facility),
  action: v.path,
  ...periodParts(v.period),
  place: [facility.name, ...v.what].join("・"),
  values,
  errors,
  notice,
  back: v.back,
});

/** 確かめて、確定する画面。people は、イベントの人数（コートの予約なら null）、memberNote は、メンバーの料金のこと（無ければ ""） */
export function confirmPage(
  c: C,
  facility: Facility,
  who: Applicant,
  v: Page & {
    title: string;
    people: string | null;
    price: number;
    memberNote: string;
    cancel: { percent: number; fee: number };
    fees: CancelFee[];
    terms: string;
  },
  filled: Filled,
) {
  const body = bookBody({
    ...formOf(facility, who, v, filled),
    people: v.people,
    price: yen(v.price),
    memberNote: v.memberNote,
    fees: feesText(v.fees),
    cancel: chargeText(v.cancel),
    terms: v.terms,
  });
  return render(c, v.title, body, { form: true, status: statusOf(filled) });
}

/** 確定した後の画面。isSame は、もう確定していたものと、後から送られた内容が同じか（違えば、反映していないと知らせる） */
export const bookedPath = ({ path }: Facility, id: string, isSame = true) =>
  `${path}/booked/${id}${isSame ? "" : "?again=1"}`;

/** 選ぶ所へ戻るリンク */
type Back = { href: string; link: string };
/** 先の予約が、上限に達しているとき */
export const limitPage = (c: C, title: string, back: Back) =>
  render(
    c,
    title,
    messageBody({
      heading: "これ以上は、予約できません",
      text: `先の予約は、1 つの施設で ${MAX_AHEAD} 件までです。どれかが終わるか、取り消すと、また予約できます。`,
      ...back,
    }),
  );

/** 1 つの接続元から、1 日に確定できる数。アドレスをいくつも確かめて、1 人の上限を越えて枠を埋められないようにする */
const CONFIRM_LIMIT = { windowSec: 24 * 60 * 60, max: 30 };

/**
 * 確定の 1 件を数える。上限に達していれば、数えずに、そう知らせる画面を返す。確定できるかを確かめ終えて、書き込む直前に呼ぶ
 * （入力の誤りや、確定した後にもう一度送られたもので、数を使わないように）
 */
export async function countConfirm(c: C, facility: Facility, title: string, back: Back) {
  const v = await c.var.store.throttle.take([{ key: `confirm:ip:${clientIp(c)}`, limit: CONFIRM_LIMIT }]);
  if (v.ok) return null;
  const text = connectionLimitText({
    max: CONFIRM_LIMIT.max,
    resume: resumeTime(v.retryAfterSec),
    ...phoneLink(facility),
  });
  return render(c, title, messageBody({ heading: "いまは、予約できません", text, ...back }), { status: 429 });
}
