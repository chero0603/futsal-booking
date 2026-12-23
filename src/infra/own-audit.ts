// 自分のログインと設定の操作のうち Better Auth が行うものを、操作の記録に残す仕組み。会員（src/infra/member-audit.ts）と、
// 施設のスタッフ・サービス管理者（下の loginAudit）が使う。成功した操作だけを残し、記録できなくても操作の結果は変えない
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import type { OwnAction } from "../domain/audit.ts";
import type { Emit } from "../domain/log.ts";
import { deviceLabel } from "../domain/ua.ts";
import { auditLogStore } from "./db/audit-log.ts";

/**
 * ログイン中の人が Better Auth の API で行う操作を残すフックと、それを使わずに残すときの record。actions は、API のパスと操作。
 * ログアウトと退会は済むとセッションが無くなるので、どれも始める前に本人を控え、成功したら記録する
 */
export function ownAudit(DB: D1Database, emit: Emit, actions: ReadonlyMap<string, OwnAction>) {
  const record = (action: OwnAction, userId: string, userAgent: string | null | undefined) =>
    auditLogStore(DB).recordOwn(action, userId, deviceLabel(userAgent), emit);
  // 操作を始めた人の ID。キーは、Better Auth が要求ごとに作り、前と後のフックに同じものを渡す文脈。
  // 同時に来たほかの要求と取り違えず、要求が終われば消える
  const acting = new WeakMap<object, string>();
  const matcher = (ctx: { path?: string }) => actions.has(ctx.path ?? "");
  const hooks = {
    before: [
      {
        matcher,
        handler: createAuthMiddleware(async (ctx) => {
          const current = await getSessionFromCtx(ctx);
          if (current) acting.set(ctx.context, current.user.id);
        }),
      },
    ],
    after: [
      {
        matcher,
        handler: createAuthMiddleware(async (ctx) => {
          const action = actions.get(ctx.path);
          const userId = acting.get(ctx.context);
          if (action && userId && !isAPIError(ctx.context.returned))
            await record(action, userId, ctx.headers?.get("user-agent"));
        }),
      },
    ],
  } satisfies BetterAuthPlugin["hooks"];
  return { record, hooks };
}

const LOGIN_ACTIONS = {
  staff: new Map<string, OwnAction>([
    ["/sign-out", "staff.sign_out"],
    ["/revoke-other-sessions", "staff.sign_out_others"],
    ["/passkey/verify-registration", "staff.add_passkey"],
  ]),
  admin: new Map<string, OwnAction>([
    ["/sign-out", "admin.sign_out"],
    ["/passkey/verify-registration", "admin.add_passkey"],
  ]),
};

/**
 * 施設のスタッフ・サービス管理者の、ログイン・ログアウト・パスキーの登録を残すプラグイン。サービス管理者のログインは、
 * パスキーでのログインだけ（メールのコードは、パスキーを登録する前の本人の確認で、管理の操作はできない）
 */
export function loginAudit(DB: D1Database, emit: Emit, who: keyof typeof LOGIN_ACTIONS) {
  const { record, hooks } = ownAudit(DB, emit, LOGIN_ACTIONS[who]);
  return {
    id: "login-audit",
    hooks,
    init: () => ({
      options: {
        databaseHooks: {
          session: {
            create: {
              after: async (session) => {
                if (who === "staff" || session["passkeyId"])
                  await record(`${who}.sign_in`, session.userId, session.userAgent);
              },
            },
          },
        },
      },
    }),
  } satisfies BetterAuthPlugin;
}
