// 操作の記録（監査ログ）の規則（docs/rules.md「サービス管理者」の「操作の記録を残す。」と、
// 「設計書からの変更点・実装で決めたこと」の「会員の操作を記録し、マイページで見せる。」、「施設とスタッフ」の「操作の記録を残す。」）。
// 誰が（会員・管理者・スタッフの別と ID）・いつ・何を・対象の ID・端末の種類を残す。IP アドレスと、名前・連絡先は残さない
import { customerText } from "./booking.ts";
import { TENANT_ROLES, type TenantRole } from "./tenant.ts";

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
 * （だれかは、対象の予約のお客さんで分かる）。スタッフの操作は、その施設の記録になるので、開いている施設（tenantId）が必ず要る
 */
export type Actor = { id: string; device: string } & (
  | { type: "staff"; tenantId: string }
  | { type: Exclude<ActorType, "staff">; tenantId?: undefined }
);

/** 一覧の絞り込み。role は操作した人の種類、user は操作した人か対象の ID（完全一致） */
export type AuditFilter = { role?: ActorType | undefined; user?: string | undefined };

/**
 * 対象の ID が指すものと、施設の画面での見せ方: 呼び名（スタッフと招待は、だれかが分からないとき）と、
 * 開ける画面（施設の画面からのパス。後ろに ID を付ける）。種類を増やすときは、ここに 1 行足す
 */
const TARGET_TYPES = {
  admin: { label: "管理者", path: null },
  tenant: { label: "施設", path: null },
  invitation: { label: "招待", path: null },
  staff: { label: "（名前の分からないスタッフ）", path: null },
  member: { label: "会員", path: null },
  booking: { label: "予約", path: "/bookings/" },
  event: { label: "イベント", path: "/events/" },
  // 開くのは、イベントの画面の、名簿のその行（ID は「イベントの ID#e-申し込みの ID」。infra/db/audit-log.ts の ofTenant）
  entry: { label: "イベントの申し込み", path: "/events/" },
  customer: { label: "お客さん", path: "/customers/" },
  import: { label: "取り込み", path: "/import/runs/" },
  weekCopy: { label: "1 週間分の複製", path: "/events/week/" },
} as const satisfies Record<string, { label: string; path: string | null }>;
export type TargetType = keyof typeof TARGET_TYPES;
export const isTargetType = (type: string): type is TargetType => Object.hasOwn(TARGET_TYPES, type);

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
  "event.message": { label: "申し込んだ人に連絡", target: "event" },
  "week.copy": { label: "1 週間分を複製", target: "weekCopy" },
  "week.cancel_copy": { label: "1 週間分の複製を取り消し", target: "weekCopy" },
  "event.wait": { label: "キャンセル待ちに登録", target: "event" },
  "event.stop_waiting": { label: "キャンセル待ちをやめる", target: "event" },
  "entry.create": { label: "イベントに申し込む", target: "entry" },
  "entry.cancel": { label: "申し込みを取り消し", target: "entry" },
  "entry.visit": { label: "申し込みの受付の状態を変更", target: "entry" },
  "entry.check_in": { label: "店頭の QR で受付", target: "entry" },
  "customer.create": { label: "お客さんを追加", target: "customer" },
  "customer.change": { label: "お客さんの情報を変更", target: "customer" },
  "customer.change_member": { label: "メンバーの期限を変更", target: "customer" },
  "customer.merge": { label: "お客さんを 1 人にまとめる", target: "customer" },
  "customer.add_phone": { label: "施設に電話番号を登録", target: "customer" },
  "customer.export": { label: "お客さんを CSV に書き出す", target: "tenant" },
  "stats.export": { label: "数字の内訳を CSV に書き出す", target: "tenant" },
  "customer.import": { label: "お客さんの名簿を取り込む", target: "import" },
  "customer.cancel_import": { label: "名簿の取り込みを取り消し", target: "import" },
  "booking.import": { label: "予約を取り込む", target: "import" },
  "booking.cancel_import": { label: "予約の取り込みを取り消し", target: "import" },
  "closure.import": { label: "休業を取り込む", target: "import" },
  "closure.cancel_import": { label: "休業の取り込みを取り消し", target: "import" },
  "event.import": { label: "イベントを取り込む", target: "import" },
  "event.cancel_import": { label: "イベントの取り込みを取り消し", target: "import" },
  "closure.create": { label: "休業を入れる", target: "tenant" },
  "closure.change": { label: "休業を変更", target: "tenant" },
  "closure.remove": { label: "休業をやめる", target: "tenant" },
  "member.change_email": { label: "会員のメールアドレスを変更", target: "member" },
  "member.remove_phone": { label: "会員の電話番号を外す", target: "member" },
  "member.suspend": { label: "会員の利用を停止", target: "member" },
  "member.resume": { label: "会員の利用を再開", target: "member" },
  // 会員本人の操作（対象は本人）。成功したときだけ残し、失敗したログインは残さない（匿名の計測だけ）
  "account.sign_in": { label: "ログイン", target: "member" },
  "account.review_sign_in": { label: "審査用のコードで確認", target: "member" },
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
  // スタッフとサービス管理者の、自分のログインの操作（対象は本人）。会員と同じく、成功したときだけ残す
  "staff.sign_in": { label: "ログイン", target: "staff" },
  "staff.sign_out": { label: "ログアウト", target: "staff" },
  "staff.sign_out_others": { label: "ほかの端末をログアウト", target: "staff" },
  "staff.add_passkey": { label: "パスキーを登録", target: "staff" },
  "admin.sign_in": { label: "ログイン", target: "admin" },
  "admin.sign_out": { label: "ログアウト", target: "admin" },
  "admin.add_passkey": { label: "パスキーを登録", target: "admin" },
} as const satisfies Record<string, { label: string; target: TargetType }>;
export type AuditAction = keyof typeof AUDIT_ACTIONS;
/** 会員本人の操作 */
export type MemberAction = Extract<AuditAction, `account.${string}`>;
/** 自分のログインと設定の操作（会員・スタッフ・サービス管理者）。対象は本人なので、操作した人の種類は、対象の種類と同じ */
export type OwnAction =
  | MemberAction
  | Extract<AuditAction, `${"staff" | "admin"}.${"sign_in" | "sign_out" | "sign_out_others" | "add_passkey"}`>;

