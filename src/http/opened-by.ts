// 画面を開いた人と、押したときにログイン中の人が、同じかを確かめる。画面を残したまま、同じブラウザで別の人がログインすると、残っていた
// 画面のボタンが、後の人の操作になるため。会員・スタッフ・サービス管理者は、ログインの仕組みごとの番号どうしを比べる。会員でない人も使う、
// 予約の画面では、本人を確かめた人（Visitor）どうしを、会員登録の画面では、登録の途中の人（SignUpData）どうしを比べる
import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { maskEmail } from "../domain/email.ts";
import { cookieOptions, FRESH_AGE_SEC } from "../domain/session.ts";
import { type SignUpData, signUpCookieName } from "../domain/signup.ts";
import { clearCookie } from "./code-cookies.ts";
import type { AppEnv, C, Session } from "./context.ts";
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

/** 画面を開いた人の番号か印。フォームのはじめの欄（openedBy）に入れる */
const OPENER = /^--[^\r\n]+\r\nContent-Disposition: form-data; name="member"\r\n\r\n([^\r\n]*)\r\n/i;
/**
 * 大きすぎて受け取らない送信の、画面を開いた人の番号か印。はじめの 1KB ほどだけを読む。写しから読むのは、送られたものを途中まで読んで
 * やめると、送り終わる前に接続が切れて、画面が出ないことがあるため。送る長さが分からず、もう途中まで読んだもの（ブラウザは送らない）は、null
 */
export async function openerOf(request: Request) {
  if (request.body?.locked) return null;
  const reader = request.clone().body?.pipeThrough(new TextDecoderStream()).getReader();
  let head = "";
  while (reader && head.length < 1024) {
    const { done, value } = await reader.read();
    if (done) break;
    head += value;
  }
  await reader?.cancel();
  return head.match(OPENER)?.[1] ?? "";
}

/** 登録なしの人と、会員登録の途中の人の印を暗号化するときの名前（src/http/cookies.ts） */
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

/** 会員登録の途中の人。確かめたアドレスか、まだ無ければ、始めた LINE・Google の識別子 */
const signUpPerson = ({ email, account }: SignUpData) => email ?? `${account?.providerId}:${account?.accountId}`;
/**
 * 会員登録の画面を開いた人の印（src/http/views/layout.ts の openedBy に入れる）。確かめたアドレスのある人では、登録なしの人の印（markOf）と
 * 同じなので、予約の後の「会員になる」からも、そのまま進める
 */
export const signUpMark = (c: C, data: SignUpData) => c.var.cookies.seal(MARK, signUpPerson(data));
/**
 * いま会員登録の途中の人（data）が、画面を開いた人（mark は、画面が送った印）と違うか。印が無いか、書き換えられたときも、違うとみなす。
 * 始め直しても、同じアドレスか、同じ LINE・Google なら、同じ人
 */
export const isOtherSignUp = async (c: C, data: SignUpData, mark = "") =>
  (await c.var.cookies.unseal(MARK, mark)) !== signUpPerson(data);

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

/**
 * アプリに渡す、いまの画面を使っている人の印（空白区切り。だれも本人を確かめていなければ、空）。アプリは、前の画面のはじめの印が無ければ、
 * 人が替わったとみなして、前の人の画面を残さない（app/src/stale.ts の isSame）。readerMark と違い、会員には、2 つめに、アドレスの印も
 * 渡す。登録なしで使っていた人が会員になっても、同じ人だと分かるように（会員登録のたびに、画面を捨てて開き直さない）。LINE・Google での登録の途中は、アプリには
 * 無いので、見分けない
 */
export async function appMarks(c: C) {
  const s = await getSession(c);
  const email = s ? s.user.email : await guestEmail(c);
  const people = [...(s ? [`member:${s.user.id}`] : []), ...(email ? [`guest:${email}`] : [])];
  return (await Promise.all(people.map(c.var.cookies.signOf))).join(" ");
}

/**
 * 見せ直す画面のパスと、そのとき使っていた人の印を、開くまで覚えておく Cookie。URL に印を付けると、読み込み直し・「戻る」・アプリの開き
 * 直しで、同じ知らせがもう一度出るため。本人の確認（requireFresh）を挟んでも残るように、それと同じ長さだけ置く。開かないままログアウト
 * して、次にログインした人には、知らせを出さないように、人の印も比べる
 */
