// イベントのレベルと印（docs/booking-staff.md「イベント」）。はじめての人が、自分の行ってよい回かを、一覧で見分けるためのもの

/** どんな人に向いた回か */
export const LEVELS = { first: "はじめて歓迎", middle: "ふつう", expert: "経験者向け" } as const;
type Level = keyof typeof LEVELS;
export const LEVEL_IDS = ["first", "middle", "expert"] as const satisfies readonly Level[];

/** 参加しやすさと、持ち物の印 */
export const MARKS = {
  alone: "1人でもOK",
  ball: "ボールあり",
  bib: "ビブスあり",
  shoes: "くつを借りられる",
} as const;
type Mark = keyof typeof MARKS;
export const MARK_IDS = ["alone", "ball", "bib", "shoes"] as const satisfies readonly Mark[];

/** イベントに付けたレベル（決めていなければ null）と印 */
export type EventSigns = { level: Level | null } & Record<Mark, boolean>;

/** 画面に出すレベルと印を、出す順に。決めていないレベルと、付けていない印は出さない。アイコンは、id から引く（src/http/views/signs.ts） */
export const signsOf = (event: EventSigns) => [
  ...(event.level ? [{ id: event.level, label: LEVELS[event.level] }] : []),
  ...MARK_IDS.filter((id) => event[id]).map((id) => ({ id, label: MARKS[id] })),
];
