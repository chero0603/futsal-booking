// 表計算ソフトで開く CSV の書き方（お客さんと「数字」の内訳の書き出しと、取り込みで直しが要る行。docs/security-staff.md）。読み方は import.ts

/** 式として動く文字（全角も）。表計算ソフトは、これで始まる値を式として計算する */
const FORMULA = "[=+\\-@＝＋－＠]";
const RISKY = new RegExp(`^(?=${FORMULA})`);
/**
 * そのまま書くと、「'」を付けて書いたほかの値（+taro@… を書いた '+taro@…）と見分けられない値。「' 」を付けて書く。「'」を 2 つ続けると、
 * ほかで作った表に元からある値（''+taro@…）と見分けられず、読むときに、別の人のアドレスに変えてしまう。空白の入ったアドレスは無い
 */
const QUOTED = `(?=(?:' )*'${FORMULA})`;
const BEFORE_QUOTED = new RegExp(`^${QUOTED}`);
/** 表計算ソフトが数にして、先頭の 0 を落とす値 */
const ZEROS = /^0\d+$/;
/** cellOf が書いた形。はじめの組は、0 で始まる数字 */
const WRITTEN = new RegExp(`^'(?:(?=${FORMULA})| ${QUOTED})|^="(0\\d+)"$`);

/**
 * 値を、表計算ソフトで開いても変わらない形にする。式として動く文字で始まる値には「'」を付け、先頭が 0 の数字は ="090…" にする（その文字を
 * 出すだけの式。「'」では、開いたときに「'」が見える）
 */
const cellOf = (value: string) =>
  ZEROS.test(value) ? `="${value}"` : value.replace(BEFORE_QUOTED, "' ").replace(RISKY, "'");
/** cellOf で書いた値を、元に戻す。ほかで作った表の値にも使う。外すのは 1 回だけ（元の値が ="090" のことがある） */
export const plainCell = (cell: string) => cell.replace(WRITTEN, (_, digits: string | undefined) => digits ?? "");

export const toCsv = (rows: string[][]) =>
  rows.map((cells) => cells.map((v) => `"${cellOf(v).replaceAll('"', '""')}"`).join(",")).join("\r\n");

/** 表計算ソフトで、文字化けせずに開ける CSV のファイル */
export const csvFile = (rows: string[][]) => `\uFEFF${toCsv(rows)}\r\n`;
