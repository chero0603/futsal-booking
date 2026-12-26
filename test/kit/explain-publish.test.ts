// 人向けの解説を、マージした PR が閉じた Issue の artifact に出すスクリプト（kit/explain-publish.mjs）の振る舞い（#294）。
// GitHub に届かないよう、偽の gh（test/kit/kit.ts）で動かす
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { runWithGh } from "./kit.ts";

const SCRIPT = fileURLToPath(new URL("../../kit/explain-publish.mjs", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "explain-publish-"));
after(() => rmSync(dir, { recursive: true, force: true }));
/** 解説のファイル */
const DOC = join(dir, "explain.md");
const NAME = "変更の解説";
const issueUrl = (n: number) => `https://github.com/o/r/issues/${n}`;

/**
 * 偽の gh の答え。state（gh の版、PR が閉じる Issue、Issue ごとの artifact、PR のコメント）から、スクリプトが使う呼び出しにだけ
 * 答える。呼び出しは calls に残す
 */
const ANSWER = `const answer = (args, state) => {
  const value = (name) => args[args.indexOf(name) + 1];
  state.calls.push(args.join(" "));
  const key = args.slice(0, 3).join(" ");
  if (args[0] === "--version") return "gh version " + state.version + " (2026-12-16)\\nhttps://github.com/cli/cli/releases/tag/v" + state.version + "\\n";
  if (key.startsWith("pr view ")) {
    const issues = state.prs[args[2]];
    if (!issues) throw new Error("no pull requests found");
    // 頼まれた欄（--json）だけを返す。PR のコメントは、comments の「<PR> <本文>」のうち、その PR のもの
    const fields = {
      closingIssuesReferences: issues.map((n) => ({ number: n, url: "https://github.com/o/r/issues/" + n })),
      comments: state.comments.filter((c) => c.startsWith(args[2] + " ")).map((c) => ({ body: c.slice(args[2].length + 1) })),
    };
    return JSON.stringify(Object.fromEntries(value("--json").split(",").map((f) => [f, fields[f]])));
  }
  if (key === "issue artifact list" && value("--json") === "number,name,url")
    return JSON.stringify((state.artifacts[args[3]] ?? []).map(({ number, name, url }) => ({ number, name, url })));
  if (key === "issue artifact create") {
    const list = (state.artifacts[args[3]] ??= []);
    const number = list.length + 1;
    const url = args[3] + "/artifacts/" + number;
    list.push({ number, name: value("--name"), url, body: fs.readFileSync(value("--body-file"), "utf8"), versions: 1 });
    return url + "\\n";
  }
  if (key === "issue artifact edit") {
    const artifact = state.artifacts[args[3]].find((a) => a.number === Number(args[4]));
    artifact.body = fs.readFileSync(value("--body-file"), "utf8");
    artifact.versions += 1;
    return artifact.url + "\\n";
  }
  if (key.startsWith("pr comment ")) {
    state.comments.push(args[2] + " " + value("--body"));
    return "";
  }
  throw new Error("偽の gh が知らない呼び出し: " + args.join(" "));
};`;

const State = z.object({
  version: z.string(),
  prs: z.record(z.string(), z.array(z.number())),
  artifacts: z.record(
    z.string(),
    z.array(
      z.object({ number: z.number(), name: z.string(), url: z.string(), body: z.string(), versions: z.number() }),
    ),
  ),
  comments: z.array(z.string()),
  calls: z.array(z.string()),
});
type State = z.infer<typeof State>;

/** Issue（番号）の artifact（無ければ空） */
const on = (state: State, issue: number) => state.artifacts[issueUrl(issue)] ?? [];

/** state で、解説のファイルに body を書いて、スクリプトを args で実行する */
const run = (
  state: Omit<State, "calls" | "comments"> & { comments?: string[] },
  args: string[],
  body = "# 解説\n\n```mermaid\nflowchart LR\n  a --> b\n```\n",
) => {
  writeFileSync(DOC, body);
  const r = runWithGh(ANSWER, { comments: [], ...state, calls: [] }, [SCRIPT, ...args]);
  return { ...r, after: State.parse(r.after) };
};

test("gh が 2.103.0 より古ければ、Issue にも PR にも書かずに止まり、人に gh の更新を頼む", () => {
  for (const version of ["2.102.9", "2.96.0", "1.200.0"]) {
    const r = run({ version, prs: { 300: [294] }, artifacts: {} }, [DOC, "300"]);
    assert.equal(r.status, 1, version);
    assert.match(r.stderr, /2\.103\.0/);
    assert.match(r.stderr, /人に gh の更新を頼んで/);
    assert.deepEqual(r.after.calls, ["--version"], "版を確かめる前に、ほかの呼び出しをしない");
  }
});

test("初めて出すときは、PR が閉じた Issue に「変更の解説」の名前で Markdown を作り、PR に URL をコメントする", () => {
  const body = "# 解説\n\n```mermaid\nflowchart LR\n  前 --> 後\n```\n";
  const r = run({ version: "2.103.0", prs: { 300: [294] }, artifacts: {} }, [DOC, "300"], body);
  assert.equal(r.status, 0, r.stderr);
  const url = `${issueUrl(294)}/artifacts/1`;
  assert.deepEqual(on(r.after, 294), [{ number: 1, name: NAME, url, body, versions: 1 }]);
  assert.deepEqual(r.after.comments, [`300 変更の解説: ${url}`]);
  assert.match(r.stdout, new RegExp(`${url}$`, "m"));
});

