// 予約の共有（docs/booking.md「カレンダーと共有」）。コートの予約では、予約した人が、合い言葉の入ったリンクを作り、チームに送る。
// イベントでは、だれでも開けるイベントのページを、友だちに教える
import type { BookingStatus } from "./booking.ts";
import { deadlineOf } from "./event.ts";
import { type Period, periodText } from "./schedule.ts";

/**
 * 共有のリンクの合い言葉を作る。推測できない 128 ビットの乱数で、16 進の 32 文字にする（Cloudflare の記録が、URL の中の
 * 秘密と見なして伏せる形。docs/security-booking.md）
 */
export const newShareKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) => n.toString(16).padStart(2, "0")).join("");

/**
 * 予約した人が、共有についてできること。ready は始められる、shared は共有していて、止められる、canceled は取り消したが、
 * 共有は続いていて、止められる、none は取り消していて、することが無い
 */
export function shareState({ status, shareKey }: { status: BookingStatus; shareKey: string | null }) {
  if (status === "canceled") return shareKey ? "canceled" : "none";
  return shareKey ? "shared" : "ready";
}

/** イベントに申し込んだ人が、友だちに教えられるか。取り消した後と、友だちが申し込めない、締め切りの後は教えない */
export const canTell = (
  { status, ...event }: { status: BookingStatus; startAt: Date; closeHours: number },
  now: Date,
) => status !== "canceled" && now <= deadlineOf(event);

/** リンクと一緒に送る文（例: 2026年12月25日（金） 19:00〜21:00 うみ・Aコート）。what は、コートかイベントの名前 */
export const shareText = ({ facility, what, ...period }: Period & { facility: string; what: string }) =>
  `${periodText(period)} ${facility}・${what}`;
