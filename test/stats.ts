// 「数字」のテストの補助（test/stats-db.test.ts・test/stats-screens.test.ts）
import type { DatabaseSync } from "node:sqlite";
import { addDays, timeOf } from "../src/domain/jst.ts";
import { h, span } from "./booking.ts";

type Hours = [number, number][];
type Status = "booked" | "arrived" | "noShow" | "canceled";
type Meeting = { name?: string; capacity?: number; canceled?: boolean; entries?: [string, number, Use?][] };
/** canceled は、取り消した時刻（世界時）と、取り消した側。無ければ、記録を残し始める前の取り消し */
export type Use = {
  status?: Status;
  price?: number;
  fee?: number | null;
  source?: string;
  createdAt?: string;
  canceled?: [at: string, by: "customer" | "staff"];
};

/** DB に、営業時間の控え・お客さん・予約・イベント・休業を、そのまま置く。施設は t1（コート A・B・C・AB）と t2（コート Z） */
export function seeder(db: DatabaseSync) {
  const insert = (table: string, row: Record<string, string | number | null>) => {
    const names = Object.keys(row);
    db.prepare(
      `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    ).run(...Object.values(row));
  };
  let last = 0;
  const newId = () => `x${++last}`;
  const tenantOf = (courtId: string) => (courtId === "Z" ? "t2" : "t1");
  const periodOf = (date: string, start: number, end: number) => {
    const { startAt, endAt } = span(start, end, date);
    return { startAt: startAt.toISOString(), endAt: endAt.toISOString() };
  };
  /** 予約か申し込みの、入れた時刻。決めなければ、使う日の 3 日前 */
  const madeAt = (date: string) => timeOf(addDays(date, -3), h(12)).toISOString();
  const what = ({ status = "arrived", price = 0, fee = null, source = "online", canceled }: Use) => ({
    status,
    price,
    cancelFee: fee,
    canceledAt: canceled?.[0] ?? null,
    canceledBy: canceled?.[1] ?? null,
    source,
    fees: "[]",
    code: newId(),
  });

  /** 控え。開いている時間帯（時）を、コートごとに */
  const day = (date: string, hours: Record<string, Hours>) => {
    for (const [courtId, spans] of Object.entries(hours))
      insert("courtDay", {
        tenantId: tenantOf(courtId),
        date,
        courtId,
        minutes: 0,
        hours: JSON.stringify(spans.map(([start, end]) => [h(start), h(end)])),
      });
  };
  const person = (id: string, { importId, tenantId = "t1" }: { importId?: string; tenantId?: string } = {}) => {
    insert("customer", { id, tenantId, name: id, phone: "", createdAt: "", importId: importId ?? null });
    return id;
  };
  /** 使う面のふさがり。取り消した予約のものは無い */
  const occupy = (on: string[], date: string, [start, end]: [number, number], of: Record<string, string>) => {
    for (const courtId of on)
      insert("courtUse", { id: newId(), tenantId: tenantOf(courtId), courtId, ...periodOf(date, start, end), ...of });
  };
  /** customer の予約。on は、使う面。ID を返す */
  const book = (customerId: string, on: string[], date: string, hours: [number, number], use: Use = {}) => {
    const id = newId();
    const [first = ""] = on;
    insert("booking", {
      id,
      tenantId: tenantOf(first),
      courtId: on.length > 1 ? "AB" : first,
      customerId,
      ...periodOf(date, ...hours),
      kind: "general",
      teamName: "",
      showName: 0,
      createdAt: use.createdAt ?? madeAt(date),
      ...what(use),
    });
    if (use.status !== "canceled") occupy(on, date, hours, { bookingId: id });
    return id;
  };
  /** イベント。name は、決めなければ、1 回ごとに違う名前。entries は、[お客さん, 人数, 申し込みの状態など]。ID を返す */
  const hold = (
    on: string[],
    date: string,
    hours: [number, number],
    { name, capacity = 10, canceled = false, entries = [] }: Meeting = {},
  ) => {
    const id = newId();
    const tenantId = tenantOf(on[0] ?? "");
    const base = { type: "pickup", name: name ?? id, about: "", prices: "{}", closeHours: 0, showName: 1 };
    const courtIds = JSON.stringify(on);
    const canceledAt = canceled ? madeAt(date) : null;
    insert("event", { id, tenantId, ...base, courtIds, ...periodOf(date, ...hours), capacity, canceledAt });
    if (!canceled) occupy(on, date, hours, { eventId: id });
    for (const [customerId, people, use = {}] of entries) {
      const createdAt = use.createdAt ?? madeAt(date);
      insert("eventEntry", {
        id: newId(),
        tenantId,
        eventId: id,
        customerId,
        counts: "{}",
        people,
        createdAt,
        ...what(use),
      });
    }
    return id;
  };
  const close = (on: string[], date: string, hours: [number, number]) => occupy(on, date, hours, { note: "" });
  return { insert, day, person, book, hold, close };
}
