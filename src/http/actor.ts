// 操作の記録に残す、操作した人（src/domain/audit.ts）。端末名は User-Agent から作り、User-Agent そのものは残さない
import type { Actor, ActorType, OwnAction } from "../domain/audit.ts";
import { deviceLabel } from "../domain/ua.ts";
import type { C } from "./context.ts";

const deviceOf = (c: C) => deviceLabel(c.req.header("user-agent"));

/** スタッフのほかの人。スタッフは staffActor（どの施設の操作かが要る） */
export const actorOf = (c: C, type: Exclude<ActorType, "staff">, id: string): Actor => ({
  type,
  id,
  device: deviceOf(c),
});

/** 施設の画面を開いているスタッフ（o は src/http/staff.ts の openFacility で開いた施設）。操作は、その施設の記録になる */
export const staffActor = (c: C, o: { userId: string; tenant: { id: string } }): Actor => ({
  type: "staff",
  id: o.userId,
  device: deviceOf(c),
  tenantId: o.tenant.id,
});

/** お客さん本人。会員でない人（userId は null）は、番号の無い「登録なしのお客さん」 */
export const visitorActor = (c: C, userId: string | null) =>
  userId === null ? actorOf(c, "guest", "") : actorOf(c, "member", userId);

/**
 * 自分のログインと設定の操作のうち、画面の処理で行うもの（Better Auth を通らないか、画面からだけ呼ぶもの）を記録する。
 * ログインと Better Auth の API で行う操作は、src/infra/member-audit.ts と own-audit.ts が記録する。記録できなくても例外は出さない
 */
export const recordOwnAction = (c: C, action: OwnAction, userId: string) =>
  c.var.store.auditLog.recordOwn(action, userId, deviceOf(c), c.var.emit);
