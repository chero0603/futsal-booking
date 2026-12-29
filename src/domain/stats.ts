// 「数字」の画面と、週のまとめのメールの決まり（docs/booking-staff.md「数字」）。期間の決め方、割合と「まだ出せません」のわけ、曜日と時間の表、
// 次の手、メールを送る時。日ごとの分と人数は、DB の中で数える（src/infra/db/stats.ts）
import { DAY_LABELS, type RateKind, yen } from "./court-rate.ts";
import { addDays, dateOf, daysBetween, minutesOf, monthEnd, timeOf, weekday } from "./jst.ts";
import { ledgerCourts } from "./ledger.ts";
import { busyOn, type CourtUse, fullDate, lentHours, longDate, meets, weekdayText } from "./schedule.ts";

// ---------- 期間 ----------

export const PERIODS = {
  week: "今週",
  "last-week": "先週",
  month: "今月",
  "last-month": "先月",
  days: "日付を選ぶ",
} as const;
export type Period = keyof typeof PERIODS;
export const isPeriod = (v: string): v is Period => Object.hasOwn(PERIODS, v);
/** 日付を選ばずに決まる期間 */
export type Preset = Exclude<Period, "days">;

/** first の日から last の日まで。last が first の前の日なら、1 日も無い */
export type Span = { first: string; last: string };
/** 数える期間と、比べる期間 */
export type Spans = { now: Span; before: Span };

const daysIn = ({ first, last }: Span) => daysBetween(timeOf(first, 0), timeOf(last, 0)) + 1;

/** date の週の月曜 */
export const mondayOf = (date: string) => addDays(date, -((weekday(date) + 6) % 7));

function wholeOf(preset: Preset, today: string): Span {
  const monday = mondayOf(today);
  const firstOf = (date: string) => `${date.slice(0, 7)}-01`;
  const lastMonth = addDays(firstOf(today), -1);
  return {
    week: { first: monday, last: addDays(monday, 6) },
    "last-week": { first: addDays(monday, -7), last: addDays(monday, -1) },
    month: { first: firstOf(today), last: monthEnd(today) },
    "last-month": { first: firstOf(lastMonth), last: lastMonth },
  }[preset];
}

/**
 * 選んだ期間のうち、終わった日（昨日まで）と、比べる日。これから予約の入る日を入れると、いつも前の期間より低く見えるので、数えない。比べる
 * のは、数える日のすぐ前の、同じ日数（途中の期間も同じ。今週の月・火なら、前の土・日）。数える日が無ければ、比べる日も無い
 */
export function spansOf(asked: Preset | Span, at: Date): Spans {
  const today = dateOf(at);
  const whole = typeof asked === "string" ? wholeOf(asked, today) : asked;
  const now = { first: whole.first, last: whole.last < today ? whole.last : addDays(today, -1) };
  const back = (date: string) => addDays(date, -daysIn(now));
  return { now, before: { first: back(now.first), last: back(now.last) } };
}

/** 選べる、いちばん前の日。これより前の記録は無い */
export const OLDEST = "2026-01-01";
/** 選べる日数の上限（うるう年の 1 年） */
const MAX_DAYS = 366;
/** 選んだ日付の誤り（欄と文）。from と to は、はじめの日と終わりの日の欄 */
export function daysErrors(span: Span, now: Date) {
  const { first, last } = span;
  const isOff = (date: string) => date < OLDEST || date >= dateOf(now);
  const message = `${longDate(OLDEST)}から昨日までの日を選んでください。`;
  const off = [
    ...(isOff(first) ? [{ field: "from", message }] : []),
    ...(isOff(last) ? [{ field: "to", message }] : []),
  ];
  if (off.length) return off;
  if (last < first) return [{ field: "to", message: "終わりの日は、はじめの日と同じ日か、後の日を選んでください。" }];
  if (daysIn(span) > MAX_DAYS) return [{ field: "to", message: "期間は、1 年までにしてください。" }];
  return [];
}

