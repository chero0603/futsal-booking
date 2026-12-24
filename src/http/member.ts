// 会員の情報を、画面のために読む・変える共通の処理
import { sha256 } from "../domain/hash.ts";
import { getCookie } from "hono/cookie";
import { memberChangedMail, type Mail, type MemberChange } from "../domain/mail.ts";
import { canUseEmailLogin, type LinkedAccount, type Member } from "../domain/member.ts";
import { deviceCookieName } from "../domain/session.ts";
import { formatJst } from "../domain/ua.ts";
import { limitTakenCheck } from "../usecases/taken-check.ts";
import type { C } from "./context.ts";
import { clientIp } from "./send-code.ts";

/** 登録済みのログイン方法（LINE・Google） */
export async function loadAccounts(c: C): Promise<LinkedAccount[]> {
  return c.get("auth").api.listUserAccounts({ headers: c.req.raw.headers });
}

/** この端末（端末の識別 Cookie）のハッシュ。Cookie が無ければ null */
export async function currentDeviceHash(c: C): Promise<string | null> {
  const id = getCookie(c, deviceCookieName(c.env.config));
  return id ? sha256(id) : null;
}

/** メールを後ろで送る。失敗しても画面の操作は続ける */
export const sendLater = (c: C) => (mail: Mail) => c.executionCtx.waitUntil(c.var.queueMail(mail));

/** 確認済みのメールアドレスへ、変更完了を知らせる */
export function notifyMemberChange(c: C, user: Member, change: MemberChange, now = new Date()) {
  if (!canUseEmailLogin(c.env.config, user)) return;
  notifyMemberChangeTo(c, user.email, change, now);
}

/** メールアドレスを変えたあと、新しい確認済みアドレスへ変更完了を知らせる */
export function notifyMemberChangeTo(c: C, email: string, change: MemberChange, now = new Date()) {
  sendLater(c)(memberChangedMail(c.env.config, email, formatJst(now), change));
}

/** ほかの会員のものかを確かめる前の回数制限（src/usecases/taken-check.ts）。確かめてよければ null、上限なら画面に出す文 */
export const takenCheckLimit = (c: C) => limitTakenCheck(c.var.store.throttle, clientIp(c));
