// ログイン方法（LINE・Google）の追加・解除。LINE の解除では、先に、LINE に出した許可を取り消す（src/http/line-permission.ts）
import { Hono } from "hono";
import { isLeft } from "../../domain/line-permission.ts";
import { memberChangedMail } from "../../domain/mail.ts";
import { canRemove, canUseEmailLogin, isGmail, othersToKeep, providerSchema } from "../../domain/member.ts";
import { formatJst } from "../../domain/ua.ts";
import { recordOwnAction } from "../../http/actor.ts";
import { redirectUrl, redirectWithCookies } from "../../http/auth-response.ts";
import type { AppEnv, C, Session } from "../../http/context.ts";
import { sentValues } from "../../http/forms.ts";
import {
  forgetRevoked,
  goToLine,
  loadLinePermission,
  returnTo,
  revokeAction,
  revokeFailure,
} from "../../http/line-permission.ts";
import { isOtherMember, reopen, switchedNotice, whose } from "../../http/opened-by.ts";
import { render } from "../../http/render.ts";
import { requireFresh } from "../../http/session.ts";
import { confirmBody } from "../../http/views/pages.ts";
import { unlinkBody } from "./views.ts";

export const link = new Hono<AppEnv>();

const PROVIDER_NAME = { line: "LINE", google: "Google" } as const;

link.get("/link/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  if (!c.env.config.providers[provider]) return c.redirect("/mypage");
  const s = await requireFresh(c, `/link/${provider}`, `${PROVIDER_NAME[provider]}の登録`);
  if (s instanceof Response) return s;
  return render(
    c,
    `${PROVIDER_NAME[provider]}を登録する`,
    confirmBody({
      heading: `${PROVIDER_NAME[provider]}を登録する`,
      notice: await switchedNotice(c),
      whose: whose(s.user),
      lines: [
        `${PROVIDER_NAME[provider]}の画面に移動します。登録すると、次回から${PROVIDER_NAME[provider]}でもログインできます。`,
      ],
      action: `/link/${provider}`,
      member: s.user.id,
      button: `${PROVIDER_NAME[provider]}の画面へ進む`,
    }),
  );
});

link.post("/link/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  if (!c.env.config.providers[provider]) return c.redirect("/mypage");
  // LINE・Google の画面に移った後で会員が替わったときは、Better Auth が断る
  if (await isOtherMember(c)) return reopen(c, `/link/${provider}`);
  const s = await requireFresh(c, `/link/${provider}`, `${PROVIDER_NAME[provider]}の登録`);
  if (s instanceof Response) return s;
  const res = await c.get("auth").api.linkSocialAccount({
    body: { provider, callbackURL: "/mypage?done=linked", errorCallbackURL: "/mypage" },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  const url = await redirectUrl(res);
  if (!url) return c.redirect("/mypage?error=unable_to_link_account");
  return redirectWithCookies(c, url, res.headers);
});

/**
 * 解除の画面の文。会員のアドレスが Gmail なら、同じアドレスの Google でログインすると、自動でまたつながる。Google Workspace のアドレスでも
 * つながるが、アドレスからは見分けられないので、ログインできなくなるとも、また登録されるとも書かない
 */
function unlinkLines(c: C, provider: "line" | "google", { user }: Session) {
  const other = "ほかの登録済みの方法でログインしてください。";
  if (provider === "line") return [`解除すると、LINEではログインできなくなります。${other}`];
  const isRelinked = c.env.config.providers.google && user.emailVerified && isGmail(user.email);
  return [
    `解除すると、Googleの登録が外れます。${other}`,
    ...(isRelinked ? ["ただし、会員情報と同じメールアドレスのGoogleでログインすると、自動でまた登録されます。"] : []),
  ];
}

/** LINE に出した許可を、どうするか。Google は、いつも、このサービスの側だけを解除する */
const permissionOf = async (c: C, provider: keyof typeof PROVIDER_NAME, userId: string) =>
  provider === "line" ? loadLinePermission(c, userId) : "none";

link.get("/unlink/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  const s = await requireFresh(
    c,
    provider === "line" ? returnTo(c, "/unlink/line") : "/unlink/google",
    `${PROVIDER_NAME[provider]}の解除`,
  );
  if (s instanceof Response) return s;
  const permission = await permissionOf(c, provider, s.user.id);
  return render(
    c,
    `${PROVIDER_NAME[provider]}を解除する`,
    unlinkBody({
      name: PROVIDER_NAME[provider],
      notice: (await switchedNotice(c)) ?? revokeFailure(c, permission),
      lines: unlinkLines(c, provider, s),
      permission,
      action: `/unlink/${provider}`,
      revokeAction: revokeAction(c, "/unlink/line"),
      member: s.user.id,
    }),
  );
});

// 最後のログイン方法なら、解除できないので、許可も取り消さない
link.post("/unlink/line/revoke", (c) =>
  goToLine(c, "/unlink/line", "LINEの解除", async ({ user }) =>
    canRemove(c.env.config, user, await c.var.store.accounts.list(user.id), "line"),
  ),
);

link.post("/unlink/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  if (await isOtherMember(c)) return reopen(c, `/unlink/${provider}`);
  const s = await requireFresh(c, `/unlink/${provider}`, `${PROVIDER_NAME[provider]}の解除`);
  if (s instanceof Response) return s;
  const { config } = c.env;
  const { accounts } = c.var.store;
  if (!canRemove(config, s.user, await accounts.list(s.user.id), provider)) return c.redirect("/mypage");
  const permission = await permissionOf(c, provider, s.user.id);
  const now = new Date();
  const mail = canUseEmailLogin(config, s.user)
    ? memberChangedMail(config, s.user.email, formatJst(now), "ログイン方法")
    : null;
  if (!(await accounts.unlink(s.user.id, provider, othersToKeep(config, s.user, provider), mail, now))) {
    // 続けて 2 回押すと、先の要求が外していることがある。画面に出るのは後の応答だけなので、LINE に許可が残ることは、画面からも送る。まだ残って
    // いれば、ほかのログイン方法の解除が先に済み、これが最後の 1 つになったので、外していない（解除したとは知らせない）
    const isLinked = (await accounts.list(s.user.id)).some(({ providerId }) => providerId === provider);
    const isLineLeft = !isLinked && isLeft((await sentValues(c))["line"]);
    return c.redirect(isLineLeft ? "/mypage?done=unlinked-line" : "/mypage");
  }
  c.var.sendQueuedMails();
  await recordOwnAction(c, `account.unlink_${provider}`, s.user.id);
  forgetRevoked(c);
  return c.redirect(`/mypage?done=${isLeft(permission) ? "unlinked-line" : "unlinked"}`);
});
