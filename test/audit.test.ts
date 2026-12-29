// 操作の記録の規則（src/domain/audit.ts）。記録と一覧の DB の読み書きは test/admin-db.test.ts、
// 会員の操作は test/audit-member.test.ts、台帳の操作は test/audit-booking.test.ts、施設の画面は test/audit-tenant.test.ts、
// スタッフとサービス管理者のログインは test/audit-login.test.ts で確かめる
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import {
  ACTOR_TYPE_IDS,
  ACTOR_TYPES,
  type Actor,
  AUDIT_ACTIONS,
  AUDIT_LOG_DAYS,
  type AuditAction,
  FORGET_LIMIT,
  isTargetType,
  MEMBER_HISTORY_SIZE,
  shownActor,
  shownTarget,
  tenantOf,
} from "../src/domain/audit.ts";

test("記録は 1 年（365 日）残す", () => {
  assert.equal(AUDIT_LOG_DAYS, 365);
});

test("もういない人の番号を、1 日に消すのは、種類ごとに 2,000 件まで（残りは次の日。test/audit-member.test.ts）", () => {
  assert.equal(FORGET_LIMIT, 2000);
});

test("マイページの最近の操作は 20 件出す", () => {
  assert.equal(MEMBER_HISTORY_SIZE, 20);
});

test("操作した人の種類は会員・登録なしのお客さん・管理者・スタッフの 4 つで、画面ではその呼び名で出す", () => {
  assert.deepEqual(
    ACTOR_TYPE_IDS.map((id) => [id, ACTOR_TYPES[id]]),
    [
      ["member", "会員"],
      ["guest", "登録なしのお客さん"],
      ["admin", "管理者"],
      ["staff", "スタッフ"],
    ],
  );
});

test("操作ごとに、画面での呼び名と対象の種類を決める（招待の取り消しなど、対象の ID が招待のものは invitation）", () => {
  assert.deepEqual(
    Object.entries(AUDIT_ACTIONS).map(([action, { label, target }]) => [action, label, target]),
    [
      ["admin.invite", "管理者を招待", "admin"],
      ["admin.cancel_invite", "管理者の招待を取り消し", "admin"],
      ["admin.disable", "管理者を停止", "admin"],
      ["admin.reset_passkey", "管理者のパスキーをやり直し", "admin"],
      ["tenant.create", "施設を作成", "tenant"],
      ["tenant.invite", "施設の代表者を招待", "tenant"],
      ["tenant.cancel_invite", "施設の招待を取り消し", "tenant"],
      ["tenant.disable", "施設を停止", "tenant"],
      ["tenant.enable", "施設を再開", "tenant"],
      ["tenant.renew_checkin", "受付の QR を作り直す", "tenant"],
      ["staff.invite", "スタッフを招待", "invitation"],
      ["staff.cancel_invite", "スタッフの招待を取り消し", "invitation"],
      ["staff.change_role", "スタッフの役割を変更", "staff"],
      ["staff.renew", "スタッフの所属を続ける", "staff"],
      ["staff.remove", "スタッフを解除", "staff"],
      ["booking.create", "予約を入れる", "booking"],
      ["booking.change_price", "予約の料金を変更", "booking"],
      ["booking.change", "予約を変更", "booking"],
      ["booking.cancel", "予約を取り消し", "booking"],
      ["booking.visit", "受付の状態を変更", "booking"],
      ["booking.check_in", "店頭の QR で受付", "booking"],
      ["booking.share", "予約の共有を始める", "booking"],
      ["booking.unshare", "予約の共有を止める", "booking"],
      ["event.create", "イベントを作成", "event"],
      ["event.change", "イベントを変更", "event"],
      ["event.cancel", "イベントを中止", "event"],
      ["event.message", "申し込んだ人に連絡", "event"],
      ["week.copy", "1 週間分を複製", "weekCopy"],
      ["week.cancel_copy", "1 週間分の複製を取り消し", "weekCopy"],
      ["event.wait", "キャンセル待ちに登録", "event"],
      ["event.stop_waiting", "キャンセル待ちをやめる", "event"],
      ["entry.create", "イベントに申し込む", "entry"],
      ["entry.cancel", "申し込みを取り消し", "entry"],
      ["entry.visit", "申し込みの受付の状態を変更", "entry"],
      ["entry.check_in", "店頭の QR で受付", "entry"],
      ["customer.create", "お客さんを追加", "customer"],
      ["customer.change", "お客さんの情報を変更", "customer"],
      ["customer.change_member", "メンバーの期限を変更", "customer"],
      ["customer.merge", "お客さんを 1 人にまとめる", "customer"],
      ["customer.add_phone", "施設に電話番号を登録", "customer"],
      ["customer.export", "お客さんを CSV に書き出す", "tenant"],
      ["stats.export", "数字の内訳を CSV に書き出す", "tenant"],
      ["customer.import", "お客さんの名簿を取り込む", "import"],
      ["customer.cancel_import", "名簿の取り込みを取り消し", "import"],
      ["booking.import", "予約を取り込む", "import"],
      ["booking.cancel_import", "予約の取り込みを取り消し", "import"],
      ["closure.import", "休業を取り込む", "import"],
      ["closure.cancel_import", "休業の取り込みを取り消し", "import"],
      ["event.import", "イベントを取り込む", "import"],
      ["event.cancel_import", "イベントの取り込みを取り消し", "import"],
      ["closure.create", "休業を入れる", "tenant"],
      ["closure.change", "休業を変更", "tenant"],
      ["closure.remove", "休業をやめる", "tenant"],
      ["member.change_email", "会員のメールアドレスを変更", "member"],
      ["member.remove_phone", "会員の電話番号を外す", "member"],
      ["member.suspend", "会員の利用を停止", "member"],
      ["member.resume", "会員の利用を再開", "member"],
      ["account.sign_in", "ログイン", "member"],
      ["account.review_sign_in", "審査用のコードで確認", "member"],
      ["account.sign_out", "ログアウト", "member"],
      ["account.sign_out_others", "ほかの端末をログアウト", "member"],
      ["account.change_email", "メールアドレスを変更", "member"],
      ["account.change_phone", "電話番号を変更", "member"],
      ["account.add_passkey", "パスキーを追加", "member"],
      ["account.remove_passkey", "パスキーを削除", "member"],
      ["account.link_line", "LINEを追加", "member"],
      ["account.link_google", "Googleを追加", "member"],
      ["account.unlink_line", "LINEを解除", "member"],
      ["account.unlink_google", "Googleを解除", "member"],
      ["account.delete", "退会", "member"],
      ["staff.sign_in", "ログイン", "staff"],
      ["staff.sign_out", "ログアウト", "staff"],
      ["staff.sign_out_others", "ほかの端末をログアウト", "staff"],
      ["staff.add_passkey", "パスキーを登録", "staff"],
      ["admin.sign_in", "ログイン", "admin"],
      ["admin.sign_out", "ログアウト", "admin"],
      ["admin.add_passkey", "パスキーを登録", "admin"],
    ],
  );
});

