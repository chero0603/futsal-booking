// イベントのページ（features/facility）から、申し込む画面・待つ画面（features/booking）へ進む URL
import { z } from "zod";
import type { Counts } from "../domain/event-price.ts";
import type { C } from "./context.ts";
import type { Event } from "./events.ts";
import type { Facility } from "./facility.ts";

type Place = Pick<Facility, "path">;
type Named = Pick<Event, "id">;
export const eventPath = ({ path }: Place, { id }: Named) => `${path}/events/${id}`;

const count = z.coerce.number().int().min(0);
/** 選んだ人数（n-<種類の id>=2 の形）。形の違うものは、選んでいないのと同じ */
export const readCounts = (values: Record<string, string | undefined>): Counts =>
  Object.fromEntries(
    Object.entries(values).flatMap(([name, value]) => {
      const { data } = count.safeParse(value);
      return name.startsWith("n-") && data !== undefined ? [[name.slice(2), data] as const] : [];
    }),
  );

/** URL で選んだ人数 */
export const askedCounts = (c: C) => readCounts(c.req.query());

/** 人数を選んで、確かめる画面の URL */
const confirmPath = (page: "entry" | "wait") => (facility: Place, event: Named, counts: Counts) =>
  `${eventPath(facility, event)}/${page}?${new URLSearchParams(Object.entries(counts).map(([id, n]) => [`n-${id}`, String(n)]))}`;
/** 申し込む画面 */
export const entryPath = confirmPath("entry");
/** 満員のイベントで、キャンセル待ちに登録する画面 */
export const waitPath = confirmPath("wait");
