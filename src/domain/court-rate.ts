// コートの料金の規則（docs/booking.md「料金と営業時間」）。料金のある時間が、そのまま営業時間になる
import { isHoliday } from "./holiday.ts";
import { weekday } from "./jst.ts";

/** 料金を区切れる単位と、1 日の終わり（分） */
export const SLOT = 15;
export const DAY_END = 24 * 60;

/** 日の区分。1 = 月 … 7 = 日、8 = 祝（番号から 1 を引いた位置に、呼び名を置く） */
export const DAY_LABELS = ["月", "火", "水", "木", "金", "土", "日", "祝"];
const DAY_TYPES = DAY_LABELS.map((_, i) => i + 1);
const HOLIDAY = 8;

/** 料金の種類の数の上限（隠したものを含む） */
export const MAX_KINDS = 6;
/** 料金の種類（一般・学生など）。id は消えない番号で、料金と予約が指す */
export type RateKind = { id: string; name: string; note: string; hidden: boolean };

/** 1 時間の料金の上限（円。桁の打ち間違いを止める） */
export const MAX_PRICE = 1_000_000;
/** 1 回の予約の料金の上限（円）。いちばん高い料金で、1 日借りたとき */
export const MAX_TOTAL = 24 * MAX_PRICE;
/** 1 時間の料金（円） */
type Price = { visitor: number; member: number };
/** 料金 1 つ: days の日の start から end まで（0 時からの分）。prices は、種類の id から引く。無い種類は選べない */
export type CourtRate = { days: number[]; start: number; end: number; prices: Record<string, Price> };
type Span = Pick<CourtRate, "days" | "start" | "end">;

/** 日付（日本時間の YYYY-MM-DD）の区分。祝日は、曜日によらず「祝」 */
export const dayType = (date: string) => (isHoliday(date) ? HOLIDAY : weekday(date) || 7);

/** その日に使う料金 */
function ratesOn(rates: CourtRate[], date: string) {
  const type = dayType(date);
  return rates.filter((rate) => rate.days.includes(type));
}

/** その日の営業時間（料金のある時間）。続いている時間帯は 1 つにまとめる。空なら定休日 */
export function openHours(rates: CourtRate[], date: string): { start: number; end: number }[] {
  const hours: { start: number; end: number }[] = [];
  for (const { start, end } of ratesOn(rates, date).sort((a, b) => a.start - b.start)) {
    const last = hours.at(-1);
    if (last?.end === start) last.end = end;
    else hours.push({ start, end });
  }
  return hours;
}

/** 曜日と時間帯が、どちらも重なるか（同じコートに、両方は登録できない） */
export const overlaps = (a: Span, b: Span) =>
  a.start < b.end && b.start < a.end && a.days.some((day) => b.days.includes(day));

/** 施設のメンバーか。memberUntil は期限の日（メンバーでなければ null）。その日の利用まで、メンバーの料金になる */
export const isMember = (memberUntil: string | null, date: string) => date <= (memberUntil ?? "");

/**
 * date の start から end までの料金（円）。15 分ごとに 1 時間の金額の 4 分の 1 を足し、1 円未満は最後に切り捨てる。
 * 料金の無い時間か、kind の金額を入れていない時間が混ざるか、長さが無ければ、借りられないので null。memberUntil は、借りる人の
 * メンバーの期限
 */
export function quote(
  rates: CourtRate[],
  v: { date: string; start: number; end: number; kind: string; memberUntil: string | null },
): number | null {
  if (!(v.start < v.end)) return null;
  const today = ratesOn(rates, v.date);
  let sum = 0;
  for (let at = v.start; at < v.end; at += SLOT) {
    const price = today.find((rate) => rate.start <= at && at < rate.end)?.prices[v.kind];
    if (!price) return null;
    sum += isMember(v.memberUntil, v.date) ? price.member : price.visitor;
  }
  return Math.floor(sum / (60 / SLOT));
}

/** 種類 kinds の金額だけを残した料金。金額が 1 つも残らない料金は、無いものとする（隠した種類しか無い時間は、借りられない） */
export const offered = <T extends CourtRate>(rates: T[], kinds: RateKind[]): T[] =>
  rates
    .map((rate) => ({
      ...rate,
      prices: Object.fromEntries(Object.entries(rate.prices).filter(([id]) => kinds.some((kind) => kind.id === id))),
    }))
    .filter((rate) => Object.keys(rate.prices).length);

/** 料金の無い日の区分（定休日） */
export const closedDays = (rates: CourtRate[]) =>
  DAY_TYPES.filter((day) => !rates.some((rate) => rate.days.includes(day)));

/** 時刻の文（例: 1020 → 17:00）。1 日の終わりは 24:00 */
export const clock = (minutes: number) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;

/** 日の組の文（例: 火〜金・祝）。3 日以上続けば「〜」でつなぐ。「祝」は曜日ではないので、続きに含めない */
export function daysText(days: number[]): string {
  const runs: number[][] = [];
  for (const day of days) {
    const run = runs.at(-1);
    if (run && day !== HOLIDAY && run.at(-1) === day - 1) run.push(day);
    else runs.push([day]);
  }
  const label = (day: number | undefined) => DAY_LABELS[(day ?? 0) - 1] ?? "";
  return runs
    .flatMap((run) => (run.length < 3 ? run.map(label) : [`${label(run[0])}〜${label(run.at(-1))}`]))
    .join("・");
}

/** 数の書き方。数ごとに作り直すと遅いので、1 つを使い回す */
const numbers = new Intl.NumberFormat("ja-JP");
/** 桁を区切った数（例: 8,000） */
export const commas = (value: number) => numbers.format(value);
export const yen = (amount: number) => `${commas(amount)}円`;
/** 種類ごとの料金を、画面に出す文にする。kinds の順で、金額の無い種類は出さない */
export const priceLines = (prices: CourtRate["prices"], kinds: Pick<RateKind, "id" | "name">[]) =>
  kinds.flatMap(({ id, name }) => {
    const price = prices[id];
    return price ? [{ kind: name, visitor: yen(price.visitor), member: yen(price.member) }] : [];
  });

/** 画面に出す料金 1 つ */
type RateLine = { days: string; hours: string; prices: ReturnType<typeof priceLines> };

/** 料金を、画面に出す文にする */
export const rateLine = (rate: CourtRate, kinds: RateKind[]): RateLine => ({
  days: daysText(rate.days),
  hours: `${clock(rate.start)}〜${clock(rate.end)}`,
  prices: priceLines(rate.prices, kinds),
});
