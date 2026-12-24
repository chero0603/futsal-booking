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

/**
 * show は、マスに出す文とリンクを決める。at は、マスのある日と面。マスの位置は、15 分を 1 とする番号の class で決める
 * （views/schedule-css.ts）
 */
export const boardOf = <U extends CourtUse>(
  table: Table<U>,
  show: (cell: TableCell<U>, at: { date: string; courtId: string }) => Shown,
): Board => ({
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
        at: `s${(cell.start - table.start) / SLOT} n${(cell.end - cell.start) / SLOT}`,
        ...("from" in cell
          ? ({ kind: "free", time: `${spoken(cell.from)}から` } as const)
          : ({
              kind: cell.use.closed ? "shut" : "taken",
              time: `${spoken(cell.start)}から${spoken(cell.end)}まで`,
            } as const)),
      })),
    })),
  })),
});
