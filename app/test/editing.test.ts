// 欄に打っているかの知らせ（アプリが、どの画面にも入れる文）。「戻る」で欄に戻った内容を見分けることは、e2e/30-app.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { readMessage, TELL_EDITING } from "../src/bridge.ts";

const SERVER = "http://192.0.2.10:8787";
/** 画面を、サーバーに求めた時刻 */
const startedAt = 1000;

/** fields は、いま画面にある、フォームの欄（後から足せる） */
function openPage(fields: object[] = []) {
  const page = new EventTarget();
  const told: string[] = [];
  runInNewContext(TELL_EDITING, {
    addEventListener: page.addEventListener.bind(page),
    ReactNativeWebView: { postMessage: (data: string) => told.push(data) },
    document: { querySelectorAll: () => fields },
    performance: { timing: { requestStart: startedAt } },
  });
  /** 欄に打つか、選ぶ */
  const input = (target: { form: object | null }) =>
    page.dispatchEvent(Object.defineProperty(new Event("input"), "target", { value: target }));
  const read = () => told.splice(0).map((data) => readMessage(data, `${SERVER}/mypage`, SERVER));
  return { page, input, read };
}
const editing = (isEditing: boolean) => ({ type: "editing", isEditing, startedAt });

test("画面が開いたら、まだ打っていないと知らせ、欄に打つたびに、打っていると知らせる。打った内容は送らない", () => {
  const { page, input, read } = openPage();
  for (let i = 0; i < 2; i++) input({ form: {} });
  assert.deepEqual(read(), [false, true, true].map(editing));
  // iPhone で、次の画面からスワイプで戻ると、前の画面が、打ったままで出る
  page.dispatchEvent(new Event("pageshow"));
  assert.deepEqual(read(), [editing(true)]);
});

test("送るフォームの無いもの（スケジュール表に出すコートの組）を選んでも、打っているとは知らせない", () => {
  const { page, input, read } = openPage();
  input({ form: null });
  page.dispatchEvent(new Event("pageshow"));
  assert.deepEqual(read(), [false, false].map(editing));
});

test("「戻る」で、打った内容や選んだものが欄に戻っていたら、打っていると知らせる。画面が開き終わった後に動いても（Android）同じ", () => {
  const text = (value: string) => ({ value, defaultValue: "03", checked: false, defaultChecked: false });
  const agree = (checked: boolean) => ({ value: "1", defaultValue: "1", checked, defaultChecked: false });
  const area = (value: string, first?: string) => ({
    value,
    options: ["", "13", "14"].map((option) => ({ value: option, defaultSelected: option === first })),
  });
  for (const [field, isEditing] of [
    [text("03"), false],
    [text("0312"), true],
    [agree(false), false],
    [agree(true), true],
    [area("13", "13"), false],
    [area("14", "13"), true],
    // はじめに選ぶものの指定が無ければ、いちばん上が選ばれる
    [area(""), false],
    [area("13"), true],
  ] as const) {
    const fields: object[] = [];
    const { page, read } = openPage(fields);
    fields.push(text("03"), field);
    page.dispatchEvent(new Event("pageshow"));
    assert.deepEqual(read(), [false, isEditing].map(editing), JSON.stringify(field));
    assert.deepEqual(openPage(fields).read(), [editing(isEditing)], JSON.stringify(field));
  }
});
