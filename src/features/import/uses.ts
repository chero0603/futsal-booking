// 予約と休業の表で、同じところ（docs/booking-staff.md「取り込み」）: 日時とコートの読み方、重なる相手の文、行の分け方、直す欄。違うところは
// bookings.ts・closures.ts
import { clock, DAY_END, offered } from "../../domain/court-rate.ts";
import { clashFinder, isOver, readSpan, type Refusal, type Span } from "../../domain/import.ts";
import { dateOf, timeOf } from "../../domain/jst.ts";
import { longDate, type Period, periodParts, periodText } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import type { FieldError } from "../../http/fields.ts";
import { courtName, shownKinds } from "../../http/ledger.ts";
import { dayId } from "../../http/schedule.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { areaField, type Choice, choiceField, lineField } from "../../http/views/fields.ts";
import type { Html } from "../../http/views/layout.ts";
import { lineError } from "./sheet.ts";
import type { Part, Words } from "./views.ts";

/** 表の n 行目。courtId は、選んだコート。ほかは、表に書いてあるまま */
export type UseRow = { n: string; court: string; courtId: string } & Record<keyof Span, string>;
/** 入れられる行。entry は DB に渡すもの、on は使う面、where は画面に出すコートの名前 */
export type Use<E> = { entry: E; on: string[]; where: string };
/**
 * 確かめた行。span は読めた日時、errors は入れられないわけ、shows は、誤りのほかに出す欄。isOver（もう終わった）なら、errors は見ない。use は、
 * 入れられないなら null
 */
export type Checked<R, E> = {
  row: R;
  span: Span | null;
  isOver: boolean;
  errors: FieldError[];
  shows: string[];
  use: Use<E> | null;
};

/** 確かめるのに要る、いまの施設と日時。コートは、出しているもの（料金は、隠していない種類のものだけ） */
export function placeOf(o: OpenedFacility) {
  const now = new Date();
  const kinds = shownKinds(o);
  const shown = o.facility.courts.filter(({ hidden }) => !hidden);
  const courts = shown.map((court) => ({ ...court, rates: offered(court.rates, kinds) }));
  return { courts, kinds, now, today: dateOf(now), step: o.facility.step };
}

// ---------- 読む ----------

const TIMES = ["date", "start", "end"];
/** 日付・始まり・終わりの欄を読む。canBeDay（休業）なら、時刻が無ければ 1 日 */
export function readTimes(row: UseRow, canBeDay: boolean, now: Date) {
  const found = readSpan(row, canBeDay);
  return "message" in found
    ? { span: null, refusal: found, isOver: false }
    : { span: found, refusal: null, isOver: isOver(found, now) };
}
/** 日時の誤り（無ければ null）と、いっしょに直せるように出す欄 */
export const timeProblem = (n: string, refusal: Refusal | null) => ({
  errors: refusal ? lineError(n, refusal.field, refusal.message) : [],
  shows: refusal ? TIMES : [],
});
export const periodOf = ({ date, start, end }: Span): Period => ({
  startAt: timeOf(date, start),
  endAt: timeOf(date, end),
});
export const courtError = (n: string, court: object | undefined) =>
  lineError(n, "courtId", court ? null : "コートを選んでください。");

// ---------- 分ける ----------

/** DB で見つけたもの。own は、同じ表を取り込んだ回でもう入っている行、taken は、時間の重なる相手 */
type Taken = Awaited<ReturnType<C["var"]["store"]["importUses"]["lookClosures"]>>["taken"][number];
type Own = Period & { n: string; id: string };
export type Found<O> = { own: O[]; taken: Taken[] };
/** もう入っている行は、own が付く（この回で入ったばかりの行には、付かない） */
type Placed<R, E, O> = Checked<R, E> & { own?: O };
type Sorted<R, E, O> = Record<"entered" | "known" | "over" | "bad" | "fresh", Placed<R, E, O>[]> & {
  /** この回でもう入っていて、いま送られた内容と違う行と、入っているものの ID と日付 */
  different: { n: string; id: string; date: string }[];
  /** 前の回でもう入っていて、内容の違う行の数 */
  changed: number;
};
type Entry = Period & { n: string };
type Rules<E, O> = {
  o: OpenedFacility;
  words: Words;
  /** 同じ表を取り込んだ回。この回が先頭 */
  runs: string[];
  /** 入っているもの（休業は、面ごとに直してあれば、いくつか）が、送られた内容と同じか */
  isSame: (use: Use<E>, own: O[]) => boolean;
  /** 表の中の、前の行と重なるか（tableClash） */
  clash: (use: Use<E>) => string | null;
};

