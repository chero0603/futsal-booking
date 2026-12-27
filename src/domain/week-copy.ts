// 1 週間分のイベントと休業の複製（docs/booking-staff.md「イベント」）。もとの週と作る週の数え方、作る回の並べ方、入れられない理由
import { DAY_END } from "./court-rate.ts";
import { duration } from "./facility.ts";
import { addDays, dateOf, minutesOf, timeOf, weekday } from "./jst.ts";
import { LEDGER_DAYS, lentChecker } from "./ledger.ts";
import { longDate, type Period, WEEK } from "./schedule.ts";

/** 選べる、作る週の数 */
const COPY_WEEKS = 8;
/** 1 度に複製できる回の数。画面の大きさと、無料プランの CPU（10 ms）に収めるため */
export const MAX_COPIES = 200;

/** 月曜から何日目か。月曜が 0 */
const dayIn = (date: string) => (weekday(date) + 6) % WEEK;
/** date の入る週の月曜 */
export const mondayOf = (date: string) => addDays(date, -dayIn(date));
/** もとの週（月曜）から選べる、作る週の月曜。もとの週の次の週か、今週の、遅いほうから。1 年より先に始まる週は除く */
export function targetWeeks(from: string, today: string) {
  const [next, now] = [addDays(from, WEEK), mondayOf(today)];
  const first = next < now ? now : next;
  return Array.from({ length: COPY_WEEKS }, (_, i) => addDays(first, i * WEEK)).filter(
    (week) => week <= addDays(today, LEDGER_DAYS),
  );
}

/** 作る 1 回。日付と、0 時からの分で持つ。from は、もとの予定の ID */
export type Copy = {
  kind: "event" | "closure";
  from: string;
  date: string;
  start: number;
  end: number;
  courtIds: string[];
};
/** もとの週の、イベント 1 つか、同じ時間と理由の休業（何面でも 1 つ）。isPriced は、いま使える料金の種類があるか（休業なら true） */
export type CopySource = Period & Pick<Copy, "kind" | "courtIds"> & { id: string; isPriced: boolean };

/** もとの予定の、日付と時刻 */
export function whenOf({ startAt, endAt }: Period) {
  const date = dateOf(startAt);
  return { date, start: minutesOf(date, startAt), end: minutesOf(date, endAt) };
}
/** 週（月曜）ごとに、同じ曜日と時刻の回を作り、始まる順に並べる */
export const copiesOf = (sources: CopySource[], weeks: string[]): Copy[] =>
  weeks
    .flatMap((week) =>
      sources.map((source) => {
        const { date, start, end } = whenOf(source);
        const { kind, id, courtIds } = source;
        return { kind, from: id, date: addDays(week, dayIn(date)), start, end, courtIds };
      }),
    )
    .sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);

const GONE = "もとの予定が、見ている間に無くなったか、中止になりました。";
const NO_KIND = "いま使える料金の種類がありません。このイベントだけ「複製する」から開いて、料金を入れてください。";
type Court = Parameters<typeof lentChecker>[0][number];
type Limits = {
  /** 台帳のコート（ledger.ts の ledgerCourts）。つなげて貸すコートも入る */
  courts: Court[];
  /** 施設のコートのすべて。使えないコートの名前を引く */
  all: { id: string; name: string }[];
  step: number;
  now: Date;
};
/** 入れられない理由の文と、その場で時間かコートを変えれば入れられるか */
type Refusal = { message: string; canFix: boolean };

/**
 * 回を入れられない理由（ほかの予定との重なりのほか）を返す関数を作る。入れられるなら null。source は、もとの予定（無くなったか、中止に
 * なったなら null）
 */
export function copyChecker({ courts, all, step, now }: Limits) {
  const isLent = lentChecker(courts);
  const today = dateOf(now);
  const last = addDays(today, LEDGER_DAYS);
  const surfaces = new Set(courts.flatMap(({ id, parts }) => (parts ? [] : [id])));
  const namesOf = (ids: string[]) => all.flatMap(({ id, name }) => (ids.includes(id) ? [name] : [])).join("・");

  const dayProblem = (date: string) => {
    if (date < today) return "過ぎた日です。";
    return date > last ? `台帳に入れられるのは、1 年先（${longDate(last)}）までです。` : null;
  };
  /** 貸していない時間。イベントは、どの面も、休業は、どれか 1 面を貸していればよい。1 日の休業は、いつでもよい */
  const hoursProblem = ({ kind, courtIds, ...span }: Copy) => {
    if (kind === "closure" && span.start === 0 && span.end === DAY_END) return null;
    const closed = courtIds.filter((id) => !isLent({ id, parts: null }, span));
    const isOpen = kind === "closure" ? closed.length < courtIds.length : !closed.length;
    return isOpen ? null : `この時間は、${namesOf(closed)}の営業時間の外です。`;
  };
  const placeProblem = (copy: Copy) => {
    const { kind, date, start, end, courtIds } = copy;
    if (kind === "event" && timeOf(date, start) < now) return "過ぎた時刻です。これからの時刻を選んでください。";
    const gone = courtIds.filter((id) => !surfaces.has(id));
    if (gone.length) return `${namesOf(gone)}は、いま使えません。`;
    if (!courtIds.length) return "コートを、1 つ以上選んでください。";
    if (end <= start) return "おわりは、はじまりより後にしてください。";
    if (start % step || end % step) return `時刻は、${duration(step)}ごとにしてください。`;
    return hoursProblem(copy);
  };
  return (copy: Copy, source: Pick<CopySource, "isPriced"> | null): Refusal | null => {
    const fatal = source ? (dayProblem(copy.date) ?? (source.isPriced ? null : NO_KIND)) : GONE;
    const message = fatal ?? placeProblem(copy);
    return message ? { message, canFix: !fatal } : null;
  };
}
