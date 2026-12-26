// 欄に打っているかの知らせ（アプリが、どの画面にも入れる文）
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { readMessage, TELL_EDITING } from "../src/bridge.ts";

const SERVER = "http://192.0.2.10:8787";

test("画面が開いたら、まだ打っていないと知らせ、欄に打つたびに、打っていると知らせる。打った内容は送らない", () => {
  const page = new EventTarget();
  const told: string[] = [];
  runInNewContext(TELL_EDITING, {
    addEventListener: page.addEventListener.bind(page),
    ReactNativeWebView: { postMessage: (data: string) => told.push(data) },
  });
  for (let i = 0; i < 2; i++) page.dispatchEvent(new Event("input"));
  assert.deepEqual(
    told.map((data) => readMessage(data, `${SERVER}/mypage`, SERVER)),
    [false, true, true].map((isEditing) => ({ type: "editing", isEditing })),
  );
});
