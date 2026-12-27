// 1 週間分のイベントと休業の複製（docs/booking-staff.md「イベント」）。もとの週と作る週の数え方、作る回の並べ方、入れられない理由
import { DAY_END } from "./court-rate.ts";
import { duration } from "./facility.ts";
import { addDays, dateOf, timeOf, weekday } from "./jst.ts";
import { LEDGER_DAYS, lentChecker } from "./ledger.ts";
import { longDate, type Period, WEEK, whenOf } from "./schedule.ts";

/** 選べる、作る週の数 */
const COPY_WEEKS = 8;
/** 1 度に確かめて作る回の数。どの回も入れられず、直す欄が並んでも、台帳の画面と同じくらいの CPU で済むように（無料プランは 10 ms） */
export const MAX_COPIES = 100;
/** 回の番号の終わり。番号は、続けて確かめるたびに MAX_COPIES ずつ取る（copiesOf）。施設の予定の数では、届かない大きさにする */
export const COPY_NUMBERS = 1_000_000;

/** 月曜から何日目か。月曜が 0 */
const dayIn = (date: string) => (weekday(date) + 6) % WEEK;
/** date の入る週の月曜 */
export const mondayOf = (date: string) => addDays(date, -dayIn(date));
/** もとの週（月曜）から選べる、作る週の月曜。もとの週の次の週か、今週の、遅いほうから。1 年より先に始まる週は除く */
export function targetWeeks(from: string, today: string) {
  const [, first = from] = [addDays(from, WEEK), mondayOf(today)].sort((a, b) => a.localeCompare(b));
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

/**
 * まだ並べていない回。weeks は、残りの週（月曜）、after は、もう並べた最後の回（まだ無ければ空）、first は、次に付ける番号。after を、何回目か
 * でなく回そのもので持つので、間にもとの予定が増えても減っても、残りの回が抜けない
 */
export type Rest = { weeks: string[]; after: string; first: number };
/** まだ並べていない回の、作る週と、もとの予定。始まる順に並べる。並べる所と、after より後かを見る所は、同じ比べ方にする */
function waiting(sources: CopySource[], { weeks, after }: Rest) {
  const sorted = sources
    .map((source) => ({ source, key: `${source.startAt.toISOString()} ${source.id}` }))
    .sort((a, b) => a.key.localeCompare(b.key));
  return weeks
    .flatMap((week) => sorted.map(({ source, key }) => ({ week, source, key: `${week} ${key}` })))
    .filter(({ key }) => key.localeCompare(after) > 0);
}
const dateIn = (week: string, { startAt }: CopySource) => addDays(week, dayIn(dateOf(startAt)));

/** 残りの回（rest）の数と、はじめの日付。1 回も無ければ null */
export function leftOf(sources: CopySource[], rest: Rest) {
  const left = waiting(sources, rest);
  return left[0] ? { count: left.length, date: dateIn(left[0].week, left[0].source) } : null;
}

/**
 * 残りの回（from）のうち、次の MAX_COPIES 回まで（copies）を、もとと同じ曜日と時刻で並べる。入りきらない回（rest）は、その後に続ける。分けるのは
 * 週の区切りで、1 週だけで MAX_COPIES 回を超えるときは、週の途中でも分ける。番号（n）は、続けて作る回とも重ならない
 */
export function copiesOf(sources: CopySource[], from: Rest): { copies: (Copy & { n: number })[]; rest: Rest } {
  const left = waiting(sources, from);
  const next = left[MAX_COPIES];
  const isWhole = sources.length <= MAX_COPIES;
  const taken = left.slice(0, MAX_COPIES).filter(({ week }) => !isWhole || week !== next?.week);
  return {
    copies: taken.map(({ week, source }, i) => {
      const { start, end } = whenOf(source);
      const { kind, id, courtIds } = source;
      return { kind, from: id, date: dateIn(week, source), start, end, courtIds, n: from.first + i };
    }),
    rest: {
      weeks: [...new Set(left.slice(taken.length).map(({ week }) => week))],
      after: taken.at(-1)?.key ?? from.after,
      first: from.first + MAX_COPIES,
    },
  };
}

const GONE = "もとの予定が、見ている間に無くなったか、中止になりました。";
const MOVED = "もとの予定の日が、見ている間に変わりました。週を選び直してください。";
const NO_KIND = "いま使える料金の種類がありません。このイベントだけ「複製する」から開いて、料金を入れてください。";
type Court = Parameters<typeof lentChecker>[0][number];
type Limits = {
  /** 台帳のコート（ledger.ts の ledgerCourts）。つなげて貸すコートも入る */
  courts: Court[];
  /** 施設のコートのすべて。使えないコートの名前を引く */
  all: { id: string; name: string }[];
  /** 選べる、作る週（targetWeeks） */
  weeks: string[];
  step: number;
  now: Date;
};
/** 入れられない理由の文と、その場で時間かコートを変えれば入れられるか */
type Refusal = { message: string; canFix: boolean };

/**
 * 回を入れられない理由（ほかの予定との重なりのほか）を返す関数を作る。入れられるなら null。source は、もとの予定（無くなったか、中止に
 * なったなら null）
 */
export function copyChecker({ courts, all, weeks, step, now }: Limits) {
  const isLent = lentChecker(courts);
  const today = dateOf(now);
  const last = addDays(today, LEDGER_DAYS);
  const surfaces = new Set(courts.filter(({ parts }) => !parts).map(({ id }) => id));
  const namesOf = (ids: string[]) => all.flatMap(({ id, name }) => (ids.includes(id) ? [name] : [])).join("・");

  const dayProblem = (date: string, { startAt }: Pick<CopySource, "startAt">) => {
    if (date < today) return "過ぎた日です。";
    if (date > last) return `台帳に入れられるのは、1 年先（${longDate(last)}）までです。`;
    return weeks.includes(mondayOf(date)) && dayIn(date) === dayIn(dateOf(startAt)) ? null : MOVED;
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
  return (copy: Copy, source: Pick<CopySource, "isPriced" | "startAt"> | null): Refusal | null => {
    const fatal = source ? (dayProblem(copy.date, source) ?? (source.isPriced ? null : NO_KIND)) : GONE;
    const message = fatal ?? placeProblem(copy);
    return message ? { message, canFix: !fatal } : null;
  };
}
