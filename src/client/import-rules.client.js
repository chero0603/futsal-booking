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
  function isTabbed(text) {
    const bare = text.replace(QUOTED, (value) => value.charAt(0));
    if (TAB_FIRST.test(bare)) return true;
    return /^\n*"\n/.test(bare) && TAB_FIRST.test(text) && (bare.includes("\t") || !bare.includes(","));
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
    /** 表の行（改行も付いたまま）と、列の数（CSV なら 0、貼り付けた表で数えられなければ 1）。分けて送るときに、一緒に送る */
    records(sent) {
      const text = `${sent.replace(/\r\n?/g, "\n")}\n`;
      if (!isTabbed(text)) return { rows: text.match(COMMAS), width: 0 };
      const all = text.match(TABBED);
      const width = all.reduce((max, record) => (/^.*\t.*\n$/.test(record) ? Math.max(max, widthOf(record)) : max), 1);
      return { rows: width > 1 ? all.flatMap((record) => split(record, width)) : all, width };
    },
  };
}
