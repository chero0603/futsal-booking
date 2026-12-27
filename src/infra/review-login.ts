// ストアの審査用のログイン（docs/rules.md「ストアの審査用のログイン」）。決めた 1 つのアドレスだけ、メールを送らず、決めたコードで確かめ、
// 使ったことを残す。回数の制限と有効期限は、ほかのアドレスと同じにかかる。照合も同じだが、3 回間違えた後に合ったときだけは、違うコードと
// 同じに断る（src/infra/db/codes.ts の refusal と、src/http/auth-response.ts の signInWithCode）。会員の認証（auth.ts）だけで使う
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, isAPIError } from "better-auth/api";
import { z } from "zod";
import type { Secrets } from "../config.ts";
import type { Actor } from "../domain/audit.ts";
import { isReviewCode } from "../domain/fields.ts";
import { SIGNUP_REQUIRED } from "../domain/signup.ts";
import { deviceLabel } from "../domain/ua.ts";
import { confirmReviewer, recordReviewerSignUp } from "./db/reviewers.ts";

const signInBody = z.object({ email: z.string().toLowerCase(), otp: z.string() });

/** review が無ければ、何もしない */
export function reviewLogin(DB: D1Database, review: Secrets["review"]) {
  /** 審査用のアドレスに使うコード。ほかのアドレスと、ログイン（登録の確認と本人確認も同じ種類）のほかでは undefined */
  const codeFor = ({ email, type }: { email: string; type: string }) =>
    review && type === "sign-in" && email === review.email ? review.code : undefined;

  /**
   * 審査用のコードで確かめたことを残す。残せなければ、例外でログインも止める（ふつうの会員として予約できてしまうため）。設定のアドレスとは
   * 比べず、通ったコードの長さで見分ける。設定を替える前に送ったコードも、期限までは通るため（メールで届くコードは 6 桁）
   */
  const confirmed = createAuthMiddleware(async (ctx) => {
    const { email, otp } = signInBody.parse(ctx.body);
    if (!isReviewCode(otp)) return;
    const { returned, newSession } = ctx.context;
    // 会員のいないアドレスなら、コードは正しくても、会員を作る前で止まる（src/domain/signup.ts）
    const isNew = isAPIError(returned) && returned.body?.code === SIGNUP_REQUIRED;
    if (!newSession && !isNew) return;
    const device = deviceLabel(ctx.headers?.get("user-agent"));
    const actor: Actor = newSession
      ? { type: "member", id: newSession.user.id, device }
      : { type: "guest", id: "", device };
    await confirmReviewer(DB, email, actor);
  });

  /** 会員登録を終えた人が、審査用のコードで確かめた人なら残す。設定とは比べない（値を消した後も、確かめてから 1 時間は登録に進めるため） */
  const signedUp = async (user: { id: string; email: string }, userAgent: string | null | undefined) => {
    await recordReviewerSignUp(DB, user.email, { type: "member", id: user.id, device: deviceLabel(userAgent) });
  };

  return {
    codeFor,
    signedUp,
    plugin: {
      id: "review-login",
      hooks: { after: [{ matcher: ({ path }) => path === "/sign-in/email-otp", handler: confirmed }] },
    } satisfies BetterAuthPlugin,
  };
}
