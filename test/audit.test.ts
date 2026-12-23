// 操作の記録の規則（src/domain/audit.ts）。記録と一覧の DB の読み書きは test/admin-db.test.ts、
// 会員の操作は test/audit-member.test.ts、台帳の操作は test/audit-booking.test.ts で確かめる
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import {
  ACTOR_TYPE_IDS,
  ACTOR_TYPES,
  AUDIT_ACTIONS,
  AUDIT_LOG_DAYS,
  MEMBER_HISTORY_SIZE,
} from "../src/domain/audit.ts";

test("記録は 1 年（365 日）残す", () => {
  assert.equal(AUDIT_LOG_DAYS, 365);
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
      ["event.wait", "キャンセル待ちに登録", "event"],
      ["event.stop_waiting", "キャンセル待ちをやめる", "event"],
      ["entry.create", "イベントに申し込む", "entry"],
      ["entry.cancel", "申し込みを取り消し", "entry"],
      ["entry.visit", "申し込みの受付の状態を変更", "entry"],
      ["entry.check_in", "店頭の QR で受付", "entry"],
      ["customer.create", "お客さんを追加", "customer"],
      ["customer.change", "お客さんの情報を変更", "customer"],
      ["customer.change_member", "メンバーの期限を変更", "customer"],
      ["closure.create", "休業を入れる", "tenant"],
      ["closure.change", "休業を変更", "tenant"],
      ["closure.remove", "休業をやめる", "tenant"],
      ["member.change_email", "会員のメールアドレスを変更", "member"],
      ["member.remove_phone", "会員の電話番号を外す", "member"],
      ["member.suspend", "会員の利用を停止", "member"],
      ["member.resume", "会員の利用を再開", "member"],
      ["account.sign_in", "ログイン", "member"],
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
    ],
  );
});
