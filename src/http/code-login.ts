// サービス管理者と施設のスタッフの、ログイン（メールのコードの送信・入力・再送・照合と、パスキーの API）とログアウト。
// コードを使えない人にも同じ応答を返し、コードは作るだけで送らない。使える人かどうかを、画面から知らせないため。
// アドレスを受け取ってコードを送る所（startCode）は、会員のログインでも使う
import { Hono } from "hono";
import type { ActorType } from "../domain/audit.ts";
import { checkCode, CODE_REFUSED, redirectWithCookies, refuseUnsent, refuseWrong } from "./auth-response.ts";
import { clearCookie, cookieEmail, setCodeCookie } from "./code-cookies.ts";
import type { AppEnv, C, Services } from "./context.ts";
import { checkFields, errorOn, type FieldError, FIELDS, pageError } from "./fields.ts";
import { emailLoginForm, otpForm, readForm } from "./forms.ts";
import { codePage, codePath } from "./pages.ts";
import { PASSKEY_API, passkeyResponse } from "./passkey-api.ts";
import { render } from "./render.ts";
import { NOTICE_OTP_TYPE, sendCodeTo } from "./send-code.ts";
import type { Html } from "./views/layout.ts";
import type { CodeRequest, CodeState } from "./views/pages.ts";
import { resendNotice, sendError, type SendResult } from "../usecases/send-code.ts";

/** ここで使う Better Auth の API（管理者と施設のスタッフで同じ形） */
type CodeApi = Pick<Services["adminAuth"]["api"], "signInEmailOTP" | "signOut">;

/** 系統ごとの違い */
type CodeLogin = {
  /**
   * 誰のログインか。パスの頭（例: /admin/login）と、確認コードの計測のロールにし、回数制限の記録での宛先の前と Cookie の
   * 名前にも付ける（同じアドレスの会員のログインとは、分けて数える）
   */
  role: Extract<ActorType, "admin" | "staff">;
  canUseCode: (c: C, email: string) => Promise<boolean>;
  auth: (c: C) => Pick<Services["adminAuth"], "handler" | "sendCode"> & { api: CodeApi };
  /** ログイン中の人を読む。コードを入力する画面のフォームに、その人の印を付けるため（src/http/opened-by.ts の readerMark） */
  session: (c: C) => Promise<unknown>;
  /** ログインの画面。turnstile は、コードを送るフォームがあるか。ログイン中の人は、この中で読む */
  loginPage: (c: C, request: CodeRequest) => Promise<{ title: string; body: Html; turnstile: boolean }>;
  /** 照合に通ったあとに進む先。?next が付いていれば、コードの入力の画面まで引き継ぐ（受け付けるパスは、ここで確かめる） */
  done: (c: C) => string;
};

/**
 * コードを作り、使える人にだけ送る（応答の後に続く）。使えない人の分は、ログインに使えない種類にする。D1 への問い合わせの数と、それぞれが書く行の数は、
 * 使える人でもそうでなくても、前のコードが残っていてもいなくても同じ（違うと、応答の時間の差から、コードを使えるアドレスだと分かる）
 */
async function send(c: C, o: CodeLogin, email: string) {
  const allowed = await o.canUseCode(c, email);
  const otp = await c.var.store.codes.issue(allowed ? "sign-in" : NOTICE_OTP_TYPE, email, o.role);
  if (allowed) c.executionCtx.waitUntil(o.auth(c).sendCode({ email, otp, type: "sign-in" }));
}

/** コードを確かめる。違うコードは、使える人でもそうでなくても、同じ 1 回の問い合わせで数えて断る。合ったときだけ、Better Auth でログインさせる */
async function verify(c: C, o: CodeLogin, email: string, otp: string, allowed: boolean): Promise<Response> {
  if (!allowed) return refuseUnsent(c, email, otp, o.role);
  const refused = await refuseWrong(c, "sign-in", email, otp, o.role);
  if (refused) return refused;
  return o.auth(c).api.signInEmailOTP({ body: { email, otp }, headers: c.req.raw.headers, asResponse: true });
}

/**
 * 送られたアドレスと Turnstile を確かめ、send でコードを送る。送れば（間隔の途中で、送らなかったときも）、アドレスを cookie に覚えて
 * next（コードの入力の画面）へ進み、誤りがあるか送れなければ、page（アドレスの入力の画面）を出し直す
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
  const result = await v.send(email);
  const error = sendError(result);
  if (error) return v.page(c, errorOn("email", error), email);
  await setCodeCookie(c, v.cookie, email);
  return c.redirect(codePath(v.next, result));
}

export function codeLogin(o: CodeLogin) {
  const routes = new Hono<AppEnv>();
  const login = `/${o.role}/login`;
  const cookie = `${o.role}_otp_email`;
  const linkTo = (c: C, path: string) => (c.req.query("next") ? `${login}${path}?next=${o.done(c)}` : login + path);
  const sendCode = (c: C, email: string) => sendCodeTo(c, email, "known", () => send(c, o, email), o.role);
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

  // 結果を出した画面（アドレスは送り先のまま）を開き直したとき。コードは送らず、使えるアドレスかどうかで行き先を変えない
  for (const path of ["/resend", "/verify"]) routes.get(login + path, (c) => c.redirect(linkTo(c, "/code")));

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
    const { res } = await checkCode(c, o.role, null, () => verify(c, o, email, otp, allowed));
    if (!allowed || !res.ok) return loginCodePage(c, email, { errors: errorOn("otp", CODE_REFUSED), otp });
    clearCookie(c, cookie);
    return redirectWithCookies(c, o.done(c), res.headers);
  });

  // 開けるのは、パスキーの登録とログインに使う API だけ。ほかの Better Auth の API は、画面の処理からだけ呼ぶ
  routes.on(["GET", "POST"], `/${o.role}${PASSKEY_API}`, async (c) =>
    passkeyResponse(c, await o.auth(c).handler(c.req.raw)),
  );

  routes.post(`/${o.role}/logout`, async (c) => {
    const res = await o.auth(c).api.signOut({ headers: c.req.raw.headers, asResponse: true });
    return redirectWithCookies(c, login, res.headers);
  });
  return routes;
}
