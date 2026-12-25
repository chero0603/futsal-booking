// Stop フック（.claude/hooks/stop-check.mjs）が、変更が残っているときに kit.config.json の commands.fast を動かし、
// 失敗したら作業を続けさせるか（3 つの CLI が従う {"decision":"block","reason"} の JSON で答える）。設定を読めないときも止めるか。一時的な git リポジトリを CLAUDE_PROJECT_DIR にして、
// フックを実行する
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { env } from "../env.ts";
import { breakStatus, commit, configWith, git } from "./kit.ts";

const HOOK = fileURLToPath(new URL("../../.claude/hooks/stop-check.mjs", import.meta.url));

/** このリポジトリの kit.config.json の commands.fast を check に替えて置いた（null なら壊れた JSON）、変更が残っている git リポジトリ */
function repo(check: string | null): string {
  const dir = mkdtempSync(join(tmpdir(), "stop-check-"));
  git(dir, "init", "-q");
  writeFileSync(join(dir, "kit.config.json"), check === null ? "{ 壊れた JSON" : configWith({ fast: check }));
  return dir;
}

/** dir を CLAUDE_PROJECT_DIR にして、フックに Stop の入力を渡して実行する（again は、止められて作業を続けた後の Stop） */
const stop = (dir: string, again = false) =>
  spawnSync("node", [HOOK], {
    input: JSON.stringify({ session_id: `test-${dir.slice(-6)}`, stop_hook_active: again }),
    encoding: "utf8",
    env: { ...env, CLAUDE_PROJECT_DIR: dir },
  });

/** 作業を続けさせた理由（{"decision":"block","reason"}）。続けさせないなら null */
const kept = (r: ReturnType<typeof stop>) => {
  assert.equal(r.status, 0, r.stderr);
  const out: unknown = r.stdout.trim() ? JSON.parse(r.stdout) : {};
  assert.ok(typeof out === "object" && out !== null);
  if (!("decision" in out)) return null;
  assert.equal(out.decision, "block", r.stdout);
  assert.ok("reason" in out && typeof out.reason === "string", r.stdout);
  return out.reason;
};

test("変更が残っていて検査が通れば、止めない", (t) => {
  const dir = repo('node -e "process.exit(0)"');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(kept(stop(dir)), null);
});

test("変更が残っていて検査が失敗すれば、出力を添えて作業を続けさせる", (t) => {
  const dir = repo(`node -e "console.log('検査の出力'); process.exit(1)"`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reason = kept(stop(dir));
  assert.match(reason ?? "", /が失敗しています/);
  assert.match(reason ?? "", /検査の出力/);
});

test("止めるときの文面は、説明しただけでは終えられないことと、上限（3 回）での扱いを伝える", (t) => {
  const dir = repo(`node -e "process.exit(1)"`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const reason = kept(stop(dir)) ?? "";
  assert.match(reason, /3 回/);
  assert.match(reason, /説明しただけでは終えられません/);
  assert.match(reason, /上限.*知らせて終わります/);
  assert.doesNotMatch(reason, /説明して終えてください/);
});

test("kit.config.json を読めないときも、検査を動かさずに終わらせず、理由を出して作業を続けさせる", (t) => {
  const dir = repo(null);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.match(kept(stop(dir)) ?? "", /kit\.config\.json から読めない/);
});

test("変更が残っていなければ、設定を読まずに止めない", (t) => {
  const dir = repo(null);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  commit(dir);
  assert.equal(kept(stop(dir)), null);
});

test("変更が残っているかを確かめられない（git status が失敗する）ときは、変更なしとみなさずに検査を動かす。通れば止めず、失敗しても止めるのは 3 回まで", (t) => {
  const passing = repo('node -e "process.exit(0)"');
  const failing = repo('node -e "process.exit(1)"');
  t.after(() => [passing, failing].forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  for (const dir of [passing, failing]) {
    commit(dir);
    breakStatus(dir);
  }
  assert.equal(kept(stop(passing)), null);
  for (const again of [false, true, true]) assert.match(kept(stop(failing, again)) ?? "", /が失敗しています/);
  const last = stop(failing, true);
  assert.equal(kept(last), null);
  assert.match(last.stdout, /3 回続けて失敗したまま終わりました/);
});
