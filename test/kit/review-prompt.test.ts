// 正しさの審査への指示（kit/review-prompt.ts）。Codex と、2 回目以降の代わりの審査役が使う
import assert from "node:assert/strict";
import { test } from "node:test";
import { correctnessPrompt } from "../../kit/review-prompt.ts";

const FIRST = ["/g/agent-review/pr-9.diff", "/g/agent-review/issue-9.md"];
const DELTA = "/g/agent-review/pr-9-delta.diff";
const BLOCKING = "/g/agent-review/pr-9-blocking.md";

test("1 回目は渡した差分の全体を、2 回目以降は、前の回から手で変えたところと、前の回に止めた指摘だけを審査させる", () => {
  const first = correctnessPrompt(FIRST, "/work/tree");
  assert.doesNotMatch(first, /2 回目/);
  const again = correctnessPrompt([DELTA, BLOCKING, ...FIRST], "/work/tree");
  assert.match(again, new RegExp(`審査するのは[^\\n]*${DELTA}[^\\n]*だけです`));
  assert.match(again, new RegExp(`${BLOCKING}[^\\n]*直ったか`));
  for (const prompt of [first, again]) {
    for (const path of FIRST) assert.ok(prompt.includes(`- ${path}`), path);
    assert.match(prompt, /作業ツリー[^\n]*: \/work\/tree\n/);
    assert.match(prompt, /「審査で止めるもの」で決めます/);
    assert.match(prompt, /「正しさ 合格」と「正しさ根拠 ファイル:行」/);
  }
});
