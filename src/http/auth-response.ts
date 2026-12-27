// 画面から Better Auth を呼ぶときの共通の処理（応答の読み取り、エラーの文言）
import { z } from "zod";
import type { ActorType } from "../domain/audit.ts";
import { isCodeUsed, MATCHED_TOO_LATE, NO_CODE, verifyOutcome } from "../domain/code-outcome.ts";
import { isReviewCode } from "../domain/fields.ts";
import type { CodeRole, CodeType, SentCode } from "../infra/db/codes.ts";
import type { C } from "./context.ts";
import { codeUsed, NOTICE_OTP_TYPE } from "./send-code.ts";

/** Better Auth の応答の Set-Cookie を、画面の応答に足す。同じ名前の Cookie は、後から足したほうが端末に残る */
export function addCookies(c: C, from: Headers) {
  for (const cookie of from.getSetCookie()) c.header("set-cookie", cookie, { append: true });
}

/**
 * Better Auth の応答の Set-Cookie を引き継いでリダイレクトする。
 * 別の Response を返すと、c に設定した Cookie と置き換わってしまうため c を通す。
 */
export function redirectWithCookies(c: C, location: string, from: Headers) {
  addCookies(c, from);
  return c.redirect(location);
}

/** 応答の JSON をスキーマで検査する。JSON でないときや形が違うときは null */
async function readJson<T>(res: Response, schema: z.ZodType<T>): Promise<T | null> {
  const parsed = schema.safeParse(await res.json().catch(() => null));
  return parsed.success ? parsed.data : null;
}

/** Better Auth のエラー応答。項目ごとに、文字列でなければ無いものとして扱う */
const apiErrorBody = z.object({
  code: z.string().optional().catch(undefined),
  message: z.string().optional().catch(undefined),
});
export const apiError = async (res: Response) => (await readJson(res.clone(), apiErrorBody)) ?? {};

/**
 * 確認コードを Better Auth で確かめ（call）、結果を role（誰のコードか）ごとに数える。応答と、エラーの本文（確かめられたときは空）を返す。
 * 応答の代わりに例外が出たとき（D1 の障害など）は、処理の障害として数えてから、そのまま投げる。code は、確かめるコード。使い終わったら、
 * 次のコードをすぐ送れるようにする。間隔を解かないログイン（スタッフ・管理者。使えるアドレスかどうかを知らせないため）では null
 */
export async function checkCode(c: C, role: ActorType, code: SentCode | null, call: () => Promise<Response>) {
  const count = c.var.countFor(role);
  let res: Response;
  let sentAt: number | null;
  try {
    // 使うと消えるので、送った時刻は、確かめる前に読む
    sentAt = code && (await c.var.store.codes.sentAt(code));
    res = await call();
  } catch (error) {
    count({ operation: "code.verify", outcome: "failed" });
    throw error;
  }
  const err = res.ok ? {} : await apiError(res);
  count({ operation: "code.verify", outcome: verifyOutcome(res.status, err.code) });
  if (code && sentAt !== null && isCodeUsed(res.status, err)) await codeUsed(c, code.email, sentAt);
  return { res, err };
}

const refuse = (code: string) => Response.json({ code }, { status: 400 });

/** 違うコードなら、断る応答。合っていれば null（src/infra/db/codes.ts の refusal）。role は、だれのコードか（既定は会員） */
export async function refuseWrong(c: C, type: CodeType, email: string, otp: string, role?: CodeRole) {
  const code = await c.var.store.codes.refusal(type, email, otp, role);
  return code && refuse(code);
}
/** 作っただけで、だれにも送っていないコード（NOTICE_OTP_TYPE）を断る応答。違うコードと同じに数え、合っても断る */
export const refuseUnsent = async (c: C, email: string, otp: string, role?: CodeRole) =>
  (await refuseWrong(c, NOTICE_OTP_TYPE, email, otp, role)) ?? refuse("INVALID_OTP");

/**
 * 会員のコードを確かめ、合ったときだけ use（Better Auth）を呼ぶ。合うと確かめてから Better Auth が使うまでに、ほかの要求が使い終わったか
 * 送り直していると、Better Auth はどちらも「違う」と答えるので、もう一度ためして分ける（使えるコードが無いか、新しいコードと違うか）
 */
async function useMatched(c: C, type: CodeType, email: string, otp: string, use: () => Promise<Response>) {
  const refused = await refuseWrong(c, type, email, otp);
  if (refused) return refused;
  const res = await use();
  const isGone = !res.ok && (await apiError(res)).code === "INVALID_OTP";
  return (isGone && (await refuseWrong(c, type, email, otp))) || res;
}

/**
 * 会員のコードを確かめ、通ればログインさせる（checkCode）。合うと確かめてから、Better Auth がもう一度確かめて消すまでに、ほかの要求が 3 回目を
 * 間違えると、合ったコードが間違えすぎで断られて消える。間違えすぎた後に合ったのと同じに断る（審査用のコードも、refusal と同じに除く）
 */
export const signInWithCode = (c: C, email: string, otp: string) =>
  checkCode(c, "member", { email }, () =>
    useMatched(c, "sign-in", email, otp, async () => {
      const { headers } = c.req.raw;
      const res = await c.var.auth.api.signInEmailOTP({ body: { email, otp }, headers, asResponse: true });
      const isTooLate = !res.ok && !isReviewCode(otp) && (await apiError(res)).code === "TOO_MANY_ATTEMPTS";
      return isTooLate ? refuse(MATCHED_TOO_LATE) : res;
    }),
  );

