import assert from "node:assert/strict";
import { isLeft, type LinePermission, linePermission, revokedMark } from "../src/domain/line-permission.ts";
import { decision as test } from "./decision.ts";

const AT = new Date("2026-12-27T03:00:00.000Z");
const after = (ms: number) => new Date(AT.getTime() + ms);
const line = (id: string, updatedAt = AT) => ({ id, updatedAt });

test("LINE を登録していない会員は、取り消した印があっても、LINE の画面へ送れなくても、取り消すものが無い", () => {
  for (const mark of [null, revokedMark(null, "a", AT)])
    for (const canAsk of [true, false]) assert.equal(linePermission([], mark, canAsk), "none");
});

test("LINE の許可を取り消していなければ、LINE の画面へ送れるときは送り、送れないときは残る", () => {
  for (const mark of [null, "", "x", "a-line", `${AT.getTime()}`, revokedMark(null, "ほかの行", AT)]) {
    assert.equal(linePermission([line("a-line")], mark, true), "ask", `${mark}`);
    assert.equal(linePermission([line("a-line")], mark, false), "kept", `${mark}`);
  }
});

test("取り消した後に、その LINE でログインしていなければ、取り消したままとする", () => {
  const mark = revokedMark(null, "a-line", AT);
  for (const [updatedAt, expected] of [
    [after(-1), "revoked"],
    [AT, "revoked"],
    [after(1), "ask"],
  ] as const)
    assert.equal(linePermission([line("a-line", updatedAt)], mark, true), expected);
  assert.equal(linePermission([line("a-line")], mark, false), "revoked", "LINE の画面へ送れなくなっても、残っていない");
});

test("LINE を 2 つ登録している会員は、両方の許可を取り消すまで、取り消したとしない。取り消す順と、同じものをもう一度取り消したかは問わない", () => {
  const lines = [line("a"), line("b", after(5))];
  const first = revokedMark(null, "a", AT);
  assert.equal(linePermission(lines, first, true), "ask");
  assert.equal(linePermission(lines, revokedMark(null, "b", after(9)), true), "ask");
  const both = revokedMark(first, "b", after(9));
  assert.equal(linePermission(lines, both, true), "revoked");
  assert.equal(linePermission(lines, revokedMark(revokedMark(null, "b", after(9)), "a", AT), true), "revoked");
  // 印には、行ごとに、最後に取り消した時刻だけを残す
  assert.equal(revokedMark(both, "a", after(20)), `${after(20).getTime()} a\n${after(9).getTime()} b`);
  assert.equal(linePermission([line("a", after(10))], both, true), "ask");
  assert.equal(linePermission([line("a", after(10))], revokedMark(both, "a", after(20)), true), "revoked");
});

test("許可が残るのは、取り消せるのに取り消していないときと、取り消せないとき", () => {
  const expected: Record<LinePermission, boolean> = { none: false, ask: true, revoked: false, kept: true };
  for (const [permission, left] of Object.entries(expected)) assert.equal(isLeft(permission), left, permission);
  for (const permission of [undefined, "", "x"]) assert.equal(isLeft(permission), false);
});
