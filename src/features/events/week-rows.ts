// 「1 週間分を複製する」で作る回（docs/booking-staff.md「イベント」）。もとの週を読み、確かめる画面から送られた回と直す欄を読んで、
// 入れられない理由を付ける。画面の流れは week.ts
import { z } from "zod";
import type { Actor } from "../../domain/audit.ts";
import { DAY_END } from "../../domain/court-rate.ts";
import { clashFinder } from "../../domain/import.ts";
import { addDays, dateOf, timeOf } from "../../domain/jst.ts";
import {
  type Copy,
  COPY_NUMBERS,
  copyChecker,
  copiesOf,
  type CopySource,
  MAX_COPIES,
  mondayOf,
  type Rest,
  targetWeeks,
} from "../../domain/week-copy.ts";
import { type Period, WEEK, whenOf } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import { isVisible, shownKinds } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { overlapText, takenText } from "../../http/taken.ts";
import type { Values } from "./forms.ts";
import { placeFor } from "./place.ts";

/** もとの週の予定。name は画面に出す名前、note は休業の理由（イベントなら空） */
type Item = CopySource & { name: string; note: string };
/** もとの週（from は月曜）の予定。canceled は中止したイベント、bookings は予約の数（どちらも複製しない） */
export async function readSource(c: C, o: OpenedFacility, from: string) {
  const { events, closures, bookings } = await c.var.store.weekCopies.source(
    o.tenant.id,
    timeOf(from, 0),
    timeOf(addDays(from, WEEK), 0),
  );
  const kinds = shownKinds(o);
  const alive = events.filter((event) => !event.canceled);
  const items: Item[] = [
    ...alive.map(({ id, name, courtIds, startAt, endAt, prices }) => {
      const isPriced = kinds.some((kind) => prices[kind.id]);
      const parts = [{ id, courtIds }];
      return { kind: "event" as const, id, name, note: "", courtIds, parts, startAt, endAt, isPriced };
    }),
    ...closures.map(({ uses, note, startAt, endAt }) => {
      const name = note ? `休業（${note}）` : "休業";
      const [[id = ""], courtIds] = [Object.keys(uses), Object.values(uses)];
      const parts = Object.entries(uses).map(([use, courtId]) => ({ id: use, courtIds: [courtId] }));
      return { kind: "closure" as const, id, name, note, courtIds, parts, startAt, endAt, isPriced: true };
    }),
  ];
  return { from, items, canceled: events.length - alive.length, bookings };
}
type Source = Awaited<ReturnType<typeof readSource>>;

/** 作る 1 回。n は、回の番号（week-copy.ts の copiesOf）、id は、作るイベントの ID（休業では使わない） */
type Row = Copy & { n: number; id: string };
const minutes = z.coerce.number().int().min(0).max(DAY_END);
const isUnique = (keys: (string | number)[]) => new Set(keys).size === keys.length;
const rowsForm = z
  .array(
    z.object({
      n: z
        .number()
        .int()
        .min(0)
        .max(COPY_NUMBERS - 1),
      id: z.uuid(),
      kind: z.enum(["event", "closure"]),
      from: z.string(),
      date: z.iso.date(),
      start: minutes,
      end: minutes,
      courtIds: z.array(z.string()),
    }),
  )
  .min(1)
  .max(MAX_COPIES)
  .refine((rows) => isUnique(rows.map(({ n }) => n)) && isUnique(rows.map(({ id }) => id)));

/**
 * 送られた回。mark は、印の欄（on は付いている、off は外した、none は、入れられない回だったので欄が無い）、changed は、直す欄を、この送信で
 * 変えたか
 */
type Entry = { row: Row; mark: "on" | "off" | "none"; changed: boolean };
/** 確かめている複製。from はもとの週の月曜、run は回の番号、rest は、1 度に出せないので、この後に続ける回 */
export type Plan = { from: string; run: string; entries: Entry[]; rest: Rest };

