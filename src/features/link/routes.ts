// ログイン方法（LINE・Google）の追加・解除。LINE の解除では、先に、LINE に出した許可を取り消す（src/http/line-permission.ts）
import { Hono } from "hono";
import { isLeft } from "../../domain/line-permission.ts";
import { canRemove, providerSchema } from "../../domain/member.ts";
import { redirectUrl, redirectWithCookies } from "../../http/auth-response.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { sentValues } from "../../http/forms.ts";
import {
  forgetRevoked,
  goToLine,
  loadLinePermission,
  returnTo,
  revokeAction,
  revokeFailure,
} from "../../http/line-permission.ts";
import { loadAccounts } from "../../http/member.ts";
import { isOtherMember, isRefused, reopen, switchedNotice, whose } from "../../http/opened-by.ts";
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

/** LINE に出した許可を、どうするか。Google は、いつも、このサービスの側だけを解除する */
const permissionOf = async (c: C, provider: keyof typeof PROVIDER_NAME, userId: string) =>
  provider === "line" ? loadLinePermission(c, userId) : "none";

link.get("/unlink/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  if (isRefused(c)) return reopen(c, `/unlink/${provider}`);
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
    canRemove(c.env.config, user, await loadAccounts(c), "line"),
  ),
);

link.post("/unlink/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  if (await isOtherMember(c)) return reopen(c, `/unlink/${provider}`);
  const s = await requireFresh(c, `/unlink/${provider}`, `${PROVIDER_NAME[provider]}の解除`);
  if (s instanceof Response) return s;
  const accounts = await loadAccounts(c);
  const targets = accounts.filter((a) => a.providerId === provider);
  const { line } = await sentValues(c);
  // 続けて 2 回押すと、先の要求が外していることがある。画面に出るのは後の応答だけなので、LINE に許可が残ることは、画面からも送る
  const alreadyGone = () => c.redirect(isLeft(line) ? "/mypage?done=unlinked-line" : "/mypage");
  if (!targets.length) return alreadyGone();
  if (!canRemove(c.env.config, s.user, accounts, provider)) return c.redirect("/mypage");
  const permission = await permissionOf(c, provider, s.user.id);
  // 2 つ以上あれば、すべて外す。1 つずつ外すと、LINE の許可を取り消していない方だけが外れることがある
  let isRemoved = false;
  for (const { id } of targets) {
    const res = await c.get("auth").api.unlinkAccount({
      body: { accountId: id },
      headers: c.req.raw.headers,
      asResponse: true,
    });
    isRemoved ||= res.ok;
  }
  if (!isRemoved) return alreadyGone();
  forgetRevoked(c);
  return c.redirect(`/mypage?done=${isLeft(permission) ? "unlinked-line" : "unlinked"}`);
});