/** 期間の文（例: 12月14日（月）〜12月20日（日））。今年のほかの日が混ざれば、年も付ける */
export function spanText({ first, last }: Span, today: string) {
  const isThisYear = [first, last].every((date) => date.slice(0, 4) === today.slice(0, 4));
  const [from, to] = [first, last].map((date) =>
    isThisYear ? fullDate(date) : `${longDate(date)}（${weekdayText(date)}）`,
  );
  return first === last ? `${from}` : `${from}〜${to}`;
}

// ---------- 4 つの数字と、売上の見込み ----------

/**
 * weekday（0 = 日）の、時台ごと（0〜23 時）の分。1 面ずつ数える。open は営業時間、used は予約とイベントで使った分、closed は休業。
 * used と closed は、営業時間の中だけ
 */
export type HourCount = { what: "open" | "used" | "closed"; weekday: number; minutes: number[] };
/**
 * 1 つの期間の、数えたもの。uses は、予約とイベントの申し込み（1 件も無ければ null）。arrived と noShow は件数、newcomers は、はじめての
 * 人の数、sales は売上の見込み（円）。events は、中止していないイベントの、申し込んだ人数と定員の合計（1 つも無ければ null）
 */
export type Counted = {
  hours: HourCount[];
  uses: { arrived: number; noShow: number; newcomers: number; sales: number } | null;
  events: { people: number; capacity: number } | null;
};

/** 数を出せないときに、数の代わりに出す文 */
export const NOT_YET = "まだ出せません";
/** 数か、まだ出せないわけ */
export type Figure = { value: number; why?: undefined } | { value: null; why: string };
/** 稼働率・埋まり具合・はじめての人・来なかった割合・売上の見込み */
export type Figures = Record<"usage" | "filled" | "newcomers" | "noShow" | "sales", Figure>;
const missing = (why: string): Figure => ({ value: null, why });

/** 割合（%）。画面に出す整数。差も、濃さも、次の手も、この整数で決める */
const rateOf = (part: number, whole: number) => Math.round((part * 100) / whole);
const minutesIn = (hours: HourCount[], what: HourCount["what"]) =>
  hours.filter((row) => row.what === what).reduce((sum, { minutes }) => minutes.reduce((a, b) => a + b, sum), 0);
/** 営業時間・使った分・休業の、分の合計 */
export type Minutes = Record<HourCount["what"], number>;
/** 営業時間から休業を引いた時間のうち、使った割合。営業時間が無ければ null */
export function usedRate({ open, used, closed }: Minutes) {
  const lent = open - closed;
  return lent ? rateOf(used, lent) : null;
}

/**
 * 期間と、毎晩の控えが済んだ日（はじめの日から、終わりの日まで。間の日も、済んでいる）。まだ済んだ日が無ければ null。すべての施設に共通で、
 * 利用を停止していた施設の分は、済んだ日でも無い（定休日と同じく、営業時間に入らない）
 */
export type Records = { span: Span; recorded: Span | null; today: string };
/** 控えの済んでいない日が 1 日でもあれば、残りの日だけの数を、期間の数に見せないように、出さない */
export function usageOf(minutes: Minutes, { span, recorded, today }: Records): Figure {
  if (!recorded) return missing("営業時間の記録が、まだありません。毎朝、前の日の分が入ります。");
  if (span.first < recorded.first || recorded.last < span.last)
    return missing(`営業時間の記録があるのは、${spanText(recorded, today)}です。`);
  const value = usedRate(minutes);
  return value === null ? missing("この期間に、コートの営業時間がありません。") : { value };
}
/** 定員のうち、申し込んだ人数の割合 */
export const filledRate = ({ people, capacity }: NonNullable<Counted["events"]>) => rateOf(people, capacity);
/** 埋まり具合。people と capacity は、中止していないイベントの合計（1 つも無ければ、events が null） */
export const filledOf = (events: Counted["events"]): Figure =>
  events ? { value: filledRate(events) } : missing("この期間に、イベントがありません。");
/** 来なかった割合。数えるのは、「受付」か「来なかった」を付けた件数 */
export const noShowOf = ({ arrived, noShow }: { arrived: number; noShow: number }): Figure =>
  arrived + noShow
    ? { value: rateOf(noShow, arrived + noShow) }
    : missing("「受付」か「来なかった」を付けると出ます。");
