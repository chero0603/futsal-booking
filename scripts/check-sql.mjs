// お客さんの行を、上書きで置き換える SQL が無いか確かめる（npm run check:static の一部）。
// REPLACE は、重なった前の行を消すが、そのときに行を消すトリガーを動かさない。予約を残すトリガー（migrations/0026_erase_customer.sql の
// customer_erase）が動かないまま、外部キーで、その人の予約とコートのふさがりが一緒に消える。lint は SQL の中を見ないので、ここで止める。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const REPLACES =
  /\b(?:insert\s+or\s+replace\s+into|replace\s+into|update\s+or\s+replace)\s+(?:["`[]?main["`\]]?\s*\.\s*)?["`[]?customer\b/gi;

const files = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "src", "migrations", "scripts"],
  { encoding: "utf8" },
)
  .split("\n")
  .filter((file) => /\.(?:ts|js|mjs|sql)$/.test(file));

const found = files.flatMap((file) => {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return []; // 削除済みでまだコミットしていないファイル
  }
  return [...text.matchAll(REPLACES)].map(({ index }) => `  ${file}:${text.slice(0, index).split("\n").length}`);
});

if (found.length) {
  console.error(
    'お客さんの行（"customer"）を REPLACE で置き換えると、その人の予約が、黙って消えます。ON CONFLICT … DO UPDATE か UPDATE で書いてください。\n',
  );
  for (const line of found) console.error(line);
  process.exit(1);
}
