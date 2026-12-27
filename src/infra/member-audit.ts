// 会員本人のログインと設定の変更のうち Better Auth が行うものを、操作の記録に残すプラグイン（docs/rules.md
// 「会員の操作を記録し、マイページで見せる」）。成功した操作だけを残す。画面の処理だけで行う変更（メールアドレス・
// 電話番号・LINE と Google の解除）は、画面の処理が残す（src/http/actor.ts の recordOwnAction）。退会は、会員を消すのと一緒に残す
// （src/infra/db/own-bookings.ts の leave）
import type { BetterAuthPlugin } from "better-auth";
import type { MemberAction } from "../domain/audit.ts";
import type { Emit } from "../domain/log.ts";
import { providerSchema } from "../domain/member.ts";
import { ownAudit } from "./own-audit.ts";
import { SIGNUP_COMPLETE_PATH } from "./signup-completion.ts";

/** ログイン中の会員が Better Auth の API で行う操作。画面から呼ばないもの（セッションを 1 つ・すべて消す API など）は、入れない */
const SESSION_ACTIONS = new Map<string, MemberAction>([
  ["/sign-out", "account.sign_out"],
  ["/revoke-other-sessions", "account.sign_out_others"],
  ["/passkey/verify-registration", "account.add_passkey"],
  ["/passkey/delete-passkey", "account.remove_passkey"],
]);

/**
 * ログイン方法の行の作成が、会員によるログイン方法の追加か（操作の記録と、変更の通知に使う）。新規登録の完了（会員の作成）のほかは、
 * すべて追加（マイページからの追加と、ログインのときの自動のつなぎ込み）
 */
export const isAccountAdded = (path: string) => path !== SIGNUP_COMPLETE_PATH;

export function memberAudit(DB: D1Database, emit: Emit) {
  const { record, hooks } = ownAudit(DB, emit, SESSION_ACTIONS);
  const recordAdded = async (
    account: { providerId: string; userId: string },
    context: { path?: string; headers?: Headers | undefined } | null,
  ) => {
    const provider = providerSchema.safeParse(account.providerId);
    if (context?.path && isAccountAdded(context.path) && provider.success)
      await record(`account.link_${provider.data}`, account.userId, context.headers?.get("user-agent"));
  };

  return {
    id: "member-audit",
    hooks,
    init: () => ({
      options: {
        databaseHooks: {
          // ログイン（メールのコード・LINE・Google・パスキー・新規登録の完了・本人確認）。セッションの延長は作り直さないので残らない
          session: { create: { after: (session) => record("account.sign_in", session.userId, session.userAgent) } },
          account: { create: { after: recordAdded } },
        },
      },
    }),
  } satisfies BetterAuthPlugin;
}
