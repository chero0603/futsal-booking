// 国民の祝日と、振替休日・国民の休日（「国民の祝日に関する法律」）。計算で決めるので、毎年の一覧は要らない。
// 法律が変わったら、ここを直す。日付は、日本時間の「YYYY-MM-DD」

const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
const on = (year: number, month: number, day: number) => iso(Date.UTC(year, month - 1, day));
const plusDays = (date: string, days: number) => iso(Date.parse(date) + days * 86_400_000);
/** 曜日。0 = 日 … 6 = 土 */
const weekday = (date: string) => new Date(date).getUTCDay();

/** その月の第 n 月曜 */
const nthMonday = (year: number, month: number, n: number) =>
  on(year, month, 1 + ((8 - weekday(on(year, month, 1))) % 7) + 7 * (n - 1));

/** 春分・秋分の日にち。2099 年まで使える近似式（正式には、前の年の官報で決まる） */
const equinox = (base: number, year: number) =>
  Math.floor(base + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));

function holidaysOf(year: number): Set<string> {
  const named = new Set([
    on(year, 1, 1),
    nthMonday(year, 1, 2),
    on(year, 2, 11),
    on(year, 2, 23),
    on(year, 3, equinox(20.8431, year)),
    on(year, 4, 29),
    on(year, 5, 3),
    on(year, 5, 4),
    on(year, 5, 5),
    nthMonday(year, 7, 3),
    on(year, 8, 11),
    nthMonday(year, 9, 3),
    on(year, 9, equinox(23.2488, year)),
    nthMonday(year, 10, 2),
    on(year, 11, 3),
    on(year, 11, 23),
  ]);
  const all = new Set(named);
  for (const date of named) {
    // 振替休日: 日曜の祝日のあと、いちばん近い、祝日でない日（祝日は、続いても 3 日まで）
    const next = [1, 2, 3].map((n) => plusDays(date, n)).find((day) => !named.has(day));
    if (weekday(date) === 0 && next) all.add(next);
    // 国民の休日: 前の日と次の日が、どちらも祝日の日
    if (named.has(plusDays(date, 2))) all.add(plusDays(date, 1));
  }
  return all;
}

const years = new Map<number, Set<string>>();

/** 祝日（振替休日・国民の休日を含む）か */
export function isHoliday(date: string): boolean {
  const year = Number(date.slice(0, 4));
  const known = years.get(year) ?? holidaysOf(year);
  years.set(year, known);
  return known.has(date);
}
