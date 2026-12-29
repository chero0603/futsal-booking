// 施設のお客さんと、メンバーの規則（docs/booking-staff.md「お客さんとメンバー」）。どちらの料金になるかは court-rate.ts の isMember
import { isMember } from "./court-rate.ts";
import { csvFile } from "./csv.ts";
import { normalizeField } from "./fields.ts";
import { addDays, monthEnd, timeOf } from "./jst.ts";
import { type EraseLine, noticeLine } from "./retention.ts";
import { longDate } from "./schedule.ts";

/** お客さんについて、スタッフが入れるもの。memberUntil は、メンバーの期限の日（メンバーでなければ null） */
export type CustomerContent = { name: string; phone: string; email: string | null; memberUntil: string | null };

/** お客さんについて、スタッフだけが見る、メモと、帯で出す注意（docs/booking-staff.md「お客さんの画面」）。書いていなければ空 */
export type CustomerNote = { note: string; caution: string };

/** 一覧の 1 ページに出す人数 */
export const MAX_LISTED = 50;
/** 書き出す 1 つのファイルに入れる人数（Worker の CPU の上限に収めるため） */
export const MAX_EXPORTED = 1000;

/** 「今月で期限が切れるメンバー」の、期限の日の、はじめと終わり。もう切れた人は、入れない */
export type ExpiringDays = { from: string; to: string };
export const expiringDays = (today: string): ExpiringDays => ({ from: today, to: monthEnd(today) });

/** 一覧の絞り込み。label は札の文、who は、当てはまる人の呼び名 */
export const CUSTOMER_FILTERS = {
  member: { label: "メンバー", who: "メンバー" },
  expiring: { label: "今月で期限が切れる", who: "今月で期限が切れるメンバー" },
  lapsed: { label: "60 日来ていない", who: "60 日来ていないお客さん" },
  caution: { label: "注意あり", who: "注意のあるお客さん" },
  erasing: { label: "30 日以内に消える", who: "30 日以内に消えるお客さん" },
} as const;
export type CustomerFilter = keyof typeof CUSTOMER_FILTERS;
export const isCustomerFilter = (name: string): name is CustomerFilter => Object.hasOwn(CUSTOMER_FILTERS, name);

/** 「60 日来ていない」の日数。いちばん新しい来店が、この日数だけ前の日か、それより前 */
const LAPSED_DAYS = 60;
/** last までの 60 日来ていない人の、来ていない日のはじめ。「数字」の、足が遠のいた人（stats-details.ts）も、これで決める */
export const lapsedFrom = (last: string) => addDays(last, 1 - LAPSED_DAYS);
/** 絞り込みと、その境の日。since の時から後に来た人は、除く */
export type Narrowed =
  | { by: "member"; from: string }
  | ({ by: "expiring" } & ExpiringDays)
  | { by: "lapsed"; since: Date }
  | { by: "caution" }
  // その日までに、会員でないお客さんの情報の期限が来る（retention.ts）
  | { by: "erasing"; line: EraseLine };
export function narrowedBy(filter: CustomerFilter, today: string): Narrowed {
  if (filter === "member") return { by: filter, from: today };
  if (filter === "expiring") return { by: filter, ...expiringDays(today) };
  if (filter === "lapsed") return { by: filter, since: timeOf(lapsedFrom(today), 0) };
  if (filter === "erasing") return { by: filter, line: noticeLine(today) };
  return { by: filter };
}

/** 書き出した記録の文。さがした文字は、名前や連絡先のことがあるので、残さない */
export function exportDetail(filter: CustomerFilter | null, isSearched: boolean, count: number) {
  const from = filter && CUSTOMER_FILTERS[filter].who;
  const who = isSearched ? `${from ? `${from}のうち、` : ""}さがした人` : (from ?? "全員");
  return `${who}、${count.toLocaleString("ja-JP")} 人`;
}

/** 空白を除いた名前。同じ名前かは、これで比べる（infra/db/customers.ts の SAME_CONTACT と同じ決まり） */
export const bareName = (name: string) => name.replace(/\s/g, "");

/** 名前かチーム名が同じか。空白と、全角と半角・大文字と小文字の違いは見ない（書いた人によって違うため） */
export function isSameText(a: string, b: string) {
  const [left, right] = [a, b].map((text) => bareName(text.normalize("NFKC")).toLowerCase());
  return left === right;
}

/** チーム名のある、前の予約。customerId と name は、お客さんの行のもの */
export type PastTeam = { customerId: string; name: string; teamName: string; showName: boolean };

/**
 * 前の予約（新しい順）からみて、v の予約でも、お客さんの表にチーム名を出さないか。前の予約は、人（お客さんの行）ごとに、いちばん新しい
 * もの（v と同じチーム名のものがあれば、その中で）。何人かいれば、名前かチーム名が v と同じ人（いなければ、全員）のうち、1 人でも
 * 出していなければ、出さない
 */
export function hidesTeam(past: PastTeam[], v: { name: string; teamName: string }) {
  const isSameTeam = ({ teamName }: PastTeam) => isSameText(teamName, v.teamName);
  const latest = [...Map.groupBy(past, ({ customerId }) => customerId).values()].flatMap(
    (own) => own.find(isSameTeam) ?? own.slice(0, 1),
  );
  const near = latest.filter((one) => isSameText(one.name, v.name) || isSameTeam(one));
  return (near.length ? near : latest).some(({ showName }) => !showName);
}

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

/** 書き出すお客さんの CSV。1 人は、見出しの順の値（無ければ空）。取り込みのひな形と同じ見出しなので、そのまま取り込める */
export const customersCsv = (people: string[][]) =>
  csvFile([["名前", "電話番号", "メールアドレス", "メンバーの期限"], ...people]);

const NOTE_FIELDS = ["note", "caution"] as const satisfies (keyof CustomerNote)[];

/** メモと注意のうち、直した所の名前。操作の記録に残すので、書いた文は入れない。同じなら空 */
export const noteChange = (before: CustomerNote, after: CustomerNote) =>
  [...(before.note === after.note ? [] : ["メモ"]), ...(before.caution === after.caution ? [] : ["注意"])].join("、");

/**
 * 見ていた文（seen）を直して送ったもの（sent）と、いまの文（now）から、保存するメモと注意を決める。1 欄ごとに決め、送った人が直していない
 * 欄は、いまの文のままにする（見ている間に、ほかの人が書いた注意を、古い文に戻さないため）。clashes は、2 人が別の文に直していた欄で、
 * 保存せずに、残す文を選んでもらう。見ていた文が分からない欄は、いまの文と違えば、ぶつかったものとする
 */
export function mergeNote(seen: Record<keyof CustomerNote, string | undefined>, sent: CustomerNote, now: CustomerNote) {
  const merged = (field: keyof CustomerNote) => (sent[field] === seen[field] ? now[field] : sent[field]);
  const isClash = (field: keyof CustomerNote) => merged(field) !== now[field] && seen[field] !== now[field];
  return { merged: { note: merged("note"), caution: merged("caution") }, clashes: NOTE_FIELDS.filter(isClash) };
}