/** 売上の見込み。予約と申し込みが 1 件も無ければ、sales は null */
export const salesOf = (sales: number | null): Figure =>
  sales === null ? missing("この期間に、予約と申し込みがありません。") : { value: sales };

/** 1 つの期間の数字。割るものが無ければ、0 でなく、出せないわけにする */
export function figuresOf({ hours, uses, events }: Counted, records: Records): Figures {
  if (records.span.last < records.span.first) {
    const none = missing("終わった日が、まだありません。");
    return { usage: none, filled: none, newcomers: none, noShow: none, sales: none };
  }
  const { arrived = 0, noShow = 0 } = uses ?? {};
  const minutes = {
    open: minutesIn(hours, "open"),
    used: minutesIn(hours, "used"),
    closed: minutesIn(hours, "closed"),
  };
  return {
    usage: usageOf(minutes, records),
    filled: filledOf(events),
    newcomers: uses && arrived ? { value: uses.newcomers } : missing("来た人に「受付」を付けると出ます。"),
    noShow: noShowOf({ arrived, noShow }),
    sales: salesOf(uses ? uses.sales : null),
  };
}

/** 数の書き方と、差の書き方 */
const UNITS = {
  percent: { text: (n: number) => `${n}%`, gap: (n: number) => `${n} ポイント` },
  people: { text: (n: number) => `${n} 人`, gap: (n: number) => `${n} 人` },
  yen: { text: yen, gap: yen },
};
type Unit = keyof typeof UNITS;
export const figureText = (value: number, unit: Unit) => UNITS[unit].text(value);
/** 前の期間の数と、そこからの差（例: 前の期間は 57%（+5 ポイント）） */
export function comparedText(value: number, before: Figure, unit: Unit) {
  if (before.value === null) return `前の期間は、${NOT_YET}`;
  const gap = value - before.value;
  const text = UNITS[unit].gap(gap);
  const gapText = gap > 0 ? `+${text}` : gap < 0 ? text : "同じ";
  return `前の期間は ${figureText(before.value, unit)}（${gapText}）`;
}

type FigureName = { id: keyof Figures; label: string; unit: Unit };
/** 数字の名前と書き方。出す順。売上の見込みは、代表者と管理者にだけ見せ、メールには書かない */
export const FIGURES = [
  { id: "usage", label: "稼働率", unit: "percent" },
  { id: "filled", label: "イベントの埋まり具合", unit: "percent" },
  { id: "newcomers", label: "はじめての人", unit: "people" },
  { id: "noShow", label: "来なかった割合", unit: "percent" },
  { id: "sales", label: "売上の見込み", unit: "yen" },
] as const satisfies FigureName[];
/** 1 つの数字の値と、その下の文（前の期間との差か、出せないわけ） */
export function figureLines({ id, unit }: FigureName, { figures, before }: Record<"figures" | "before", Figures>) {
  const { value, why } = figures[id];
  return value === null
    ? { value: NOT_YET, note: why }
    : { value: figureText(value, unit), note: comparedText(value, before[id], unit) };
}

// ---------- 曜日と時間の表 ----------

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
/** 月曜からの、曜日の番号（0 = 日）。DAY_LABELS と同じ順 */
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];
/** その曜日の hour 時台の、使った分（used）と、休業を除いた営業時間の分（open） */
function minutesAt(hours: HourCount[], day: number, hour: number) {
  const of = (what: HourCount["what"]) =>
    hours.find((row) => row.what === what && row.weekday === day)?.minutes[hour] ?? 0;
  return { used: of("used"), open: of("open") - of("closed") };
}

/**
 * 曜日と時間ごとの稼働率。行は、営業した時刻だけ。cells は月曜から並べ、営業の無いマスは null。step は、20% ごとに 1 つずつ濃くする、
 * 5 段階の濃さ
 */
export const gridOf = (hours: HourCount[]) =>
  HOURS.map((hour) => ({
    hour,
    cells: WEEKDAYS.map((day) => {
      const { used, open } = minutesAt(hours, day, hour);
      if (!open) return null;
      const percent = rateOf(used, open);
      return { percent, step: Math.min(5, Math.floor(percent / 20) + 1) };
    }),
  })).filter(({ cells }) => cells.some(Boolean));

