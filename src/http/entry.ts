// イベントに申し込む画面（features/facility の選ぶ所と、features/booking の確かめる画面）で、いっしょに使うもの
import { z } from "zod";
import type { RateKind } from "../domain/court-rate.ts";
import { countsOf } from "../domain/entry.ts";
import type { Counts } from "../domain/event-price.ts";
import { dateOf } from "../domain/jst.ts";
import type { C } from "./context.ts";
import type { Event } from "./events.ts";
import type { Facility } from "./facility.ts";

type Named = Pick<Event, "id">;
export const eventPath = ({ path }: Facility, { id }: Named) => `${path}/events/${id}`;

const count = z.coerce.number().int().min(0).optional().catch(undefined);
/** URL で選んだ人数（n-<種類の id>=2 の形）。kinds は、選べる種類 */
export const askedCounts = (c: C, kinds: Pick<RateKind, "id">[]) =>
  countsOf(kinds, Object.fromEntries(kinds.map(({ id }) => [id, count.parse(c.req.query(`n-${id}`))])));
const queryOf = (counts: Counts) => Object.entries(counts).map(([id, n]) => [`n-${id}`, String(n)]);

/** 人数を選んだところで開く、イベントのページ。選ぶ所（#entry）から見せる */
export const eventEntryPath = (facility: Facility, event: Named, counts: Counts, query: Record<string, string> = {}) =>
  `${eventPath(facility, event)}?${new URLSearchParams([...queryOf(counts), ...Object.entries(query)])}#entry`;
/** スケジュール表を、イベントを選んだところで開く URL */
export const eventSlotPath = (
  { path }: Facility,
  { id, startAt }: Named & Pick<Event, "startAt">,
  counts: Counts = {},
) => `${path}?${new URLSearchParams([["event", id], ["date", dateOf(startAt)], ...queryOf(counts)])}`;
/** 選んだ人数を確かめて、確定する画面の URL */
export const entryPath = (facility: Facility, event: Named, counts: Counts) =>
  `${eventPath(facility, event)}/entry?${new URLSearchParams(queryOf(counts))}`;