/** もう並べた行の番号を、アドレスで短く書く。どの番号（COPY_NUMBERS まで）も 8 文字にそろえて、続けて並べる */
const packed = (numbers: number[]) => numbers.map((n) => n.toString(36).padStart(8, "0")).join("");
const restForm = z.object({
  to: z.string(),
  shown: z
    .string()
    .regex(/^(?:[\da-z]{8})*$/)
    .transform((text) => (text.match(/.{8}/g) ?? []).map((one) => Number.parseInt(one, 36))),
});
/** 残りの回を、アドレスと画面の欄で持ち回る形 */
export const restValues = ({ weeks, shown }: Rest) => ({ to: weeks.join(","), shown: packed(shown) });
/** 送られた残りの回（restValues）。週は、もとの週 from から選べるものだけにする。形が違えば null */
export function restIn(from: string, sent: Record<string, string | undefined>): Rest | null {
  const { data } = restForm.safeParse(sent);
  if (!data) return null;
  const chosen = data.to.split(",");
  const weeks = targetWeeks(from, dateOf(new Date())).filter((week) => chosen.includes(week));
  return { weeks, shown: data.shown };
}
/** 送られた、もとの週。見られる週の月曜でなければ null */
function sourceWeek(sent: string | undefined) {
  const from = z.iso.date().safeParse(sent).data;
  return from && from === mondayOf(from) && isVisible(from, dateOf(new Date())) ? from : null;
}

/** 欄の名前。画面（week-views.ts）と、読む所で同じものを使う */
export const FIELDS = {
  on: (n: number) => `on-${n}`,
  start: (n: number) => `start-${n}`,
  end: (n: number) => `end-${n}`,
  court: (n: number, courtId: string) => `court-${n}-${courtId}`,
};

/** もとの週の予定を、残りの回（left）から、1 度に出せるだけ並べる。どの回にも、はじめから印を付けておく */
export function newPlan({ from, items }: Source, left: Rest, run: string): Plan {
  const { copies, rest } = copiesOf(items, left);
  const entries = copies.map((copy) => ({
    row: { ...copy, id: crypto.randomUUID() },
    mark: "on" as const,
    changed: false,
  }));
  return { from, run, entries, rest };
}

const isSameSet = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));
type Placed = Pick<Copy, "start" | "end" | "courtIds">;
const isSamePlace = (a: Placed, b: Placed) =>
  a.start === b.start && a.end === b.end && isSameSet(a.courtIds, b.courtIds);

/** 直す欄があれば、その値にした回。欄の値が読めなければ null */
function fixed(o: OpenedFacility, row: Row, sent: Values): Row | null {
  if (sent[FIELDS.start(row.n)] === undefined) return row;
  const start = minutes.safeParse(sent[FIELDS.start(row.n)]);
  const end = minutes.safeParse(sent[FIELDS.end(row.n)]);
  if (!start.success || !end.success) return null;
  const courts = o.facility.courts.filter(({ id }) => sent[FIELDS.court(row.n, id)]);
  const place = { start: start.data, end: end.data, courtIds: courts.map(({ id }) => id) };
  return isSamePlace(row, place) ? row : { ...row, ...place };
}
/** 確かめる画面から送られたもの。形が違うか、同じ番号か ID の回が 2 つあれば null（残りの週に、選べない週があれば、除く） */
export function readPlan(o: OpenedFacility, sent: Values): Plan | null {
  const from = sourceWeek(sent["from"]);
  const run = z.uuid().safeParse(sent["run"]).data;
  const rows = z.string().transform(parseJson).pipe(rowsForm).safeParse(sent["rows"]).data;
  const rest = from && restIn(from, sent);
  if (!from || !run || !rows || !rest) return null;
  const entries = rows.flatMap((row): Entry[] => {
    const next = fixed(o, row, sent);
    const on = sent[FIELDS.on(row.n)];
    return next ? [{ row: next, mark: on === undefined ? "off" : on ? "on" : "none", changed: next !== row }] : [];
  });
  return entries.length === rows.length ? { from, run, entries, rest } : null;
}
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * 確かめた回。isEdited は、時間かコートが、もとの予定と違うか（続けて直せるように、直す欄を残す）。problem は、入れられない理由（入れ
 * られるなら null）
 */
export type Checked = Entry & {
  item: Item | null;
  where: string;
  isEdited: boolean;
  problem: ReturnType<ReturnType<typeof copyChecker>>;
};
const spanOf = ({ date, start, end }: Row): Period => ({ startAt: timeOf(date, start), endAt: timeOf(date, end) });
const placedOf = ({ row }: Entry) => ({ n: String(row.n), courtIds: row.courtIds, ...spanOf(row) });

/**
 * 一覧の中で、時間の重なる回に、理由を付ける。直していない回を先に並べ、重なれば、直した回のほうに付ける。見るのは、作る回だけ（印を外した
 * 回と、もう理由のある回は、作らない）。入れられない回だったもの（印の欄が無い）は、画面に出すときは、空いていれば印が付いて並ぶので見るが、
 * 作るときは、作らないので見ない（呼び出す側が、先に除く）
 */
