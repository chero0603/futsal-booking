// 施設とスタッフの規則（docs/rules.md「施設とスタッフ」）
import { daysBetween } from "./jst.ts";

/** 招待から参加までの日数 */
export const TENANT_INVITE_DAYS = 7;

/**
 * 所属の役割と、画面での呼び名。external は、施設の外の人（Web の制作会社や、大会を手伝う人など）で、ほかの 3 つは organization
 * プラグインの標準の役割（src/infra/staff-auth.ts）
 */
export const TENANT_ROLES = { owner: "代表者", admin: "管理者", member: "担当者", external: "外部スタッフ" } as const;
export type TenantRole = keyof typeof TENANT_ROLES;
/** 役割の一覧（上位から） */
export const TENANT_ROLE_IDS = ["owner", "admin", "member", "external"] as const satisfies readonly TenantRole[];

type Invitation = { status: string; expiresAt: Date };
export type InvitationState = "pending" | "expired" | "accepted" | "canceled";

/** 招待の状態。pending = 参加待ち（期限内）。期限を過ぎた参加待ちは expired */
export function invitationState(invitation: Invitation, now = Date.now()): InvitationState {
  if (invitation.status === "accepted") return "accepted";
  // 取り消し・断り（rejected）など、参加待ちでも参加済みでもないものは、取り消し済みとして扱う
  if (invitation.status !== "pending") return "canceled";
  return invitation.expiresAt.getTime() > now ? "pending" : "expired";
}

/** 施設を管理する役割（代表者・管理者）か。施設の設定は、この役割だけが変えられる */
export const isManager = (role: TenantRole) => role === "owner" || role === "admin";

/**
 * 施設の中の人（代表者・管理者・担当者）か。お客さんの情報を見ることと、受付・予約・休業・イベントを扱うことは、この役割だけが
 * できる。外部スタッフは、「今日」・台帳・イベントを見るだけで、お客さんの名前と連絡先は見られない
 */
export const isInsider = (role: TenantRole) => isManager(role) || role === "member";

/** 代表者と管理者のほかのスタッフが、使い続けるかを確かめる間隔（日） */
const RENEWAL_DAYS = 90;
/** 残りの日数がこれより少なくなったら、代表者と管理者に知らせる */
const RENEWAL_NOTICE_DAYS = 14;

/**
 * 使い続けられる残りの日数（日本の日付で数える）。0 なら止まっている。代表者と管理者は止めないので null。
 * renewedAt は、参加した日時か、最後に確かめた日時
 */
export const daysLeft = ({ role, renewedAt }: { role: TenantRole; renewedAt: Date }, now: Date) =>
  isManager(role) ? null : Math.max(0, RENEWAL_DAYS - daysBetween(renewedAt, now));

/** もうすぐ使えなくなるか、もう止まっているか */
export const isExpiring = (days: number | null) => days !== null && days < RENEWAL_NOTICE_DAYS;

/** 残りの日数の文 */
export const daysLeftText = (days: number | null) =>
  days === null ? "期限なし" : days === 0 ? "止まっています" : `あと${days}日`;

/**
 * 所属している施設の画面を使えるか。open だけが使える。disabled は施設の利用の停止中（だれも使えない）、
 * paused は使い続けるかの確認がまだ（その人だけが使えない）
 */
export function membershipState(
  membership: { role: TenantRole; renewedAt: Date; disabledAt: Date | null },
  now: Date,
): "open" | "disabled" | "paused" {
  if (membership.disabledAt) return "disabled";
  return daysLeft(membership, now) === 0 ? "paused" : "open";
}

/**
 * スタッフ（または招待）を扱えるか。代表者はすべて、管理者は代表者以外、担当者と外部スタッフはどれも扱えない。
 * 招待・招待の取り消し・役割の変更・解除のどれにも使う（target は相手の今の役割か、招待の役割）
 */
export const canManageStaff = (actor: TenantRole, target: TenantRole) =>
  actor === "owner" || (actor === "admin" && (target === "admin" || target === "member" || target === "external"));

/** 招待のときに選べる役割 */
export const invitableRoles = (actor: TenantRole) => TENANT_ROLE_IDS.filter((role) => canManageStaff(actor, role));

/**
 * 相手の役割を to に変えられるか（to が null なら解除）。扱えない相手・役割は変えられず、
 * 最後の代表者（owners は施設の代表者の数）は、解除も、ほかの役割への変更もできない
 */
export function canChangeStaff(actor: TenantRole, target: TenantRole, to: TenantRole | null, owners: number) {
  if (!canManageStaff(actor, target) || (to !== null && (to === target || !canManageStaff(actor, to)))) return false;
  return target !== "owner" || owners > 1;
}
