// 表計算ソフトで開く CSV の書き方（お客さんの書き出しと、取り込みで直しが要る行。docs/security-staff.md）。読み方は import.ts

/** 式として動く文字（全角も）。表計算ソフトは、これで始まる値を式として計算する */
const FORMULA = "[=+\\-@＝＋－＠]";
/** 「'」を付ける値。元から「'」が付いている値（'+taro@…）にも付けて、付いていない値（+taro@…）と見分けられるようにする */
const RISKY = `(?='*${FORMULA})`;
const BEFORE_RISKY = new RegExp(`^${RISKY}`);
/** 表計算ソフトが数にして、先頭の 0 を落とす値 */
const ZEROS = /^0\d+$/;
/** cellOf が書いた形。はじめの組は、0 で始まる数字 */
const WRITTEN = new RegExp(`^'${RISKY}|^="(0\\d+)"$`);

/**
 * 値を、表計算ソフトで開いても変わらない形にする。式として動く文字で始まる値には「'」を付け、先頭が 0 の数字は ="090…" にする（その文字を
 * 出すだけの式。「'」では、開いたときに「'」が見える）
 */
const cellOf = (value: string) => (ZEROS.test(value) ? `="${value}"` : value.replace(BEFORE_RISKY, "'"));
/** cellOf で書いた値を、元に戻す。外すのは 1 回だけ（元の値が ="090" のことがある） */
export const plainCell = (cell: string) => cell.replace(WRITTEN, (_, digits: string | undefined) => digits ?? "");
/**
 * ほかで作った表の値。「'」が 2 つ以上続く値は、元からそう書いてあったものなので、変えない（''+taro@… から 1 つ外すと、別の人のアドレスになる）。
 * 1 つだけなら、ほかのサービスが、式にしないために付けたものとして外す
 */
export const givenCell = (cell: string) => (cell.startsWith("''") ? cell : plainCell(cell));

export const toCsv = (rows: string[][]) =>
  rows.map((cells) => cells.map((v) => `"${cellOf(v).replaceAll('"', '""')}"`).join(",")).join("\r\n");

/** 表計算ソフトで、文字化けせずに開ける CSV のファイル */
export const csvFile = (rows: string[][]) => `\uFEFF${toCsv(rows)}\r\n`;
