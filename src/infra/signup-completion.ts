// 新規登録の完了: 会員・ログイン方法（LINE・Google のとき）・ログイン状態（セッション）をまとめて作る
// （docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。
// 画面（src/features/signup）が、登録の途中の情報と入力を確かめてから呼ぶ。SERVER_ONLY なので /api/auth では受け付けない。
// 端末の記録は、ほかのログインと同じく src/infra/auth.ts の after フックが行う（最初の端末なので通知しない）
import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { z } from "zod";
import { SIGNUP_ACCOUNT_TAKEN, SIGNUP_EMAIL_TAKEN, SIGNUP_METHOD } from "../domain/signup.ts";

export const SIGNUP_COMPLETE_PATH = "/signup/complete";

/**
 * 画面が確かめて整形した値（確かめたメールアドレスとユーザーネーム）と、LINE・Google で始めたときはそのアカウント
 * （登録の途中の情報にある、Better Auth が確かめた識別子）
 */
const body = z.object({
  username: z.string(),
  email: z.string(),
  account: z.object({ providerId: z.enum(["google", "line"]), accountId: z.string().min(1) }).optional(),
});
type Body = z.infer<typeof body>;
type Account = NonNullable<Body["account"]>;

const accountTaken = () =>
  new APIError("CONFLICT", { code: SIGNUP_ACCOUNT_TAKEN, message: "Account already registered" });

/**
 * 会員を作る。お名前（Better Auth が必ず持つ name も）は、マイページで登録するまで空。
 * 同じメールアドレスの会員がすでにいれば（ほかの端末で先に登録が済んだ、同時に送ったなど）、そう知らせる
 */
async function createMember(ctx: GenericEndpointContext, b: Body) {
  const adapter = ctx.context.internalAdapter;
  try {
    return await adapter.createUser(
      { email: b.email, emailVerified: true, name: "", username: b.username },
      { method: SIGNUP_METHOD },
    );
  } catch (error) {
    if (await adapter.findUserByEmail(b.email)) {
      throw new APIError("CONFLICT", { code: SIGNUP_EMAIL_TAKEN, message: "Email already registered" });
    }
    throw error;
  }
}

/** 作った会員のことを残す。残せなければ、例外で登録も止める（src/infra/review-login.ts の signedUp） */
type SignedUp = (user: { id: string; email: string }, userAgent: string | null | undefined) => Promise<void>;

/**
 * 作った会員を signedUp で残し、LINE・Google のログイン方法を付ける。どちらかができなければ（一意の索引
 * account_providerId_accountId_uidx に、同時に送られて当たったときも）、いま作った会員を消してから知らせる。残すのを先にするのは、続けて失敗して
 * 会員を消せなかったときに、記録の無いまま、LINE・Google でログインできる会員を残さないため。退会とは違うので、アドレスを確かめていないことに
 * 戻してから消し、同じアドレスで登録なしに予約したお客さんの行を残す（DB のトリガー customer_forget）
 */
async function finishMember(
  ctx: GenericEndpointContext,
  user: { id: string; email: string },
  account: Account | undefined,
  signedUp: SignedUp,
) {
  const adapter = ctx.context.internalAdapter;
  try {
    await signedUp(user, ctx.headers?.get("user-agent"));
    if (account) await adapter.createAccount({ userId: user.id, ...account });
  } catch (error) {
    await adapter.updateUser(user.id, { emailVerified: false });
    await adapter.deleteUser(user.id);
    if (account && (await adapter.findAccountByKey(account))) throw accountTaken();
    throw error;
  }
}

export const signUpCompletion = (signedUp: SignedUp) =>
  ({
    id: "signup-completion",
    endpoints: {
      completeSignUp: createAuthEndpoint(
        SIGNUP_COMPLETE_PATH,
        { method: "POST", body, metadata: { SERVER_ONLY: true } },
        async (ctx) => {
          const { account } = ctx.body;
          // 同じ LINE・Google のアカウントの会員がすでにいれば作らない
          if (account && (await ctx.context.internalAdapter.findAccountByKey(account))) throw accountTaken();
          const user = await createMember(ctx, ctx.body);
          await finishMember(ctx, user, account, signedUp);
          const session = await ctx.context.internalAdapter.createSession(user.id);
          await setSessionCookie(ctx, { session, user });
          return ctx.json({ userId: user.id, token: session.token });
        },
      ),
    },
  }) satisfies BetterAuthPlugin;
