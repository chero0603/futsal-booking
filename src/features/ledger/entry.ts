// 台帳で予約か休業を入れる・直すときの、日とコートの空き（docs/booking.md「台帳」）。入れる所は new.ts、直す所は change.ts
import { z } from "zod";
import { DAY_END, offered, quote, yen } from "../../domain/court-rate.ts";
import { dateOf, timeOf } from "../../domain/jst.ts";
import { canEnter, staffRules } from "../../domain/ledger.ts";
import { isTaken } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import { type Booking, shownKinds, usesOn } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import type { Choice } from "../../http/views/fields.ts";

/** 選んだ時間がふさがっているときの文。選んでいるあいだは BUSY、入れるか保存するときは TAKEN */
export const BUSY = "この時間は、ふさがっています。ほかの時間かコートを選んでください。";
export const TAKEN = "先に予約が入りました。ほかの時間かコートを選んでください。";
const NOT_LENT = "この時間は、このコートを借りられません。はじまりとおわりを選び直してください。";

/** 画面の欄の値。名前は、欄の id と同じ */
export type Values = Record<string, string>;
/** 開いた日とコート */
export type Entry = NonNullable<Awaited<ReturnType<typeof readEntry>>>;

type Use = Awaited<ReturnType<typeof usesOn>>[number];

/** 送られた日付。入れられない日（過ぎた日と、1 年より先）なら null。直しているものの日（own）なら、過ぎていても開ける */
export function readDate(sent: string | undefined, own?: Date) {
  const date = z.iso.date().safeParse(sent).data ?? "";
  const isOwn = own !== undefined && date === dateOf(own);
  return isOwn || canEnter(date, dateOf(new Date())) ? date : null;
}

/** その日のふさがりと、入れるときの条件。isOwn は、直しているもの（それがふさいでいる時間は、空きと数える）か */
export async function readDay(c: C, o: OpenedFacility, date: string, isOwn: (use: Use) => boolean) {
  const now = new Date();
  const uses = (await usesOn(c, o, date)).filter((use) => !isOwn(use));
  return { date, uses, ...staffRules(o.facility.step, date < dateOf(now) ? timeOf(date, 0) : now) };
}

/**
 * 日とコートを開く。入れられない日か、出していないコートなら null。booking を直すときは、その予約の日・コート・種類なら、
 * 過ぎていても、隠していても開ける
 */
export async function readEntry(
  c: C,
  o: OpenedFacility,
  sent: { date?: string | undefined; court?: string | undefined },
  booking?: Booking,
) {
  const date = readDate(sent.date, booking?.startAt);
  const courts = o.facility.courts
    .filter((court) => !court.hidden || court.id === booking?.courtId)
    .map((court) => ({ ...court, rates: court.hidden ? [] : offered(court.rates, shownKinds(o)) }));
  const court = courts.find(({ id }) => id === sent.court);
  if (!date || !court) return null;
  return {
    ...(await readDay(c, o, date, (use) => use.bookingId === booking?.id)),
    court,
    courts,
    kinds: o.facility.kinds.filter((kind) => !kind.hidden || kind.id === booking?.kind),
  };
}

export type Span = { start: number; end: number };
/** 選んだ時間。数でない時刻は、どの時刻とも合わない。はじまりと一緒に動いたおわりが 24:00 を越えたら、24:00 にする */
export const readTime = (sent: Values): Span => ({
  start: Number(sent["start"]),
  end: Math.min(Number(sent["end"]), DAY_END),
});
export const spanOf = (date: string, { start, end }: Span) => ({
  startAt: timeOf(date, start),
  endAt: timeOf(date, end),
});

/** 選んだ時間に入れられない理由。busy は、ふさがっているときの文 */
export const whyNot = ({ court, date, uses }: Pick<Entry, "court" | "date" | "uses">, time: Span, busy: string) =>
  isTaken(court, date, uses, time) ? busy : NOT_LENT;

/** 選択肢。free でなければ、理由を付けて、選べないようにする */
export const choice = (value: string, label: string, free = true, reason = ""): Choice =>
  free ? { value, label } : { value, label: `${label}（${reason}）`, disabled: true };

/**
 * 選んだ時間の料金を計算し、種類と料金の欄の値と、種類の選択肢にする。種類は、その時間に料金のあるものにそろえる（1 つも無ければ、
 * 選んだもののまま）。計算した料金が、前に見せたもの（quoted）から変わっていなければ、手で直した料金を残す。booked は、直している
 * 予約の日時とコートが元のままのときの、その種類と料金（料金の設定やメンバーの期限が変わっていても、予約したときの料金のままにする）
 */
export function priced(
  { date, court, kinds }: Entry,
  sent: Values,
  memberUntil: string | null,
  booked: Pick<Booking, "kind" | "price"> | null = null,
) {
  const asked = { date, ...readTime(sent), memberUntil };
  const prices = kinds.map(({ id, name }) => ({
    id,
    name,
    price: id === booked?.kind ? booked.price : quote(court.rates, { ...asked, kind: id }),
  }));
  const lent = prices.filter(({ price }) => price !== null);
  const picked = lent.find(({ id }) => id === sent["kind"]) ?? lent[0];
  const kind = picked?.id ?? sent["kind"] ?? "";
  const quoted = String(picked?.price ?? "");
  return {
    values: { ...sent, kind, ...(quoted === sent["quoted"] ? {} : { price: quoted, quoted }) },
    // 選んである種類は、料金が無くても選べる形のままにする（選べない形にすると、ブラウザが送らない）
    kinds: prices.map(({ id, name, price }) =>
      price === null
        ? choice(id, name, id === kind, "この時間の料金がありません")
        : choice(id, `${name}（${yen(price)}）`),
    ),
  };
}
