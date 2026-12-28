// 取り込む表の種類ごとに違うもの（Sheet）と、表の行の読み方。画面の流れは pages.ts、経路は routes.ts
import { type ImportKind, isFilled, readTable } from "../../domain/import.ts";
import type { C } from "../../http/context.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import type { Html } from "../../http/views/layout.ts";
import type { NameGroup, Part, Words } from "./views.ts";

/** 送られた値 */
export type Sent = Record<string, string>;
/** n 行目の、欄 id の誤り（message が null なら誤りなし） */
export const lineError = (n: string, id: string, message: string | null) =>
  errorOn(`${n}-${id}`, message && `${n} 行目：${message}`);
/** 書き出す CSV に入れる、入らないわけ */
export const reasonOf = (errors: FieldError[]) => [...new Set(errors.map(({ message }) => message))].join(" ");

/**
 * 名前を合わせる欄の名前。行を分けて送っても、同じ名前は同じ欄になり、欄から名前に戻せるように、英数字と「-」のほかの文字を、「_」と
 * 16 進数にする。表に列が無いか、書いていない行の欄は、名前が空
 */
export const nameKey = (id: NameGroup["id"], name: string) =>
  `${id}-${encodeURIComponent(name)
    .replace(/[_.!~*'()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replaceAll("%", "_")}`;
/** 欄の名前（nameKey）から戻した、表にある名前。その形でなければ空 */
export function keyName(id: NameGroup["id"], key: string) {
  try {
    return decodeURIComponent(key.slice(id.length + 1).replaceAll("_", "%"));
  } catch {
    return "";
  }
}

export type Sheet = {
  /** 画面のパス（/import/ の後） */
  path: ImportKind;
  /** メニューのどれを開いていることにするか（施設の画面からのパス） */
  menu: string;
  /** 取り込む前に、設定で足すもの（コートなど）。足りていれば null */
  lacks: (o: OpenedFacility) => string | null;
  /** 列の後で、名前を合わせるもの。無ければ、その画面をとばす */
  groupsOf: (o: OpenedFacility) => NameGroup[];
  words: Words;
  columns: readonly { id: string; label: string }[];
  /** 1 行目から、はじめに選んでおく列の番号 */
  guess: (first: string[]) => Record<string, string>;
  /** 1 行目が見出しらしいか */
  isHeading: (first: string[]) => boolean;
  columnErrors: (sent: Sent) => FieldError[];
  /** 名前の後で、表に無いことを、どの行にも同じに決める画面。無ければ、その画面をとばす */
  common?: Common;
  /** 書き出す CSV の、行の番号の後の見出し */
  headings: (sent: Sent) => string[];
};
/** どの行にも使うこと。決めたものは、確認と結果の画面でも、隠した欄で持ち回る（Part の options） */
export type Common = {
  /** 欄。errors が無ければ、はじめの値を入れておく */
  fields: (o: OpenedFacility, sent: Sent, errors: FieldError[]) => Html;
  /** 受け付けない値。確認の画面から送られたとき（sent に rows があるとき）は、持ち回っている欄だけを見る */
  errors: (o: OpenedFacility, sent: Sent) => FieldError[];
  /** 確認の画面から先で、受け付けない値があるときの文。行の欄では直せないので、画面の上に 1 つだけ出す */
  gone: string;
};

/** 確かめるか、取り込む（done）1 回分。runs は、同じ表を取り込んだ回の番号で、この回が先頭 */
type Batch<Row> = { rows: Row[]; sent: Sent; runs: string[]; done: boolean };
export type SheetOf<Row> = Sheet & {
  rowsOf: (sent: Sent) => Row[];
  /** 行に書いてある、合わせる名前 */
  nameIn: (row: Row, id: NameGroup["id"]) => string;
  /** 画面に出す 1 回分。取り込んだのに入っていなければ（その回は、もう取り消してある）null */
  partOf: (c: C, o: OpenedFacility, batch: Batch<Row>) => Promise<Part | null>;
};

/**
 * 貼り付けた表の行。width は、画面のスクリプトが表の全体から決めた、列の数。無いか（JavaScript が使えないとき）、形が違えば、送られた分だけで
 * 決める
 */
export const tableOf = ({ text = "", width = "" }: Sent) =>
  readTable(text, /^\d{1,4}$/.test(width) ? Number(width) : undefined);

/**
 * 貼り付けた表の、選んだ列（sent の、列の番号）の値。見出しまでの skip 行と、空の行は除く。スクリプトが分けて送る続きの行は、表の first
 * 行目から。姓と名の列が分かれていれば、つないで名前にする
 */
function pickedRows<Row>(sent: Sent, build: (n: string, of: (id: string) => string) => Row): Row[] {
  const skip = Number(sent["skip"]);
  const first = Number(sent["first"] ?? skip + 1);
  return tableOf(sent)
    .slice(skip)
    .flatMap((cells, i) => {
      const at = (id: string) => (sent[id] ? (cells[Number(sent[id])] ?? "") : "");
      const of = (id: string) => (id === "name" ? [at("name"), at("givenName")].filter(Boolean).join(" ") : at(id));
      return isFilled(cells) ? [build(`${first + i}`, of)] : [];
    });
}
/**
 * 確かめる画面の欄（rows。行目の後に、items の順の CSV）の行を、直す欄（id は「行目-項目」）の値で直したもの。欄を空にした行も、だまって
 * 除かない
 */
const keptRows = <Row>(sent: Sent, items: readonly string[], build: (n: string, of: (id: string) => string) => Row) =>
  readTable(sent["rows"] ?? "", 0).map(([n = "", ...cells]) =>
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
