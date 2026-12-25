// お客さんとメンバーの規則（docs/booking-staff.md「お客さんとメンバー」）
import assert from "node:assert/strict";
import { contactChange, memberChange, memberLabel, memberText, searchKeys } from "../src/domain/customer.ts";
import { decision as test } from "./decision.ts";

test("メンバーかどうかは、期限の日までなら「メンバー」、過ぎたら「期限切れ」、期限が無ければ「ビジター」と出す", () => {
  assert.equal(memberLabel(null, "2026-12-23"), "ビジター");
  assert.equal(memberLabel("2027-03-31", "2027-03-31"), "メンバー（2027年3月31日まで）");
  assert.equal(memberLabel("2027-03-31", "2027-04-01"), "期限切れ（2027年3月31日まで）");
});

test("期限のある人には、使う日の料金が、メンバーとビジターのどちらかと、期限を出す", () => {
  assert.equal(memberText("2027-03-31", "2027-03-31"), "メンバーの料金です（期限は2027年3月31日）。");
  assert.equal(
    memberText("2027-03-31", "2027-04-01"),
    "メンバーの期限（2027年3月31日）より後の日なので、ビジターの料金です。",
  );
});

test("さがす文字は、空白と、全角と半角と、電話番号の区切りによらずに比べる。番号でない文字は、電話番号とは比べない", () => {
  assert.deepEqual(searchKeys("山田　太郎"), { name: "山田太郎", phone: null, email: "山田 太郎" });
  assert.deepEqual(searchKeys("０９０-1234"), { name: "０９０-1234", phone: "0901234", email: "090-1234" });
  assert.deepEqual(searchKeys(" Taro@Example "), { name: "Taro@Example", phone: null, email: "taro@example" });
  // 数字だけを取り出すと、ほかの人の番号に当たる
  assert.equal(searchKeys("山田9").phone, null);
  assert.equal(searchKeys("9山田").phone, null);
});

test("名前と連絡先を直した記録には、どれを変えたかだけを書く。前と後の値は書かない", () => {
  const before = { name: "山田 太郎", phone: "09000000001", email: null, memberUntil: null };
  const change = (over: Partial<Parameters<typeof contactChange>[0]>) => contactChange(before, { ...before, ...over });
  assert.equal(change({ memberUntil: "2027-03-31" }), "");
  assert.equal(change({ name: "山田 花子" }), "名前");
  assert.equal(change({ phone: "09000000002" }), "電話番号");
  assert.equal(change({ email: "taro@example.jp" }), "メールアドレス");
  assert.equal(
    change({ name: "山田 花子", phone: "09000000002", email: "taro@example.jp" }),
    "名前、電話番号、メールアドレス",
  );
});

test("メンバーの期限を変えた記録には、前と後の期限を書く", () => {
  assert.equal(memberChange(null, "2027-03-31"), "なし → 2027年3月31日");
  assert.equal(memberChange("2027-03-31", "2028-03-31"), "2027年3月31日 → 2028年3月31日");
  assert.equal(memberChange("2027-03-31", null), "2027年3月31日 → なし");
  assert.equal(memberChange("2027-03-31", "2027-03-31"), "");
  assert.equal(memberChange(null, null), "");
});
