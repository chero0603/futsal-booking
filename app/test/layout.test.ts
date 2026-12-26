// 裏のタブの扱い（app/src/app/_layout.tsx）。見ていたページが残ることは、ここでは動かせないので、シミュレーターか実機で確かめる
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

test("裏のタブは、iPhone では画面から外し（外さないと、見ていたページと打った内容が消える）、Android では外さない（外すと、裏の知らせが届かない）", () => {
  // JSX は、ここでは動かせないので、Tabs に渡している式だけを取り出して動かす
  const layout = readFileSync(new URL("../src/app/_layout.tsx", import.meta.url), "utf8");
  const [, detaches = ""] = /<Tabs\s[^>]*?detachInactiveScreens=\{(.+?)\}/.exec(layout) ?? [];
  const valueOn = (OS: string): unknown => runInNewContext(detaches, { Platform: { OS } });
  assert.deepEqual({ ios: valueOn("ios"), android: valueOn("android") }, { ios: true, android: false });
});
