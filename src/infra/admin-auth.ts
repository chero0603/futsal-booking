// サービス管理者の認証（Better Auth）。会員の認証（auth.ts）とは、テーブル・Cookie・API の経路を分ける。
// ログインはパスキーだけで行い、メールのコードは、パスキーを登録するときの本人確認にだけ使う。
// 管理の操作ができるのは、パスキーでのログインだけ（src/domain/admin.ts の adminStep）
import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { z } from "zod";
import { adminStep } from "../domain/admin.ts";
import { FRESH_AGE_SEC } from "../domain/session.ts";
import {
  type AuthBindings,
  canDropCode,
  CODE_RULES,
  commonOptions,
  createBetterAuth,
  passkeyPlugin,
  refuseSwitched,
  sendCodeQuietly,
} from "./auth-common.ts";
import { adminStore } from "./db/admins.ts";
import type { Logger } from "./log.ts";
import { loginAudit } from "./own-audit.ts";
import { adminModels, adminTables } from "./schema.ts";

const SESSION_SEC = 12 * 60 * 60;
const VERIFY_REGISTRATION = "/passkey/verify-registration";

type AuthContext = Parameters<typeof getSessionFromCtx>[0];

/** 今のセッション。追加した列も含めて形を確かめる */
const currentSchema = z.object({
  user: z.object({ id: z.string(), disabledAt: z.date().nullish() }),
  session: z.object({ token: z.string(), createdAt: z.date(), passkeyId: z.string().nullish() }),
});
/** パスキーでのログインの本文のうち、使ったパスキーを引く項目 */
const verifiedSchema = z.object({ response: z.object({ id: z.string() }) });
async function currentSession(ctx: AuthContext) {
  const current = await getSessionFromCtx(ctx);
  return current ? currentSchema.parse(current) : null;
}

/** パスキーの登録はメールのコードで確かめた本人だけに開き、ログインは使ったパスキーに結び付ける */
const passkeyGuards = ({ DB, config, secrets }: AuthBindings) =>
  ({
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        await refuseSwitched(ctx, { config, secrets }, "/admin/passkey");
        if (ctx.path !== "/passkey/generate-register-options" && ctx.path !== VERIFY_REGISTRATION) return;
        const current = await currentSession(ctx);
        if (!current || adminStep(current) !== "passkey") throw new APIError("UNAUTHORIZED");
        // 登録と同時にログインさせない（新しいログインができると、登録のあとの確かめをすり抜ける）
        const withSession = z.object({ createSession: z.unknown() }).safeParse(ctx.body).data?.createSession;
        if (withSession || (await adminStore(DB).hasPasskey(current.user.id))) throw new APIError("FORBIDDEN");
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== VERIFY_REGISTRATION) return;
        const passkey = z.object({ id: z.string() }).safeParse(ctx.context.returned);
        if (!passkey.success) return;
        // 登録しているあいだに、停止・やり直し・取り消しでログインが消されていれば、登録も取り消す
        const token = (await currentSession(ctx))?.session.token ?? "";
        if (await adminStore(DB).dropPasskeyUnlessSignedIn(passkey.data.id, token)) throw new APIError("UNAUTHORIZED");
      }),
    },
    databaseHooks: {
      verification: { delete: { before: canDropCode } },
      session: {
        create: {
          // 確かめているあいだにパスキーが消されていれば、外部キーの制約でセッションを作れない
          before: async (session, ctx) => {
            if (ctx?.path !== "/passkey/verify-authentication") return;
            const { response } = verifiedSchema.parse(ctx.body);
            const passkeyId = await adminStore(DB).activePasskeyId(session.userId, response.id);
            if (!passkeyId) throw new APIError("UNAUTHORIZED");
            const current = await currentSession(ctx);
            if (current) await ctx.context.internalAdapter.deleteSession(current.session.token);
            return { data: { ...session, passkeyId } };
          },
        },
      },
    },
  }) satisfies Pick<BetterAuthOptions, "hooks" | "databaseHooks">;

export function createAdminAuth(
  { DB, config, secrets }: AuthBindings,
  executionCtx: Pick<ExecutionContext, "waitUntil">,
  log: Logger,
) {
  const appName = `${config.appName} 管理画面`;
  const sendCode = sendCodeQuietly({ config, secrets }, appName, log);
  const auth = createBetterAuth({
    ...commonOptions({ DB, config, secrets }, executionCtx, "admin"),
    ...adminModels,
    appName,
    basePath: "/admin/api/auth",
    session: {
      ...adminModels.session,
      expiresIn: SESSION_SEC,
      disableSessionRefresh: true,
      freshAge: FRESH_AGE_SEC,
    },
    ...passkeyGuards({ DB, config, secrets }),
    plugins: [
      emailOTP({
        ...CODE_RULES,
        disableSignUp: true,
        sendVerificationOTP: sendCode,
      }),
      passkeyPlugin(config, appName),
      adminTables,
      loginAudit(DB, log.emit, "admin"),
    ],
  });
  return { ...auth, sendCode };
}

export type AdminAuth = ReturnType<typeof createAdminAuth>;
