// 台帳で予約か休業を入れる・直すときの、日とコートの空き（docs/booking.md「台帳」）。入れる所は new.ts、直す所は change.ts
import { z } from "zod";
import { slotOf } from "../../domain/booking.ts";
import { DAY_END, offered, yen } from "../../domain/court-rate.ts";
import { dateOf, timeOf } from "../../domain/jst.ts";
import { canEnter, staffRules } from "../../domain/ledger.ts";
import { isTaken } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import type { Booking } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import type { Choice } from "../../http/views/fields.ts";
import { shownKinds } from "./page.ts";

export const TAKEN = "先に予約が入りました。ほかの時間かコートを選んでください。";
export const NOT_LENT = "この時間は、このコートを借りられません。はじまりとおわりを選び直してください。";

/** 画面の欄の値。名前は、欄の id と同じ */
export type Values = Record<string, string>;
/** 開いた日とコート */
export type Entry = NonNullable<Awaited<ReturnType<typeof readEntry>>>;

/** その日の、全コートのふさがり */
export const usesOn = (c: C, o: OpenedFacility, date: string) =>
  c.var.store.courtUses.ledger(o.tenant.id, timeOf(date, 0), timeOf(date, DAY_END));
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

/** 送られた時間と種類。数でない時刻は、どの時刻とも合わない */
export const readAsked = (sent: Record<string, string | undefined>) => ({
  start: Number(sent["start"]),
  end: Number(sent["end"]),
  kind: sent["kind"] ?? "",
});
export const spanOf = (date: string, { start, end }: { start: number; end: number }) => ({
  startAt: timeOf(date, start),
  endAt: timeOf(date, end),
});

/** 送られた時間に借りられなければ、その理由。endless なら、はじまりだけを確かめる */
export function timeError(entry: Entry, sent: Record<string, string | undefined>, { endless = false } = {}) {
  const { start, end, kind } = readAsked(sent);
  // メンバーかどうかは、借りられる時間には関わらない
  const slot = slotOf(entry, entry.court, { start, end, kind, memberUntil: null });
  if (slot?.start === start && (endless || slot.end === end)) return null;
  const span = { start, end: endless ? start + 1 : end };
  return isTaken(entry.court, entry.date, entry.uses, span) ? TAKEN : NOT_LENT;
}

/** 選択肢。free でなければ、理由を付けて、選べないようにする */
export const choice = (value: string, label: string, free = true, reason = ""): Choice =>
  free ? { value, label } : { value, label: `${label}（${reason}）`, disabled: true };
/** 種類の選択肢。その時間の料金を付ける。料金が無ければ選べない */
export const kindChoice = ({ id, name, price }: { id: string; name: string; price: number | null }) =>
  price === null ? choice(id, name, false, "この時間の料金がありません") : choice(id, `${name}（${yen(price)}）`);
