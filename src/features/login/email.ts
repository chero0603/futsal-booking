// メールアドレスでのログイン（確認コード）
import { Hono } from "hono";
import { maskEmail } from "../../domain/email.ts";
import { mailEnabled, SUSPENDED } from "../../domain/member.ts";
import { SIGNUP_REQUIRED } from "../../domain/signup.ts";
import { checkCode, authHeaders, otpError, redirectWithCookies } from "../../http/auth-response.ts";
import { clearCookie, cookieEmail, setCodeCookie } from "../../http/code-cookies.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { emailLoginForm, otpForm, readForm } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { emailWait, sendLoginCode } from "../../http/send-code.ts";
import { nextOf, toLogin, withNext } from "../../http/session.ts";
import { startSignUp } from "../../http/signup.ts";
import { checkFields, errorOn, type FieldError, FIELDS, pageError } from "../../http/fields.ts";
import { codeBody, type CodeState } from "../../http/views/pages.ts";
import { resendNotice, sendError } from "../../usecases/send-code.ts";
import { loginPage } from "./page.ts";

export const emailLogin = new Hono<AppEnv>();

const OTP_COOKIE = "otp_email";

// 誤りを出した画面（送り先は /login/email）を開き直したとき
emailLogin.get("/login/email", toLogin);

emailLogin.post("/login/email", async (c) => {
  if (!mailEnabled(c.env.config)) return toLogin(c);
  const { email, "cf-turnstile-response": token } = await readForm(c, emailLoginForm);
  const again = (errors: FieldError[]) => loginPage(c, errors, email);
  const invalid = checkFields([FIELDS.email], { email });
  if (invalid.length) return again(invalid);
  if (!(await c.var.verifyTurnstile(token))) {
    return again(pageError("確認が完了しませんでした。もう一度お試しください。"));
  }
  // 少し前に送ったばかりなら送り直さず、そのコードを入力してもらう
  const error = sendError(await sendLoginCode(c, email, "entered"));
  if (error) return again(errorOn("email", error));
  await setCodeCookie(c, OTP_COOKIE, email);
  return c.redirect(withNext("/login/email/code", nextOf(c)));
});

const loginCodePage = async (c: C, email: string, state: CodeState = {}) =>
  render(
    c,
    "認証コードの入力",
    codeBody({
      heading: "認証コードの入力",
      destination: maskEmail(email),
      action: withNext("/login/email/verify", nextOf(c)),
      resendAction: withNext("/login/email/resend", nextOf(c)),
      resendWait: await emailWait(c, email),
      backHref: withNext("/login", nextOf(c)),
      ...state,
    }),
    { status: state.errors?.length ? 400 : 200, resend: true, form: true },
  );

emailLogin.get("/login/email/code", async (c) => {
  const email = await cookieEmail(c, OTP_COOKIE);
  if (!email) return toLogin(c);
  return loginCodePage(c, email);
});

emailLogin.post("/login/email/resend", async (c) => {
  const email = await cookieEmail(c, OTP_COOKIE);
  if (!email) return toLogin(c);
  const r = await sendLoginCode(c, email, "known");
  return loginCodePage(c, email, { errors: pageError(sendError(r)), notice: resendNotice(r) });
});

emailLogin.post("/login/email/verify", async (c) => {
  const email = await cookieEmail(c, OTP_COOKIE);
  if (!email) return toLogin(c);
  const { otp } = await readForm(c, otpForm);
  const invalid = checkFields([FIELDS.otp], { otp });
  if (invalid.length) return loginCodePage(c, email, { errors: invalid, otp });
  const next = nextOf(c);
  const {
    res,
    err: { code },
  } = await checkCode(c, "member", () =>
    c.get("auth").api.signInEmailOTP({ body: { email, otp }, headers: authHeaders(c), asResponse: true }),
  );
  if (!res.ok) {
    // コードは正しく、そのアドレスの会員がいない（Better Auth が会員の作成を止めた）。会員を作らずに新規登録へ進む。
    // 予約の途中なら、登録もせずに、選んだ枠へ進む（docs/booking.md「登録なしの予約」）
    if (code === SIGNUP_REQUIRED) {
      clearCookie(c, OTP_COOKIE);
      await startSignUp(c, { email });
      return c.redirect(next ?? "/signup");
    }
    // 停止中の会員は、どのログイン方法でも同じログイン画面の案内へ戻す
    if (code === SUSPENDED) {
      clearCookie(c, OTP_COOKIE);
      return c.redirect(withNext("/login", next, { error: SUSPENDED }));
    }
    return loginCodePage(c, email, { errors: errorOn("otp", otpError(code)), otp });
  }
  clearCookie(c, OTP_COOKIE);
  return redirectWithCookies(c, next ?? "/mypage", res.headers);
});