const SWITCHED = "switched";
const reopenedAt = async (c: C, pathname: string) => `${await readerMark(c)} ${pathname}`;
/**
 * 使う人が違ったときに、いまの人の画面（path）を見せ直す。開いた画面は、switchedNotice などで、1 回だけ理由を出す。スタッフとサービス
 * 管理者の画面では、先にログインを読む（readerMark が、だれかを見分けられるように）
 */
export async function reopen(c: C, path: string) {
  const [pathname = ""] = path.split("?");
  const value = await reopenedAt(c, pathname);
  await c.var.cookies.set(c, SWITCHED, value, cookieOptions(c.env.config, FRESH_AGE_SEC));
  return c.redirect(path);
}
async function isReopened(c: C) {
  const value = c.req.method === "GET" ? await c.var.cookies.get(c, SWITCHED) : null;
  return value !== null && value === (await reopenedAt(c, c.req.path));
}
/** 開こうとした画面の代わりに、path へ移す。見せ直した画面なら、移った先で理由を出す */
export const moveOn = async (c: C, path: string) => ((await isReopened(c)) ? reopen(c, path) : c.redirect(path));
/** 見せ直すのをやめる（本人の確認をやめたとき）。後から自分で開いた画面に、理由を出さない */
export const forgetReopened = (c: C) => clearCookie(c, SWITCHED);
/** 理由を出すのは、見せ直した画面を、はじめて開いたときだけ */
async function isFirstLook(c: C) {
  const first = await isReopened(c);
  if (first) c.set("told", true);
  return first;
}
/**
 * 理由を出す応答を返せたら、見せ直すのを終える。理由を読んだ後に失敗して、エラーの画面になったとき（D1 の障害など）は終えず、開き直した
 * 画面で出す
 */
export const endReopened: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  if (c.get("told") && !c.error) forgetReopened(c);
};
/** パスキーの登録の画面のスクリプト（src/client/passkey.client.js）が、使う人が違って断られたときに開く URL か */
export const isRefused = (c: C) => c.req.query("switched") === "1";

export const switchedNotice = async (c: C) =>
  (await isFirstLook(c))
    ? "画面を開いた後に、ログインしている方が替わったようなので、まだ何も変えていません。いまログインしている方をマイページで確かめて、その方のまま続けるときだけ、もう一度押してください。"
    : null;
/** スタッフとサービス管理者の画面で出す理由。マイページは無いので、いまログイン中の人のアドレスで、だれの画面かを知らせる */
export const switchedStaffNotice = async (c: C, email: string) =>
  (await isFirstLook(c))
    ? `画面を開いた後に、ログインしている方が替わったようなので、まだ何も変えていません。いまは、${email} でログインしています。その方のまま続けるときだけ、もう一度操作してください。`
    : null;
/** 会員でない人に出す理由。マイページが無いので、確かめたもの（proof）で、だれの画面かを知らせる */
const switchedGuest = (proof: string) =>
  `画面を開いた後に、使っている方が替わったようなので、まだ何も変えていません。いまは、${proof}方の画面です。その方のまま続けるときだけ、もう一度押してください。`;
const byEmail = (email: string) => `${maskEmail(email)} を確かめた`;
/** 会員でない人も使う画面で出す理由。登録なしの人には、確かめたアドレス（伏せ字）を出す */
export const switchedVisitorNotice = async (c: C, who: Visitor) =>
  who.userId === null && (await isFirstLook(c)) ? switchedGuest(byEmail(who.email)) : switchedNotice(c);
/** 会員登録の画面で出す理由。provider は、登録を始めた LINE・Google の名前 */
export const switchedSignUpNotice = async (c: C, { email }: SignUpData, provider: string) =>
  (await isFirstLook(c)) ? switchedGuest(email ? byEmail(email) : `${provider} で本人を確かめた`) : null;

/** だれの会員情報を変えるのか。ログイン方法を足す画面と、メールアドレスを変える画面に出す */
export const whose = ({ username, iconKey, email }: Session["user"]) =>
  memberBox({ username, iconKey, email: maskEmail(email) });
