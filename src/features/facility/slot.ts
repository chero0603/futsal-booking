// スケジュール表の上で、借りる枠を選ぶ（docs/booking.md「ネットの予約」の 1）。選んだものは URL に入れ、選び直すたびに開き直す。
// 表の ○ か、施設をさがす画面の時刻から開く
import { z } from "zod";
import { type BookingDay, longestCourt, pressedSlot } from "../../domain/booking.ts";
import { chargeText, feeAt } from "../../domain/cancel-fee.ts";
import { clock, DAY_END, quote, yen } from "../../domain/court-rate.ts";
import { memberText } from "../../domain/customer.ts";
import { duration } from "../../domain/facility.ts";
import { timeOf } from "../../domain/jst.ts";
import { fullDate } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import { bookPath, dayPath, type Facility, type Slot, slotPath, slotQuery } from "../../http/facility.ts";
import type { Picks } from "./views.ts";

/** ○ から開いたときは、end と kind が無い。さがす画面の時刻から開いたときは、court も無い */
const askedQuery = slotQuery.extend({ court: z.string().optional() });
type AskedSlot = z.infer<typeof askedQuery>;
/** URL で選んでいる枠。選んでいないか、形の違う値なら undefined */
export const askedSlot = (c: C) => askedQuery.safeParse(c.req.query()).data;

const NO_SLOT = "この時間は、空いていません。表から、ほかの時間を選んでください。";
type Opened = NonNullable<ReturnType<typeof pressedSlot>>;

/** 選択肢。どれかを選ぶと、ほかの選んだものを保ったまま開き直す。はじまりを替えたら、長さを保つ */
function picksOf(facility: Facility, chosen: Slot, slot: Opened): Picks[] {
  const { court, start, end, kind } = chosen;
  const to = (over: Partial<Slot>) => slotPath(facility, { ...chosen, ...over });
  const kinds = slot.kinds.map(({ id, name, price }) => ({
    label: name,
    note: price === null ? "この時間は選べません" : yen(price),
    href: price === null ? null : to({ kind: id }),
    current: id === kind,
  }));
  return [
    {
      name: "start",
      label: "はじまり",
      options: slot.starts.map((at) => ({
        label: clock(at),
        href: to({ start: at, end: at + end - start }),
        current: at === start,
      })),
    },
    {
      name: "end",
      label: "おわり",
      options: slot.ends.map((at) => ({
        label: clock(at),
        note: duration(at - start),
        href: to({ end: at }),
        current: at === end,
      })),
    },
    {
      name: "court",
      label: "コート",
      options: slot.courts.map(({ id, name, free }) => ({
        label: name,
        note: free ? "" : "空いていません",
        href: free ? to({ court: id }) : null,
        current: id === court,
      })),
    },
    ...(kinds.length > 1 ? [{ name: "kind", label: "料金の種類", options: kinds }] : []),
  ];
}

/** 頼まれたとおりには借りられずに、変えた所（一部だけが先に埋まったときや、はじまりを替えたとき）。無ければ空 */
const changedText = (asked: AskedSlot, { end, kind }: Opened, kindName: string) =>
  [
    asked.end && asked.end !== end ? `選んだ長さでは借りられないので、おわりを ${clock(end)} にしました。` : "",
    asked.kind && asked.kind !== kind ? `選んだ料金の種類は、この枠では使えないので、${kindName}にしました。` : "",
  ].join("");

/**
 * 枠を選ぶ所に出すもの（panel）と、表に枠で出す時間（frame）。コートを選んでいなければ、いちばん長く借りられるコートにする。
 * もう空いていないか、出していないコートなら、panel で知らせる。memberUntil は、本人の、この施設のメンバーの期限。本人を
 * 確かめていなければ undefined で、ビジターの料金と、メンバーならいくらかを出す
 */
export function chosenSlot(
  facility: Facility,
  asked: AskedSlot,
  { memberUntil, uses, now }: Pick<BookingDay, "uses" | "now"> & { memberUntil: string | null | undefined },
) {
  const { courts, kinds, courtFees: fees } = facility;
  const { date } = asked;
  // ふさがりは、選んだ日のものだけにする（選べる時刻ごとに数えるので、表の 1 週間分のままだと遅い）
  const onDate = uses.filter(({ startAt, endAt }) => startAt < timeOf(date, DAY_END) && endAt > timeOf(date, 0));
  const day = { date, courts, kinds, rules: facility, now, uses: onDate };
  const court =
    asked.court === undefined ? longestCourt(day, asked.start) : courts.find(({ id }) => id === asked.court);
  const slot = court && pressedSlot(day, court, { ...asked, memberUntil: memberUntil ?? null });
  const back = dayPath(facility, date);
  if (!slot) return { panel: { title: fullDate(date), back, offer: { text: NO_SLOT } }, frame: null };
  const { start, end, kind, price } = slot;
  const chosen = { court: court.id, date, start, end, kind };
  const forMember = quote(court.rates, { ...chosen, memberUntil: date });
  const unknown = forMember === null || forMember === price ? "" : `施設のメンバーは ${yen(forMember)}。`;
  const chosenKind = slot.kinds.find(({ id }) => id === kind);
  return {
    panel: {
      title: `${fullDate(date)} ${court.name}`,
      back,
      offer: {
        changed: changedText(asked, slot, chosenKind?.name ?? ""),
        picks: picksOf(facility, chosen, slot),
        kindNote: kinds.find(({ id }) => id === kind)?.note ?? "",
        total: `${clock(start)}〜${clock(end)}`,
        price: yen(price),
        memberNote: memberUntil ? memberText(memberUntil, date) : memberUntil === undefined ? unknown : "",
        cancel: chargeText(feeAt({ price, fees, startAt: timeOf(date, start) }, day.now)),
        waiting: null,
        next: { href: bookPath(facility, chosen) },
      },
    },
    frame: { date, start, end, courtIds: [court.id, ...(court.parts ?? [])] },
  };
}
