// 新規登録の途中（docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。本人を確かめた時点では会員を作らず、
// 確かめた情報を 1 時間だけ D1 に置き、それを指す Cookie を渡す。Cookie の値は推測できない乱数で、D1 にはそのハッシュだけを置く。
// 同じ端末で会員がログインするか、始め直すか、ログアウトか退会をすると、1 時間より前でも消える（src/infra/auth.ts・src/infra/social-signup.ts）。
// 始めるのはメールのコードでのログイン（src/features/login/email.ts）と、LINE・Google のコールバック（src/infra/social-signup.ts）。
// 続きは新規登録の画面（src/features/signup）
import { getCookie, setCookie } from "hono/cookie";
import { sha256 } from "../domain/hash.ts";
import { cookieOptions } from "../domain/session.ts";
import { SIGNUP_COOKIE_MAX_AGE_SEC, type SignUpData, signUpCookieName } from "../domain/signup.ts";
import { clearCookie } from "./code-cookies.ts";
import type { C } from "./context.ts";
import { currentDeviceHash } from "./member.ts";
import { getSession } from "./session.ts";

/**
 * だれもログインしていない端末なら、前の会員の、通知を受け取る設定を外す（ログインの Cookie だけが消えたスマホに、前の会員への通知を送り続け
 * ない）。外せなくても、本人の確認は止めない（呼び出し元）
 */
async function leavePush(c: C) {
  const device = await currentDeviceHash(c);
  if (!device) return;
  const login = await getSession(c);
  await c.var.store.pushDevices.leaveUnused(device, login?.session.token ?? null, new Date());
}

/** 登録の途中の情報を作り、それを指す Cookie を渡す。この端末の、前の人か前の回のものは、一時画像と一緒に消す */
export async function startSignUp(c: C, data: SignUpData) {
  const cookie = signUpCookieName(c.env.config);
  const { token, draftIcon } = await c.var.store.signUps.start(data, getCookie(c, cookie));
  setCookie(c, cookie, token, cookieOptions(c.env.config, SIGNUP_COOKIE_MAX_AGE_SEC));
  await leavePush(c).catch(() => c.var.emit({ event: "push.leave_failed" }));
  if (draftIcon) await c.var.icons.remove(draftIcon, true);
}

/**
 * 登録の途中の情報。none は Cookie が無い。expired は Cookie があっても、情報が無いか期限が過ぎている（取り消しの
 * あとの Cookie を含む。そのときは情報を消す）。busy は、登録を完了する処理が受け付けて、まだ済んでいない。done は、この登録が済んだ
 * （完了しても Cookie は消さず、受け付けた印を Cookie より長く残すので、別のタブに残った画面からの操作も、どの登録のものか見分けられる）
 */
type SignUp =
  | { kind: "none" }
  | { kind: "expired" }
  | { kind: "busy" }
  | { kind: "done" }
  | { kind: "active"; data: SignUpData; tokenHash: string; expiresAt: Date };

export async function readSignUp(c: C): Promise<SignUp> {
  const token = getCookie(c, signUpCookieName(c.env.config));
  if (!token) return { kind: "none" };
  const tokenHash = await sha256(token);
  const found = await c.var.store.signUps.find(tokenHash);
  if (found?.claimed) return { kind: found.done ? "done" : "busy" };
  if (found?.data && found.expiresAt.getTime() > Date.now()) {
    return { kind: "active", data: found.data, tokenHash, expiresAt: found.expiresAt };
  }
  // 読んだときに無ければ、消しに行かない（登録を完了する処理が、このあと戻すことがある）。期限の直前に受け取られていれば busy
  return { kind: !found || (await cancelSignUp(c, tokenHash)) ? "expired" : "busy" };
}

/**
 * 会員でない人が確かめたメールアドレス（docs/booking.md「登録なしの予約」）。登録の途中の情報を、登録をせずに予約するときにも使い、
 * 期限も同じ。確かめた後に同じアドレスの会員ができていたら（利用の停止中でも）、ログインしてもらうので null。同じリクエストの中では 1 回
 * だけ読む（画面の処理と、フォームに付ける使う人の印の両方で使うため）
 */
export async function guestEmail(c: C) {
  const cached = c.get("guest");
  if (cached !== undefined) return cached;
  const token = getCookie(c, signUpCookieName(c.env.config));
  const found = token ? await c.var.store.signUps.find(await sha256(token)) : null;
  const email = found && found.expiresAt.getTime() > Date.now() ? found.data?.email : null;
  const guest = email && !(await c.var.store.users.emailTaken(email)) ? email : null;
  c.set("guest", guest);
  return guest;
}

/** 登録の途中の情報を、いまの中身から change で作ったものに書き換える（src/infra/db/signups.ts の save） */
export const saveSignUp = (c: C, tokenHash: string, change: (current: SignUpData) => SignUpData | null) =>
  c.var.store.signUps.save(tokenHash, change, new Date());

/**
 * 登録の途中の情報と一時画像を消す（取り消し）。登録を完了する処理が先に受け付けていれば、どれも残して false。Cookie は、もう何も指さないので
 * 残す（消すと、同じ端末で始め直した人の新しい Cookie を、遅れて届いた応答が消す）
 */
export async function cancelSignUp(c: C, tokenHash: string): Promise<boolean> {
  const { taken, draftIcon } = await c.var.store.signUps.cancel(tokenHash);
  if (taken === "busy") return false;
  if (draftIcon) await c.var.icons.remove(draftIcon, true);
  return true;
}

/**
 * この端末での確認を終える（ログアウト・退会）。登録の途中の情報と一時画像と Cookie を消す。登録を完了する処理が先に受け付けていれば、Cookie は
 * 残し（登録が済んだかを答えるため）、離れたことをその処理に知らせる。消せなくても、ログアウトと退会は止めずに、Cookie を消す（残った情報は
 * 1 時間で切れ、毎日の掃除が消す）
 */
export async function leaveSignUp(c: C) {
  const cookie = signUpCookieName(c.env.config);
  const token = getCookie(c, cookie);
  if (!token) return;
  try {
    const { taken, draftIcon } = await c.var.store.signUps.leave(await sha256(token));
    if (draftIcon) await c.var.icons.remove(draftIcon, true);
    if (taken === "busy") return;
  } catch {
    c.var.emit({ event: "signup.leave_failed" });
  }
  clearCookie(c, cookie);
}