// ---------- いちばん見てほしいこと ----------

/** 空いていると見る、稼働率と埋まり具合の境（%） */
const HALF = 50;
/** 勧める長さ（時間）。イベントを作る画面の、はじめの長さと同じ */
const LONG = 2;

type Lent = Parameters<typeof busyOn>[0];
/** これから作るイベントを、どこに入れられるか。courts は、いま貸しているコート（つなげて貸すコートも）、uses は、nextDays の間のふさがり */
type Room = { courts: Lent[]; uses: CourtUse[] };
/** 勧める日（明日からの 7 日）の、始まりと終わり */
export const nextDays = (now: Date) => {
  const tomorrow = addDays(dateOf(now), 1);
  return { startAt: timeOf(tomorrow, 0), endAt: timeOf(addDays(tomorrow, 7), 0) };
};
/** その日の面（1 面のコート）ごとの、貸している時間と、ふさがっている時間。つなげて貸すコートの時間にも、面だけで使える */
const surfacesOn = (courts: Lent[], usesOf: Map<string, CourtUse[]>, date: string) =>
  courts
    .filter(({ parts }) => !parts)
    .map((surface) => ({
      lent: courts
        .filter(({ id, parts }) => id === surface.id || parts?.includes(surface.id))
        .flatMap(({ rates }) => lentHours(rates, date)),
      busy: busyOn(surface, date, usesOf.get(surface.id) ?? []),
    }));
/** 明日からの 7 日のうち、その曜日の日 */
const nextOf = (day: number, now: Date) => {
  const tomorrow = addDays(dateOf(now), 1);
  return addDays(tomorrow, (day - weekday(tomorrow) + 7) % 7);
};
/**
 * 続いた 2 時間のうち、半分より多く空いていて、次のその曜日の日（date）に、どれか 1 面を続けて使える所で、いちばん空いている所。同じなら、
 * 空きの分が多い・遅い・月曜に近い所。料金表を変えたか、コートを隠したか、その日が祝日で休みの所と、予約・イベント・休業で、もうふさがっている
 * 所は除く（押した先で、選べない時刻になるか、作れないため）。空いている順に並べてから、使えるかを、要る日だけ調べる（週のまとめは、1 分ごとの
 * 処理の CPU（1 回 10 ms まで）で数えるため）
 */
function emptiestSlot(hours: HourCount[], { courts, uses }: Room, now: Date) {
  const usesOf = Map.groupBy(uses, ({ courtId }) => courtId);
  const surfaces: Record<string, ReturnType<typeof surfacesOn>> = {};
  const canHold = ({ date, ...slot }: { date: string; start: number; end: number }) => {
    surfaces[date] ??= surfacesOn(courts, usesOf, date);
    return surfaces[date].some(
      ({ lent, busy }) => lent.some((time) => time.start <= slot.start && slot.end <= time.end) && !meets(busy, slot),
    );
  };
  return WEEKDAYS.flatMap((day, i) => {
    const date = nextOf(day, now);
    return HOURS.map((hour) => {
      const [a, b] = [minutesAt(hours, day, hour), minutesAt(hours, day, hour + 1)];
      const [used, open] = [a.used + b.used, a.open + b.open];
      return {
        label: DAY_LABELS[i],
        hour,
        date,
        start: hour * 60,
        end: (hour + LONG) * 60,
        isOpen: a.open && b.open,
        percent: rateOf(used, open),
        free: open - used,
      };
    });
  })
    .filter(({ isOpen, percent }) => isOpen && percent < HALF)
    .sort((a, b) => a.percent - b.percent || b.free - a.free || b.hour - a.hour)
    .find(canHold);
}

/** 文と、押すボタンと、その行き先（施設の画面からのパス） */
type Advice = { text: string; label: string; to: string };
/** いちばん空いている時間に、イベントを作る案内。無ければ undefined */
function slotAdvice(hours: HourCount[], room: Room, now: Date): Advice | undefined {
  const slot = emptiestSlot(hours, room, now);
  return (
    slot && {
      text: `これからの 7 日に使える時間では、${slot.label}曜の ${slot.hour}〜${slot.hour + LONG} 時が、いちばん空いています（稼働率 ${slot.percent}%）。`,
      label: "この時間でイベントを作る",
      to: `/events/new?date=${slot.date}&start=${slot.start}&end=${slot.end}`,
    }
  );
}

