// スケジュール表を、画面に出す形にする。お客さんの表（features/facility）と、スタッフの台帳（features/ledger）で使う
import { SLOT } from "../domain/court-rate.ts";
import { type CourtUse, dayText, type schedule, weekdayText } from "../domain/schedule.ts";
import type { Board, Shown } from "./views/schedule.ts";

/** 表の日の見出しの id（日付を押すと、ここへ移る） */
export const dayId = (date: string) => `d-${date}`;
/** 読み上げる時刻（例: 19時30分） */
const spoken = (minutes: number) => `${Math.floor(minutes / 60)}時${minutes % 60 ? `${minutes % 60}分` : ""}`;

type Table<U extends CourtUse> = ReturnType<typeof schedule<U>>;
type TableCell<U extends CourtUse> = Table<U>["days"][number]["lines"][number]["cells"][number];

/** 表の上に枠で出す、いま選んでいる時間。courtIds は、選んだコートと、その使う面 */
type Frame = { date: string; courtIds: string[]; start: number; end: number };

/**
 * show は、マスに出す文とリンクを決める。at は、マスのある日と面。マスと枠（frame）の位置は、15 分を 1 とする番号の class で
 * 決める（views/schedule-css.ts）
 */
export function boardOf<U extends CourtUse>(
  table: Table<U>,
  show: (cell: TableCell<U>, at: { date: string; courtId: string }) => Shown,
  frame?: Frame | null,
): Board {
  const place = ({ start, end }: { start: number; end: number }) =>
    `s${(start - table.start) / SLOT} n${(end - start) / SLOT}`;
  return {
    hours: Array.from({ length: (table.end - table.start) / 60 }, (_, i) => table.start / 60 + i),
    courts: table.courts,
    days: table.days.map(({ date, mark, lines }) => ({
      id: dayId(date),
      day: String(Number(date.slice(8))),
      date: dayText(date),
      weekday: weekdayText(date),
      mark,
      lines: lines.map(({ courtId, off, cells }) => ({
        courtId,
        off,
        cells: cells.map((cell) => ({
          ...show(cell, { date, courtId }),
          at: place(cell),
          ...("from" in cell
            ? ({ kind: "free", time: `${spoken(cell.from)}から` } as const)
            : ({
                kind: cell.use.closed ? "shut" : "taken",
                time: `${spoken(cell.start)}から${spoken(cell.end)}まで`,
              } as const)),
        })),
        frame: frame?.date === date && frame.courtIds.includes(courtId) ? place(frame) : null,
      })),
    })),
  };
}
