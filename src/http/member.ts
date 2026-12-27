// 会員の情報を、画面のために読む・変える共通の処理
import { sha256 } from "../domain/hash.ts";
import { getCookie } from "hono/cookie";
import { memberChangedMail, type Mail, type MemberChange } from "../domain/mail.ts";
import { canUseEmailLogin, type LinkedAccount, type Member } from "../domain/member.ts";
import { deviceCookieName } from "../domain/session.ts";
import type { Limit } from "../domain/throttle.ts";
import { formatJst, resumeTime } from "../domain/ua.ts";
import type { C } from "./context.ts";
import { clientIp } from "./send-code.ts";

/** 登録済みのログイン方法（LINE・Google）。updatedAt は、最後にそれでログインしたか、登録した時刻 */
export async function loadAccounts(c: C): Promise<(LinkedAccount & { updatedAt: Date })[]> {
  return c.get("auth").api.listUserAccounts({ headers: c.req.raw.headers });
}

/** この端末（端末の識別 Cookie）のハッシュ。Cookie が無ければ null */
export async function currentDeviceHash(c: C): Promise<string | null> {
  const id = getCookie(c, deviceCookieName(c.env.config));
  return id ? sha256(id) : null;
}

/** メールを後ろで送る。失敗しても画面の操作は続ける */
export const sendLater = (c: C, mail: Mail) => c.executionCtx.waitUntil(c.var.queueMail(mail));

/** 確認済みのメールアドレスへ、変更完了を知らせる */
export function notifyMemberChange(c: C, user: Member, change: MemberChange) {
  if (canUseEmailLogin(c.env.config, user)) notifyMemberChangeTo(c, user.email, change);
}

/** メールアドレスを変えたあと、新しい確認済みアドレスへ変更完了を知らせる */
export function notifyMemberChangeTo(c: C, email: string, change: MemberChange) {
  sendLater(c, memberChangedMail(c.env.config, email, formatJst(new Date()), change));
}

/**
 * アドレスを変えた後に、変えた後のアドレスも、同じ人のものとして残す（続けて変える操作や退会と重なると、離れる前に残せないため）。変更は
 * 済んでいるので、残せなくても止めない
 */
export const linkLater = (c: C, userId: string, email: string) =>
  c.executionCtx.waitUntil(
    c.var.store.openedTurns.link(userId, email).catch(() => c.var.emit({ event: "turns.link_failed" })),
  );

/** 同じ IP アドレスから、ほかの会員のものかを確かめられる回数（docs/rules.md「確認コードの再送」の上限） */
const TAKEN_CHECK_IP_LIMIT: Limit = { windowSec: 3600, max: 30 };

/**
 * ほかの会員のものかを確かめる前の回数制限。結果を知らせると、その電話番号が会員のものだと分かるので、回数を抑える。確かめてよければ
 * 1 回分を記録して null、上限なら画面に出す文
 */
export async function takenCheckLimit(c: C) {
  const v = await c.var.store.throttle.take([{ key: `taken:ip:${clientIp(c)}`, limit: TAKEN_CHECK_IP_LIMIT }]);
  return v.ok ? null : `確認の回数の上限に達しました。${resumeTime(v.retryAfterSec)}以降にお試しください。`;
}
