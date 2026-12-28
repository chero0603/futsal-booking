import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { insiderPerson, memberPerson, SWITCHED, switchedValue } from "../src/domain/switched.ts";

test("使う人が替わったわけを出す印は、docs/security.md のとおり、Cookie の switched に置く", () => {
  assert.equal(SWITCHED, "switched");
});

test("印のもとは、人ごとに違う。同じ番号でも、会員とスタッフ（サービス管理者）は別の人にする", () => {
  const people = [memberPerson("a"), memberPerson("b"), insiderPerson("a"), insiderPerson("b")];
  assert.equal(new Set(people).size, people.length);
});

test("印は、使っている人と、見せ直す画面の、どちらが違っても一致しない", () => {
  const values = [
    switchedValue("x", "/passkeys/add"),
    switchedValue("y", "/passkeys/add"),
    switchedValue("x", "/account/delete"),
  ];
  assert.equal(new Set(values).size, values.length);
});
