// 他社から移す、先のイベントの表の読み方と、日時とコートの確かめ方（docs/booking-staff.md「取り込み」）。日時の読み方と、行の分け方は
// import.ts、内容の決まりは src/http/event-form.ts。テストは test/import.test.ts
import type { CourtRate } from "./court-rate.ts";
import { CLOSE_HOURS, dayError } from "./event.ts";
import {
  columnFinder,
  guessPlace,
  hasOne,
  hasUseHeadings,
  PLACE,
  readAmount,
  readMoment,
  type Refusal,
  type Span,
  stepRefusal,
} from "./import.ts";
import { timeOf } from "./jst.ts";
import { lentChecker } from "./ledger.ts";

// ---------- 列 ----------

/** イベントの表から使う列。ID は、どのイベントにも使うことを選ぶ画面の欄（name・about・capacity など）と違うものにする */
export const EVENT_COLUMNS = [
  ...PLACE,
  { id: "type", label: "種類" },
  { id: "title", label: "イベントの名前" },
  { id: "note", label: "説明（お客さんに見えます）" },
  { id: "max", label: "定員" },
  { id: "min", label: "最少の開催人数" },
  { id: "fee", label: "料金（1 人。大会は 1 チーム）" },
  { id: "memberFee", label: "メンバーの料金" },
  { id: "deadline", label: "申し込みの締め切り" },
] as const;
type ColumnId = (typeof EVENT_COLUMNS)[number]["id"];
/** 書き出す CSV の見出し。直した CSV を取り込むときに、はじめから選ばれるように、下の一覧にあるものにする（（）の中の案内は除く） */
export const headingOf = ({ label }: { label: string }) => label.replace(/（.*/, "");

/**
 * はじめから選ぶ見出し（import.ts の一覧と同じ見方）。「備考」「メモ」は、店の中だけのメモが、お客さんに見えてしまうので、説明に選ばない。
 * 「開催日時」「開催時間」は、予約と休業の表では、はっきりしないので選ばない
 */
const WHEN = { date: ["開催日時"], start: ["開催時間"] };
const HEADINGS = {
  type: ["種類", "イベントの種類", "イベント種別", "種別"],
  title: ["イベント名", "イベントの名前", "大会名", "タイトル", "名称", "名前"],
  note: ["説明", "イベントの説明", "内容", "詳細"],
  max: ["定員", "募集人数"],
  min: ["最少の開催人数", "最少開催人数", "最低開催人数", "最小開催人数", "最少人数", "最低人数"],
  fee: ["料金", "参加費", "参加料", "ビジター料金"],
  memberFee: ["メンバーの料金", "メンバー料金", "会員料金"],
  deadline: ["申し込みの締め切り", "締め切り", "締切", "申込締切", "申込期限"],
};
/** 1 行目の見出しから選んだ、EVENT_COLUMNS の列の番号（0 から）。無いか、はっきりしなければ空 */
export function guessEventColumns(first: string[]): Record<ColumnId, string> {
  const at = columnFinder(first);
  const { date, start, end, court } = guessPlace(first);
  return {
    date: date || at(WHEN.date),
    start: start || at(WHEN.start),
    end,
    court,
    type: at(HEADINGS.type),
    title: at(HEADINGS.title),
    note: at(HEADINGS.note),
    max: at(HEADINGS.max),
    min: at(HEADINGS.min),
    fee: at(HEADINGS.fee),
    memberFee: at(HEADINGS.memberFee),
    deadline: at(HEADINGS.deadline),
  };
}
/** 1 行目が見出しらしいか（日時か、イベントの名前か、種類の列の見出しがあるか） */
export const hasEventHeadings = (first: string[]) =>
  hasUseHeadings(first) || hasOne(first, [...WHEN.date, ...WHEN.start, ...HEADINGS.type, ...HEADINGS.title]);

// ---------- 値 ----------

/** 「15名」「8チーム」のような単位を除く。ほかの書き方（「10〜15名」など）は、読み違えないように、そのまま返す（欄の決まりで断る） */
export const plainCount = (text: string) =>
  text
    .normalize("NFKC")
    .trim()
    .match(/^(\d+) ?(?:名|人|チーム|組)?$/)?.[1] ?? text;
/** 「1,500円」「無料」のような金額を、数字だけにする。ほかの書き方は、そのまま返す（欄の決まりで断る） */
export const plainFee = (text: string) => String(text.trim() === "無料" ? 0 : (readAmount(text) ?? text));

