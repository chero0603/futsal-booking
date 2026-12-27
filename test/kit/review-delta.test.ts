// 2 回目以降の審査に渡す差分（審査していない、手で変えたところだけ）と、合格の引き継ぎの条件。一時的なリポジトリで、PR と main を
// 進めて確かめる（kit/review-input.mjs と kit/review-security.mjs）
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { commit, configWith, git, runWithPr } from "./kit.ts";

const INPUT = fileURLToPath(new URL("../../kit/review-input.mjs", import.meta.url));

/** 1〜20 の行のうち、changes の行だけを変えた中身（離れた行の変更は、git が自動で取り込める） */
const text = (changes: Record<number, string> = {}) =>
  Array.from({ length: 20 }, (_, i) => `${changes[i + 1] ?? `${i + 1} 行目`}\n`).join("");

/** origin/main と、a.txt の 2 行目を変えて 1 回目の審査を受けた PR の作業ツリー */
function reviewedPr(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), "review-delta-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const origin = join(base, "origin.git");
  const dir = join(base, "work");
  const github = join(base, "github");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "init", "-q", "-b", "main", dir);
  commit(dir, { "kit.config.json": configWith({}), "a.txt": text(), "b.txt": "元の中身\n" });
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "origin", "main");
  git(base, "clone", "-q", origin, github);
  git(dir, "switch", "-q", "-c", "chore/9-sample");
  const reviewed = commit(dir, { "a.txt": text({ 2: "PR の 2 行目" }) });
  const noted = join(base, "pr-9-blocking.md");
  writeFileSync(noted, "- a.txt:2 前の回に止めた指摘\n");
  return {
    dir,
    reviewed,
    /** GitHub の main を files の変更で進める */
    advance: (files: Record<string, string | null>) => {
      commit(github, files);
      git(github, "push", "-q", "origin", "main");
      git(dir, "fetch", "-q", "origin");
    },
    /** 2 回目の審査の入力を作り、渡す差分と、標準エラー出力を返す */
    second: () => {
      const headRefOid = git(dir, "rev-parse", "HEAD");
      const body = `## 審査の結果（1 回目）\n要件 不合格\n審査したコミット ${reviewed}`;
      const comments = [{ author: { login: "reviewer" }, body }];
      const pr = {
        headRefName: "chore/9-sample",
        headRefOid,
        author: { login: "someone" },
        body: "Closes #9",
        comments,
      };
      const r = runWithPr(dir, pr, INPUT, "9", reviewed, noted);
      assert.equal(r.status, 0, r.stderr);
      const path = r.stdout.split("\n").find((line) => line.endsWith("pr-9-delta.diff")) ?? "";
      return { delta: readFileSync(path, "utf8"), stderr: r.stderr };
    },
  };
}
test("2 回目以降は、正しさの代わりの審査役に渡す指示を書き出し、そのパスを、ほかの役に渡すパスと分けて出す", (t) => {
  const { dir, second } = reviewedPr(t);
  commit(dir, { "a.txt": text({ 2: "指摘を直した 2 行目" }) });
  const { stderr } = second();
  const path = /^正しさの代替に渡す指示: (.+)$/m.exec(stderr)?.[1] ?? "";
  const prompt = readFileSync(path, "utf8");
  for (const name of ["pr-9-delta.diff", "pr-9-blocking.md", "pr-9.diff", "issue-9.md"])
    assert.ok(prompt.includes(`/agent-review/${name}\n`), name);
  assert.match(stderr, /^claude: .*correctness-reviewer/m);
});

/** 差分の、足した行と消した行 */
const edits = (delta: string) => delta.split("\n").filter((line) => /^[-+](?![-+])/.test(line));

test("main を取り込んでから直しても、渡すのは手で直した行だけ。取り込んだだけの main の変更は、PR と同じファイルでも入らない", (t) => {
  const { dir, advance, second } = reviewedPr(t);
  advance({ "a.txt": text({ 18: "main の 18 行目" }), "b.txt": "main の中身\n" });
  git(dir, "merge", "-q", "--no-edit", "origin/main");
  const merged = second();
  assert.deepEqual(edits(merged.delta), []);
  assert.match(merged.delta, /手で変えたところはありません/, "空のファイルを渡して、渡し漏れと取り違えさせない");

  commit(dir, { "a.txt": text({ 2: "指摘を直した 2 行目", 18: "main の 18 行目" }) });
  assert.deepEqual(edits(second().delta), ["-PR の 2 行目", "+指摘を直した 2 行目"]);
});

test("取り込みのコミットに混ぜた手の編集と、競合を手で決めたところは、渡す差分に入る", (t) => {
  const quiet = reviewedPr(t);
  quiet.advance({ "b.txt": "main の中身\n" });
  git(quiet.dir, "merge", "-q", "--no-commit", "--no-ff", "origin/main");
  commit(quiet.dir, { "b.txt": "取り込みに混ぜた編集\n" });
  assert.deepEqual(edits(quiet.second().delta), ["-main の中身", "+取り込みに混ぜた編集"]);

  const conflicted = reviewedPr(t);
  conflicted.advance({ "a.txt": text({ 2: "main の 2 行目" }) });
  assert.throws(() => git(conflicted.dir, "merge", "-q", "origin/main"));
  commit(conflicted.dir, { "a.txt": text({ 2: "手で決めた 2 行目" }) });
  const { delta } = conflicted.second();
  assert.match(delta, /競合[^\n]*a\.txt/);
  assert.ok(edits(delta).includes("+手で決めた 2 行目"));
  for (const line of ["-PR の 2 行目", "-main の 2 行目"]) assert.ok(edits(delta).includes(line), line);
});

test("片方が消したファイルの競合は、残し方が自動の結果と同じでも、手で決めたものとして知らせる", (t) => {
  const { dir, advance, second } = reviewedPr(t);
  advance({ "a.txt": null });
  assert.throws(() => git(dir, "merge", "-q", "origin/main"));
  commit(dir, { "a.txt": text({ 2: "PR の 2 行目" }) });
  const { delta } = second();
  assert.match(delta, /競合[^\n]*a\.txt/);
  assert.doesNotMatch(delta, /手で変えたところはありません/);
});
