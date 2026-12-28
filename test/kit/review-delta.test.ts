// 2 回目以降の審査に渡す差分（審査していない、手で変えたところだけ）と、合格の引き継ぎの条件。一時的なリポジトリで、PR と main を
// 進めて確かめる（kit/review-input.mjs と kit/review-security.mjs）
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { commit, configWith, git, runWithPr, withList } from "./kit.ts";

const INPUT = fileURLToPath(new URL("../../kit/review-input.mjs", import.meta.url));

/** origin/main の kit.config.json */
const config = configWith({});

/** 1〜20 の行のうち、changes の行だけを変えた中身（離れた行の変更は、git が自動で取り込める） */
const text = (changes: Record<number, string> = {}) =>
  Array.from({ length: 20 }, (_, i) => `${changes[i + 1] ?? `${i + 1} 行目`}\n`).join("");

/**
 * origin/main（kit.config.json は main）と、a.txt の 2 行目を変えて（more があれば、そのファイルも足して）1 回目の審査を受けた PR の
 * 作業ツリー
 */
function reviewedPr(t: TestContext, more: Record<string, string> = {}, main = config) {
  const base = mkdtempSync(join(tmpdir(), "review-delta-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const origin = join(base, "origin.git");
  const dir = join(base, "work");
  const github = join(base, "github");
  git(base, "init", "-q", "--bare", "-b", "main", origin);
  git(base, "init", "-q", "-b", "main", dir);
  commit(dir, { "kit.config.json": main, "a.txt": text(), "b.txt": "元の中身\n" });
  git(dir, "remote", "add", "origin", origin);
  git(dir, "push", "-q", "origin", "main");
  git(base, "clone", "-q", origin, github);
  git(dir, "switch", "-q", "-c", "chore/9-sample");
  const reviewed = commit(dir, { "a.txt": text({ 2: "PR の 2 行目" }), ...more });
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
    /** 1 回目の審査の入力を作る */
    first: () => {
      const headRefOid = git(dir, "rev-parse", "HEAD");
      const pr = { headRefName: "chore/9-sample", headRefOid, author: { login: "someone" }, body: "Closes #9" };
      return runWithPr(dir, pr, INPUT, "9");
    },
    /** 2 回目の審査の入力を作る。correctness は、1 回目のコメントの、正しさの行 */
    input: (correctness = "正しさ 不合格") => {
      const headRefOid = git(dir, "rev-parse", "HEAD");
      const body = `## 審査の結果（1 回目）\n要件 不合格\n${correctness}\n審査したコミット ${reviewed}`;
      const comments = [{ author: { login: "reviewer" }, body }];
      const pr = {
        headRefName: "chore/9-sample",
        headRefOid,
        author: { login: "someone" },
        body: "Closes #9",
        comments,
      };
      return runWithPr(dir, pr, INPUT, "9", reviewed, noted);
    },
  };
}
/** 2 回目の審査に渡す、手で変えたところの差分 */
const deltaOf = ({ status, stdout, stderr }: { status: number | null; stdout: string; stderr: string }) => {
  assert.equal(status, 0, stderr);
  return readFileSync(stdout.split("\n").find((line) => line.endsWith("pr-9-delta.diff")) ?? "", "utf8");
};

test("前の回に正しさの審査が終わっていなければ、手で変えたところだけの審査を始めない（最初の差分をだれも見ないまま合格になるため）", (t) => {
  const { dir, input } = reviewedPr(t);
  commit(dir, { "a.txt": text({ 2: "指摘を直した 2 行目" }) });
  for (const line of ["", "正しさは審査できませんでした", "- 正しさ 合格は次の回に確かめる"]) {
    const r = input(line);
    assert.deepEqual([r.status, r.stdout], [1, ""], line);
    assert.match(r.stderr, /正しさの審査が終わっていません[^]*node kit\/review-input\.mjs 9 /);
  }
  for (const line of ["正しさ 合格", "正しさ 不合格", "正しさ 合格（前の回）"]) deltaOf(input(line));
});

test("止める指摘がある回のコメントに書く、役ごとの行の形を示す（次の回が、審査の済んだ役を見分ける）", (t) => {
  const { dir, first, input } = reviewedPr(t);
  const { stderr } = first();
  assert.match(stderr, /「正しさ 不合格」/);
  assert.doesNotMatch(stderr, /前の回/);
  commit(dir, { "a.txt": text({ 2: "指摘を直した 2 行目" }) });
  assert.match(input().stderr, /やり直さない役は「要件 合格（前の回）」/);
});
test("2 回目以降は、正しさの代わりの審査役に渡す指示を書き出し、そのパスを、ほかの役に渡すパスと分けて出す", (t) => {
  const { dir, input } = reviewedPr(t);
  commit(dir, { "a.txt": text({ 2: "指摘を直した 2 行目" }) });
  const { stderr } = input();
  const path = /^正しさの代替に渡す指示: (.+)$/m.exec(stderr)?.[1] ?? "";
  const prompt = readFileSync(path, "utf8");
  for (const name of ["pr-9-delta.diff", "pr-9-blocking.md", "pr-9.diff", "issue-9.md"])
    assert.ok(prompt.includes(`/agent-review/${name}\n`), name);
  assert.ok(prompt.includes(`: ${git(dir, "rev-parse", "--show-toplevel")}\n`), "コードを読む作業ツリーの場所");
  assert.match(stderr, /^claude: .*correctness-reviewer/m);
});

/** 差分の、足した行と消した行 */
const edits = (delta: string) => delta.split("\n").filter((line) => /^[-+](?![-+])/.test(line));

test("main を取り込んでから直しても、渡すのは手で直した行だけ。取り込んだだけの main の変更は、PR と同じファイルでも入らない", (t) => {
  const { dir, advance, input } = reviewedPr(t);
  advance({ "a.txt": text({ 18: "main の 18 行目" }), "b.txt": "main の中身\n" });
  git(dir, "merge", "-q", "--no-edit", "origin/main");
  const merged = deltaOf(input());
  assert.deepEqual(edits(merged), []);
  assert.match(merged, /手で変えたところはありません/, "空のファイルを渡して、渡し漏れと取り違えさせない");

  commit(dir, { "a.txt": text({ 2: "指摘を直した 2 行目", 18: "main の 18 行目" }) });
  assert.deepEqual(edits(deltaOf(input())), ["-PR の 2 行目", "+指摘を直した 2 行目"]);
});

test("取り込みのコミットに混ぜた手の編集と、競合を手で決めたところは、渡す差分に入る", (t) => {
  const quiet = reviewedPr(t);
  quiet.advance({ "b.txt": "main の中身\n" });
  git(quiet.dir, "merge", "-q", "--no-commit", "--no-ff", "origin/main");
  commit(quiet.dir, { "b.txt": "取り込みに混ぜた編集\n" });
  assert.deepEqual(edits(deltaOf(quiet.input())), ["-main の中身", "+取り込みに混ぜた編集"]);

  const conflicted = reviewedPr(t);
  conflicted.advance({ "a.txt": text({ 2: "main の 2 行目" }) });
  assert.throws(() => git(conflicted.dir, "merge", "-q", "origin/main"));
  commit(conflicted.dir, { "a.txt": text({ 2: "手で決めた 2 行目" }) });
  const delta = deltaOf(conflicted.input());
  assert.match(delta, /競合[^\n]*a\.txt/);
  assert.ok(edits(delta).includes("+手で決めた 2 行目"));
  for (const line of ["-PR の 2 行目", "-main の 2 行目"]) assert.ok(edits(delta).includes(line), line);
});

test("片方が消したファイルの競合は、残し方が自動の結果と同じでも、手で決めたものとして知らせる", (t) => {
  const { dir, advance, input } = reviewedPr(t);
  advance({ "a.txt": null });
  assert.throws(() => git(dir, "merge", "-q", "origin/main"));
  commit(dir, { "a.txt": text({ 2: "PR の 2 行目" }) });
  const delta = deltaOf(input());
  assert.match(delta, /競合[^\n]*a\.txt/);
  assert.doesNotMatch(delta, /手で変えたところはありません/);
});

test("main の設定に必須の項目が足りなくても、main の一覧のパスは対象に残る。読めなければ、PR で変えたファイルをすべて対象にして、その設定を直す PR の審査を始められる", (t) => {
  // 一覧からパスを外して、そのファイルを変える PR
  const paths = (list: unknown[]) => list.filter((path) => path !== "docs/dev-process.md");
  const files = { ...withList(config, "securityReviewPaths", paths), "docs/dev-process.md": "緩めた決まり\n" };
  const withoutE2e = config.replace(/"e2e":"[^"]*",/, "");
  assert.notEqual(withoutE2e, config);
  for (const [main, targets] of [
    [withoutE2e, "docs/dev-process.md、kit.config.json"],
    ["{ 壊れた", "a.txt、docs/dev-process.md、kit.config.json"],
    ['{ "securityReviewPaths": "src/" }', "a.txt、docs/dev-process.md、kit.config.json"],
  ] as const) {
    const { status, stderr } = reviewedPr(t, files, main).first();
    assert.equal(status, 0, stderr);
    assert.ok(stderr.includes(`セキュリティの審査: 要る（差分は 3 ファイル。${targets}）`), `${main}\n${stderr}`);
  }
});

/** 1 回目に合格したセキュリティの審査の行（審査した差分は files 件） */
const passed = (files: number) => `正しさ 不合格\nセキュリティ 合格 pr-9.diff ${files}件\nセキュリティ根拠 src/b.txt:1`;

test("合格した回の後に、main での移動か、main が一覧に足したパスで対象に入ったファイルがあれば、セキュリティの審査をやり直す。増えていなければ引き継ぐ", (t) => {
  const again = (file: string) => new RegExp(`できないので、やり直す（.*: ${file}）`);
  const add = (paths: unknown[]) => [...paths, "a.txt"];
  const changes: [Record<string, string | null>, RegExp][] = [
    [{ "a.txt": null, "src/a.txt": text() }, again("src/a\\.txt")],
    [withList(config, "securityReviewPaths", add), again("a\\.txt")],
    [withList(config, "dependencyFiles", add), again("a\\.txt")],
    [{ ...withList(config, "deployPaths", add), "a.txt": text({ 18: "main の 18 行目" }) }, /できるので、やり直さない/],
  ];
  for (const [files, expected] of changes) {
    const { dir, advance, input } = reviewedPr(t, { "src/b.txt": "PR の中身\n" });
    advance(files);
    git(dir, "merge", "-q", "--no-edit", "origin/main");
    const r = input(passed(2));
    assert.deepEqual(edits(deltaOf(r)), [], "手では何も変えていない");
    assert.match(r.stderr, expected);
  }
});

test("合格した回の後に、変えた依存のファイルの片方だけを main の中身に戻したら、残した依存と食い違うことがあるので、セキュリティの審査をやり直す", (t) => {
  const { dir, input } = reviewedPr(t, { "package.json": "{}\n", "package-lock.json": "{}\n" });
  commit(dir, { "package.json": null });
  assert.match(
    input(passed(3).replace("src/b.txt", "package.json")).stderr,
    /できないので、やり直す（.*: package\.json）/,
  );
});

test("分岐点の設定が読めなくても、合格した回に対象だったとはみなさず、main が一覧に足したパスのファイルの審査をやり直す", (t) => {
  const pretty = (files: Record<string, string>) => JSON.stringify(JSON.parse(files["kit.config.json"] ?? ""), null, 2);
  const fixed = pretty({ "kit.config.json": config });
  // 審査の前に、main と PR が同じに直した。PR は、直した main をまだ取り込んでいない
  const { dir, advance, input } = reviewedPr(
    t,
    { "kit.config.json": fixed, "src/b.txt": "PR の中身\n" },
    `${fixed}\n壊れた`,
  );
  advance({ "kit.config.json": fixed });
  for (const list of ["securityReviewPaths", "dependencyFiles"] as const) {
    advance({ "kit.config.json": pretty(withList(config, list, (paths) => [...paths, "a.txt"])) });
    git(dir, "merge", "-q", "--no-edit", "origin/main");
    const r = input(passed(3));
    assert.deepEqual(edits(deltaOf(r)), [], "手では何も変えていない");
    assert.match(r.stderr, /セキュリティの合格の引き継ぎ: できないので、やり直す（.*: a\.txt）/, list);
  }
});

test("PR が自分で一覧にパスを足しても、一覧から消しても、合格した回と対象が同じなら、セキュリティの審査をやり直さない", (t) => {
  for (const change of [
    (paths: unknown[]) => [...paths, "a.txt"],
    (paths: unknown[]) => paths.filter((path) => path !== "src/"),
  ]) {
    const { dir, input } = reviewedPr(t, {
      ...withList(config, "securityReviewPaths", change),
      "src/b.txt": "PR の中身\n",
    });
    commit(dir, { "b.txt": "指摘を直した中身\n" });
    assert.match(input(passed(3)).stderr, /できるので、やり直さない/);
  }
});
