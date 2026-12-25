// e2e の項目のファイル（e2e/ の、番号で始まるもの）から、流すものを順に選ぶ（scripts/e2e.mjs が使う）

/**
 * 前のファイルが作った施設や予約の続きを確かめるもの。この順に、分けずに流す。ほかのファイルは、自分で使う会員と施設を作り、
 * どう分けても流せる
 */
const SEQUENCES = [
  // 22-search.mjs は施設の数を数えるので、施設を足す 22-home-area.mjs より前
  ["22-search.mjs", "22-home-area.mjs"],
  ["23-ledger.mjs", "23-ledger-refresh.mjs", "23-ledger-weekly.mjs", "23-ledger-drag.mjs", "23-ledger-copy.mjs"],
];
/** どの組でも、画面を動かす項目が全部済んだ後に流す（それまでのログの全部を見るため） */
const LEAKS = "09-leaks.mjs";
/** サーバーを起動し直し、元に戻さないので、最後に流す。分けて流すときは、最後の組に入れる */
const RESTARTING = ["09-mail.mjs", "11-guide.mjs"];

/**
 * units を total 個の組に配る。まとまりの大きいものから、ファイルの数がいちばん少ない組に入れる。組の中では、分けないときと
 * 同じ順に流す（順で結果が変わる項目があっても、全部を流して確かめた順のままにするため）
 */
function deal(units: string[][], total: number): string[][] {
  const shards = Array.from({ length: total }, (): string[][] => []);
  for (const unit of [...units].sort((a, b) => b.length - a.length))
    shards.reduce((least, shard) => (shard.flat().length < least.flat().length ? shard : least)).push(unit);
  return shards.map((shard) => units.filter((unit) => shard.includes(unit)).flat());
}

/**
 * 流すファイルの名前。all は e2e/ のファイルの一覧、names は名指しするファイル（無ければ全部。続きのファイルなら、前のものも
 * 入る。情報もれの確かめなら、それまでに流した項目のログを見るので、全部）、shard は「何組目/組の数」（CI が分けて流すとき。環境変数 E2E_SHARD）
 */
export function selectFiles(all: string[], names: string[], shard: string | undefined): string[] {
  const listed = [...SEQUENCES.flat(), LEAKS, ...RESTARTING];
  const alone = all.filter((name) => /^\d.*\.mjs$/.test(name) && !listed.includes(name));
  const units = [...SEQUENCES, ...alone.map((name) => [name])].sort(([a = ""], [b = ""]) => a.localeCompare(b));
  const every = [...units.flat(), LEAKS, ...RESTARTING];
  if (names.length) {
    if (shard !== undefined) throw new Error("ファイルを名指しするときは、E2E_SHARD を付けません");
    const wanted = names.map((name) => name.replace(/^.*\//, ""));
    const missing = wanted.filter((name) => !every.includes(name));
    if (missing.length) throw new Error(`e2e の項目のファイルがありません: ${missing.join("、")}`);
    if (wanted.includes(LEAKS)) return every;
    return [...units, ...RESTARTING.map((name) => [name])].flatMap((unit) =>
      unit.slice(0, Math.max(...unit.map((name, i) => (wanted.includes(name) ? i + 1 : 0)))),
    );
  }
  if (shard === undefined) return every;
  const [, index, total] = (/^([1-9]\d?)\/([1-9]\d?)$/.exec(shard) ?? []).map(Number);
  if (!index || !total || index > total) throw new Error(`E2E_SHARD は「1/4」の形で書いてください（${shard}）`);
  return [...(deal(units, total)[index - 1] ?? []), LEAKS, ...(index === total ? RESTARTING : [])];
}
