// ログイン・会員登録の画面（/login）。GET（routes.ts）と、メールアドレスの入力に誤りがあったとき（email.ts）に出す
import { mailEnabled, SUSPENDED } from "../../domain/member.ts";
import { loginError } from "../../http/auth-response.ts";
import type { C } from "../../http/context.ts";
import type { FieldError } from "../../http/fields.ts";
import { render } from "../../http/render.ts";
import { nextOf, withNext } from "../../http/session.ts";
import { loginBody } from "./views.ts";

/** 退会・登録の取り消しのあとの案内（?done=） */
const DONE_NOTICES = new Map(
  Object.entries({
    deleted: "退会しました。ご利用ありがとうございました。",
    signup_cancelled: "会員登録をやめました。入力した内容は保存していません。",
  }),
);

export function loginPage(c: C, errors: FieldError[] = [], address = "") {
  const { config } = c.env;
  const error = c.req.query("error");
  const email = mailEnabled(config);
  const next = nextOf(c);
  const title = next ? "予約する方の確認" : "ログイン・会員登録";
  const body = loginBody({
    ...config.providers,
    email,
    address,
    errors,
    turnstileSiteKey: config.turnstileSiteKey,
    // 利用の停止は、本人を確かめた後にだけここへ戻るので、停止とお問い合わせ先を伝える
    ...(error === SUSPENDED ? { suspended: { supportUrl: config.supportUrl } } : { error: loginError(error) }),
    notice: DONE_NOTICES.get(c.req.query("done") ?? "") ?? null,
    title,
    isBooking: next !== null,
    query: withNext("", next),
    next: next ?? "/mypage",
    termsUrl: config.termsUrl,
    privacyUrl: config.privacyUrl,
  });
  return render(c, title, body, {
    passkey: true,
    turnstile: email && Boolean(config.turnstileSiteKey),
    form: email,
    status: errors.length ? 400 : 200,
  });
}
