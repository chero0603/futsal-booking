// カレンダーに入れる予定（docs/booking.md「カレンダーと共有」）。カレンダーのファイル（.ics。RFC 5545）と、Google カレンダーの
// 登録の画面を開くリンクを作る。リンクは外部に渡るので、予約した人の名前・連絡先・料金・受付番号は、どちらにも入れない
import type { Period } from "./schedule.ts";

/** 予定。id は、いつ作っても変わらない番号（2 回入れたときに、カレンダーが同じ予定と分かるように） */
export type CalendarEvent = Period & { id: string; title: string; place: string; note: string };

/** 予約の番号・日時・施設。address は施設の住所、access は行き方（どちらも、決めていなければ空） */
type Booked = Period & Record<"id" | "facility" | "address" | "access", string>;
/** what は、題名に出す、コートかイベントの名前。lines は、説明の行き方の前に書く行 */
const eventOf = (v: Booked, what: string, lines: string[]): CalendarEvent => ({
  id: v.id,
  title: `フットサル ${v.facility}・${what}`,
  place: `${v.facility} ${v.address}`.trim(),
  note: [...lines, ...(v.access ? [`行き方：${v.access}`] : [])].join("\n"),
  startAt: v.startAt,
  endAt: v.endAt,
});
/** コートの予約を、予定にする */
export const courtEvent = (v: Booked & { court: string }) => eventOf(v, v.court, [`コート：${v.court}`]);
/** イベントの申し込みを、予定にする。courts は、イベントで使うコート */
export const entryEvent = (v: Booked & { event: string; courts: string[] }) =>
  eventOf(v, v.event, [`イベント：${v.event}`, `コート：${v.courts.join("・")}`]);

/** 世界時の日時（例: 20261225T100000Z） */
const utc = (at: Date) => at.toISOString().replace(/[-:]|\.\d{3}/g, "");
/** 値の中の、区切りに使う文字と改行を、文字として書く */
const escaped = (text: string) => text.replace(/[\\,;]/g, "\\$&").replaceAll("\n", "\\n");

/** 1 行の長さの上限（UTF-8 のバイト数。改行を除く） */
const MAX_OCTETS = 75;
const encoder = new TextEncoder();
/** 長い行を折る。続きの行は、空白 1 つで始める。文字の途中では切らない */
function folded(line: string) {
  let size = 0;
  let text = "";
  for (const char of line) {
    const { length } = encoder.encode(char);
    if (size + length > MAX_OCTETS) {
      text += "\r\n ";
      size = 1;
    }
    text += char;
    size += length;
  }
  return text;
}

/** カレンダーのファイルの中身。now は、作った時 */
export const calendarFile = ({ id, title, place, note, startAt, endAt }: CalendarEvent, now: Date) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//futsal-booking//JA",
    "BEGIN:VEVENT",
    `UID:${id}`,
    `DTSTAMP:${utc(now)}`,
    `DTSTART:${utc(startAt)}`,
    `DTEND:${utc(endAt)}`,
    `SUMMARY:${escaped(title)}`,
    `LOCATION:${escaped(place)}`,
    `DESCRIPTION:${escaped(note)}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ]
    .map((line) => `${folded(line)}\r\n`)
    .join("");

/** アプリが、スマホのカレンダーに入れる予定（受け取るのは app/src/bridge.ts） */
export const phoneEvent = ({ title, place, note, startAt, endAt }: CalendarEvent) => ({
  title,
  place,
  note,
  startAt,
  endAt,
});

/** Google カレンダーの、予定を登録する画面のリンク */
export const googleCalendarUrl = ({ title, place, note, startAt, endAt }: CalendarEvent) =>
  `https://calendar.google.com/calendar/render?${new URLSearchParams({
    action: "TEMPLATE",
    text: title,
    dates: `${utc(startAt)}/${utc(endAt)}`,
    location: place,
    details: note,
  })}`;
