// 施設とスタッフの判定（src/domain/tenant.ts）
import assert from "node:assert/strict";
import {
  canChangeStaff,
  canManageStaff,
  daysLeft,
  daysLeftText,
  invitableRoles,
  invitationState,
  isExpiring,
  isInsider,
  isManager,
  membershipState,
} from "../src/domain/tenant.ts";
import { decision as test } from "./decision.ts";
import { T0 } from "./helpers.ts";

test("招待は期限まで参加待ちで、期限を過ぎると切れる。参加済み・取り消し済みは期限によらない", () => {
  const cases = [
    ["pending", T0 + 1, "pending"],
    ["pending", T0, "expired"],
    ["accepted", T0 + 1, "accepted"],
    ["canceled", T0 + 1, "canceled"],
    ["rejected", T0 + 1, "canceled"],
  ] as const;
  for (const [status, expiresAt, state] of cases)
    assert.equal(invitationState({ status, expiresAt: new Date(expiresAt) }, T0), state, `${status} ${expiresAt}`);
});

/** 2026-10-01 の 9:00（日本時間）から、days 日後の、日本時間の hour 時 */
const after = (days: number, hour = 9) => new Date(Date.UTC(2026, 9, 1 + days, hour - 9));

test("担当者と外部スタッフは、参加した日か、最後に確かめた日から 90 日たつと使えなくなる。時刻によらず、日で数える", () => {
  for (const role of ["member", "external"] as const) {
    const left = (days: number, hour?: number) => daysLeft({ role, renewedAt: after(0) }, after(days, hour));
    assert.deepEqual([left(0), left(0, 23), left(1, 0)], [90, 90, 89], role);
    assert.deepEqual([left(89, 23), left(90, 0), left(200)], [1, 0, 0], role);
  }
  for (const role of ["owner", "admin"] as const)
    assert.equal(daysLeft({ role, renewedAt: after(0) }, after(200)), null, `${role} は止めない`);
});

test("残りが 14 日を切ると知らせる。止まった人も含め、期限の無い人は含めない", () => {
  assert.deepEqual([14, 13, 1, 0, null].map(isExpiring), [false, true, true, true, false]);
  assert.deepEqual([90, 1, 0, null].map(daysLeftText), ["あと90日", "あと1日", "止まっています", "期限なし"]);
});

test("施設の画面を使えるのは、施設が停止されておらず、使い続けるかの確認が済んでいる人だけ", () => {
  const cases = [
    ["member", null, 89, "open"],
    ["member", null, 90, "paused"],
    ["external", null, 89, "open"],
    ["external", null, 90, "paused"],
    ["owner", null, 90, "open"],
    ["admin", null, 90, "open"],
    ["member", after(0), 0, "disabled"],
    ["external", after(0), 0, "disabled"],
    ["member", after(0), 90, "disabled"],
    ["owner", after(0), 0, "disabled"],
  ] as const;
  for (const [role, disabledAt, days, state] of cases)
    assert.equal(
      membershipState({ role, disabledAt, renewedAt: after(0) }, after(days)),
      state,
      `${role} ${days} 日後`,
    );
});

const ROLES = ["owner", "admin", "member", "external"] as const;

test("施設の設定を変えられるのは、代表者と管理者。担当者と外部スタッフは変えられない", () => {
  assert.deepEqual(ROLES.map(isManager), [true, true, false, false]);
});

test("お客さんの情報を見て、受付・予約・イベントを扱えるのは、施設の中の人だけ。外部スタッフは入らない", () => {
  assert.deepEqual(ROLES.map(isInsider), [true, true, true, false]);
});

test("スタッフを扱えるのは、代表者はすべて、管理者は代表者以外。担当者と外部スタッフは、だれも扱えない", () => {
  const cases = [
    ["owner", "owner", true],
    ["owner", "admin", true],
    ["owner", "member", true],
    ["owner", "external", true],
    ["admin", "owner", false],
    ["admin", "admin", true],
    ["admin", "member", true],
    ["admin", "external", true],
    ["member", "owner", false],
    ["member", "admin", false],
    ["member", "member", false],
    ["member", "external", false],
    ["external", "owner", false],
    ["external", "admin", false],
    ["external", "member", false],
    ["external", "external", false],
  ] as const;
  for (const [actor, target, allowed] of cases)
    assert.equal(canManageStaff(actor, target), allowed, `${actor} → ${target}`);
  assert.deepEqual(invitableRoles("owner"), ["owner", "admin", "member", "external"]);
  assert.deepEqual(invitableRoles("admin"), ["admin", "member", "external"], "管理者は誰も代表者にできない");
  assert.deepEqual([...invitableRoles("member"), ...invitableRoles("external")], []);
});

test("役割の変更と解除: 扱えない相手・役割は変えられず、同じ役割には変えない。最後の代表者は、解除も変更もできない", () => {
  const cases = [
    // [操作する人, 相手, 変更先（null は解除）, 代表者の数, できるか]
    ["owner", "member", "admin", 1, true],
    ["owner", "member", "owner", 1, true],
    ["owner", "member", null, 1, true],
    ["owner", "member", "member", 1, false],
    ["owner", "owner", "admin", 2, true],
    ["owner", "owner", null, 2, true],
    ["owner", "owner", "admin", 1, false],
    ["owner", "owner", null, 1, false],
    ["admin", "member", "admin", 1, true],
    ["admin", "admin", null, 1, true],
    ["admin", "member", "owner", 1, false],
    ["admin", "owner", "admin", 2, false],
    ["admin", "owner", null, 2, false],
    ["owner", "member", "external", 1, true],
    ["owner", "external", "member", 1, true],
    ["owner", "owner", "external", 1, false],
    ["admin", "member", "external", 1, true],
    ["admin", "external", "admin", 1, true],
    ["admin", "external", null, 1, true],
    ["admin", "external", "owner", 1, false],
    ["member", "member", null, 1, false],
    ["member", "member", "admin", 1, false],
    ["member", "external", null, 1, false],
    ["external", "external", "member", 1, false],
    ["external", "external", null, 1, false],
  ] as const;
  for (const [actor, target, to, owners, allowed] of cases)
    assert.equal(
      canChangeStaff(actor, target, to, owners),
      allowed,
      `${actor} ${target} → ${to}（代表者 ${owners} 人）`,
    );
});
