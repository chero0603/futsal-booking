// 操作の記録（監査ログ）の規則（docs/rules.md「サービス管理者」の「操作の記録を残す。」と、
// 「設計書からの変更点・実装で決めたこと」の「会員の操作を記録し、マイページで見せる。」）。
// 誰が（会員・管理者・スタッフの別と ID）・いつ・何を・対象の ID・端末の種類を残す。IP アドレスと、名前・連絡先は残さない

/** 操作の記録を残す日数（退会した会員の記録も同じ） */
export const AUDIT_LOG_DAYS = 365;

/** マイページの「最近の操作」に出す件数（新しい順） */
export const MEMBER_HISTORY_SIZE = 20;

/** 操作した人の種類。guest は、会員登録をせずに予約した人 */
export const ACTOR_TYPE_IDS = ["member", "guest", "admin", "staff"] as const;
export type ActorType = (typeof ACTOR_TYPE_IDS)[number];
/** 操作した人の種類の、画面での呼び名 */
export const ACTOR_TYPES: Record<ActorType, string> = {
  member: "会員",
  guest: "登録なしのお客さん",
  admin: "管理者",
  staff: "スタッフ",
};

/**
 * 操作した人。device は User-Agent から作った端末名（src/domain/ua.ts の deviceLabel）。guest には番号が無いので、id は空にする
 * （だれかは、対象の予約のお客さんで分かる）
 */
export type Actor = { type: ActorType; id: string; device: string };

/** 一覧の絞り込み。role は操作した人の種類、user は操作した人か対象の ID（完全一致） */
export type AuditFilter = { role?: ActorType | undefined; user?: string | undefined };

/** 対象の ID が指すもの */
type TargetType = "admin" | "tenant" | "invitation" | "staff" | "member" | "booking" | "event" | "entry" | "customer";

/** 操作の記録に残す操作と、画面での呼び名・対象の種類 */
export const AUDIT_ACTIONS = {
  "admin.invite": { label: "管理者を招待", target: "admin" },
  "admin.cancel_invite": { label: "管理者の招待を取り消し", target: "admin" },
  "admin.disable": { label: "管理者を停止", target: "admin" },
  "admin.reset_passkey": { label: "管理者のパスキーをやり直し", target: "admin" },
  "tenant.create": { label: "施設を作成", target: "tenant" },
  "tenant.invite": { label: "施設の代表者を招待", target: "tenant" },
  "tenant.cancel_invite": { label: "施設の招待を取り消し", target: "tenant" },
  "tenant.disable": { label: "施設を停止", target: "tenant" },
  "tenant.enable": { label: "施設を再開", target: "tenant" },
  "tenant.renew_checkin": { label: "受付の QR を作り直す", target: "tenant" },
  "staff.invite": { label: "スタッフを招待", target: "invitation" },
  "staff.cancel_invite": { label: "スタッフの招待を取り消し", target: "invitation" },
  "staff.change_role": { label: "スタッフの役割を変更", target: "staff" },
  "staff.renew": { label: "スタッフの所属を続ける", target: "staff" },
  "staff.remove": { label: "スタッフを解除", target: "staff" },
  "booking.create": { label: "予約を入れる", target: "booking" },
  "booking.change_price": { label: "予約の料金を変更", target: "booking" },
  "booking.change": { label: "予約を変更", target: "booking" },
  "booking.cancel": { label: "予約を取り消し", target: "booking" },
  "booking.visit": { label: "受付の状態を変更", target: "booking" },
  "booking.check_in": { label: "店頭の QR で受付", target: "booking" },
  "booking.share": { label: "予約の共有を始める", target: "booking" },
  "booking.unshare": { label: "予約の共有を止める", target: "booking" },
  "event.create": { label: "イベントを作成", target: "event" },
  "event.change": { label: "イベントを変更", target: "event" },
  "event.cancel": { label: "イベントを中止", target: "event" },
  "event.wait": { label: "キャンセル待ちに登録", target: "event" },
  "event.stop_waiting": { label: "キャンセル待ちをやめる", target: "event" },
  "entry.create": { label: "イベントに申し込む", target: "entry" },
  "entry.cancel": { label: "申し込みを取り消し", target: "entry" },
  "entry.visit": { label: "申し込みの受付の状態を変更", target: "entry" },
  "entry.check_in": { label: "店頭の QR で受付", target: "entry" },
  "customer.create": { label: "お客さんを追加", target: "customer" },
  "customer.change": { label: "お客さんの情報を変更", target: "customer" },
  "customer.change_member": { label: "メンバーの期限を変更", target: "customer" },
  "closure.create": { label: "休業を入れる", target: "tenant" },
  "closure.change": { label: "休業を変更", target: "tenant" },
  "closure.remove": { label: "休業をやめる", target: "tenant" },
  "member.change_email": { label: "会員のメールアドレスを変更", target: "member" },
  "member.remove_phone": { label: "会員の電話番号を外す", target: "member" },
  "member.suspend": { label: "会員の利用を停止", target: "member" },
  "member.resume": { label: "会員の利用を再開", target: "member" },
  // 会員本人の操作（対象は本人）。成功したときだけ残し、失敗したログインは残さない（匿名の計測だけ）
  "account.sign_in": { label: "ログイン", target: "member" },
  "account.sign_out": { label: "ログアウト", target: "member" },
  "account.sign_out_others": { label: "ほかの端末をログアウト", target: "member" },
  "account.change_email": { label: "メールアドレスを変更", target: "member" },
  "account.change_phone": { label: "電話番号を変更", target: "member" },
  "account.add_passkey": { label: "パスキーを追加", target: "member" },
  "account.remove_passkey": { label: "パスキーを削除", target: "member" },
  "account.link_line": { label: "LINEを追加", target: "member" },
  "account.link_google": { label: "Googleを追加", target: "member" },
  "account.unlink_line": { label: "LINEを解除", target: "member" },
  "account.unlink_google": { label: "Googleを解除", target: "member" },
  "account.delete": { label: "退会", target: "member" },
} as const satisfies Record<string, { label: string; target: TargetType }>;
export type AuditAction = keyof typeof AUDIT_ACTIONS;
/** 会員本人の操作 */
export type MemberAction = Extract<AuditAction, `account.${string}`>;
