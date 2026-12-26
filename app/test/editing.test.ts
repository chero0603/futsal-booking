// 欄に打っていることの知らせ（アプリが、どの画面にも入れる文）
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { readMessage, TELL_EDITING } from "../src/bridge.ts";

const SERVER = "http://192.0.2.10:8787";

test("欄に打つたびに、アプリに知らせる。打った内容は送らない", () => {
  const page = new EventTarget();
  const told: string[] = [];
  runInNewContext(TELL_EDITING, {
    addEventListener: page.addEventListener.bind(page),
    ReactNativeWebView: { postMessage: (data: string) => told.push(data) },
  });
  assert.deepEqual(told, []);
  for (let i = 0; i < 2; i++) page.dispatchEvent(new Event("input"));
  assert.deepEqual(
    told.map((data) => readMessage(data, `${SERVER}/mypage`, SERVER)),
    [{ type: "editing" }, { type: "editing" }],
  );
});