const WHAT = { booking: "ほかの予約", event: "イベント", closure: "休業" };
const OVERLAPS = "と、時間が重なっています。";
const twinText = ({ one }: Words) => `同じ${one}なら、このままでかまいません。`;
const at = (where: string, period: Period) => `（${where} ${periodParts(period).hours}）`;
/** 重なる相手の文。同じ表の回（runs）で入ったもの（ID が「回-行目」で始まる）は、表の行目で書く */
function takenText(taken: Taken[], { o, runs, words }: Pick<Rules<never, never>, "o" | "runs" | "words">) {
  const lineOf = (id: string) => {
    const run = runs.find((one) => id.startsWith(`${one}-`));
    return run && id.slice(run.length + 1).split("-")[0];
  };
  const whoOf = ({ id, what }: Taken) => (lineOf(id) ? `表の ${lineOf(id)} 行目` : WHAT[what]);
  const whereOf = ({ courtIds }: Taken) => courtIds.map((id) => courtName(o, id)).join("・");
  const rest = (taken[0]?.count ?? 0) - taken.length;
  const all = [...taken.map((one) => whoOf(one) + at(whereOf(one), one)), ...(rest ? [`ほか ${rest} 件`] : [])];
  return `${all.join("・")}${OVERLAPS}${taken.some(({ id }) => lineOf(id)) ? twinText(words) : ""}`;
}

/** 選べるもの（コートの ID か、すべてのコート）ごとの、使う面と名前 */
export type Places = Map<string, { on: string[]; where: string }>;
/** seenOf で書いた 1 行。日時（1970 年からのミリ秒）は 13 桁 */
const SEEN = /^(\d+)\t(\d{13})\t(\d{13})\t(.+)$/gm;
/**
 * 表の中の、前の行と重なるかを見る。渡した順に比べるので、表の上から順に、入れられる行だけを渡す。seen は、分けて送った前の分の、入れられる
 * 行（seenOf で書いたもの）。形の違うものは、どれとも重ならない
 */
export function tableClash<E extends Entry>(seen: string, places: Places, words: Words) {
  const before = [...seen.matchAll(SEEN)].flatMap(([, n = "", from, to, courtId = ""]) => {
    const place = places.get(courtId);
    return place ? [{ n, from: Number(from), to: Number(to), ...place }] : [];
  });
  const clashOf = clashFinder(before);
  return ({ entry: { n, startAt, endAt }, on, where }: Use<E>) => {
    const other = clashOf({ n, from: startAt.getTime(), to: endAt.getTime(), on, where });
    if (!other) return null;
    const period = { startAt: new Date(other.from), endAt: new Date(other.to) };
    return `表の ${other.n} 行目${at(other.where, period)}${OVERLAPS}${twinText(words)}`;
  };
}
/** 入れられる行を、表の次の分を確かめるときに渡す形にする。日時は、続きのたびに 500 行までを読み直すので、数で書く */
const seenOf = (list: Checked<UseRow, Entry>[]) =>
  list
    .flatMap(({ row, use }) =>
      use ? [[row.n, use.entry.startAt.getTime(), use.entry.endAt.getTime(), row.courtId].join("\t")] : [],
    )
    .join("\n");

/** 時間が重なって（か、わけが分からずに）入らない行。日時とコートを直せるようにする */
const refused = <V extends Checked<UseRow, unknown>>(v: V, message: string): V => ({
  ...v,
  errors: lineError(v.row.n, "start", message),
  shows: [...TIMES, "courtId"],
});
/**
 * 確かめた行を、表の上から順に分ける。もう入っている行（この回なら entered、前の回なら known）、もう終わった行（over）、直しが要る行
 * （bad。ほかの予約などか、表の前の行と重なるものも）、入れられる行（fresh）の順に見る
 */
