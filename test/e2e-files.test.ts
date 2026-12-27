// e2e の項目のファイルの選び方（scripts/e2e-files.ts。scripts/e2e.mjs が使う）: 全部・分けた 1 つ（CI）・名指し（手元と、
// kit/run-regression.mjs）。どう分けても、流さない項目が出ず、ログに会員の情報が出ないことの確かめがどこでも最後に入ること
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { selectFiles } from "../scripts/e2e-files.ts";

const all = readdirSync(new URL("../e2e/", import.meta.url));
const items = all.filter((name) => /^\d/.test(name));
const LEAKS = "09-leaks.mjs";

test("何も指定しなければ、番号の付いた項目のファイルを 1 回ずつ全部流す", () => {
  const files = selectFiles(all, [], undefined);
  assert.ok(items.length > 30);
  assert.deepEqual([...files].sort(), [...items].sort());
});

test("分けて流すと、情報もれの確かめはどの組にも入り、ほかの項目は、どれか 1 つの組にだけ入る", () => {
  for (const total of [1, 2, 3, 4, 7]) {
    const shards = Array.from({ length: total }, (_, i) => selectFiles(all, [], `${i + 1}/${total}`));
    for (const files of shards) assert.equal(files.filter((name) => name === LEAKS).length, 1, `${total} 組`);
    const rest = shards.flat().filter((name) => name !== LEAKS);
    assert.deepEqual(rest.sort(), items.filter((name) => name !== LEAKS).sort(), `${total} 組`);
  }
});

test("情報もれの確かめは、画面を動かす項目が全部済んだ後に流す。後に来るのは、サーバーを起動し直す項目だけ", () => {
  for (const shard of [undefined, "1/4", "2/4", "3/4", "4/4"]) {
    const files = selectFiles(all, [], shard);
    const after = files.slice(files.indexOf(LEAKS) + 1);
    assert.deepEqual(after, shard === undefined || shard === "4/4" ? ["09-mail.mjs", "11-guide.mjs"] : [], shard);
  }
});

/** 23-ledger-copy.mjs は、ほかの 4 つが入れた予約の続きを確かめる（e2e/ の各ファイルの先頭のコメント） */
const LEDGER = ["", "-refresh", "-weekly", "-drag", "-copy"].map((part) => `23-ledger${part}.mjs`);

test("続きのファイルは、どう分けても同じ組で、前のファイルから順に流す", () => {
  for (const shard of [undefined, "4", "7"]) {
    const runs = shard
      ? Array.from({ length: Number(shard) }, (_, i) => selectFiles(all, [], `${i + 1}/${shard}`))
      : [selectFiles(all, [], undefined)];
    for (const sequence of [LEDGER, ["22-search.mjs", "22-home-area.mjs"]]) {
      const found = runs
        .map((files) => files.filter((name) => sequence.includes(name)))
        .filter((names) => names.length);
      assert.deepEqual(found, [sequence], shard);
    }
  }
});

test("続きのファイルを名指しすると、その前のファイルも流す。後のファイルは流さない", () => {
  assert.deepEqual(selectFiles(all, ["23-ledger-weekly.mjs"], undefined), LEDGER.slice(0, 3));
  assert.deepEqual(selectFiles(all, ["23-ledger.mjs"], undefined), LEDGER.slice(0, 1));
});

test("4 つに分けたとき、どの組も、流すファイルの数がほぼ同じ", () => {
  const counts = [1, 2, 3, 4].map(
    (i) => selectFiles(all, [], `${i}/4`).filter((name) => !/^(09|11)-/.test(name)).length,
  );
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, counts.join("・"));
});

test("ファイルを名指しすると、それだけを、決まった順に流す（パスでも、ファイル名でもよい）", () => {
  assert.deepEqual(selectFiles(all, ["e2e/24-booking.mjs", "05-mypage.mjs"], undefined), [
    "05-mypage.mjs",
    "24-booking.mjs",
  ]);
  assert.deepEqual(selectFiles(all, ["11-guide.mjs", "24-booking.mjs"], undefined), ["24-booking.mjs", "11-guide.mjs"]);
});

test("情報もれの確かめを名指しすると、全部を流す（それまでに流した項目のログを見るので、それだけでは確かめられない）", () => {
  assert.deepEqual(selectFiles(all, ["e2e/09-leaks.mjs"], undefined), selectFiles(all, [], undefined));
});

test("分けて流しても、組の中の順は、全部を流すときと同じ", () => {
  const order = selectFiles(all, [], undefined);
  for (const total of [2, 3, 4, 7]) {
    for (let i = 1; i <= total; i++) {
      const files = selectFiles(all, [], `${i}/${total}`);
      assert.deepEqual(
        files,
        order.filter((name) => files.includes(name)),
        `${i}/${total}`,
      );
    }
  }
});

test("無いファイルや、項目でないファイル、読めない組の番号は、流さずに誤りにする（0 件で合格にしない）", () => {
  for (const name of ["99-none.mjs", "helpers.mjs", ""])
    assert.throws(() => selectFiles(all, [name], undefined), /e2e の項目のファイルがありません/, name);
  for (const shard of ["", "0/4", "5/4", "1", "1/0", "a/b", "1/4/2", "1/100"])
    assert.throws(() => selectFiles(all, [], shard), /E2E_SHARD/, shard);
  assert.throws(() => selectFiles(all, ["05-mypage.mjs"], "1/4"), /E2E_SHARD/, "名指しと組は一緒に使わない");
});

test("文書に書いた e2e の項目の名前は、どれも、いまのファイルに当たる（ファイルを分けるか、名前を変えたときの、直し忘れを見つける）", () => {
  const root = new URL("../", import.meta.url);
  const docs = readdirSync(new URL("docs/", root)).map((name) => `docs/${name}`);
  const named = ["README.md", "AGENTS.md", ...docs].flatMap((page) =>
    [...readFileSync(new URL(page, root), "utf8").matchAll(/`([^`]+)`/g)]
      .flatMap(([, span = ""]) => span.split(/\s+/))
      .flatMap((word) => /^(?:e2e\/)?(\d{2}-[a-z][a-z0-9-]*)(?:\.mjs)?$/.exec(word)?.[1] ?? [])
      .map((name) => ({ page, file: `${name}.mjs` })),
  );
  assert.ok(named.length > 10, "名前を読めていない");
  assert.deepEqual(
    named.filter(({ file }) => !items.includes(file)),
    [],
  );
});