const device = "Mac・Chrome";
const STAFF: Actor = { type: "staff", id: "s1", device, tenantId: "t1" };
const ADMIN: Actor = { type: "admin", id: "a1", device };

test("施設の記録になるのは、スタッフが施設の画面で行った操作と、サービス管理者がその施設に行った操作だけ", () => {
  const all: [AuditAction, Actor, string][] = [
    ["booking.cancel", STAFF, "b1"],
    ["entry.cancel", STAFF, "n1"],
    ["staff.remove", STAFF, "s2"],
    ["closure.create", STAFF, "t1"],
    ["tenant.create", ADMIN, "t2"],
    ["tenant.invite", ADMIN, "t2"],
    ["tenant.cancel_invite", ADMIN, "t2"],
    ["tenant.disable", ADMIN, "t2"],
    ["tenant.enable", ADMIN, "t2"],
    ["admin.invite", ADMIN, "a2"],
    ["member.suspend", ADMIN, "u1"],
    // 会員と、登録なしのお客さんが、ネットで行った操作
    ["booking.create", { type: "member", id: "u1", device }, "b1"],
    ["booking.cancel", { type: "member", id: "u1", device }, "b1"],
    ["booking.check_in", { type: "guest", id: "", device }, "b1"],
    ["entry.create", { type: "guest", id: "", device }, "n1"],
    ["event.wait", { type: "member", id: "u1", device }, "e1"],
  ];
  assert.deepEqual(
    all.map(([action, actor, target]) => [action, actor.type, tenantOf(action, actor, target)]),
    [
      ["booking.cancel", "staff", "t1"],
      ["entry.cancel", "staff", "t1"],
      ["staff.remove", "staff", "t1"],
      ["closure.create", "staff", "t1"],
      ["tenant.create", "admin", "t2"],
      ["tenant.invite", "admin", "t2"],
      ["tenant.cancel_invite", "admin", "t2"],
      ["tenant.disable", "admin", "t2"],
      ["tenant.enable", "admin", "t2"],
      ["admin.invite", "admin", null],
      ["member.suspend", "admin", null],
      ["booking.create", "member", null],
      ["booking.cancel", "member", null],
      ["booking.check_in", "guest", null],
      ["entry.create", "guest", null],
      ["event.wait", "member", null],
    ],
  );
});

test("施設の画面では、サービス管理者は「運営」とだけ、スタッフは名前で出す", () => {
  assert.equal(shownActor("admin", null), "運営");
  assert.equal(shownActor("admin", "boss@example.jp"), "運営", "だれかを渡されても出さない");
  assert.equal(shownActor("staff", "山田 花子"), "山田 花子");
  assert.equal(shownActor("staff", null), "（名前の分からないスタッフ）", "アカウントが無い");
  assert.equal(shownActor("staff", ""), "（名前の分からないスタッフ）", "名前を入れていない");
});

test("施設の画面では、対象を呼び名か名前で出し、予約・イベント・申し込み・お客さん・1 週間分の複製は、その画面を開ける", () => {
  const types = [
    "admin",
    "tenant",
    "invitation",
    "staff",
    "member",
    "booking",
    "event",
    "entry",
    "customer",
    "weekCopy",
  ] as const;
  assert.deepEqual(
    types.map((type) => shownTarget(type, "x1", null, null)),
    [
      { text: "管理者", path: null },
      { text: "施設", path: null },
      { text: "招待", path: null },
      { text: "（名前の分からないスタッフ）", path: null },
      { text: "会員", path: null },
      { text: "予約", path: "/bookings/x1" },
      { text: "イベント", path: "/events/x1" },
      { text: "イベントの申し込み", path: "/events/x1" },
      { text: "お客さん", path: "/customers/x1" },
      { text: "1 週間分の複製", path: "/events/week/x1" },
    ],
  );
  assert.deepEqual(shownTarget("staff", "s1", "鈴木 健", null), { text: "鈴木 健", path: null });
  assert.deepEqual(shownTarget("invitation", "i1", "鈴木 健", "admin"), { text: "鈴木 健（管理者）", path: null });
  assert.deepEqual(shownTarget("invitation", "i1", null, "member"), { text: "招待（担当者）", path: null });
  assert.deepEqual(shownTarget("customer", "x1", null, null, true), { text: "お客さん", path: null });
  assert.deepEqual([...types, "unknown", ""].filter(isTargetType), [...types], "知らない種類は受け付けない");
});
