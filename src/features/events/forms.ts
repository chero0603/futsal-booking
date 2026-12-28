// イベントの入力（docs/booking-staff.md「イベント」）。欄の名前は、画面の欄の id と同じ
import { z } from "zod";
import { CLOSE_HOURS, closeText, EVENT_TYPE_IDS, type EventContent } from "../../domain/event.ts";
import { MAX_WEEKS } from "../../domain/ledger.ts";
import { LEVEL_IDS, LEVELS, MARK_IDS, MARKS } from "../../domain/event-signs.ts";
import type { FieldError } from "../../http/fields.ts";
import { checked, field, integer, line, oneOf, optionalInteger, paragraph } from "../../http/forms.ts";
import { MAX_ABOUT, MAX_COUNT, MAX_NAME } from "./views.ts";

/** 毎週くり返す回数。1 は、くり返さない */
export const WEEKS = Array.from({ length: MAX_WEEKS }, (_, i) => i + 1);
/** 作るときも、直すときも選べるもの。levels の最後は、レベルを決めないとき */
export const CHOICES = {
  levels: [
    ...LEVEL_IDS.map((id) => ({ id, value: id, label: LEVELS[id] })),
    { id: "none" as const, value: "", label: "決めない" },
  ],
  marks: MARK_IDS.map((id) => ({ id, label: MARKS[id] })),
  deadlines: CLOSE_HOURS.map((hours) => ({ value: String(hours), label: closeText(hours) })),
};

/** 決まりの誤り（無ければ null）を、欄の誤りの一覧にする */
export const errorList = (error: FieldError | null) => (error ? [error] : []);
/** 欄の値（欄の id から引く） */
export type Values = Record<string, string>;
/**
 * prefix で始まる欄のうち、いまの画面の欄（fields）に無いものに、値が入っているか（画面を開いている間か、もとのイベントを作った後に、
 * 隠されたとき）
 */
export const isGone = (sent: Values, prefix: string, fields: string[]) =>
  Object.entries(sent).some(([name, value]) => name.startsWith(prefix) && value.trim() && !fields.includes(name));

const nameForm = z.object({
  name: line("名前", MAX_NAME),
  about: paragraph("説明", MAX_ABOUT),
  level: field.transform((v) => v || null).pipe(z.enum(LEVEL_IDS, "一覧から選んでください。").nullable()),
  alone: checked,
  ball: checked,
  bib: checked,
  shoes: checked,
});
export const typeForm = nameForm.extend({ type: field.pipe(z.enum(EVENT_TYPE_IDS, "一覧から選んでください。")) });
/**
 * times は、はじまりとおわりに選べる時刻。gone は、直すイベントの、もう選べない時刻。直す画面には並ぶ（place.ts の placeChoices）ので、
 * 「一覧から選んでください。」とは書かない
 */
export const whenForm = (times: number[], gone: number[] = []) => {
  const time = field
    .refine((v) => !gone.some((at) => String(at) === v), "この時刻は、いまは選べません。ほかの時刻を選んでください。")
    .pipe(oneOf(times));
  return z.object({
    date: field.pipe(z.iso.date("日付を入力してください。")),
    start: time,
    end: time,
    weeks: oneOf(WEEKS),
  });
};
export const limitForm = z.object({
  capacity: integer("定員", 1, MAX_COUNT),
  minimum: optionalInteger("最少の開催人数", 1, MAX_COUNT),
  closeHours: oneOf(CLOSE_HOURS),
  showName: checked,
});
/** 作った後に、いつでも直せるもの */
export const contentForm = nameForm.extend(limitForm.shape);
/** いまの内容を、欄の値にする（直すときと、複製するとき） */
export const contentValues = (v: EventContent) => ({
  name: v.name,
  about: v.about,
  level: v.level ?? "",
  ...Object.fromEntries(MARK_IDS.map((id) => [id, v[id] ? "1" : ""])),
  capacity: String(v.capacity),
  minimum: String(v.minimum ?? ""),
  closeHours: String(v.closeHours),
  showName: v.showName ? "1" : "",
});