export function sortUses<R extends UseRow, E extends Entry, O extends Own>(
  checked: Checked<R, E>[],
  { own, taken }: Found<O>,
  rules: Rules<E, O>,
) {
  const { runs, isSame, clash } = rules;
  const [ownOf, takenOf] = [Map.groupBy(own, ({ n }) => n), Map.groupBy(taken, ({ n }) => n)];
  const sorted: Sorted<R, E, O> = {
    entered: [],
    known: [],
    over: [],
    bad: [],
    fresh: [],
    different: [],
    changed: 0,
  };
  for (const v of checked) {
    const { n } = v.row;
    const [mine = [], others] = [ownOf.get(n), takenOf.get(n)];
    const [first] = mine;
    if (first) {
      const isEntered = first.id.startsWith(`${runs[0]}-`);
      // もう終わった行は、確かめていないので、比べない
      const isChanged = !v.isOver && !(v.use && isSame(v.use, mine));
      sorted[isEntered ? "entered" : "known"].push({ ...v, own: first });
      if (isChanged && isEntered) sorted.different.push({ n, id: first.id, date: dateOf(first.startAt) });
      if (isChanged && !isEntered) sorted.changed += 1;
    } else if (v.isOver) sorted.over.push(v);
    else if (!v.use) sorted.bad.push(v);
    else {
      const problem = others ? takenText(others, rules) : clash(v.use);
      if (problem) sorted.bad.push(refused(v, problem));
      else sorted.fresh.push(v);
    }
  }
  return sorted;
}

const LOST = "入りませんでした。もう一度、取り込んでください。";
/**
 * 入れられる行（fresh）を、いま空いているものだけ入れる。add は、入った行目（added）と、入れるときにふさがっていた行目（blocked。予約だけ）を
 * 返す。入らなかった行は、いまの相手を調べ直して（look）、直しが要る行にする。ただし、予約は、ふさがっていた行につながる行もいっしょに残るので、
 * 直しが要る行（bad）を除いてお客さんを結び直し（relink）、まだ空いている行を入れ直す。その間に別の枠が埋まっても、ふさがっていた行が
 * 無くなるまでくり返す（1 回ごとに必ず行が減るので、終わる）。回が取り消してあれば（isCanceled）null
 */
export async function enterUses<R extends UseRow, E extends Entry, O extends Own>(
  sorted: Sorted<R, E, O>,
  rules: Rules<E, O>,
  v: {
    add: (entries: E[]) => Promise<{ added: Set<string>; blocked?: Set<string> }>;
    look: (rows: Checked<R, E>[]) => Promise<Found<O>>;
    isCanceled: () => Promise<boolean>;
    relink?: (bad: Checked<R, E>[]) => Checked<R, E>[];
  },
): Promise<Sorted<R, E, O> | null> {
  const { fresh } = sorted;
  if (!fresh.length) return sorted;
  const { added, blocked } = await v.add(fresh.flatMap(({ use }) => (use ? [use.entry] : [])));
  const [entered, left] = [true, false].map((isIn) => fresh.filter(({ row }) => added.has(row.n) === isIn));
  const byLine = (list: Placed<R, E, O>[]) => list.toSorted((a, b) => Number(a.row.n) - Number(b.row.n));
  const all = { ...sorted, entered: byLine([...sorted.entered, ...(entered ?? [])]), fresh: [] };
  if (!left?.length) return all;
  if (await v.isCanceled()) return null;
  const clash = ({ entry }: Use<E>) => (blocked?.size && !blocked.has(entry.n) ? null : LOST);
  const again = sortUses(left, await v.look(left), { ...rules, clash });
  const bad = byLine([...all.bad, ...again.bad]);
  const free = new Set(again.fresh.map(({ row }) => row.n));
  const next = {
    ...all,
    entered: byLine([...all.entered, ...again.entered]),
    known: [...all.known, ...again.known],
    bad,
    fresh: v.relink?.(bad).filter(({ row }) => free.has(row.n)) ?? [],
    different: [...all.different, ...again.different],
    changed: all.changed + again.changed,
  };
  return enterUses(next, rules, v);
}

// ---------- 出す ----------

const slashed = (date: string) => date.split("-").map(Number).join("/");
/** 直す欄に入れる日時。読めていれば、書き方をそろえる（1 つを直すときに、ほかの欄の書き方で迷わないように）。1 日の休業は、時刻が空 */
const timesOf = ({ row, span }: Checked<UseRow, unknown>): Record<string, string> => {
  if (!span) return { date: row.date, start: row.start, end: row.end };
  const isDay = span.start === 0 && span.end === DAY_END && !row.start;
  const [start, end] = isDay ? ["", ""] : [clock(span.start), clock(span.end)];
  return { date: slashed(span.date), start, end };
};
/** 直す欄。choices があれば選ぶ欄で、written は、表に書いてあった名前の項目。isLong は、改行のある文 */
export type Column = { id: string; label: string; written?: "court" | "kind"; choices?: Choice[]; isLong?: boolean };
export const TIME_COLUMNS: Column[] = [
  { id: "date", label: "日付" },
  { id: "start", label: "始まり" },
  { id: "end", label: "終わり" },
];
/** 選ぶ欄の、選べるもの */
export const choicesOf = (list: { id: string; name: string }[]): Choice[] => [
  { value: "", label: "選んでください" },
  ...list.map(({ id, name }) => ({ value: id, label: name })),
];

