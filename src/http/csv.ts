// CSV のファイルを返す（お客さんと「数字」の内訳の書き出しと、取り込みで直しが要る行）。中身の決まりは src/domain/csv.ts
import type { C } from "./context.ts";

export function sendCsv(c: C, name: string, text: string) {
  c.header("content-type", "text/csv; charset=utf-8");
  c.header("content-disposition", `attachment; filename=${name}`);
  return c.body(text);
}
