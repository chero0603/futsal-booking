// 重要操作の前の本人確認（docs/rules.md「10分ルール」）。入口の requireFresh と続きの操作の保存は src/http/session.ts
import { Hono } from "hono";
import { canUseEmailLogin, providerSchema } from "../../domain/member.ts";
import { isFresh } from "../../domain/session.ts";
import { isCancelled, otpError, redirectUrl, redirectWithCookies, signInWithCode } from "../../http/auth-response.ts";
import type { AppEnv, C, Session } from "../../http/context.ts";
import { otpForm, readForm } from "../../http/forms.ts";
import { inApp } from "../../http/in-app.ts";
import { forgetReopened } from "../../http/opened-by.ts";
import { codePage } from "../../http/pages.ts";
import { render } from "../../http/render.ts";
import { sendLoginCode } from "../../http/send-code.ts";
import { clearIntent, getSession, keepIntent, readIntent, toLogin } from "../../http/session.ts";
import { checkFields, errorOn, pageError, signInOtp } from "../../http/fields.ts";
import { type CodeState, messageBody } from "../../http/views/pages.ts";
import { resendNotice, sendError } from "../../usecases/send-code.ts";
import { reauthBody } from "./views.ts";

export const reauth = new Hono<AppEnv>();

/** その会員が、いま本人確認に使える方法。アプリの中では、メールの確認コードだけ（docs/rules.md「アプリでのログイン」） */
async function reauthMethods(c: C, s: Session) {
  const email = canUseEmailLogin(c.env.config, s.user) ? s.user.email : null;
  if (inApp(c)) return { passkey: false, line: false, google: false, email };
  const enabled = c.env.config.providers;
  const accounts = await c.var.store.accounts.list(s.user.id);
  return {
    passkey: (await c.var.store.passkeys.count(s.user.id)) > 0,
    line: enabled.line && accounts.some((a) => a.providerId === "line"),
    google: enabled.google && accounts.some((a) => a.providerId === "google"),
    email,
  };
}

// クエリのコードで引くので、Object.prototype の名前（constructor など）が当たらないよう Map にする
const REAUTH_ERRORS = new Map(
  Object.entries({
    signup_disabled: "登録されていないアカウントです。この会員に登録済みの方法を選んでください。",
    stale: "本人確認が完了していません。もう一度お試しください。",
  }),
);

function reauthError(code?: string) {
  if (!code) return null;
  if (isCancelled(code)) return "本人確認がキャンセルされました。";
  return REAUTH_ERRORS.get(code) ?? "本人確認ができませんでした。もう一度お試しください。";
}

reauth.get("/reauth", async (c) => {
  const s = await getSession(c);
  if (!s) return toLogin(c);
  const intent = await readIntent(c);
  if (!intent) return c.redirect("/mypage");
  const methods = await reauthMethods(c, s);
  return render(
    c,
    "本人確認",
    reauthBody({
      purpose: intent.purpose,
      ...methods,
      error: reauthError(c.req.query("error")),
    }),
    { passkey: methods.passkey },
  );
});

reauth.get("/reauth/cancel", async (c) => {
  await getSession(c); // 続きの操作を忘れる前に、本人確認の前のログインを終わらせる（コードは通っていたとき）
  clearIntent(c);
  forgetReopened(c);
  return c.redirect("/mypage");
});

reauth.post("/reauth/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  const s = await getSession(c);
  if (!s || !(await readIntent(c))) return c.redirect("/mypage");
  if (!(await reauthMethods(c, s))[provider]) return c.redirect("/reauth");
  const res = await c.get("auth").api.signInSocial({
    // requestSignUp を付けないので、登録されていないアカウントでは会員を作らずエラーになる
    body: {
      provider,
      callbackURL: "/reauth/done",
      errorCallbackURL: "/reauth",
      // LINE の自動ログインを止め、ボタンを押すだけでは通らないようにする
      additionalParams: provider === "line" ? { disable_auto_login: "true" } : undefined,
    },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  const url = await redirectUrl(res);
  if (!url) return c.redirect("/reauth?error=unknown");
  return redirectWithCookies(c, url, res.headers);
});

const CODE_VIEW = {
  title: "本人確認",
  heading: "本人確認コードの入力",
  action: "/reauth/email/verify",
  resendAction: "/reauth/email",
  backHref: "/reauth",
};
const reauthCodePage = (c: C, email: string, state: CodeState) =>
  codePage(c, email, { ...CODE_VIEW, field: signInOtp(c.env.config) }, state);

// 結果を出した画面（アドレスは送り先のまま）を開き直したとき。コードは送らない
for (const path of ["/reauth/email", "/reauth/email/verify"]) reauth.get(path, (c) => c.redirect("/reauth"));

reauth.post("/reauth/email", async (c) => {
  const s = await getSession(c);
  if (!s || !(await readIntent(c))) return c.redirect("/mypage");
  const email = (await reauthMethods(c, s)).email;
  if (!email) return c.redirect("/reauth");
  const r = await sendLoginCode(c, email, "known");
  return reauthCodePage(c, email, {
    errors: pageError(sendError(r)),
    notice: r.kind === "sent" ? "コードを送りました。" : resendNotice(r),
  });
});

reauth.post("/reauth/email/verify", async (c) => {
  const s = await getSession(c);
  const intent = await readIntent(c);
  if (!s || !intent) return c.redirect("/mypage");
  const email = (await reauthMethods(c, s)).email;
  if (!email) return c.redirect("/reauth");
  const { otp } = await readForm(c, otpForm);
  const invalid = checkFields([signInOtp(c.env.config)], { otp });
  if (invalid.length) return reauthCodePage(c, email, { errors: invalid, otp });
  const {
    res,
    err: { code },
  } = await signInWithCode(c, email, otp);
  if (!res.ok) return reauthCodePage(c, email, { errors: errorOn("otp", otpError(code)), otp });
  await keepIntent(c, intent, s);
  return redirectWithCookies(c, "/reauth/done", res.headers);
});

reauth.get("/reauth/done", async (c) => {
  const intent = await readIntent(c);
  const s = await getSession(c);
  if (!s) return toLogin(c);
  if (!intent) return c.redirect("/mypage");
  if (s.user.id !== intent.uid) {
    clearIntent(c);
    return render(
      c,
      "操作を中止しました",
      messageBody({
        heading: "操作を中止しました",
        text: "別の会員情報でログインしたため、操作を中止しました。",
        href: "/mypage",
        link: "マイページへ",
      }),
    );
  }
  if (!isFresh(s.session.createdAt)) return c.redirect("/reauth?error=stale");
  clearIntent(c);
  return c.redirect(intent.ret);
});
