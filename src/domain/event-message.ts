// イベントに申し込んだ人に、施設がまとめて送る連絡の決まり（docs/booking.md「イベントの申し込み」・docs/booking-staff.md「イベント」）
import type { BookingStatus } from "./booking.ts";
import type { Notice } from "./booking-mail.ts";
import type { Counts } from "./event-price.ts";
import { sha256 } from "./hash.ts";
import { addDays, dateOf, timeOf } from "./jst.ts";

/** 件名と本文の長さの上限 */
export const MAX_SUBJECT = 50;
export const MAX_BODY = 500;
/** 1 つのイベントから、日本時間の 1 日に送れる回数 */
export const MAX_DAILY = 3;
/** 今日の始まり（日本時間の 0 時）。ここから後に送った数を、今日の回数にする */
export const sinceOf = (now: Date) => timeOf(dateOf(now), 0);
/** 今日の回数を使い切っても、明日また送れるか。今日のうちに終わるイベントは、明日には送れない */
export const isOpenTomorrow = ({ endAt }: { endAt: Date }, now: Date) => endAt > timeOf(addDays(dateOf(now), 1), 0);

/** 1 件の申し込みと、そのお客さん。情報を消した人は、名前が空 */
type Entry = {
  customerId: string;
  status: BookingStatus;
  name: string;
  phone: string;
  email: string | null;
  counts: Counts;
};
/**
 * メールが届く人の数と、アドレスが無いので届かない人（申し込んだ順）。取り消した人と、情報を消した人は、どちらにも入らない。1 人が 2 件を持つことも
 * あるので（会員がアドレスを変えて、2 つの行が 1 人にまとまったとき）、人ごとにまとめる
 */
export function audienceOf(entries: Entry[]) {
  const people = Map.groupBy(
    entries.filter(({ status, name }) => status !== "canceled" && name),
    ({ customerId }) => customerId,
  );
  const unmailed = [...people.values()].flatMap((list) =>
    list
      .slice(0, 1)
      .filter(({ email }) => email === null)
      .map(({ name, phone }) => ({ name, phone, counts: list.map(({ counts }) => counts) })),
  );
  return { mailed: people.size - unmailed.length, unmailed };
}

/**
 * 確かめる画面で見せたものの印。申し込んでいる人（src/infra/db/events.ts の ENTRANTS）か、イベントの版か、このイベントからこれまでに送った数
 * （total）か、送る文のどれかが変われば、変わる。今日の回数では比べない。日付が変わると 0 に戻り、ほかの人が送ったことが分からなくなるため
 */
export const messageSeenOf = (
  { entrants, version, total }: { entrants: string; version: number; total: number },
  { subject, text }: Notice,
) => sha256(JSON.stringify([entrants, version, total, subject, text]));

/** 操作の記録に残す文。件名と本文は残さない */
export const sentText = (mailed: number, unmailed: number) =>
  `${mailed}人にメール${unmailed ? `（届かない人 ${unmailed}人）` : ""}`;
