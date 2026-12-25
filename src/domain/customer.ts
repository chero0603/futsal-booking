// 施設のお客さんと、メンバーの規則（docs/booking-staff.md「お客さんとメンバー」）。どちらの料金になるかは court-rate.ts の isMember
import { isMember } from "./court-rate.ts";
import { normalizeField } from "./fields.ts";
import { longDate } from "./schedule.ts";

/** お客さんについて、スタッフが入れるもの。memberUntil は、メンバーの期限の日（メンバーでなければ null） */
export type CustomerContent = { name: string; phone: string; email: string | null; memberUntil: string | null };

/** 一覧に出す人数 */
export const MAX_LISTED = 50;

/** 空白を除いた名前。同じ名前かは、これで比べる（infra/db/customers.ts の SAME_CONTACT と同じ決まり） */
export const bareName = (name: string) => name.replace(/\s/g, "");

/** お客さんをさがす文字を、名前（空白を除く）・電話番号・メールアドレスと比べる形にする。phone は、番号でなければ null */
export function searchKeys(text: string) {
  const phone = normalizeField("phone", text);
  return {
    name: bareName(text),
    phone: /^\d+$/.test(phone) ? phone : null,
    email: normalizeField("email", text),
  };
}

/** today に、メンバーかどうか（例: メンバー（2027年3月31日まで）） */
export function memberLabel(memberUntil: string | null, today: string) {
  if (memberUntil === null) return "ビジター";
  return `${isMember(memberUntil, today) ? "メンバー" : "期限切れ"}（${longDate(memberUntil)}まで）`;
}

/** メンバーの期限がある人に見せる、date に使うときの料金のこと */
export const memberText = (memberUntil: string, date: string) =>
  isMember(memberUntil, date)
    ? `メンバーの料金です（期限は${longDate(memberUntil)}）。`
    : `メンバーの期限（${longDate(memberUntil)}）より後の日なので、ビジターの料金です。`;

/** 名前と連絡先のうち、直した所の名前。操作の記録に残すので、値は書かない。同じなら空 */
export const contactChange = (before: CustomerContent, after: CustomerContent) =>
  [
    ...(before.name === after.name ? [] : ["名前"]),
    ...(before.phone === after.phone ? [] : ["電話番号"]),
    ...(before.email === after.email ? [] : ["メールアドレス"]),
  ].join("、");

/** メンバーの期限の、前と後（例: なし → 2027年3月31日）。同じなら空 */
export function memberChange(before: string | null, after: string | null) {
  const text = (until: string | null) => (until === null ? "なし" : longDate(until));
  return before === after ? "" : `${text(before)} → ${text(after)}`;
}
