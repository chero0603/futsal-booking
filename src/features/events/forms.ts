// イベントの入力（docs/booking-staff.md「イベント」）。欄の名前は、画面の欄の id と同じ
import { z } from "zod";
import type { EventContent } from "../../domain/event.ts";
import { MAX_WEEKS } from "../../domain/ledger.ts";
import { MARK_IDS } from "../../domain/event-signs.ts";
import { EVENT_READS, readType } from "../../http/event-form.ts";
import type { FieldError } from "../../http/fields.ts";
import { field, oneOf, readField } from "../../http/forms.ts";

/** 毎週くり返す回数。1 は、くり返さない */
export const WEEKS = Array.from({ length: MAX_WEEKS }, (_, i) => i + 1);
/** 作るときも、直すときも選べるもの */
export { EVENT_CHOICES as CHOICES } from "../../http/event-form.ts";

/** 決まりの誤り（無ければ null）を、欄の誤りの一覧にする */
export const errorList = (error: FieldError | null) => (error ? [error] : []);
/** 欄の値（欄の id から引く） */
export type Values = Record<string, string>;
export { isGone } from "../../http/forms.ts";

const { name, about, level, alone, ball, bib, shoes, capacity, minimum, closeHours, showName } = EVENT_READS;
const nameForm = z.object({
  name: readField(name),
  about: readField(about),
  level: readField(level),
  alone: readField(alone),
  ball: readField(ball),
  bib: readField(bib),
  shoes: readField(shoes),
});
export const typeForm = nameForm.extend({ type: readField(readType) });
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
  capacity: readField(capacity),
  minimum: readField(minimum),
  closeHours: readField(closeHours),
  showName: readField(showName),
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
