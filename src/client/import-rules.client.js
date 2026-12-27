// CSV の文字の読み方と、表の行の分け方（/assets/import-rules.js）。行の分け方は、サーバー（src/domain/import.ts）と同じ。両者が同じ結果に
// なることは test/import.test.ts が確かめる
// ほかのスクリプトと名前がぶつからないよう、ブロックの中に置く
{
  const TABBED = /(?:(?<![^\t\n])"(?:[^"\t]|"")*"(?=[\t\n])|[^\n])*\n/g;
  const COMMAS = /(?:(?<![^,\n])"(?:[^"]|"")*"(?=[,\n])|[^\n])*\n/g;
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
    /** 表の行（改行も付いたまま） */
    records(sent) {
      const text = `${sent.replace(/\r\n?/g, "\n")}\n`;
      return text.match(/^\n*(?:"[^"]*"|[^"\n])*?\t/.test(text) ? TABBED : COMMAS);
    },
  };
}