const LEDGER = { label: "台帳を見る", to: "/schedule" };
/**
 * いちばん見てほしいこと 1 つ。上から順に、はじめに当てはまるもの。埋まっていないイベントがあるときに、さらに作るようには勧めない
 */
export function adviceOf(v: {
  period: Period;
  span: Span;
  hours: HourCount[];
  figures: Figures;
  courts: Lent[];
  uses: CourtUse[];
  now: Date;
}): Advice {
  const { usage, filled, noShow } = v.figures;
  // 終わった日が無いのは、月曜の「今週」と、1 日の「今月」だけ
  if (v.span.last < v.span.first) {
    const before = v.period === "month" ? "last-month" : "last-week";
    return {
      text: `${PERIODS[v.period]}は、終わった日がまだありません。`,
      label: `${PERIODS[before]}の数字を見る`,
      to: `/stats?period=${before}`,
    };
  }
  if (filled.value !== null && filled.value < HALF)
    return {
      text: `イベントの埋まり具合が ${filled.value}% です。これからのイベントの、名前と説明を見直しましょう。`,
      label: "イベントを見る",
      to: "/events",
    };
  if (usage.value !== null)
    return (
      slotAdvice(v.hours, v, v.now) ?? {
        text: "ふだん空いている時間で、これからの 7 日に、続けて 2 時間使える所はありません。先の空きを確かめましょう。",
        ...LEDGER,
      }
    );
  if (noShow.value === null)
    return {
      text: "来た人に「受付」を付けると、はじめての人と、来なかった割合が出ます。",
      label: "今日の受付を開く",
      to: "",
    };
  return { text: "この期間の混み具合は、まだ出せません。先の空きは、台帳で確かめられます。", ...LEDGER };
}

// ---------- 画面と、週のまとめのメールで、同じものを使う所 ----------

/** 数えたものと、施設のコートと料金の種類（隠したものも）から決める、期間の数字・前の期間の数字・いちばん見てほしいこと */
export function summaryOf(v: {
  period: Period;
  spans: Spans;
  counted: Record<keyof Spans, Counted> & { recorded: Span | null };
  facility: { courts: Parameters<typeof ledgerCourts>[0]; kinds: RateKind[] };
  uses: CourtUse[];
  now: Date;
}) {
  const { period, spans, counted, facility, uses, now } = v;
  const { recorded } = counted;
  const figuresIn = (which: keyof Spans) =>
    figuresOf(counted[which], { span: spans[which], recorded, today: dateOf(now) });
  const [figures, before] = [figuresIn("now"), figuresIn("before")];
  const kinds = facility.kinds.filter((kind) => !kind.hidden);
  const courts = ledgerCourts(facility.courts, kinds, []);
  const { hours } = counted.now;
  const advice = adviceOf({ period, span: spans.now, hours, figures, courts, uses, now });
  return { spans, figures, before, advice };
}
export type Summary = ReturnType<typeof summaryOf>;

// ---------- 週のまとめのメールを送る時 ----------

/** 送り始める時刻（日本時間の 7 時。0 時からの分） */
const WEEKLY_FROM = 7 * 60;
/** 週のまとめを送る月曜と、送るのをやめる時（日付が変わる時） */
export type WeeklyDay = { monday: string; until: Date };
/** now に送る、週のまとめの日。月曜の 7 時からその日の終わりまででなければ、送らないので null */
export function weeklyDay(now: Date): WeeklyDay | null {
  const today = dateOf(now);
  if (today !== mondayOf(today) || minutesOf(today, now) < WEEKLY_FROM) return null;
  return { monday: today, until: timeOf(addDays(today, 1), 0) };
}
/** 受け取っている人に、次に届く日。doneOn は、最後に済ませた月曜 */
export function nextWeekly(doneOn: string, now: Date) {
  const today = dateOf(now);
  const monday = mondayOf(today);
  return today === monday && doneOn < monday ? monday : addDays(monday, 7);
}
