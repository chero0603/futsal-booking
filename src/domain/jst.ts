// 日本時間の日付と時刻。日付は「YYYY-MM-DD」の文字列、時刻はその日の 0 時からの分で持つ。
// サーバーの時刻帯は使わない（日本に夏時間は無いので、いつも UTC より 9 時間進んでいる）
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const OFFSET = 9 * 60 * MINUTE;

const iso = (time: number) => new Date(time).toISOString().slice(0, 10);

/** その時の、日本の日付 */
export const dateOf = (at: Date) => iso(at.getTime() + OFFSET);

/** date の 0 時から minutes 分たった時 */
export const timeOf = (date: string, minutes: number) => new Date(Date.parse(date) - OFFSET + minutes * MINUTE);

export const minutesBetween = (from: Date, to: Date) => (to.getTime() - from.getTime()) / MINUTE;

/** date の 0 時から at までの分（前の日なら負、次の日なら 1440 以上） */
export const minutesOf = (date: string, at: Date) => minutesBetween(timeOf(date, 0), at);

export const addDays = (date: string, days: number) => iso(Date.parse(date) + days * DAY);

/** date の months か月前の日。その月に無い日なら、その月の終わりの日（8 月 31 日の 6 か月前は、2 月 28 日か 29 日） */
export function monthsBefore(date: string, months: number) {
  const [year = 0, month = 0, day = 0] = date.split("-").map(Number);
  const last = new Date(Date.UTC(year, month - months, 0)).getUTCDate();
  return iso(Date.UTC(year, month - months - 1, Math.min(day, last)));
}

/** date の月の、終わりの日 */
export const monthEnd = (date: string) => iso(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0));

/** from の日から to の日までの日数。同じ日なら、時刻によらず 0 */
export const daysBetween = (from: Date, to: Date) => (Date.parse(dateOf(to)) - Date.parse(dateOf(from))) / DAY;

/** 曜日。0 = 日 … 6 = 土 */
export const weekday = (date: string) => new Date(date).getUTCDay();
