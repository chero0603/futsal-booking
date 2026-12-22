// 施設の設定の規則（docs/booking.md「施設」「コート」「予約の受け方」）

/** 始まる時刻と長さの刻み（分） */
export const STEPS = [15, 30, 60] as const;
type Step = (typeof STEPS)[number];
/** いちばん短い時間として選べる長さ（分） */
export const MIN_LENGTHS = [15, 30, 45, 60, 75, 90, 105, 120, 150, 180, 240];
/** ネットでの長さの上限として選べる長さ（分） */
export const MAX_LENGTHS = [60, 90, 120, 150, 180, 210, 240, 300, 360, 420, 480, 600, 720];

/** 何日先まで受けられるかの、いちばん長い設定 */
export const MAX_OPEN_DAYS = 90;
/** 開始の何時間前で締め切るかの、いちばん早い設定 */
export const MAX_CLOSE_HOURS = 24;
/** 1 つの施設に足せるコートの数（隠したものを含む） */
export const MAX_COURTS = 30;

/** 予約の受け方 */
export type BookingRules = {
  step: Step;
  /** いちばん短い時間（分） */
  minMinutes: number;
  /** ネットでの長さの上限（分） */
  maxMinutes: number;
  openDays: number;
  closeHours: number;
  showTeam: boolean;
  showEvent: boolean;
};

/** 長さの文（例: 90 分 → 1時間30分） */
export function duration(minutes: number) {
  const [h, m] = [Math.floor(minutes / 60), minutes % 60];
  return `${h ? `${h}時間` : ""}${m ? `${m}分` : ""}`;
}

/** 長さの設定の誤り（欄と文）。どちらも刻みの倍数で、上限は、いちばん短い時間より短くできない */
export function lengthError({
  step,
  minMinutes,
  maxMinutes,
}: Pick<BookingRules, "step" | "minMinutes" | "maxMinutes">) {
  const multiple = `刻み（${duration(step)}）の倍数から選んでください。`;
  if (minMinutes % step) return { field: "minMinutes", message: `いちばん短い時間は、${multiple}` };
  if (maxMinutes % step) return { field: "maxMinutes", message: `長さの上限は、${multiple}` };
  if (maxMinutes < minMinutes)
    return {
      field: "maxMinutes",
      message: `長さの上限は、いちばん短い時間（${duration(minMinutes)}）以上にしてください。`,
    };
  return null;
}
