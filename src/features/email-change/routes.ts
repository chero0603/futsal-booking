// メールアドレスの登録・変更
import { Hono } from "hono";
import { z } from "zod";
import { EMAIL_IN_USE } from "../../domain/code-outcome.ts";
import { isEmail, maskEmail } from "../../domain/email.ts";
import { emailChangedMail } from "../../domain/mail.ts";
import { canUseEmailLogin, mailEnabled } from "../../domain/member.ts";
import { formatJst } from "../../domain/ua.ts";
import { recordOwnAction } from "../../http/actor.ts";
import { checkCode, otpError, redirectWithCookies } from "../../http/auth-response.ts";
import { clearCookie, setCodeCookie } from "../../http/code-cookies.ts";
import type { AppEnv, C, Session } from "../../http/context.ts";
import { emailForm, otpForm, readForm } from "../../http/forms.ts";
import { linkLater, notifyMemberChangeTo, sendLater } from "../../http/member.ts";
import { isOtherMember, openedAt, switchedNotice, switchedTo, whose } from "../../http/opened-by.ts";
import { codePage } from "../../http/pages.ts";
import { render } from "../../http/render.ts";
import { sendChangeCode } from "../../http/send-code.ts";
import { requireFresh } from "../../http/session.ts";
import { checkFields, errorOn, type FieldError, FIELDS, pageError } from "../../http/fields.ts";
import type { CodeState } from "../../http/views/pages.ts";
import { resendNotice, sendError } from "../../usecases/send-code.ts";
import { emailChangeBody } from "./views.ts";

export const emailChange = new Hono<AppEnv>();

const CHANGE = "/email/change";
/** 画面を開いた会員と、ログイン中の会員が違ったときに、見せ直す画面（本人確認から戻る先の一覧は src/http/session.ts） */
const SWITCHED = switchedTo(CHANGE);
const PURPOSE = "メールアドレスの登録・変更";

const emailChangeEntry = (c: C, { user }: Session, errors: FieldError[] = [], email?: string) => {
  const body = emailChangeBody({ notice: switchedNotice(c), member: user.id, whose: whose(user), errors, email });
  return render(c, PURPOSE, body, { status: errors.length ? 400 : 200, form: true });
};

const CODE_VIEW = {
  heading: "確認コードの入力",
  action: "/email/change/verify",
  resendAction: "/email/change/resend",
  backHref: CHANGE,
};
const emailChangeCode = (c: C, { user }: Session, email: string, state?: CodeState) =>
  codePage(c, email, { ...CODE_VIEW, member: user.id, whose: whose(user) }, state);

/** コードの送り先（email）と、アドレスを変える会員（member）を覚えておく Cookie。ログアウトしても、10 分は残る */
const CHANGE_COOKIE = "change_email";
const destinationSchema = z.object({ member: z.string(), email: z.string().refine(isEmail) });
const keepDestination = (c: C, destination: z.infer<typeof destinationSchema>) =>
  setCodeCookie(c, CHANGE_COOKIE, JSON.stringify(destination));

/**
 * ログイン中の会員がコードを送った先。ほかの会員が送ったものなら、その先は使わずに、ログイン中の会員の画面を見せ直す。送っていないか、
 * 会員の番号の無い前の形なら、アドレスを入れる画面に戻す
 */
async function destinationOf(c: C, { user }: Session): Promise<string | Response> {
  let saved: unknown;
  try {
    saved = JSON.parse((await c.var.cookies.get(c, CHANGE_COOKIE)) ?? "");
  } catch {
    return c.redirect(CHANGE);
  }
  const { success, data } = destinationSchema.safeParse(saved);
  if (!success) return c.redirect(CHANGE);
  return data.member === user.id ? data.email : c.redirect(SWITCHED);
}

emailChange.get(CHANGE, async (c) => {
  if (!mailEnabled(c.env.config)) return c.redirect("/mypage");
  const s = await requireFresh(c, openedAt(c, CHANGE), PURPOSE);
  if (s instanceof Response) return s;
  return emailChangeEntry(c, s);
});

emailChange.post(CHANGE, async (c) => {
  if (!mailEnabled(c.env.config)) return c.redirect("/mypage");
  if (await isOtherMember(c)) return c.redirect(SWITCHED);
  const s = await requireFresh(c, CHANGE, PURPOSE);
  if (s instanceof Response) return s;
  const { email: newEmail } = await readForm(c, emailForm);
  const invalid = checkFields([FIELDS.email], { email: newEmail });
  if (invalid.length) return emailChangeEntry(c, s, invalid, newEmail);
  if (newEmail === s.user.email.toLowerCase()) {
    return emailChangeEntry(c, s, errorOn("email", "今と同じメールアドレスです。"), newEmail);
  }
  const error = sendError(await sendChangeCode(c, newEmail, "entered"));
  if (error) return emailChangeEntry(c, s, errorOn("email", error), newEmail);
  await keepDestination(c, { member: s.user.id, email: newEmail });
  return c.redirect("/email/change/code");
});

emailChange.get("/email/change/code", async (c) => {
  const s = await requireFresh(c, CHANGE, PURPOSE);
  if (s instanceof Response) return s;
  const email = await destinationOf(c, s);
  if (email instanceof Response) return email;
  return emailChangeCode(c, s, email);
});

emailChange.post("/email/change/resend", async (c) => {
  if (await isOtherMember(c)) return c.redirect(SWITCHED);
  const s = await requireFresh(c, CHANGE, PURPOSE);
  if (s instanceof Response) return s;
  const email = await destinationOf(c, s);
  if (email instanceof Response) return email;
  const r = await sendChangeCode(c, email, "known");
  return emailChangeCode(c, s, email, { errors: pageError(sendError(r)), notice: resendNotice(r) });
});

emailChange.post("/email/change/verify", async (c) => {
  if (await isOtherMember(c)) return c.redirect(SWITCHED);
  const s = await requireFresh(c, CHANGE, PURPOSE);
  if (s instanceof Response) return s;
  const newEmail = await destinationOf(c, s);
  if (newEmail instanceof Response) return newEmail;
  const { otp } = await readForm(c, otpForm);
  const invalid = checkFields([FIELDS.otp], { otp });
  if (invalid.length) return emailChangeCode(c, s, newEmail, { errors: invalid, otp });
  await c.var.store.openedTurns.link(s.user.id, s.user.emailVerified ? s.user.email : null);
  const { res, err } = await checkCode(c, "member", { email: newEmail, changedBy: s.user.id }, () =>
    c.get("auth").api.changeEmailEmailOTP({ body: { newEmail, otp }, headers: c.req.raw.headers, asResponse: true }),
  );
  if (!res.ok) {
    const message =
      err.message === EMAIL_IN_USE ? "このメールアドレスは、すでに別の会員情報で使われています。" : otpError(err.code);
    return emailChangeCode(c, s, newEmail, { errors: errorOn("otp", message), otp });
  }
  clearCookie(c, CHANGE_COOKIE);
  await recordOwnAction(c, "account.change_email", s.user.id);
  // 前のアドレスに知らせる（乗っ取りで変えられたときに気づけるように）。確認済みだったときだけ
  if (canUseEmailLogin(c.env.config, s.user)) {
    sendLater(c, emailChangedMail(c.env.config, s.user.email, formatJst(new Date()), maskEmail(newEmail)));
  }
  notifyMemberChangeTo(c, newEmail, "メールアドレス");
  linkLater(c, s.user.id, newEmail);
  return redirectWithCookies(c, "/mypage?done=email", res.headers);
});
