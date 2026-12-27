// 取り込む表の種類ごとに違うもの（Sheet）と、表の行の読み方。画面の流れは pages.ts、経路は routes.ts
import { readTable } from "../../domain/import.ts";
import type { C } from "../../http/context.ts";
import type { FieldError } from "../../http/fields.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import type { Part } from "./views.ts";

/** 送られた値 */
export type Sent = Record<string, string>;

/** 画面の文で、表の種類ごとに違うところ */
export type Words = {
  title: string;
  /** 数え方と、その 1 つの呼び方（「100 人まで」「直しが要る人」） */
  unit: string;
  one: string;
  /** 表の呼び方と、見出しでない行に入っているもの */
  table: string;
  row: string;
  /** 貼り付けの欄の案内と、1 行も無いときの知らせ */
  hint: string;
  nothing: string;
  /** 直しが要る行の欄の案内 */
  fixing: string;
};

export type Sheet = {
  /** 画面のパス（/import/ の後） */
  path: string;
  /** メニューのどれを開いていることにするか（施設の画面からのパス） */
  menu: string;
  words: Words;
  columns: readonly { id: string; label: string }[];
  /** 1 行目から、はじめに選んでおく列の番号 */
  guess: (first: string[]) => Record<string, string>;
  /** 1 行目が見出しらしいか */
  isHeading: (first: string[]) => boolean;
  columnErrors: (sent: Sent) => FieldError[];
  /** 書き出す CSV の見出し（行の番号と、理由を除く） */
  headings: string[];
};

/** 確かめるか、取り込む（done）1 回分。runs は、同じ表を取り込んだ回の番号で、この回が先頭 */
export type Batch<Row> = { rows: Row[]; sent: Sent; runs: string[]; done: boolean };
export type SheetOf<Row> = Sheet & {
  rowsOf: (sent: Sent) => Row[];
  /** 画面に出す 1 回分。取り込んだのに入っていなければ（その回は、もう取り消してある）null */
  partOf: (c: C, o: OpenedFacility, batch: Batch<Row>) => Promise<Part | null>;
};

/**
 * 貼り付けた表の、選んだ列（sent の、列の番号）の値。見出しまでの skip 行と、空の行は除く。スクリプトが分けて送る続きの行は、表の first
 * 行目から。姓と名の列が分かれていれば、つないで名前にする
 */
function pickedRows<Row>(sent: Sent, build: (n: string, of: (id: string) => string) => Row): Row[] {
  const skip = Number(sent["skip"]);
  const first = Number(sent["first"] ?? skip + 1);
  return readTable(sent["text"] ?? "")
    .slice(skip)
    .flatMap((cells, i) => {
      const at = (id: string) => (sent[id] ? (cells[Number(sent[id])] ?? "") : "");
      const of = (id: string) => (id === "name" ? [at("name"), at("givenName")].filter(Boolean).join(" ") : at(id));
      return cells.some(Boolean) ? [build(`${first + i}`, of)] : [];
    });
}
/** 確かめる画面の欄（rows。行目の後に、items の順）の行を、直す欄（id は「行目-項目」）の値で直したもの */
const keptRows = <Row>(sent: Sent, items: readonly string[], build: (n: string, of: (id: string) => string) => Row) =>
  readTable(sent["rows"] ?? "").map(([n = "", ...cells]) =>
    build(n, (id) => sent[`${n}-${id}`]?.trim() ?? cells[items.indexOf(id)] ?? ""),
  );
/** 送られた行。build で、行目と、項目（items）の値から作る */
export const sentRows = <Row extends { n: string }>(
  sent: Sent,
  items: readonly string[],
  build: (n: string, of: (id: string) => string) => Row,
) =>
  (sent["rows"] === undefined ? pickedRows(sent, build) : keptRows(sent, items, build)).filter(({ n }) =>
    /^\d+$/.test(n),
  );
