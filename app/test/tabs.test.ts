// 裏のタブの扱い。WebView の中身が残ることは、ここでは動かせないので、シミュレーターか実機で確かめる（#131）
import assert from "node:assert/strict";
import { test } from "node:test";
import { detachesHiddenTabs } from "../src/tabs.ts";

test("裏のタブは、iPhone では画面から外し（外さないと、見ていたページが消える）、Android では外さない（外すと、裏の知らせが届かない）", () => {
  assert.deepEqual(["ios", "android"].map(detachesHiddenTabs), [true, false]);
});
