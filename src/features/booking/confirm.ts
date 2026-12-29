// 名前と金額を確かめて送る画面（docs/booking.md「ネットの予約」の 2〜4）で、コートの予約（routes.ts）・イベントの申し込み（entry.ts）・
// キャンセル待ち（wait.ts）が、いっしょに使う所。進めるのは、ログインするか、メールアドレスを確かめた人だけ
import { z } from "zod";
import { MAX_AHEAD } from "../../domain/booking.ts";
import { type CancelFee, feeText, sortFees } from "../../domain/cancel-fee.ts";
import { GUEST_NOTE } from "../../domain/retention.ts";
import { resumeTime } from "../../domain/ua.ts";
import type { C } from "../../http/context.ts";
import { type Facility, guestOf, memberOf, reviewOnlyPage, type Visitor, visitorOf } from "../../http/facility.ts";
import type { FieldError } from "../../http/fields.ts";
import { askPhone } from "../../http/first-phone.ts";
import { customerName, customerPhone } from "../../http/forms.ts";
import { isOtherVisitor, markOf, reopen, switchedVisitorNotice } from "../../http/opened-by.ts";
import { render } from "../../http/render.ts";
import { clientIp } from "../../http/send-code.ts";
import { withNext } from "../../http/session.ts";
import { messageBody } from "../../http/views/pages.ts";
import { connectionLimitText } from "./views.ts";

/**
 * 予約する本人。member は、施設のメンバーなら、施設に登録してある名前・電話番号・期限。mark は、画面を開いた人として、フォームに入れる印、
 * switched は、使う人が替わったので見せ直したときの知らせ
 */
export type Applicant = Visitor & {
  member: Awaited<ReturnType<typeof memberOf>>;
  mark: string;
  switched: string | null;
};
/**
 * 本人を確かめていなければ、確かめた後に、この画面（path）へ戻ってもらう（電話番号を聞く人も同じ。src/http/first-phone.ts）。この施設で
 * 予約できない人には、そう知らせる。画面を開いた後に、
 * 使う人が替わっていれば、送られた名前や電話番号（前の人のもの）を使わずに、いまの人の画面を開き直す
 */
export async function applicantOf(c: C, facility: Facility, path: string): Promise<Applicant | Response> {
  if (!facility.bookable) return reviewOnlyPage(c);
  const who = await visitorOf(c);
  if (!who) return c.redirect(withNext("/login", path));
  if (c.req.method === "POST" && (await isOtherVisitor(c, who))) return reopen(c, path);
  const asked = await askPhone(c, who, path, facility);
  if (asked) return asked;
  const member = await memberOf(c, facility, who);
  return { ...who, member, mark: await markOf(c, who), switched: await switchedVisitorNotice(c, who) };
}

/** 名前と電話番号の欄。メンバーなら、施設に登録してあるものを使い、送られたものは使わない */
export const contactForm = z.object({ name: customerName, phone: customerPhone });
/** はじめて開いたときに、欄に入れておくもの */
export async function lastContact(c: C, who: Applicant) {
  const last = await c.var.store.ownBookings.contact(who);
  return { name: who.name || (last?.name ?? ""), phone: who.phone ?? last?.phone ?? "" };
}

export const feesText = (fees: CancelFee[]) => sortFees(fees).map(feeText).join("、") || "かかりません";

/** 欄の値と、送ったときの誤り、確定しなかったわけ */
export type Filled = { values: Record<string, string>; errors?: FieldError[]; notice?: string | null };
/** 送ったのに、もう一度同じ画面を見せるのは、確定しなかったときだけ */
export const statusOf = (c: C) => (c.req.method === "POST" ? 400 : 200);
/** 名前と電話番号の欄と、いっしょに出すもの。path は、この画面の URL */
export const contactOf = (
  facility: Facility,
  who: Applicant,
  path: string,
  { values, errors = [], notice = null }: Filled,
) => ({
  guest: guestOf(who, path),
  erased: GUEST_NOTE,
  hasEmail: who.email !== null,
  mark: who.mark,
  switched: who.switched,
  isMember: who.member !== null,
  phone: facility.phone,
  action: path,
  values,
  errors,
  notice,
});

/**
 * 確定した後の画面。isSame は、もう確定していたものと、後から送られた内容が同じか（違えば、反映していないと知らせる）。スタッフが入れたか
 * 直した予約と申し込みなら、内容が同じでも、呼ぶ側がいつも違う（false）とする（docs/booking.md「ネットの予約」）
 */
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
  const text = connectionLimitText(CONFIRM_LIMIT.max, resumeTime(v.retryAfterSec), facility.phone);
  return render(c, title, messageBody({ heading: "いまは、予約できません", text, ...back }), { status: 429 });
}
