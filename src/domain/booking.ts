// 予約の規則（docs/booking.md「予約」）
import { yen } from "./court-rate.ts";
import { type Period, placeText } from "./schedule.ts";

/** 予約の状態。arrived は受付済み、noShow は来なかった（visit.ts） */
export const BOOKING_STATUSES = ["booked", "arrived", "noShow", "canceled"] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

/** 直すことも取り消すこともできる予約か。来なかった予約は、受付の前に戻してから */
export const isActive = (status: BookingStatus) => status === "booked" || status === "arrived";

/** 受付番号（8 桁の数字）を作る */
export const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => n % 10).join("");

/** 受付番号を、読み上げやすく 4 桁ずつに分ける */
export const codeText = (code: string) => `${code.slice(0, 4)} ${code.slice(4)}`;

/** 予約のうち、スタッフが直せる所。court と kind は、画面に出す名前 */
export type BookingContent = Period & { court: string; kind: string; price: number; teamName: string; memo: string };

/** 直した所を、操作の記録に残す文。チーム名とメモは、お客さんのことが入るので、変えたことだけを残す */
export function changeText(before: BookingContent, after: BookingContent) {
  const change = (label: string, from: string, to: string) => (from === to ? [] : [`${label}${from} → ${to}`]);
  return [
    ...change("", placeText(before.court, before), placeText(after.court, after)),
    ...change("種類 ", before.kind, after.kind),
    ...change("料金 ", yen(before.price), yen(after.price)),
    ...(before.teamName === after.teamName ? [] : ["チーム名"]),
    ...(before.memo === after.memo ? [] : ["メモ"]),
  ].join("、");
}
