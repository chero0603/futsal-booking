// イベントのページの下の帯に出すもの（docs/booking.md「イベントの申し込み」の 1、「キャンセル待ち」）。申し込む画面か、待つ画面へ進む
// ボタンか、進めないわけ。人数は、進んだ先の画面（features/booking）で選ぶ
import { countsOf, entryKinds } from "../../domain/entry.ts";
import { EVENT_TYPES } from "../../domain/event.ts";
import { peopleOf } from "../../domain/event-price.ts";
import { stateOf } from "../../domain/event-status.ts";
import type { C } from "../../http/context.ts";
import { entryPath, waitPath } from "../../http/entry.ts";
import type { Event } from "../../http/events.ts";
import { type Facility, visitorOf } from "../../http/facility.ts";
import { RESERVATIONS } from "../../http/session.ts";
import type { Join } from "./views.ts";

/** 申し込めない、そのわけ */
const CLOSED = { canceled: "このイベントは、中止になりました。", closed: "申し込みの受付は、終わりました。" };
const LIST = { href: RESERVATIONS, label: "予約の一覧を見る" };

/** 本人が、もう申し込んだか、満員のイベントを待っているときに、出すもの。どちらでもなければ null */
async function appliedOf(c: C, facility: Facility, event: Event, isFull: boolean): Promise<Join | null> {
  const who = await visitorOf(c);
  if (!who) return null;
  const { ownBookings, waits } = c.var.store;
  if (await ownBookings.entered(facility.tenantId, event.id, who))
    return { text: "このイベントには、申し込み済みです。", link: LIST, entered: true };
  const mine = isFull && (await waits.of(who)).find(({ eventId }) => eventId === event.id);
  if (!mine) return null;
  const people = `${peopleOf(mine.counts)}${EVENT_TYPES[event.type].unit}`;
  return { text: `キャンセル待ちに登録しています（${people}）。空きが出たら、メールで知らせます。`, link: LIST };
}

export async function joinOf(c: C, facility: Facility, event: Event): Promise<Join> {
  const state = stateOf(event, new Date());
  const isFull = state === "full";
  const applied = await appliedOf(c, facility, event, isFull);
  if (applied) return applied;
  if (state === "canceled" || state === "closed") return { text: CLOSED[state] };
  const kinds = entryKinds(event, facility.kinds);
  if (!kinds.length) return { text: "料金を準備しているので、まだ申し込めません。" };
  // はじめは 1 人
  const counts = countsOf(event, kinds, {});
  return isFull
    ? {
        href: waitPath(facility, event, counts),
        icon: "bell",
        label: "空いたら知らせる",
        note: "まだ申し込みではありません。空いたら、メールで知らせます。",
      }
    : {
        href: entryPath(facility, event, counts),
        icon: "ball",
        label: "参加する",
        note: "次の画面で、確かめてから申し込みます。",
      };
}
