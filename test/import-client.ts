// 取り込みの画面のスクリプト（src/client/import-rules.client.js）を、テストから呼べるようにしたもの。
// 変異の計測（scripts/decision-runner.mjs）は、test/ の部品を読み直さないので、ここでは src/domain/import.ts を読まない
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { z } from "zod";

const source = readFileSync(new URL("../src/client/import-rules.client.js", import.meta.url), "utf8");
/** before を先に動かしたブラウザで読み込んだ、画面のスクリプト */
export function clientAfter(before: string) {
  const sandbox: Record<string, unknown> = { TextDecoder };
  runInNewContext(`${before}\n${source}`, sandbox);
  return z
    .object({
      records: z.custom<(text: string) => { rows: string[]; width: number }>((v) => typeof v === "function"),
      decode: z.custom<(bytes: Uint8Array) => string | null>((v) => typeof v === "function"),
    })
    .parse(sandbox["importRules"]);
}
export const client = clientAfter("");

/** 画面のスクリプトの送り方のとおりに、表を at 行目の前で 2 つに分けたもの。見出しは付けず、列の数（width）を一緒に送る */
export function halvesOf(text: string, at: number) {
  const { rows, width } = client.records(text);
  return [rows.slice(0, at), rows.slice(at)].map((part) => ({ part: part.join(""), width }));
}
