// メールアドレスでのログイン（確認コード）
import { Hono } from "hono";
import { mailEnabled, SUSPENDED } from "../../domain/member.ts";
import { cookieOptions } from "../../domain/session.ts";
import { SIGNUP_REQUIRED } from "../../domain/signup.ts";
import { CODE_REFUSED, redirectWithCookies, signInWithCode } from "../../http/auth-response.ts";
import { clearCookie, cookieEmail } from "../../http/code-cookies.ts";
import { startCode } from "../../http/code-login.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { otpForm, readForm } from "../../http/forms.ts";
import { codePage } from "../../http/pages.ts";
import { render } from "../../http/render.ts";
import { sendLoginCode } from "../../http/send-code.ts";
import { nextOf, toLogin, withNext } from "../../http/session.ts";
import { startSignUp } from "../../http/signup.ts";
import { checkFields, errorOn, pageError, signInOtp } from "../../http/fields.ts";
import { type CodeState, messageBody } from "../../http/views/pages.ts";
import { resendNotice, sendError } from "../../usecases/send-code.ts";
import { loginPage } from "./page.ts";

export const emailLogin = new Hono<AppEnv>();

const OTP_COOKIE = "otp_email";
/** コードで本人を確かめ終わったら、アドレスの代わりに 1 時間入れておく印（コードを入れる画面を、開き直したときのため） */
const CONFIRMED = "confirmed";
const confirm = (c: C) => c.var.cookies.set(c, OTP_COOKIE, CONFIRMED, cookieOptions(c.env.config, 60 * 60));

// 誤りを出した画面（送り先は /login/email）を開き直したとき
emailLogin.get("/login/email", toLogin);

emailLogin.post("/login/email", async (c) => {
  if (!mailEnabled(c.env.config)) return toLogin(c);
  return startCode(c, {
    cookie: OTP_COOKIE,
    next: withNext("/login/email/code", nextOf(c)),
    page: loginPage,
    // 少し前に送ったばかりなら送り直さず、そのコードを入力してもらう
    send: (email) => sendLoginCode(c, email, "entered"),
  });
});

const loginCodePage = (c: C, email: string, state?: CodeState) => {
  const linkTo = (path: string) => withNext(path, nextOf(c));
  const paths = {
    action: linkTo("/login/email/verify"),
    resendAction: linkTo("/login/email/resend"),
    backHref: linkTo("/login"),
  };
  return codePage(c, email, { heading: "認証コードの入力", field: signInOtp(c.env.config), ...paths }, state);
};

// 結果を出した画面（アドレスは送り先のまま）を開き直したとき。コードは送らない。行き先は、会員のアドレスかどうかでも、アドレスを覚えているか
// でも変えず、移った先の画面に任せる
for (const path of ["/login/email/resend", "/login/email/verify"])
  emailLogin.get(path, (c) => c.redirect(withNext("/login/email/code", nextOf(c))));

emailLogin.get("/login/email/code", async (c) => {
  const email = await cookieEmail(c, OTP_COOKIE);
  if (email) return loginCodePage(c, email);
  // 送ってから 10 分を過ぎた。前に確かめた、別のアドレスのまま進まないように、アドレスを入れる所からやり直してもらう
  if ((await c.var.cookies.get(c, OTP_COOKIE)) !== CONFIRMED) return toLogin(c);
  // ほかのタブで確かめたか、「戻る」で戻ってきた。どちらかは、ブラウザだけが知っている（src/client/confirmed.client.js）
  const text = "このまま続けられます。";
  const body = { heading: "確認は済んでいます", text, href: nextOf(c) ?? "/mypage", link: "次へ進む" };
  return render(c, body.heading, messageBody(body), { confirmed: true });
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
  const invalid = checkFields([signInOtp(c.env.config)], { otp });
  if (invalid.length) return loginCodePage(c, email, { errors: invalid, otp });
  const next = nextOf(c);
  const {
    res,
    err: { code },
  } = await signInWithCode(c, email, otp);
  if (!res.ok) {
    // コードは正しく、そのアドレスの会員がいない（Better Auth が会員の作成を止めた）。会員を作らずに新規登録へ進む。
    // 予約の途中なら、登録もせずに、選んだ枠へ進む（docs/booking.md「登録なしの予約」）
    if (code === SIGNUP_REQUIRED) {
      await confirm(c);
      await startSignUp(c, { email });
      return c.redirect(next ?? "/signup");
    }
    // 停止中の会員は、どのログイン方法でも同じログイン画面の案内へ戻す
    if (code === SUSPENDED) {
      clearCookie(c, OTP_COOKIE);
      return c.redirect(withNext("/login", next, { error: SUSPENDED }));
    }
    return loginCodePage(c, email, { errors: errorOn("otp", CODE_REFUSED), otp });
  }
  await confirm(c);
  return redirectWithCookies(c, next ?? "/mypage", res.headers);
});
