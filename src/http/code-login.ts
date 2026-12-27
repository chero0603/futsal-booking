// サービス管理者と施設のスタッフの、ログイン（メールのコードの送信・入力・再送・照合と、パスキーの API）とログアウト。
// コードを使えない人にも同じ応答を返し、コードは作るだけで送らない。使える人かどうかを、画面から知らせないため。
// アドレスを受け取ってコードを送る所（startCode）は、会員のログインでも使う
import { Hono } from "hono";
import type { ActorType } from "../domain/audit.ts";
import { checkCode, redirectWithCookies } from "./auth-response.ts";
import { clearCookie, cookieEmail, setCodeCookie } from "./code-cookies.ts";
import type { AppEnv, C, Services } from "./context.ts";
import { checkFields, errorOn, type FieldError, FIELDS, pageError } from "./fields.ts";
import { emailLoginForm, otpForm, readForm } from "./forms.ts";
import { codePage } from "./pages.ts";
import { render } from "./render.ts";
import { NOTICE_OTP_TYPE, sendCodeTo } from "./send-code.ts";
import type { Html } from "./views/layout.ts";
import type { CodeRequest, CodeState } from "./views/pages.ts";
import { resendNotice, sendError, type SendResult } from "../usecases/send-code.ts";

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
  /** ログイン中の人を読む。コードを入力する画面のフォームに、その人の印を付けるため（src/http/opened-by.ts の readerMark） */
  session: (c: C) => Promise<unknown>;
  /** ログインの画面。turnstile は、コードを送るフォームがあるか。ログイン中の人は、この中で読む */
  loginPage: (c: C, request: CodeRequest) => Promise<{ title: string; body: Html; turnstile: boolean }>;
  /** 照合に通ったあとに進む先。?next が付いていれば、コードの入力の画面まで引き継ぐ（受け付けるパスは、ここで確かめる） */
  done: (c: C) => string;
};

/**
 * コードが通らなかったときの文。違う・間違えすぎ・期限切れを分けない。分けると、本人がコードを使い終わった後や、招待が切れた後に、残っている
 * コードが使えないアドレスと違うので、アドレスを入れただけの人に、コードを使えるアドレスだと分かる
 */
const REFUSED =
  "コードが違うか、使えなくなっています。入れ直しても進めないときは、コードを再送してください。使えるのは5分以内で、3回間違えると使えなくなります。";

/** コードを送る。使えない人の分（allowed が false）は、ログインに使えない種類のコードを作るだけで送らない */
const send = (api: CodeApi, email: string, allowed: boolean): Promise<unknown> =>
  allowed
    ? api.sendVerificationOTP({ body: { email, type: "sign-in" } })
    : api.createVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE } });

const verify = (c: C, api: CodeApi, email: string, otp: string, allowed: boolean): Promise<Response> =>
  allowed
    ? api.signInEmailOTP({ body: { email, otp }, headers: c.req.raw.headers, asResponse: true })
    : api.checkVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE, otp }, asResponse: true });

/**
 * 送られたアドレスと Turnstile を確かめ、send でコードを送る。送れば、アドレスを cookie に覚えて next（コードの入力の画面）へ進み、
 * 誤りがあるか送れなければ、page（アドレスの入力の画面）を出し直す
 */
export async function startCode(
  c: C,
  v: {
    cookie: string;
    next: string;
    page: (c: C, errors: FieldError[], email: string) => Response | Promise<Response>;
    send: (email: string) => Promise<SendResult>;
  },
) {
  const { email, "cf-turnstile-response": token } = await readForm(c, emailLoginForm);
  const invalid = checkFields([FIELDS.email], { email });
  if (invalid.length) return v.page(c, invalid, email);
  if (!(await c.var.verifyTurnstile(token)))
    return v.page(c, pageError("確認が完了しませんでした。もう一度お試しください。"), email);
  const error = sendError(await v.send(email));
  if (error) return v.page(c, errorOn("email", error), email);
  await setCodeCookie(c, v.cookie, email);
  return c.redirect(v.next);
}

export function codeLogin(o: CodeLogin) {
  const routes = new Hono<AppEnv>();
  const login = `/${o.role}/login`;
  const cookie = `${o.role}_otp_email`;
  const linkTo = (c: C, path: string) => (c.req.query("next") ? `${login}${path}?next=${o.done(c)}` : login + path);
  const sendCode = (c: C, email: string) =>
    sendCodeTo(c, email, "known", async () => send(o.auth(c).api, email, await o.canUseCode(c, email)), o.role);
  const loginPage = async (c: C, errors: FieldError[] = [], email = "") => {
    const { turnstileSiteKey } = c.env.config;
    const { title, body, turnstile } = await o.loginPage(c, { email, errors, turnstileSiteKey });
    return render(c, title, body, {
      turnstile: turnstile && Boolean(turnstileSiteKey),
      passkey: true,
      form: true,
      status: errors.length ? 400 : 200,
    });
  };
  const loginCodePage = async (c: C, email: string, state?: CodeState) => {
    await o.session(c);
    const paths = { action: linkTo(c, "/verify"), resendAction: linkTo(c, "/resend"), backHref: linkTo(c, "") };
    return codePage(c, email, { heading: "認証コードの入力", role: o.role, ...paths }, state);
  };

  routes.get(login, (c) => loginPage(c));

  routes.post(login, (c) =>
    startCode(c, { cookie, next: linkTo(c, "/code"), page: loginPage, send: (email) => sendCode(c, email) }),
  );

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
    // 再送の間隔は、合った後も解かない（待ち秒数は、アドレスを入れただけの人にも見えるので、解くと、コードを使えるアドレスだと分かる）
    const { res } = await checkCode(c, o.role, null, () => verify(c, o.auth(c).api, email, otp, allowed));
    if (!allowed || !res.ok) return loginCodePage(c, email, { errors: errorOn("otp", REFUSED), otp });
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