test("同じ名前の artifact があれば、作らずに中身を置き換え（版が重なる）、URL をもうコメントした PR にはコメントしない", () => {
  const existing = [
    { number: 1, name: "ほかの資料", url: `${issueUrl(294)}/artifacts/1`, body: "x", versions: 1 },
    { number: 2, name: NAME, url: `${issueUrl(294)}/artifacts/2`, body: "前の解説", versions: 1 },
  ];
  const comments = [`300 ${NAME}: ${issueUrl(294)}/artifacts/2`];
  const r = run({ version: "2.108.0", prs: { 300: [294] }, artifacts: { [issueUrl(294)]: existing }, comments }, [
    DOC,
    "300",
  ]);
  assert.equal(r.status, 0, r.stderr);
  const [other, explain, ...rest] = on(r.after, 294);
  assert.deepEqual(rest, [], "作らない");
  assert.deepEqual(other, existing[0], "ほかの名前のものは触らない");
  assert.equal(explain?.versions, 2);
  assert.match(explain?.body ?? "", /^# 解説/);
  assert.deepEqual(r.after.comments, comments);
  assert.match(r.stdout, /artifacts\/2$/m);
});

test("複数の PR を 1 本にまとめるときは、閉じる Issue ごとに 1 つずつ出し、それを閉じる PR にコメントする", () => {
  const r = run({ version: "2.103.0", prs: { 300: [294], 301: [294], 302: [295] }, artifacts: {} }, [
    DOC,
    "300",
    "301",
    "302",
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(on(r.after, 294).length, 1, "同じ Issue には 1 つだけ");
  assert.equal(on(r.after, 295).length, 1);
  assert.deepEqual(r.after.comments.sort(), [
    `300 変更の解説: ${issueUrl(294)}/artifacts/1`,
    `301 変更の解説: ${issueUrl(294)}/artifacts/1`,
    `302 変更の解説: ${issueUrl(295)}/artifacts/1`,
  ]);
});

test("PR が Issue を閉じないか、PR が無いときは、どの Issue にも書かずに止まる", () => {
  for (const prs of [{ 300: [] }, {}]) {
    const r = run({ version: "2.108.0", prs, artifacts: {} }, [DOC, "300"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /\b300\b/);
    assert.ok(
      !r.after.calls.some((c) => c.startsWith("issue artifact") || c.startsWith("pr comment")),
      r.after.calls.join("\n"),
    );
  }
});

test("使い方の誤り（引数が足りない、ファイルが無いか空、PR 番号が数字でない）は、gh を呼ばずに止まる", () => {
  for (const [args, body] of [
    [[], undefined],
    [[DOC], undefined],
    [["/no/such/file.md", "300"], undefined],
    [[DOC, "300"], ""],
    [[DOC, "#300"], undefined],
  ] as const) {
    const r = run({ version: "2.108.0", prs: { 300: [294] }, artifacts: {} }, [...args], body);
    assert.equal(r.status, 1, JSON.stringify(args));
    assert.match(r.stderr, /使い方|ファイル/);
    assert.deepEqual(r.after.calls, []);
  }
});

test("図（```mermaid のブロック）が 1 つも無い解説は、gh を呼ばずに止まる（図は Mermaid で 1 つ以上）", () => {
  for (const body of ["# 解説\n\n文だけ\n", "# 解説\n\n```\nflowchart LR\n```\n", "# 解説\n\n```js\nmermaid\n```\n"]) {
    const r = run({ version: "2.108.0", prs: { 300: [294] }, artifacts: {} }, [DOC, "300"], body);
    assert.equal(r.status, 1, body);
    assert.match(r.stderr, /mermaid/);
    assert.deepEqual(r.after.calls, []);
  }
});

test("作った後に PR へのコメントが途中で失敗しても、もう一度出せば、URL のコメントがまだ無い PR にだけコメントする", () => {
  // 1 回目: #294 に作り、#300 にはコメントできたが、#301 へのコメントで失敗した後の状態
  const url = `${issueUrl(294)}/artifacts/1`;
  const r = run(
    {
      version: "2.108.0",
      prs: { 300: [294], 301: [294] },
      artifacts: { [issueUrl(294)]: [{ number: 1, name: NAME, url, body: "前の解説", versions: 1 }] },
      comments: [`300 ${NAME}: ${url}`],
    },
    [DOC, "300", "301"],
  );
  assert.equal(r.status, 0, r.stderr);
  assert.equal(on(r.after, 294).length, 1, "作らずに置き換える");
  assert.deepEqual(r.after.comments, [`300 ${NAME}: ${url}`, `301 ${NAME}: ${url}`]);
});

test("コメント済みとみなすのは同じ URL があるときだけで、/artifacts/1 を /artifacts/10 などの別の URL と取り違えない（#300）", () => {
  const url = `${issueUrl(294)}/artifacts/1`;
  const state = (comment: string) => ({
    version: "2.108.0",
    prs: { 300: [294] },
    artifacts: { [issueUrl(294)]: [{ number: 1, name: NAME, url, body: "前の解説", versions: 1 }] },
    comments: [`300 ${comment}`],
  });
  // 後ろに英数字か / が続くのは別の URL なので、まだコメントしていない
  for (const other of [`資料: ${url}0`, `資料: ${url}a`, `資料: ${url}Z`, `資料: ${url}/files`]) {
    const r = run(state(other), [DOC, "300"]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.after.comments, [`300 ${other}`, `300 ${NAME}: ${url}`], other);
  }
  // 同じ URL をリンクや強調で囲んだ場合も、句点が続く場合もコメント済み
  for (const same of [`[解説](${url})`, `_${url}_`, `解説は ${url}。`]) {
    const r = run(state(same), [DOC, "300"]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.after.comments, [`300 ${same}`], same);
  }
});
