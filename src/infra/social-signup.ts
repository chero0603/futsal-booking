// LINE・Google から戻ったときの新規登録の始まり（docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。
// Better Auth のコールバックが新しい会員を作ろうとした時点（user.validateUserInfo の create-user）で、作らずに、確かめた
// 識別子などを登録の途中の情報として D1 に置き、それを指す Cookie を渡す。Cookie は、コールバックが返す転送
// （errorCallbackURL の ?error=SIGNUP_REQUIRED）に載る。続きは新規登録の画面（src/features/signup）
import type { GenericEndpointContext } from "better-auth";
import type { AppConfig } from "../config.ts";
import { sha256 } from "../domain/hash.ts";
import type { Emit } from "../domain/log.ts";
import { cookieOptions, deviceCookieName } from "../domain/session.ts";
import { SIGNUP_COOKIE_MAX_AGE_SEC, signUpCookieName, socialSignUpData } from "../domain/signup.ts";
import { pushDeviceStore } from "./db/push-devices.ts";
import type { IconStore } from "./icons.ts";
import { signUpStore } from "./db/signups.ts";

/** validateUserInfo が受け取る会員の情報と、プロバイダーのプロフィール */
type Incoming = {
  user: { email?: unknown };
  oauth: { providerId: string; profile?: Record<string, unknown> | undefined };
};

/**
 * 端末の Cookie（値が token）が指す、前の人の、登録の途中の情報と一時画像を消す。登録を完了する処理が先に受け取っていれば、
 * その処理が使うので、どちらも残し、離れたことを知らせる（会員を作れなければ、その処理が消す）
 */
export async function dropSignUp(db: D1Database, icons: IconStore, token: string) {
  const { draftIcon } = await signUpStore(db).leave(await sha256(token));
  if (draftIcon) await icons.remove(draftIcon, true);
}

/** だれもログインしていない端末なら、前の会員の、通知を受け取る設定を外す（src/http/signup.ts の leavePush と同じ）。外せなくても、登録は止めない */
async function leavePush(db: D1Database, config: AppConfig, ctx: GenericEndpointContext, emit: Emit) {
  const device = ctx.getCookie(deviceCookieName(config));
  if (!device) return;
  const login = await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret);
  await pushDeviceStore(db)
    .leaveUnused(await sha256(device), login || null, new Date())
    .catch(() => emit({ event: "push.leave_failed" }));
}

export async function startSocialSignUp(
  db: D1Database,
  config: AppConfig,
  ctx: GenericEndpointContext,
  v: Incoming,
  icons: IconStore,
  emit: Emit,
) {
  const provider = ctx.context.socialProviders.find((p) => p.id === v.oauth.providerId);
  if (!provider || !v.oauth.profile) return;
  // 識別子は Better Auth と同じ関数（accountSubject）で、確かめたトークンのプロフィールから作る。
  // LINE・Google はプロフィールだけを使う（@better-auth/core の social-providers）
  const subject = await provider.accountSubject({ tokens: {}, profile: v.oauth.profile });
  const started = socialSignUpData({
    providerId: provider.id,
    accountId: String(subject),
    email: typeof v.user.email === "string" ? v.user.email : "",
    profile: v.oauth.profile,
  });
  if (!started) return;
  const { data, picture } = started;
  const draftIcon = picture ? await icons.preview(picture) : null;
  if (draftIcon) {
    data.draftIcon = draftIcon;
    data.socialIcon = true;
  }
  const cookie = signUpCookieName(config);
  const { token, draftIcon: unused } = await signUpStore(db).start(data, ctx.getCookie(cookie) ?? undefined);
  await leavePush(db, config, ctx, emit);
  ctx.setCookie(cookie, token, cookieOptions(config, SIGNUP_COOKIE_MAX_AGE_SEC));
  if (unused) await icons.remove(unused, true);
}
