import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { agentReviewDescription } from "../../kit/gate.ts";
import { env } from "../env.ts";
import { runAsync } from "./kit.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const head = "a".repeat(40);
const base = "b".repeat(40);
const merged = "c".repeat(40);

test("拒否設定に前方ワイルドカードを置かない", () => {
  assert.doesNotMatch(readFileSync(join(root, ".claude/settings.json"), "utf8"), /"Bash\(\*/);
});

/** フックが読めない入力 */
const UNREADABLE = "読めない入力";

test("AI のフックは直接マージ・合格の手書き・本番操作を止め、共通コマンドは通す", { concurrency: true }, (t) => {
  /**
   * フックに input を渡し、止める（deny。3 つの CLI が理由を出せる JSON で答える）か、通す（allow）かを確かめる。reason は、
   * 止める理由に入る文。フック自身の失敗（関門を実行できません）で止まったものは、判定で止めたと数えない
   */
  const check = (decision: "deny" | "allow", input: string, reason = "") => {
    t.test(`${decision}: ${input}`, async () => {
      const r = await runAsync("node", [join(root, ".claude/hooks/merge-gate.mjs")], { input });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(/"permissionDecision":"deny"/.test(r.stdout) ? "deny" : "allow", decision);
      assert.ok(r.stdout.includes(reason), r.stdout);
      if (input !== UNREADABLE) assert.doesNotMatch(r.stdout, /関門を実行できません/);
    });
  };
  const shell = (command: string) => JSON.stringify({ tool_name: "Bash", tool_input: { command } });
  // 理由から、次にすることが分かるように
  const push = "main・master への直接 push やフックの迂回はできません。";
  for (const [cmd, reason] of [
    ["gh pr merge 9", "node kit/merge.mjs <PR 番号> <審査した SHA>"],
    ["gh api -X PUT repos/o/r/pulls/9/merge", "API からのマージ"],
    ["gh api repos/o/r/statuses/" + head, "合格の記録"],
    ["git push origin main", push],
    ["git push origin HEAD:refs/heads/master", push],
    ["git push origin +x", push],
    ["git commit -q -n", push],
    // permissions.deny の規則が先に当たる
    ["git push --force origin x", "拒否設定に該当するコマンドです。"],
    ["git commit --no-verify -m x", "拒否設定に該当するコマンドです。"],
  ] as const)
    check("deny", shell(cmd), reason);
  for (const cmd of [
    "gh pr merge 9 --squash --match-head-commit " + head,
    "gh pr -R o/r merge 9",
    "gh pr --repo=o/r merge 9",
    "gh -R o/r pr merge 9",
    "gh api repos/o/r/statuses/" + head,
    "git push origin HEAD:main",
    "git push origin HEAD:master",
    "git commit --no-verify",
    "git commit -q -F - --no-verify",
    "git commit -q -n -F -",
    "npm run deploy",
    "npm run dev",
    "npm run dev -- x",
    "npm run dev:nodocker",
    "node scripts/dev.mjs",
    "cd x && wrangler dev",
    "FOO=1 npx wrangler deploy",
    'bash -c "npx wrangler deploy"',
    ...[
      "deploy",
      "deployments",
      "secret",
      "login",
      "auth",
      "versions",
      "delete",
      "rollback",
      "triggers",
      "preview",
      "tail",
      "d1 delete",
      "d1 time-travel",
      "r2 bucket",
      "d1 list --remote",
      "--remote",
    ].map((op) => "npx wrangler " + op),
    "cat .dev.vars",
    'cat "./.dev.vars"',
    "grep x ~/.config/futsal-booking/dev.vars",
    "cat .env",
    "grep -efoo .env",
    "grep -- '-x' .dev.vars",
    "grep -neTOKEN ~/.config/futsal-booking/dev.vars",
    "grep -ne TOKEN .dev.vars",
    "grep -nf.dev.vars README.md",
    "grep -A 3 TOKEN .env",
    "grep .dev.vars -e TOKEN",
    "npm exec wrangler deploy",
    "timeout 60 gh pr merge 286 --squash",
    "timeout 30 npx wrangler deploy",
    "timeout -s TERM -k 2s -- 30s git push --force",
    "timeout --signal=TERM 10 bash <<'EOF'\nwrangler deploy\nEOF",
    "cat <<'EOF' | bash\nwrangler deploy\nEOF",
    "cat <<< 'wrangler deploy' | sh",
    "git commit -t .env",
    "git commit -am 'text' --no-verify",
    "bash <<'EOF'\nnpx wrangler deploy\nEOF",
    "bash -lc 'git push --force'",
    "cat ~/.config/futsal-booking/dev.vars",
    "cat .dev.vars.example",
    "npm exec -- wrangler deploy",
    "/usr/bin/npm exec -- wrangler deploy",
    "/usr/bin/env /usr/bin/npm exec wrangler deploy",
    "/usr/bin/npx wrangler deploy",
    "git commit -m 'ok' -qn",
    "cat dir/.env.local",
    "echo x < .env",
    "echo $(cat .dev.vars)",
    "git commit -n -m x",
    "git push --force",
    "git push origin --force-with-lease",
    "git push -f",
    "git push origin -f",
    "git push origin +HEAD:x",
    "git -c core.hooksPath=x commit",
    "cat <<EOF\n$(cat .dev.vars)\nEOF",
    "cat <<'END'\nx\nEND\ncat .dev.vars",
    "git commit -m 'ok' && git push origin main",
    "git commit -F - <<EOF\nx\nEOF\ngit commit -n",
    "npm exec --dangerously-allow-all-scripts -- cowsay",
    "npx --dangerously-allow-all-scripts cowsay",
    "nice -n 10 npm install --dangerously-allow-all-scripts zod",
    "sudo -u deploy git push --force",
    "cat list | xargs -n 1 npx wrangler deploy",
    "trap 'git push --force' EXIT",
    "nice -n 10 wrangler deploy",
    "nice --adjustment 10 npm run deploy",
    "sudo -Eu deploy --chdir /srv git push --force",
    "xargs -0 --max-args 1 git push --force",
    "function ship { git push --force; }",
    "npx -c 'wrangler deploy'",
    "env -S 'git push --force'",
    "find . -name x -execdir git push --force \\;",
    "find . -exec bash \\; <<'EOF'\nwrangler deploy\nEOF",
    "timeout -k5s 60 git push --force",
    "sudo -uapp git push --force",
    "xargs -Iid git push --force",
    "xargs --process-slot-var SLOT git push --force",
    "timeout --foreground 60 git push --force",
    "pnpm exec -w git push --force",
    "npm exec -w app -- git push --force",
    "npm exec -p x git push origin main",
    "npx --prefix app git push origin main",
    "env -S git push origin main",
    // 間に、知らないコマンドが入る
    "timeout 30 curl -X PUT https://api.github.com/repos/o/r/pulls/9/merge",
    "sudo curl -d state=success https://api.github.com/repos/o/r/statuses/abc",
    "nohup setsid npm run dev > dev.log 2>&1 &",
    "nohup setsid bash -c 'npm run dev' &",
    "npx cross-env NODE_ENV=production npm run deploy",
    "sudo stdbuf -oL npm run deploy",
    "nice -n 10 timeout 60 setsid /opt/bin/wrangler deploy",
    "if flock -n lock git push --force; then echo ok; fi",
    // 値をつないだオプションが、コマンドの名前で終わる
    "env --chdir=/srv/git npm run deploy",
    "env --chdir=/srv/git --unset=/x/bash bash <<'EOF'\nwrangler deploy\nEOF",
    "sudo su --shell=/bin/bash -c 'cd app && npm run dev'",
    // 包んだコマンドに、シェルの文を渡す
    "timeout 60 npx -c 'wrangler deploy'",
    // テストの名前に当てる文は、node に渡したものだけ
    "env -u --test-name-pattern wrangler deploy",
    "env -u --test-name-pattern node scripts/dev.mjs",
    // 読み分けが増えすぎたら、すぐ止める
    `env ${"--a=/x/npx ".repeat(40)}npm run check`,
    "npx --prefix app bash <<'EOF'\nwrangler deploy\nEOF",
    // 知らないオプションが続いても、すぐ答える
    `nice ${"--x y ".repeat(60)}git push --force`,
    "nice -n 10 bash <<'EOF'\nwrangler deploy\nEOF",
    "sudo -u deploy sh <<'EOF'\nwrangler deploy\nEOF",
    "if env -u FOO bash <<'EOF'; then echo ok; fi\nwrangler deploy\nEOF",
    "xargs -I {} timeout 60 bash <<'EOF'\nwrangler deploy\nEOF",
    "cat <<'EOF' | nice -n 10 bash\nwrangler deploy\nEOF",
    "sudo -u deploy bash <<< 'wrangler deploy'",
    // 版の付いた wrangler と cf（#245）
    "npx wrangler@latest deploy",
    "npx --yes wrangler@4 dev",
    "npm exec -- wrangler@latest secret put X",
    "timeout 60 npx wrangler@latest d1 execute DB --remote",
    "npx wrangler2@latest deploy",
    "npx cf@latest deploy",
    // サブコマンドの前に、値のあるオプションと無いオプション
    "npx wrangler --env production deploy",
    "npx wrangler --env=production -c wrangler.jsonc deploy",
    "wrangler --cwd . dev",
    "npx wrangler@latest -e production secret put X",
    "npx wrangler -c wrangler.jsonc d1 delete DB",
    // サブコマンドの途中のオプション
    "wrangler d1 -c wrangler.jsonc delete DB",
    "npx wrangler@latest r2 --env production bucket delete X",
    // 値に空白や改行のある引数
    "npx wrangler -c 'my dir/wrangler.jsonc' deploy",
    'npx wrangler d1 execute DB --remote --command "delete from a;\ndelete from b"',
    // npm の exec の前のオプションと、exec の別の名前
    "npm -s exec -- wrangler deploy",
    "npm --prefix . exec wrangler@latest deploy",
    "npm x -- wrangler deploy",
    "npm -s exec bash <<< 'wrangler deploy'",
    // npm の run の前後のオプションと、run の別の名前
    "npm run -s deploy",
    "npm run --prefix . deploy",
    "npm run --silent dev",
    "npm run -s dev:nodocker",
    "npm -s run deploy",
    "npm --prefix . run -s dev -- x",
    "npm run-script deploy",
    "npm rum deploy",
    "npm -s urn dev",
    "sudo npm --silent run-script deploy",
  ])
    check("deny", shell(cmd));
  // 変数が空だと / やその直下を消す rm は、安全な書き方を案内する
  for (const cmd of [
    'K=/tmp/x; for v in a b; do set -- $v; rm -rf "$K/$1"; done',
    'for d in a b; do rm -f "$S/$d/node_modules"; done',
    'rm -rf "$DIR"/*',
    "sudo rm -r -- ${DIR}/",
    "rm -rf ~/$name",
    "rm -rf $(cat list)/",
    'rmdir "$DIR/$name"',
    'rm -rf "$DIR/./build" "$DIR/x/y"',
    'rm -rf "${BUILD_DIR:-${TMPDIR}}/build"',
    'rm -rf "${DIR-/tmp/x}/build"',
    'rm -rf "${DIR-/tmp}"',
    'rm -rf "$DIR"/{node_modules,.wrangler/state}',
    'nice -n 10 rm -rf "$DIR/x"',
    'cat list | xargs -n 1 -I {} rm -rf "$DIR/{}"',
    "xargs -a list -I {} sh -c 'rm -rf \"$DIR/{}\"'",
    "trap -- 'rm -rf \"$DIR/cache\"' EXIT",
    'eval "rm -rf $DIR/x"',
    'sudo ionice -c3 rm -rf "$DIR/x"',
    'nice find . -name grep -exec rm -rf "$DIR/x" \\;',
    'find . -name x -exec echo {} \\; -exec rm -rf "$DIR/x" {} +',
    'find . -exec echo {} + -exec rm -rf "$DIR/x" \\;',
    // -ok は、{} + で終わらない
    'find . -type d -ok rm -rf -- {} + -exec echo "$DIR/cache" \\;',
    'find . -okdir rm {} + "$DIR/x" \\;',
    // 並べ書きを重ねると、パスは掛け算で増える（18 個で 26 万）。見きれないので止める
    `rm -rf "$DIR"/a/b${"{c,d}".repeat(18)}`,
  ])
    check("deny", shell(cmd), "空なら止まる ${名前:?} の形か、実際のパスで書き直してください。");
  check("deny", JSON.stringify({ tool_name: "mcp__github__merge_pull_request", tool_input: { command: "" } }));
  check("deny", JSON.stringify({ tool_name: "Bash", tool_input: {} }));
  check("deny", UNREADABLE, "関門を実行できません");
  check("allow", JSON.stringify({ tool_name: "TaskStop", tool_input: { task_id: "b1" } }));
  for (const cmd of [
    "node kit/merge.mjs 9 " + head,
    "git status",
    "git commit -q -F -",
    "git commit -m '説明 --no-verify' | head -n 5",
    "gh pr view 9 --json mergeable,mergeCommit",
    "gh pr list --search merge",
    "git commit -F - <<'END'\nwrangler dev\nwrangler d1 delete\nEND",
    "python <<'PY'\nprint('gh pr merge --no-verify')\nPY",
    'git commit -m "wrangler dev" | head -n 5',
    "git commit -m 'test -n x'",
    "gh pr create --body 'gh pr merge; cat .dev.vars'",
    "printf '%s' 'git push --force'",
    "echo 'cat .env; gh api statuses'",
    "grep 'wrangler deploy' README.md",
    "cat dev.vars.example",
    "head -n 5",
    "/usr/bin/npm exec -- node --version",
    "bash -c \"echo 'cat .dev.vars'\"",
    "git commit -am '説明 .env'",
    "grep -e '.env' README.md",
    "grep -A 2 '.dev.vars' README.md",
    "grep -A 3 '.dev.vars' README.md",
    "grep -ne '.dev.vars' README.md",
    "grep -- '.env' README.md",
    "grep bash <<'EOF'\nwrangler deploy\nEOF",
    "grep bash <<< 'wrangler deploy'",
    "node -p 'process.env.NODE_ENV'",
    "npm run dev:isolated",
    'rm -rf "${K:?}/$1" "${S:?}/${d:?}/node_modules" "${DIR:?}"/*',
    'rm -rf node_modules /tmp/x/$d "$dir"',
    'rm -rf "${TMPDIR:-/tmp}/build" "/${NAME:?}" "${A:-${B:?}}/x"',
    "trap 'rm -rf \"${DIR:?}/cache\"' EXIT",
    'rm -rf "${DIR:?}"/{node_modules,.wrangler/state}',
    'rm -rf "$DIR"/{a/cache,b/cache}',
    'for d in a b; do echo rm -rf "$DIR/$d"; done',
    "nice -n 10 npm run check",
    // 断る形と同じ書き方でも、本番にも秘密の値にも届かないもの（#245）
    "npx wrangler@4 types",
    "npx wrangler -c wrangler.jsonc types",
    "npx wrangler@latest --version",
    "npx wrangler@latest d1 execute DB --local --command 'delete from x'",
    "npx wrangler d1 -c wrangler.jsonc execute DB --local",
    "npx wrangler r2 -c wrangler.jsonc object get bucket/delete --local",
    "npm exec -- tsc --noEmit",
    "npm -s exec -- wrangler types",
    "npm x -- tsc --noEmit",
    "npm --prefix app exec -- tsc --noEmit",
    "npm install --save-dev wrangler@latest",
    "npm run -s check",
    "npm run --silent format",
    "npm -s run check -- deploy",
    "npm run -s dev:isolated",
    "npm run -s dev:isolated -- --stop",
    "npm --prefix app update",
    'find . -exec rm {} \\; -exec echo "$DIR/x" \\;',
    'find . -type f -exec rm {} + -exec echo "$DIR/x" \\;',
    // 包んだテストの、テストの名前に当てる文は、コマンドではない
    "timeout 120 node --test --test-name-pattern 'wrangler dev を起動するのは' test/dev-isolated.test.ts",
    'for v in a b; do echo "npm run dev"; git commit -m "git push --force"; done',
    // 包んだ検索の、検索語と対象は、コマンドではない
    'if grep -q rm "$DIR/x"; then echo ok; fi',
    'while ! LC_ALL=C grep -q rm "$DIR/x"; do sleep 1; done',
    'if timeout 5 rg -t ts rm "$DIR/x"; then echo ok; fi',
    'nice -n 10 timeout 600 grep -rn rm "$DIR/x"',
    'ls | xargs -n 1 -I {} grep -l rm "$DIR/{}"',
    'sudo -u deploy /usr/bin/grep rm "$DIR/x"',
    "nice -n 10 grep -rn '.env' docs",
    "nice -n 10 grep bash <<'EOF'\nwrangler deploy\nEOF",
    "sudo -u deploy grep bash <<'EOF'\nwrangler deploy\nEOF",
    `rm -rf "$DIR"/a/b${"{c,d}".repeat(9)}`,
  ])
    check("allow", shell(cmd));
});

// git・gh の呼び出しをすべて差し替え、マージまで到達した場合だけ引数を出力する。
const mock = `
const cp=require("node:child_process");
const [mode, head, base, merged, review]=JSON.parse(process.env.MOCK);
const audit = process.argv.includes("--audit");
const ok={status:"completed",conclusion:"success"};
const number=9;
const target=mode==="master"||mode==="wrong-base"?"master":"main";
const pr={number,state:"OPEN",headRefOid:mode==="changed"?base:head,baseRefName:mode==="master"?"master":"main",headRefName:"chore/1-task",
  isDraft:false,body:"Closes #1"+(mode==="body"?"":"\\n## Decisions\\nなし"),commits:[],
  head:{sha:head,ref:"chore/1-task"},base:{ref:mode==="master"?"master":"main"},merged_at:"today",merge_commit_sha:merged};
const encode=JSON.stringify;
cp.spawnSync=(cmd,args)=>{
  if (cmd==="git" && args[0]==="ls-remote" && args[1]==="--symref") return {status:0,stdout:"ref: refs/heads/"+target+"\\tHEAD\\n"};
  if (cmd==="git" && args[0]==="symbolic-ref") return {status:0,stdout:"refs/remotes/origin/"+target};
  if (cmd==="git" && args[0]==="remote") return {status:0,stdout:"https://github.com/o/r.git"};
  if (cmd==="gh" && args.includes("defaultBranchRef")) return {status:0,stdout:mode==="conflict"?"master":mode==="unknown"?"":target};

  if(cmd==="gh" && args[0]==="repo") return {status:0,stdout:"o/r"};
  if(cmd==="git" && args[0]==="diff") return {status:0,stdout:mode==="diff"?"other":"reviewed"};
  throw Error(args.join(" "));
};
cp.execFileSync=(cmd,args)=>{
  if(cmd==="git"){
    if(args[0]==="rev-parse") return args[1]==="origin/"+target?base:audit?merged:head;
    if(args[0]==="status") return mode==="dirty"?" M file":"";
    if(args[0]==="rev-list") return merged;
    if(args[0]==="show") return base;
    if(args[0]==="ls-remote") return mode==="race"?head:base;
    if(args[0]==="fetch") return "";
  }
  if(cmd==="gh"){
    if(args[0]==="pr" && args[1]==="view") return encode(pr);
    if(args[0]==="pr" && args[1]==="merge"){ console.log("MERGE "+args.join(" ")); return ""; }
    if(args[0]==="api"){
      const url=args[1];
      if(url.endsWith("/pulls")) return encode(mode==="direct"?[]:[pr]);
      if(url.endsWith("/status")) return encode({statuses:mode==="agent-review"?[]:[
        {context:"agent-review",state:mode==="pending"?"pending":"success",description:review}]});
      // moved は、PR が分かれた後に main が進んだとき
      if(url==="repos/o/r/compare/"+base+"..."+head) return encode({merge_base_commit:{sha:mode==="moved"?"d".repeat(40):base}});
      if(url.includes("/workflows/ci.yml/runs?")){
        if(mode==="offline") throw Error("offline");
        if(!url.includes("branch=chore%2F1-task&")) throw Error("PR のブランチで絞っていない: "+url);
        // runs: は、同じコミットの CI の run の結果を、一覧の順に並べたもの。per_page の分だけ返す。#2 はやり直した回、@master は対象ブランチが
        // master のときの run。成功したものは id 42。failed・expired は、ジョブの失敗・時間切れの後に取り消された run（id は 101・102）
        if(mode.startsWith("runs:")){
          const all=mode.slice(5).split(",").map((run)=>{
            const [,name,attempt,base]=/^(\\w+)(?:#(\\d))?(?:@(\\w+))?$/.exec(run);
            const running=name==="in_progress"||name==="queued";
            return {id:{success:42,failed:101,expired:102}[name]??100,run_attempt:Number(attempt??1),status:running?name:"completed",
              conclusion:running?null:name==="failed"||name==="expired"?"cancelled":name,
              display_title:"ci pull_request 9 "+(base??"main"),head_branch:"chore/1-task",event:"pull_request",head_sha:head};
          });
          return encode({total_count:all.length,workflow_runs:all.slice(0,Number(/[?&]per_page=(\\d+)/.exec(url)?.[1]??30))});
        }
        // マージ後は GitHub が pull_requests を空にする（merged）。other は同じ SHA の別ブランチの PR の run
        return encode({total_count:mode==="absent"?0:1,workflow_runs:mode==="absent"?[]:[{...ok,id:42,run_attempt:2,display_title:mode==="missing-title"?null:"ci pull_request 9 "+(mode==="old-target"?"master":target),
          head_branch:mode==="other"?"chore/2-copy":"chore/1-task",
          event:mode==="dispatch"?"workflow_dispatch":"pull_request",
          conclusion:mode==="red"?"failure":"success",head_sha:mode==="old"?base:head,pull_requests:mode==="merged"?[]:[pr]}]});
      }
      // 取り消された run のジョブ。まとめのジョブ（ci・e2e）は、取り消しても動いて失敗になる
      const cancelled=/\\/(10[012])\\/attempts\\/1\\/jobs\\?per_page=100$/.exec(url)?.[1];
      if(cancelled){
        const job=(name,conclusion,minutes)=>({name,status:"completed",conclusion,steps:[],started_at:"2026-12-27T01:50:00Z",completed_at:"2026-12-27T01:"+(50+minutes)+":00Z"});
        const jobs=[job("check",cancelled==="101"?"failure":"cancelled",1),job("decisions","cancelled",cancelled==="102"?7:1),
          job("ci","failure",0),job("e2e","failure",0)];
        return encode({total_count:jobs.length,jobs});
      }
      if(url.endsWith("/42/attempts/2/jobs") || url.endsWith("/42/attempts/1/jobs")){
        const old=url.endsWith("/1/jobs");
        const steps={check:["Install dependencies","Check code and kit tests","Check secrets"],"app-test":["Install dependencies","Run app tests"],ci:["All checks passed"],decisions:["Measure decisions"],e2e:["All e2e shards passed"]};
        const jobs=Object.entries(steps).filter(([name])=>mode!=="missing-"+name).map(([job,names])=>({name:job,...ok,
          steps:names.map(name=>({...ok,name,conclusion:mode==="skip-"+job&&!old?"skipped":"success"}))}));
        if(mode.startsWith("retry-"))return encode({jobs:jobs.filter(j=>old !== (mode==="retry-"+j.name))});
        return encode({jobs});
      }
    }
  }
  throw Error(cmd+" "+args.join(" "));
};
require("node:module").syncBuiltinESMExports();
`;

test("AI のフックは、オプションを付けた形を長く並べても、時間切れ（操作が進む）より先に答える。ふだんの形は、並べても断らない", {
  concurrency: true,
}, (t) => {
  const check = (name: string, command: string, decision: "deny" | "allow") => {
    t.test(name, async () => {
      const input = JSON.stringify({ tool_name: "Bash", tool_input: { command } });
      // 時間切れは、Codex で 15 秒、Claude Code と Copilot で 30 秒（設定の timeout）
      const r = await runAsync("node", [join(root, ".claude/hooks/merge-gate.mjs")], { input, timeout: 10_000 });
      assert.equal(r.status, 0, r.stderr || "10 秒で終わらない");
      assert.equal(/"permissionDecision":"deny"/.test(r.stdout) ? "deny" : "allow", decision);
      assert.doesNotMatch(r.stdout, /関門を実行できません/);
    });
  };
  for (const [before, repeated, after] of [
    ["", "npm -a x exec ", "true; git push origin main"],
    ["wrangler ", "-a x ", "deploy"],
    ["wrangler ", "-a x ", "types; git push origin main"],
    ["wrangler d1 ", "-a x ", "delete DB"],
    ["sudo ", "wrangler -a d1 -a ", "types; git push origin main"],
    ["npm ", "-a run ", "check; git push origin main"],
    ["npm run ", "-a x ", "deploy"],
  ] as const)
    for (const count of [20, 1000])
      check(`deny: ${before}(${repeated})x${count} ${after}`, before + repeated.repeat(count) + after, "deny");
  for (const usual of ["npm exec -- tsc", "npx tsc", "npm x -- biome check", "npm run -s check"])
    check(`allow: ${usual} x50`, Array.from({ length: 50 }, () => usual).join(" && "), "allow");
  const files = Array.from({ length: 500 }, (_, i) => `test/kit/some-${i}.test.ts`).join(" ");
  for (const before of ["git add", "rm -f", "node --test", "npx prettier --check", "npm run -s format --"])
    check(`allow: ${before} とファイル 500 個`, `${before} ${files}`, "allow");
  const body = "- npm run -s check の -s は出力を減らす\n".repeat(500);
  check("allow: 長いヒアドキュメント", `cat > note.md <<'EOF'\n${body}EOF`, "allow");
});

test("フックが無くても最新の審査・検査・PR CI が揃うまでマージせず、main でも照合する", { concurrency: true }, (t) => {
  const dir = mkdtempSync(join(tmpdir(), "merge-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stub = join(dir, "mock.cjs");
  writeFileSync(stub, mock);
  const invoke = (mode: string, ...args: string[]) => {
    const review = agentReviewDescription(createHash("sha256").update("reviewed").digest("hex"));
    return runAsync("node", ["--require", stub, join(root, "kit/merge.mjs"), ...args], {
      cwd: dir,
      env: { ...env, MOCK: JSON.stringify([mode, head, base, merged, review]) },
    });
  };
  const passing = [
    "pass",
    "master",
    "merged",
    "retry-check",
    "retry-app-test",
    "retry-ci",
    "retry-decisions",
    "retry-e2e",
    // 同じコミットの CI が 2 つ始まり、片方が取り消された。同じ秒に始まると、どちらが先頭に並ぶかは決まっていない
    "runs:success,cancelled",
    "runs:cancelled,success",
    "runs:cancelled,cancelled,success",
    // どちらかをやり直した
    "runs:success#2,success",
    "runs:success#2,cancelled",
    "runs:cancelled,success#2",
  ];
  const unsettled = [
    "runs:cancelled",
    "runs:cancelled,cancelled",
    // 失敗・時間切れ・まだ終わっていないもの
    "runs:failure,success",
    "runs:timed_out,success",
    "runs:in_progress,success",
    "runs:queued,success",
    "runs:cancelled,failure",
    "runs:cancelled,in_progress",
    "runs:cancelled,success,failure",
    "runs:cancelled,success,in_progress",
    // ジョブの失敗か時間切れの後に取り消された
    "runs:failed,success",
    "runs:expired,success",
    "runs:cancelled,failed,success",
    // やり直した回が取り消された（前の回が失敗だったかは、一覧からは分からない）
    "runs:cancelled#2,success",
    // 対象ブランチを変える前の成功
    "runs:cancelled,success@master",
    // 一度に読める 100 件に入りきらない
    `runs:${["cancelled", ...Array.from({ length: 100 }, () => "success")].join()}`,
  ];
  for (const mode of passing)
    t.test(`マージする: ${mode}`, async () => {
      const r = await invoke(mode, "9", head);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(r.stdout.trim(), `MERGE pr merge 9 --repo o/r --squash --match-head-commit ${head}`);
    });
  for (const mode of [
    "old-target",
    "missing-title",
    "conflict",
    "unknown",
    "wrong-base",
    "dirty",
    "body",
    "changed",
    "agent-review",
    "pending",
    "moved",
    "diff",
    "absent",
    "red",
    ...unsettled,
    "old",
    "dispatch",
    "other",
    "missing-check",
    "skip-check",
    "missing-app-test",
    "skip-app-test",
    "missing-ci",
    "skip-ci",
    "missing-decisions",
    "skip-decisions",
    "missing-e2e",
    "skip-e2e",
    "offline",
    "race",
  ])
    t.test(`マージしない: ${mode}`, async () => {
      const r = await invoke(mode, "9", head);
      assert.equal(r.status, 1);
      assert.doesNotMatch(r.stdout, /MERGE/);
    });
  for (const mode of [
    ...passing,
    "old-target",
    "missing-title",
    "conflict",
    "unknown",
    "wrong-base",
    "direct",
    // CI が合格したあと、マージされるまでに別の PR が main に入った
    "moved",
    "diff",
    ...unsettled,
    "old",
    "dispatch",
    "other",
    "missing-check",
    "skip-check",
    "missing-app-test",
    "skip-app-test",
    "missing-ci",
    "skip-ci",
    "missing-decisions",
    "skip-decisions",
    "missing-e2e",
    "skip-e2e",
  ])
    t.test(`main の照合: ${mode}`, async () => {
      const r = await invoke(mode, "--audit", base, merged);
      assert.equal(r.status, passing.includes(mode) ? 0 : 1, r.stderr);
      assert.doesNotMatch(r.stdout, /MERGE/);
    });
});

test("PR・main の検査と両エージェントのフックを登録する", () => {
  const read = (file: string) => readFileSync(join(root, file), "utf8");
  for (const path of [".claude/settings.json", ".codex/hooks.json"]) {
    assert.match(read(path), /PreToolUse[^]*merge-gate\.mjs/);
    assert.match(read(path), /Stop[^]*stop-check\.mjs/);
  }
  const ci = read(".github/workflows/ci.yml");
  assert.match(
    ci,
    /pull_request:\s+branches: \[main, master\]\s+types: \[opened, reopened, synchronize, ready_for_review, edited\]/,
  );
  assert.ok(
    ci.includes(
      "run-name: ci ${{ github.event_name }} ${{ github.event.pull_request.number || github.sha }} ${{ github.base_ref || github.ref_name }}",
    ),
  );
  assert.match(ci, /push:\s+branches: \[main, master\]/);
  for (const condition of [
    "github.base_ref == github.event.repository.default_branch",
    "github.ref_name == github.event.repository.default_branch",
  ])
    assert.ok(ci.includes(condition));
  assert.match(ci, /node kit\/merge\.mjs --audit/);
  for (const cmd of [
    "node kit/run.mjs ciInstall",
    "npm run -s check:code",
    "npm run -s test:app",
    "node kit/run.mjs secrets",
    "node kit/run.mjs e2e",
  ])
    assert.ok(ci.includes(`run: ${cmd}\n`));
});