function withClashes(entries: Checked[]) {
  const clashOf = clashFinder<{ from: number; to: number; on: string[]; entry: Checked }>([]);
  const isMade = ({ mark, problem }: Checked) => mark !== "off" && !problem;
  const problems = new Map<Checked, string>();
  for (const isEdited of [false, true])
    for (const entry of entries.filter((one) => one.isEdited === isEdited && isMade(one))) {
      const { startAt, endAt } = spanOf(entry.row);
      const found = clashOf({ from: startAt.getTime(), to: endAt.getTime(), on: entry.row.courtIds, entry });
      if (!found) continue;
      const { item, where, row } = found.entry;
      problems.set(entry, overlapText(`この一覧の「${item?.name}」`, where, spanOf(row)));
    }
  return entries.map((entry) => {
    const message = problems.get(entry);
    return message ? { ...entry, problem: { message, canFix: true } } : entry;
  });
}

type Own = Period & { courtIds: string[] };
/** この回でもう入っているもの（own）が、送られた回のとおりか。面ごとに直して、いくつかに分かれた休業は、面の数が合わない */
const isAsSent = (row: Row, [own]: Own[]) =>
  Boolean(own && row.date === whenOf(own).date && isSamePlace(row, { ...whenOf(own), courtIds: own.courtIds }));

/**
 * もとの週といまの空きを読み、入れられない理由を付ける。run は、この回が取り消してあるか（まだ 1 つも入れていなければ null）、made は、
 * この回でもう入れた数、known は、送られた回のうち、もう入っているもの（isAsSent は、送られたとおりか）。entries は、まだ入っていない回を、
 * 始まる順に、chosen は、そのうち印の付いている、作る回
 */
export async function check(c: C, o: OpenedFacility, { from, run, entries }: Plan) {
  const source = await readSource(c, o, from);
  const items = new Map(source.items.flatMap((item) => item.parts.map(({ id }) => [`${item.kind} ${id}`, item])));
  const { courts } = placeFor(o);
  const now = new Date();
  const weeks = targetWeeks(from, dateOf(now));
  const refuse = copyChecker({ courts, all: o.facility.courts, weeks, step: o.facility.step, now });
  const first = entries.map((entry): Checked => {
    const { row } = entry;
    const item = items.get(`${row.kind} ${row.from}`) ?? null;
    const isEdited = Boolean(item && !isSamePlace(row, { ...whenOf(item), courtIds: item.courtIds }));
    const names = o.facility.courts.flatMap(({ id, name }) => (row.courtIds.includes(id) ? [name] : []));
    return { ...entry, item, where: names.join("・"), isEdited, problem: refuse(row, item) };
  });
  const found = await c.var.store.weekCopies.look(o.tenant.id, run, first.filter((v) => !v.problem).map(placedOf));
  const [own, taken] = [Map.groupBy(found.own, ({ key }) => key), Map.groupBy(found.taken, ({ n }) => n)];
  const ownOf = ({ row }: Entry) => own.get(row.kind === "event" ? row.id : String(row.n));
  const order = ({ row }: Entry) => `${row.date} ${String(row.start).padStart(4, "0")}`;
  const rest = first
    .filter((entry) => !ownOf(entry))
    .map((entry) => {
      const others = taken.get(String(entry.row.n));
      return others ? { ...entry, problem: { message: takenText(o, others), canFix: true } } : entry;
    })
    .sort((a, b) => order(a).localeCompare(order(b)));
  return {
    source,
    run: found.run,
    made: own.size,
    known: entries.flatMap((entry) => {
      const mine = ownOf(entry);
      return mine ? [{ ...entry, isAsSent: isAsSent(entry.row, mine) }] : [];
    }),
    entries: withClashes(rest),
    chosen: withClashes(rest.filter(({ mark }) => mark === "on")),
  };
}
export type Found = Awaited<ReturnType<typeof check>>;

/** 選んだ回（entries）のうち、いま空いているものを入れ、入った番号を返す */
export async function add(c: C, o: OpenedFacility, run: string, entries: Checked[], actor: Actor) {
  const copies = entries.flatMap((entry) => {
    const { row, item } = entry;
    return item ? [{ ...placedOf(entry), id: row.id, kind: row.kind, from: row.from, note: item.note }] : [];
  });
  return copies.length ? await c.var.store.weekCopies.add(o.tenant.id, run, copies, actor) : new Set<string>();
}
