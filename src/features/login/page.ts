// ログイン・会員登録の画面（/login）。GET（routes.ts）と、メールアドレスの入力に誤りがあったとき（email.ts）に出す
import { mailEnabled, SUSPENDED } from "../../domain/member.ts";
import { loginError } from "../../http/auth-response.ts";
import type { C } from "../../http/context.ts";
import type { FieldError } from "../../http/fields.ts";
import { inApp } from "../../http/in-app.ts";
import { render } from "../../http/render.ts";
import { isCheckin, nextOf, RESERVATIONS, withNext } from "../../http/session.ts";
import { LINE_LEFT } from "../../http/views/line-permission.ts";
import { loginBody } from "./views.ts";

/** 退会・登録の取り消しのあとの案内（?done=） */
const DONE_NOTICES = new Map(
  Object.entries({
    deleted: "退会しました。ご利用ありがとうございました。",
    "deleted-line": `退会しました。ご利用ありがとうございました。${LINE_LEFT}`,
    signup_cancelled: "会員登録をやめました。入力した内容は保存していません。",
  }),
);

/** 題名と、はじめの説明。next は、本人を確かめた後に戻る画面 */
function leadOf(next: string | null) {
  if (next === null) return { title: "ログイン・会員登録", lead: "初めての方は、そのまま会員登録になります。" };
  if (isCheckin(next))
    return {
      title: "受付する方の確認",
      lead: "会員でない方も、予約したときのメールアドレスだけで受付できます。会員登録は要りません。",
    };
  return next === RESERVATIONS
    ? {
        title: "予約した方の確認",
        lead: "会員でない方も、予約したときのメールアドレスだけで、予約の一覧を開けます。会員登録は要りません。",
      }
    : {
        title: "予約する方の確認",
        lead: "会員でない方も、メールアドレスだけで予約できます。会員登録は要りません。",
      };
}

export function loginPage(c: C, errors: FieldError[] = [], address = "") {
  const { config } = c.env;
  const error = c.req.query("error");
  const email = mailEnabled(config);
  const app = inApp(c);
  const next = nextOf(c);
  const { title, lead } = leadOf(next);
  const body = loginBody({
    app,
    ...config.providers,
    email,
    address,
    errors,
    turnstileSiteKey: config.turnstileSiteKey,
    // 利用の停止は、本人を確かめた後にだけここへ戻るので、停止とお問い合わせ先を伝える
    ...(error === SUSPENDED ? { suspended: { supportUrl: config.supportUrl } } : { error: loginError(error) }),
    notice: DONE_NOTICES.get(c.req.query("done") ?? "") ?? null,
    title,
    lead,
    guestOk: next !== null,
    query: withNext("", next),
    next: next ?? "/mypage",
    termsUrl: config.termsUrl,
    privacyUrl: config.privacyUrl,
    supportUrl: config.supportUrl,
  });
  return render(c, title, body, {
    passkey: !app,
    turnstile: email && Boolean(config.turnstileSiteKey),
    form: email,
    status: errors.length ? 400 : 200,
  });
}
