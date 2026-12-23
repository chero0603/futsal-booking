// イベントに申し込む画面（features/facility の選ぶ所と、features/booking の確かめる画面）で、いっしょに使うもの
import { z } from "zod";
import type { RateKind } from "../domain/court-rate.ts";
import { countsOf } from "../domain/entry.ts";
import type { Counts } from "../domain/event-price.ts";
import { dateOf } from "../domain/jst.ts";
import type { C } from "./context.ts";
import type { Event } from "./events.ts";
import type { Facility } from "./facility.ts";

type Place = Pick<Facility, "path">;
type Named = Pick<Event, "id">;
export const eventPath = ({ path }: Place, { id }: Named) => `${path}/events/${id}`;

const count = z.coerce.number().int().min(0).optional().catch(undefined);
/** URL で選んだ人数（n-<種類の id>=2 の形）。kinds は、選べる種類 */
export const askedCounts = (c: C, kinds: Pick<RateKind, "id">[]) =>
  countsOf(kinds, Object.fromEntries(kinds.map(({ id }) => [id, count.parse(c.req.query(`n-${id}`))])));
/** URL で選んだ種類に、kinds に無いもの（施設が後から隠したもの）があるか */
export const isKindGone = (c: C, kinds: Pick<RateKind, "id">[]) =>
  Object.entries(c.req.query()).some(
    ([name, value]) => name.startsWith("n-") && count.parse(value) && !kinds.some(({ id }) => name === `n-${id}`),
  );
const queryOf = (counts: Counts) => Object.entries(counts).map(([id, n]) => [`n-${id}`, String(n)]);

/** 人数を選んだところで開く、イベントのページ。選ぶ所（#entry）から見せる */
export const eventEntryPath = (facility: Place, event: Named, counts: Counts, query: Record<string, string> = {}) =>
  `${eventPath(facility, event)}?${new URLSearchParams([...queryOf(counts), ...Object.entries(query)])}#entry`;
/** スケジュール表を、イベントを選んだところで開く URL */
export const eventSlotPath = ({ path }: Place, { id, startAt }: Named & Pick<Event, "startAt">, counts: Counts = {}) =>
  `${path}?${new URLSearchParams([["event", id], ["date", dateOf(startAt)], ...queryOf(counts)])}`;
/** 選んだ人数を確かめる画面の URL */
const confirmPath = (page: "entry" | "wait") => (facility: Place, event: Named, counts: Counts) =>
  `${eventPath(facility, event)}/${page}?${new URLSearchParams(queryOf(counts))}`;
/** 申し込みを確定する画面 */
export const entryPath = confirmPath("entry");
/** 満員のイベントで、キャンセル待ちに登録する画面 */
export const waitPath = confirmPath("wait");

/** キャンセル待ちに登録する前に、知らせること */
export const WAIT_NOTE =
  "空きが出たら、待っている全員にメールを送ります。申し込みは先着順です。待っている間は、料金もキャンセル料もかかりません。";