/** ログイン中の会員 user がアドレスを email に変えるコードを確かめ、通れば変える（checkCode） */
export const changeWithCode = (c: C, user: string, email: string, otp: string) =>
  checkCode(c, "member", { email, changedBy: user }, () =>
    useMatched(c, "change-email", `${user}:${email}`, otp, () =>
      c.var.auth.api.changeEmailEmailOTP({
        body: { newEmail: email, otp },
        headers: c.req.raw.headers,
        asResponse: true,
      }),
    ),
  );

/**
 * 新規登録で、ほかの会員のアドレスを入れた人のコードを断る（src/http/send-code.ts の sendSignUpTakenNotice）。signInWithCode で違うコードを
 * 断るときと同じに、問い合わせて、数える。作ったコードはだれにも送っていないので、合っても断る
 */
export const refuseNoticeCode = (c: C, email: string, otp: string) =>
  checkCode(c, "member", { email }, () => refuseUnsent(c, email, otp));

/** Better Auth がログインで作ったセッションのトークン（応答の JSON）。無ければ null */
const tokenBody = z.object({ token: z.string().min(1) });
export const sessionToken = async (res: Response) => (await readJson(res.clone(), tokenBody))?.token ?? null;

/** Better Auth が返す移動先（LINE・Google の画面）。失敗したときは null */
const redirectBody = z.object({ url: z.string().min(1) });
export const redirectUrl = async (res: Response) =>
  res.ok ? ((await readJson(res.clone(), redirectBody))?.url ?? null) : null;

/** LINE・Google の画面で、本人がやめて戻ったか。LINE は大文字（ACCESS_DENIED）、Google は小文字で返す */
export const isCancelled = (code: string) => code.toLowerCase() === "access_denied";

// クエリや応答のコードで引くので、Object.prototype の名前（constructor など）が当たらないよう Map にする
const LOGIN_ERRORS = new Map(
  Object.entries({
    account_not_linked: "同じメールアドレスの会員情報がすでにあります。前回と同じ方法でログインしてください。",
    account_already_linked_to_different_user: "このアカウントは、すでに別の会員情報で使われています。",
    unable_to_link_account: "ログイン方法を追加できませんでした。もう一度お試しください。",
    // 時間がたった・ほかのブラウザに戻った・済んだ画面に戻ったのどれでも出る（ログインの後に「戻る」を押した会員も読む）
    state_mismatch: "LINE・Google の画面から、続きに戻れませんでした。途中だったときは、もう一度お試しください。",
    // 新規登録の途中（src/features/signup）
    signup_expired: "会員登録の手続きの有効期限（1時間）が切れました。お手数ですが、もう一度はじめからお試しください。",
    signup_busy:
      "会員登録の処理がすでに進んでいたため、受け付けられませんでした。登録が済んでいれば、そのままログインできます。済んでいないときは、お手数ですが、もう一度はじめからお試しください。",
    signup_registered: "このメールアドレスは、すでに会員登録されています。メールアドレスでログインしてください。",
    signup_account_registered: "このアカウントは、すでに会員登録されています。そのままログインしてください。",
  }),
);
/** ログインの画面に戻ったときの文 */
export function loginError(code?: string | null) {
  if (!code) return null;
  if (isCancelled(code)) return "ログインがキャンセルされました。もう一度お試しください。";
  return LOGIN_ERRORS.get(code) ?? "ログインできませんでした。もう一度お試しください。";
}
/** マイページに戻ったときの文。LINE・Google の追加の途中なので、ログインをやめた・できなかったとは書かない */
export function linkError(code: string) {
  if (isCancelled(code)) return "ログイン方法の追加がキャンセルされました。追加するときは、もう一度お試しください。";
  return LOGIN_ERRORS.get(code) ?? "ログイン方法を追加できませんでした。もう一度お試しください。";
}

/**
 * コードが通らなかったときの文のうち、アドレスを入れただけの人が見るもの（会員・スタッフ・サービス管理者のログインと、会員登録）。違う・間違えすぎ・
 * 期限切れを分けない。コードの残り方は、会員のアドレスか、コードを使えるアドレスかで違うので（登録の画面で間違えても会員本人のコードは残す、
 * 本人が使い終わる、招待が切れる、など）、分けると、それが分かる
 */
export const CODE_REFUSED =
  "コードが違うか、使えなくなっています。入れ直しても進めないときは、コードを再送してください。使えるのは5分以内で、3回間違えると使えなくなります。";

const INVALID_OTP = "コードが違います。もう一度入力してください。";
const TOO_MANY = "3回間違えたため、このコードは使えなくなりました。コードを再送してください。";
const OTP_ERRORS = new Map(
  Object.entries({
    INVALID_OTP,
    TOO_MANY_ATTEMPTS: TOO_MANY,
    [MATCHED_TOO_LATE]: TOO_MANY,
    OTP_EXPIRED: "コードの有効期限（5分）が切れました。コードを再送してください。",
    [NO_CODE]: "使えるコードがありません。コードを再送してください。",
  }),
);
/** 本人だけが見る画面（本人確認と、メールアドレスの変更）で、コードが通らなかったときの文 */
export const otpError = (code?: string) =>
  (code && OTP_ERRORS.get(code)) || "確認できませんでした。コードを再送してください。";
