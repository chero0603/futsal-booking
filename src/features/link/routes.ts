// ログイン方法（LINE・Google）の追加・解除
import { Hono } from "hono";
import { memberChangedMail } from "../../domain/mail.ts";
import { canRemove, canUseEmailLogin, isGmail, providerSchema } from "../../domain/member.ts";
import { formatJst } from "../../domain/ua.ts";
import { recordOwnAction } from "../../http/actor.ts";
import { redirectUrl, redirectWithCookies } from "../../http/auth-response.ts";
import type { AppEnv, C, Session } from "../../http/context.ts";
import { isOtherMember, reopen, switchedNotice, whose } from "../../http/opened-by.ts";
import { render } from "../../http/render.ts";
import { requireFresh } from "../../http/session.ts";
import { confirmBody } from "../../http/views/pages.ts";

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

link.get("/unlink/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  const s = await requireFresh(c, `/unlink/${provider}`, `${PROVIDER_NAME[provider]}の解除`);
  if (s instanceof Response) return s;
  return render(
    c,
    `${PROVIDER_NAME[provider]}を解除する`,
    confirmBody({
      heading: `${PROVIDER_NAME[provider]}を解除する`,
      notice: await switchedNotice(c),
      lines: unlinkLines(c, provider, s),
      action: `/unlink/${provider}`,
      member: s.user.id,
      button: "解除する",
      danger: true,
    }),
  );
});

link.post("/unlink/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  if (await isOtherMember(c)) return reopen(c, `/unlink/${provider}`);
  const s = await requireFresh(c, `/unlink/${provider}`, `${PROVIDER_NAME[provider]}の解除`);
  if (s instanceof Response) return s;
  const { config } = c.env;
  const { accounts } = c.var.store;
  if (!canRemove(config, s.user, await accounts.list(s.user.id), provider)) return c.redirect("/mypage");
  const now = new Date();
  const mail = canUseEmailLogin(config, s.user)
    ? memberChangedMail(config, s.user.email, formatJst(now), "ログイン方法")
    : null;
  if (!(await accounts.unlink(s.user.id, provider, mail, now))) return c.redirect("/mypage");
  c.var.sendQueuedMails();
  await recordOwnAction(c, `account.unlink_${provider}`, s.user.id);
  return c.redirect("/mypage?done=unlinked");
});
