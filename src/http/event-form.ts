// イベントの内容の決まり（docs/booking-staff.md「イベント」）。欄ごとに 1 回だけ書き、作る・直す画面のフォーム
// （features/events/forms.ts）と、表からの取り込み（features/import/events.ts）で、同じものを使う
import { CLOSE_HOURS, closeText, EVENT_TYPE_IDS, type EventContent } from "../domain/event.ts";
import { LEVEL_IDS, LEVELS, MARK_IDS, MARKS } from "../domain/event-signs.ts";
import { errorOn, type FieldError } from "./fields.ts";
import { optional, type Read, readInteger, readLine, readLines, readOne, readOneOf } from "./forms.ts";
import { MAX_ABOUT, MAX_COUNT, MAX_NAME } from "./views/event-fields.ts";

/** 内容の欄で選べるもの。levels の最後は、レベルを決めないとき */
export const EVENT_CHOICES = {
  levels: [
    ...LEVEL_IDS.map((id) => ({ id, value: id, label: LEVELS[id] })),
    { id: "none" as const, value: "", label: "決めない" },
  ],
  marks: MARK_IDS.map((id) => ({ id, label: MARKS[id] })),
  deadlines: CLOSE_HOURS.map((hours) => ({ value: String(hours), label: closeText(hours) })),
};

const readLevel = readOne(LEVEL_IDS);
/** 印。付けなければ、ブラウザは送らない */
const readMark: Read<boolean> = (sent) => ({ value: sent === "1" });
/** 作った後にも直せる内容の、欄ごとの読み方 */
export const EVENT_READS: { [K in keyof EventContent]: Read<EventContent[K]> } = {
  name: readLine("名前", MAX_NAME),
  about: readLines("説明", MAX_ABOUT),
  // 空は「決めない」
  level: (sent) => (sent ? readLevel(sent) : { value: null }),
  alone: readMark,
  ball: readMark,
  bib: readMark,
  shoes: readMark,
  capacity: readInteger("定員", 1, MAX_COUNT),
  minimum: optional(readInteger("最少の開催人数", 1, MAX_COUNT)),
  closeHours: readOneOf(CLOSE_HOURS),
  showName: readMark,
};
export const readType = readOne(EVENT_TYPE_IDS);

/** 内容の欄（id は EVENT_READS の名前）を、すべて読む。誤りがあれば、content は使わない（誤りのある欄は、仮の値） */
export function readContent(sent: Partial<Record<keyof EventContent, string>>) {
  const errors: FieldError[] = [];
  const read = <K extends keyof EventContent>(id: K, empty: EventContent[K]) => {
    const found = EVENT_READS[id](sent[id] ?? "");
    if ("value" in found) return found.value;
    errors.push(...errorOn(id, found.message));
    return empty;
  };
  const content: EventContent = {
    name: read("name", ""),
    level: read("level", null),
    alone: read("alone", false),
    ball: read("ball", false),
    bib: read("bib", false),
    shoes: read("shoes", false),
    about: read("about", ""),
    capacity: read("capacity", 0),
    minimum: read("minimum", null),
    closeHours: read("closeHours", 0),
    showName: read("showName", false),
  };
  return { content, errors };
}