/**
 * どの施設の記録か（その施設の画面に出る）。施設を対象にした操作は、サービス管理者が行ったものも、その施設の記録。
 * ほかは、スタッフが開いている施設の記録。お客さんの操作は、どの施設の記録でもない（null）
 */
export const tenantOf = (action: AuditAction, actor: { tenantId?: string | undefined }, target: string) =>
  AUDIT_ACTIONS[action].target === "tenant" ? target : (actor.tenantId ?? null);

/** 施設の画面に出す、操作した人。サービス管理者は、だれかを出さない */
export const shownActor = (type: ActorType, name: string | null) =>
  type === "admin" ? "運営" : name || TARGET_TYPES.staff.label;

/**
 * もう開けないお客さん。left は、退会した人。gone は、行が無くなった人（ほかの行とまとまった、取り込みを取り消したなど。退会したとは
 * 限らない）
 */
export const LOST_CUSTOMER_IDS = ["left", "gone"] as const;

/** 施設の画面に出す、対象。name はスタッフか、招待した人の名前（ほかは null）、role は招待した役割。開けないお客さんは、リンクにしない */
export const shownTarget = (
  type: TargetType,
  id: string,
  name: string | null,
  role: TenantRole | null,
  lost: (typeof LOST_CUSTOMER_IDS)[number] | null = null,
) => {
  const { label, path } = TARGET_TYPES[type];
  if (lost) return { text: lost === "left" ? customerText("") : label, path: null };
  return { text: `${name || label}${role ? `（${TENANT_ROLES[role]}）` : ""}`, path: path && path + id };
};
