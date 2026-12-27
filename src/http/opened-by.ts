// 画面を開いた人と、押したときにログイン中の人が、同じかを確かめる。画面を残したまま、同じブラウザで別の人がログインすると、残っていた
// 画面のボタンが、後の人の操作になるため。会員・スタッフ・サービス管理者は、ログインの仕組みごとの番号どうしを比べる。会員でない人も使う、
// 予約の画面では、本人を確かめた人（Visitor）どうしを比べる
import { getCookie } from "hono/cookie";
import { maskEmail } from "../domain/email.ts";
import { signUpCookieName } from "../domain/signup.ts";
import type { C, Session } from "./context.ts";
import type { Visitor } from "./facility.ts";
import { sentValues } from "./forms.ts";
import { getSession } from "./session.ts";
import { guestEmail } from "./signup.ts";
import { memberBox } from "./views/pages.ts";

/**
 * ログイン中の人（番号が id）が、画面を開いた人と違うか。開いた人の番号は、画面の欄（src/http/views/layout.ts の openedBy）が送る。番号が
 * 無いか、書き換えられたときも、違うとみなす。送られた番号の人がいるかは調べない（ログイン中の人に、ほかの人のことを知らせない）
 */
export const isOpenedByOther = async (c: C, id: string) => id !== (await sentValues(c))["member"];
/** ログイン中の会員が、画面を開いた会員と違うか（isOpenedByOther）。ログインしていなければ false */
export async function isOtherMember(c: C) {
  const s = await getSession(c);
  return s !== null && isOpenedByOther(c, s.user.id);
}

/** 登録なしの人の印を暗号化するときの名前（src/http/cookies.ts） */
const MARK = "opened_by";
/**
 * 画面を開いた人の印（src/http/views/layout.ts の openedBy に入れる）。会員なら、会員の番号。登録なしの人なら、確かめたアドレスを暗号化した
 * もの（画面からは読めない。開くたびに変わるので、アドレスの当て推量を確かめることもできない）
 */
export const markOf = async (c: C, who: Visitor) =>
  who.userId === null ? c.var.cookies.seal(MARK, who.email) : who.userId;

/**
 * いま使っている人 who が、画面を開いた人と違うか。印が無いか、書き換えられたときも、違うとみなす。登録なしの人は、確かめ直しても、
 * 同じアドレスで会員になっても、アドレスが同じなら同じ人（予約も引き継ぐので）
 */
export async function isOtherVisitor(c: C, who: Visitor) {
  const { member: mark = "" } = await sentValues(c);
  if (mark === who.userId) return false;
  const email = await c.var.cookies.unseal(MARK, mark);
  return email === null || email !== who.email;
}

/**
 * いまの画面を使っている人の印（src/http/views/layout.ts の markForms が、フォームに付ける）。人が替わると変わり、同じ人なら、ログインし
 * 直しても、確かめ直しても、会員がアドレスを変えても、変わらない。登録なしで使っていた人が会員になると、変わる（打ちかけのものは残らない。
 * 予約に入れた名前と電話番号は、会員になった後の画面にも入っている）。だれも本人を確かめていなければ、いつも同じ。印から、だれかは
 * 読めない。値の前に種類を付けて、利用者が書ける Cookie の値から、ほかの人の印を作れないようにする
 */
export async function readerMark(c: C) {
  const { signOf } = c.var.cookies;
  const insider = c.get("insider");
  if (insider) return signOf(`insider:${insider}`);
  const s = await getSession(c);
  if (s) return signOf(`member:${s.user.id}`);
  const email = await guestEmail(c);
  if (email) return signOf(`guest:${email}`);
  // 登録の途中で、確かめたアドレスがまだ無い人（LINE・Google から）は、登録ごとに決まる Cookie で見分ける
  return signOf(`signup:${getCookie(c, signUpCookieName(c.env.config)) ?? ""}`);
}

/** 使う人が違ったときに、いまの人に見せ直す画面（path）。開くと、switchedNotice などが理由を出す */
export const switchedTo = (path: string) => `${path}${path.includes("?") ? "&" : "?"}switched=1`;
const isSwitched = (c: C) => c.req.query("switched") === "1";
export const switchedNotice = (c: C) =>
  isSwitched(c)
    ? "画面を開いた後に、ログインしている方が替わったようなので、まだ何も変えていません。いまログインしている方をマイページで確かめて、その方のまま続けるときだけ、もう一度押してください。"
    : null;
/** スタッフとサービス管理者の画面で出す理由。マイページは無いので、いまログイン中の人のアドレスで、だれの画面かを知らせる */
export const switchedStaffNotice = (c: C, email: string) =>
  isSwitched(c)
    ? `画面を開いた後に、ログインしている方が替わったようなので、まだ何も変えていません。いまは、${email} でログインしています。その方のまま続けるときだけ、もう一度操作してください。`
    : null;
/** 会員でない人も使う画面で出す理由。登録なしの人には、マイページが無いので、確かめたアドレス（伏せ字）で、だれの画面かを知らせる */
export const switchedVisitorNotice = (c: C, who: Visitor) =>
  who.userId === null && isSwitched(c)
    ? `画面を開いた後に、使っている方が替わったようなので、まだ何も変えていません。いまは、${maskEmail(who.email)} を確かめた方の画面です。その方のまま続けるときだけ、もう一度押してください。`
    : switchedNotice(c);
/** いま開いている画面（path）の URL。見せ直した画面なら、本人確認（requireFresh）から戻っても、理由を出せるようにする */
export const openedAt = (c: C, path: string) => (isSwitched(c) ? switchedTo(path) : path);

/** だれの会員情報を変えるのか。ログイン方法を足す画面と、メールアドレスを変える画面に出す */
export const whose = ({ username, iconKey, email }: Session["user"]) =>
  memberBox({ username, iconKey, email: maskEmail(email) });