const HOUR = 60 * 60_000;
const BEFORE = /^(?:開始の?)?(?:(?<hours>\d+)時間前|(?<count>\d+)(?<unit>日|週間)前(?:の同じ時刻)?)$/;
/** 「3時間前」「2日前」のような書き方の、開始の前の時間。ほかの書き方なら undefined */
function hoursBefore(text: string) {
  if (/^開始の?時刻$/.test(text)) return 0;
  const { hours, count, unit } = text.match(BEFORE)?.groups ?? {};
  return count ? Number(count) * (unit === "日" ? 24 : 168) : hours && Number(hours);
}
/**
 * 締め切りを、開始の何時間前か（CLOSE_HOURS のどれか）で読む。読めないか、選べるものと違えば undefined（空や、「まで」だけのときも。開始の
 * 時刻までとは決めつけない）。年のある日時なら、始まり（startAt）と比べる（始まりがまだ読めていなければ null）。「前日」は、同じ時刻までか、
 * その日いっぱいか分からないので、読まない
 */
export function readClose(text: string, startAt: Date | null) {
  const plain = text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/ ?まで$/, "");
  const moment = readMoment(plain);
  if (!moment?.date || moment.time === null) {
    const hours = hoursBefore(plain.replaceAll(" ", ""));
    return CLOSE_HOURS.find((one) => one === hours);
  }
  if (!startAt) return null;
  const hours = (startAt.getTime() - timeOf(moment.date, moment.time).getTime()) / HOUR;
  return CLOSE_HOURS.find((one) => one === hours);
}

// ---------- コート ----------

type Court = { id: string; name: string; parts: string[] | null };
/** 組み合わせを、すべて並べる、1 面のコートの数。4 面なら 15 通り */
const MAX_SETS = 4;
/** list から count 個を選ぶ、すべての組み合わせ。並び順は変えない */
const pick = <T>(list: T[], count: number): T[][] =>
  count ? list.flatMap((one, i) => pick(list.slice(i + 1), count - 1).map((rest) => [one, ...rest])) : [[]];
/**
 * イベントに選べる、使う面（on）。1 面のコートと、つなげて貸すコートと、面の組み合わせ（1 面のコートが多ければ、すべてのコートだけ）。on は、
 * どれを選んでも、コートの並び順にする（作る画面で入れたものと同じ順。順が違うと、違う内容になる）。組み合わせの id は、使う面をつないだもの。
 * 確かめた後にコートを隠すか足すと、同じ id が無くなり、確かめたときと違う面では入らない（つなげて貸すコートの面は、後から変えられない）
 */
export function courtSets(courts: Court[]) {
  const surfaces = courts.filter(({ parts }) => !parts);
  const idsOf = (list: Court[]) => list.map(({ id }) => id);
  const own = courts.map(({ id, name, parts }) => ({
    id,
    name,
    on: parts ? idsOf(surfaces).filter((one) => parts.includes(one)) : [id],
  }));
  const setOf = (set: Court[], name: string) => ({ id: idsOf(set).join("+"), name, on: idsOf(set) });
  if (surfaces.length > MAX_SETS) return [...own, setOf(surfaces, "すべてのコート")];
  const sets = surfaces.flatMap((_, i) => (i ? pick(surfaces, i + 1) : []));
  return [...own, ...sets.map((set) => setOf(set, set.map(({ name }) => name).join("・")))];
}

/**
 * イベントを入れられない日時のわけを返す関数を作る。決まりは、作る画面と同じ（日付と時刻は dayError、刻みは、選べる時刻、営業時間は、使う面の
 * どれもが、貸している時間）。courts は、台帳のコート（ledger.ts の ledgerCourts）、on は、使う面
 */
export function eventChecker(courts: (Court & { rates: CourtRate[] })[], { step, now }: { step: number; now: Date }) {
  const isLent = lentChecker(courts);
  return (on: string[], span: Span): Refusal | null => {
    const refusal = dayError(span, now) ?? stepRefusal(span, step);
    if (refusal) return refusal;
    const closed = courts.filter(({ id }) => on.includes(id) && !isLent({ id, parts: null }, span));
    if (!closed.length) return null;
    return { field: "start", message: `この時間は、${closed.map(({ name }) => name).join("・")}の営業時間の外です。` };
  };
}