/** 直しが要る行の欄。出すのは、誤りのある欄と、いっしょに直すもの（shows）だけ */
function fixOf(v: Checked<UseRow, unknown>, columns: Column[], name: string): Part["fixes"][number] {
  const { row, errors, shows } = v;
  const values: Record<string, string> = { ...row, ...timesOf(v) };
  const fieldOf = ({ id: column, label, written, choices, isLong }: Column): Html | null => {
    const id = `${row.n}-${column}`;
    if (!shows.includes(column) && !errors.some(({ field }) => field === id)) return null;
    const field = { id, label, value: values[column] ?? "", errors };
    const own = written && values[written];
    if (choices) return choiceField({ ...field, label: own ? `${label}（表では「${own}」）` : label, choices });
    return isLong ? areaField(field) : lineField(field);
  };
  const when = [values["date"], values["start"]].filter(Boolean).join(" ");
  return {
    n: row.n,
    who: [when, row.court, name].filter(Boolean).join("　"),
    errors,
    fields: columns.flatMap((column) => fieldOf(column) ?? []),
  };
}

/** もう終わった行の、一覧の文 */
const overLine = ({ row, span }: Checked<UseRow, unknown>, name: string) =>
  [`${row.n} 行目`, span && periodText(periodOf(span)), row.court, name].filter(Boolean).join("　");

type Count = Part["counts"][number];
/**
 * 画面に出す 1 回分のうち、予約と休業で同じところ。done は、取り込んだ後か（後なら、入った行を数えて並べる）。nameOf は、行のお客さんの
 * 名前、lineOf は、入る（入った）行の一覧の文、more は、そのうちの数の内訳
 */
export function partOf<R extends UseRow, E extends Entry, O extends Own>(
  sorted: Sorted<R, E, O>,
  v: {
    o: OpenedFacility;
    words: Words;
    done: boolean;
    columns: Column[];
    nameOf: (row: R) => string;
    lineOf: (placed: Placed<R, E, O>) => string;
    more: (list: Placed<R, E, O>[]) => Count[];
  },
) {
  const { entered, known, over, bad, fresh, different, changed } = sorted;
  const { one } = v.words;
  const [id, label, list] = v.done
    ? (["added", `入った${one}`, entered] as const)
    : (["fresh", `新しく入る${one}`, fresh] as const);
  const others = v.done ? known.length : known.length + entered.length;
  const starts = entered.flatMap(({ own, use }) => own?.startAt ?? use?.entry.startAt ?? []);
  const date = dateOf(starts.length ? new Date(Math.min(...starts.map(Number))) : new Date());
  return {
    seen: seenOf(fresh),
    known: "",
    counts: [
      { id: "total", label: `表の${one}`, count: list.length + others + bad.length + over.length },
      { id, label, count: list.length },
      ...v.more([...list]).map((count) => ({ ...count, label: `${label}のうち、${count.label}`, isRare: true })),
      { id: "known", label: `もう入っている${one}（変えずに、とばします）`, count: others, isRare: true },
      {
        id: "changed",
        label: `もう入っている${one}のうち、前に取り込んだ内容と違う${one}`,
        count: changed,
        isRare: true,
      },
      { id: "bad", label: `直しが要る${one}（直すまで、入りません）`, count: bad.length },
      { id: "over", label: `もう終わった${one}（取り込みません）`, count: over.length, isRare: true },
    ],
    fixes: bad.map((line) => fixOf(line, v.columns, v.nameOf(line.row))),
    different,
    lists: [
      { id, label: `${label}を見る`, texts: list.map(v.lineOf) },
      { id: "over", label: `もう終わった${one}を見る`, texts: over.map((line) => overLine(line, v.nameOf(line.row))) },
    ],
    back: {
      href: `/staff/t/${v.o.tenant.id}/schedule?date=${date}#${dayId(date)}`,
      label: `台帳で見る（${longDate(date)}）`,
    },
  };
}
