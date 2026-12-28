// CSV の文字の読み方と、表の行の分け方（/assets/import-rules.js）。行の分け方は、サーバー（src/domain/import.ts）と同じ。両者が同じ結果に
// なることは test/import.test.ts が確かめる
// ほかのスクリプトと名前がぶつからないよう、ブロックの中に置く
{
  const TABBED = /(?:(?<![^\t\n])"(?:[^"\t]|"")*"(?=[\t\n])|[^\n])*\n/g;
  const COMMAS = /(?:(?<![^,\n])"(?:[^"]|"")*"(?=[,\n])|[^\n])*\n/g;
  const QUOTED = /(?<![^,\t\n])"[^"]*(?:""[^"]*)*"(?=[,\t\n])/g;
  const LINES = /(?<=\n)/;
  const widthOf = (row) => row.split("\t").length;
  const TAB_FIRST = /^\n*[^\n]*\t/;
  /** 途中に改行の無い、タブのある行 */
  const PLAIN = /^[^\t\n]*\t[^\n]*\n$/;
  function isTabbed(text) {
    const bare = text.replace(QUOTED, (value) => value.charAt(0));
    if (TAB_FIRST.test(bare)) return true;
    if (!/^\n*"\n/.test(bare) || !TAB_FIRST.test(text)) return false;
    if (!bare.includes(",")) return true;
    const rows = text.match(TABBED).filter((row) => /[\t,]/.test(row));
    return bare.includes("\t") && rows[1]?.includes("\t") !== false;
  }
  /** 2 人をつなげて読んだ行を、列の数を超えない所で分ける */
  function split(record, width) {
    const rows = [];
    let [from, at, tabs] = [0, 0, 0];
    for (const line of record.split(LINES)) {
      const more = widthOf(line) - 1;
      if (at > from && tabs + more >= width) {
        rows.push(record.slice(from, at));
        [from, tabs] = [at, 0];
      }
      at += line.length;
      tabs += more;
    }
    return [...rows, record.slice(from)];
  }
  const MARKS = { "255,254": "utf-16le", "254,255": "utf-16be" };

  globalThis.importRules = {
    /** ファイルの中身（Uint8Array）を文字にする。読めない形なら null */
    decode(bytes) {
      const marked = MARKS[bytes.slice(0, 2).join()];
      for (const code of marked ? [marked] : ["utf-8", "shift_jis"])
        try {
          const text = new TextDecoder(code, { fatal: true }).decode(bytes);
          return text.includes("\0") ? null : text;
        } catch {
          // 次の文字コードを試す
        }
      return null;
    },
    /**
     * 表の行（改行も付いたまま）と、列の数（CSV なら 0、貼り付けた表で数えられなければ 1）。分けて送るときに、一緒に送る。1 行が大きすぎると、
     * 正規表現が途中で止まる。Chrome は例外にし、Safari は、例外にせずに、その行をとばすので、行が抜けていれば、ここで例外にする
     */
    records(sent) {
      const text = `${sent.replace(/\r\n?/g, "\n")}\n`;
      const isTab = isTabbed(text);
      const all = text.match(isTab ? TABBED : COMMAS) ?? [];
      if (all.reduce((sum, { length }) => sum + length, 0) !== text.length)
        throw new RangeError("大きすぎて読めない行がある");
      if (!isTab) return { rows: all, width: 0 };
      const width = all.reduce((max, record) => (PLAIN.test(record) ? Math.max(max, widthOf(record)) : max), 1);
      return { rows: width > 1 ? all.flatMap((record) => split(record, width)) : all, width };
    },
  };
}
