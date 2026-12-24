// サービス管理者と施設のスタッフの、ログイン（メールのコードの送信・入力・再送・照合と、パスキーの API）とログアウト。
// コードを使えない人にも同じ応答（間違えた回数・有効期限を含む）を返し、コードは作るだけで送らない。
// 使える人かどうかを、画面から知らせないため
import { Hono } from "hono";
import type { ActorType } from "../domain/audit.ts";
import { checkCode, otpError, redirectWithCookies } from "./auth-response.ts";
import { clearCookie, cookieEmail, setCodeCookie } from "./code-cookies.ts";
import type { AppEnv, C, Services } from "./context.ts";
import { checkFields, errorOn, type FieldError, FIELDS, pageError } from "./fields.ts";
import { emailLoginForm, otpForm, readForm } from "./forms.ts";
import { codePage } from "./pages.ts";
import { NOTICE_OTP_TYPE, sendCodeTo } from "./send-code.ts";
import type { CodeState } from "./views/pages.ts";
import { resendNotice, sendError } from "../usecases/send-code.ts";

/** ここで使う Better Auth の API（管理者と施設のスタッフで同じ形） */
type CodeApi = Pick<
  Services["adminAuth"]["api"],
  "sendVerificationOTP" | "createVerificationOTP" | "signInEmailOTP" | "checkVerificationOTP" | "signOut"
>;

/** 系統ごとの違い */
type CodeLogin = {
  /**
   * 誰のログインか。パスの頭（例: /admin/login）と、確認コードの計測のロールにし、回数制限の記録での宛先の前と Cookie の
   * 名前にも付ける（同じアドレスの会員のログインとは、分けて数える）
   */
  role: Extract<ActorType, "admin" | "staff">;
  canUseCode: (c: C, email: string) => Promise<boolean>;
  auth: (c: C) => { api: CodeApi; handler: (request: Request) => Promise<Response> };
  loginPage: (c: C, errors?: FieldError[], email?: string) => Promise<Response>;
  /** 照合に通ったあとに進む先。?next が付いていれば、コードの入力の画面まで引き継ぐ（受け付けるパスは、ここで確かめる） */
  done: (c: C) => string;
};

/** コードを送る。使えない人の分（allowed が false）は、ログインに使えない種類のコードを作るだけで送らない */
const send = (api: CodeApi, email: string, allowed: boolean): Promise<unknown> =>
  allowed
    ? api.sendVerificationOTP({ body: { email, type: "sign-in" } })
    : api.createVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE } });

const verify = (c: C, api: CodeApi, email: string, otp: string, allowed: boolean): Promise<Response> =>
  allowed
    ? api.signInEmailOTP({ body: { email, otp }, headers: c.req.raw.headers, asResponse: true })
    : api.checkVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE, otp }, asResponse: true });

export function codeLogin(o: CodeLogin) {
  const routes = new Hono<AppEnv>();
  const login = `/${o.role}/login`;
  const cookie = `${o.role}_otp_email`;
  const linkTo = (c: C, path: string) => (c.req.query("next") ? `${login}${path}?next=${o.done(c)}` : login + path);
  const sendCode = (c: C, email: string) =>
    sendCodeTo(c, email, "known", async () => send(o.auth(c).api, email, await o.canUseCode(c, email)), o.role);
  const loginCodePage = (c: C, email: string, state?: CodeState) => {
    const paths = { action: linkTo(c, "/verify"), resendAction: linkTo(c, "/resend"), backHref: linkTo(c, "") };
    return codePage(c, email, { heading: "認証コードの入力", role: o.role, ...paths }, state);
  };

  routes.get(login, (c) => o.loginPage(c));

  routes.post(login, async (c) => {
    const { email, "cf-turnstile-response": token } = await readForm(c, emailLoginForm);
    const invalid = checkFields([FIELDS.email], { email });
    if (invalid.length) return o.loginPage(c, invalid, email);
    if (!(await c.var.verifyTurnstile(token)))
      return o.loginPage(c, pageError("確認が完了しませんでした。もう一度お試しください。"), email);
    const error = sendError(await sendCode(c, email));
    if (error) return o.loginPage(c, errorOn("email", error), email);
    await setCodeCookie(c, cookie, email);
    return c.redirect(linkTo(c, "/code"));
  });

  routes.get(`${login}/code`, async (c) => {
    const email = await cookieEmail(c, cookie);
    return email ? loginCodePage(c, email) : c.redirect(linkTo(c, ""));
  });

  routes.post(`${login}/resend`, async (c) => {
    const email = await cookieEmail(c, cookie);
    if (!email) return c.redirect(linkTo(c, ""));
    const result = await sendCode(c, email);
    return loginCodePage(c, email, { errors: pageError(sendError(result)), notice: resendNotice(result) });
  });

  routes.post(`${login}/verify`, async (c) => {
    const email = await cookieEmail(c, cookie);
    if (!email) return c.redirect(linkTo(c, ""));
    const { otp } = await readForm(c, otpForm);
    const invalid = checkFields([FIELDS.otp], { otp });
    if (invalid.length) return loginCodePage(c, email, { errors: invalid, otp });
    const allowed = await o.canUseCode(c, email);
    const { res, err } = await checkCode(c, o.role, () => verify(c, o.auth(c).api, email, otp, allowed));
    if (!allowed || !res.ok) {
      const code = res.ok || err.code === "USER_NOT_FOUND" ? "INVALID_OTP" : err.code;
      return loginCodePage(c, email, { errors: errorOn("otp", otpError(code)), otp });
    }
    clearCookie(c, cookie);
    return redirectWithCookies(c, o.done(c), res.headers);
  });

  // 開けるのは、パスキーの登録とログインに使う API だけ。ほかの Better Auth の API は、画面の処理からだけ呼ぶ
  routes.on(
    ["GET", "POST"],
    `/${o.role}/api/auth/passkey/:operation{generate-register-options|verify-registration|generate-authenticate-options|verify-authentication}`,
    (c) => o.auth(c).handler(c.req.raw),
  );

  routes.post(`/${o.role}/logout`, async (c) => {
    const res = await o.auth(c).api.signOut({ headers: c.req.raw.headers, asResponse: true });
    return redirectWithCookies(c, login, res.headers);
  });
  return routes;
}
