// 確認コードの送信（src/usecases/send-code.ts）を画面から呼ぶ。
// 送信は c.var.auth.sendCode を通し、送れなかったときに例外が usecases に届くようにする（src/infra/auth.ts）
import type { ActorType } from "../domain/audit.ts";
import { signUpTakenMail } from "../domain/mail.ts";
import { limitKeyIp } from "../domain/throttle.ts";
import {
  codeUsed as codeUsedOf,
  emailWait as emailWaitOf,
  type Destination,
  sendEmailCode,
} from "../usecases/send-code.ts";
import type { C } from "./context.ts";

/** 回数制限に使う、リクエストの送り元の IP アドレス（Cloudflare が付ける。IPv6 は /64 にまとめる） */
export const clientIp = (c: C) => limitKeyIp(c.req.header("cf-connecting-ip") ?? "unknown");

/** 回数制限の記録での宛先。管理者とスタッフは、同じアドレスの会員のログインとは分けて数える */
const limitName = (email: string, role: ActorType) => (role === "member" ? email : `${role}:${email}`);

/** 回数の制限の中で、send で送り、結果を数える。to は送り先の種類（src/usecases/send-code.ts の Destination）、role はだれのコードか */
export const sendCodeTo = (
  c: C,
  email: string,
  to: Destination,
  send: () => Promise<unknown>,
  role: ActorType = "member",
) =>
  sendEmailCode(c.var.store.throttle, limitName(email, role), clientIp(c), send, c.var.emit, to, c.var.countFor(role));

/** 審査用のログインを使う間、会員のコードを送る画面が、応答までに少なくとも待つ時間（ミリ秒）。送信がふつうに終わるより長くする */
const MIN_WAIT_MS = 1500;
/**
 * ストアの審査用のログイン（docs/rules.md）を使う間は、応答までの時間をそろえる。審査用のアドレスにはメールを送らないので、待ち時間の短さから
 * 見分けられないようにするため
 */
const evenly = (c: C, send: () => Promise<unknown>) =>
  c.env.config.reviewLogin ? Promise.all([send(), new Promise((resolve) => setTimeout(resolve, MIN_WAIT_MS))]) : send();

/** ログイン・本人確認のコードをメールで送る。登録の有無にかかわらず同じ応答になる（未登録なら、コードを確かめたあと新規登録へ進む） */
export const sendLoginCode = (c: C, email: string, to: Destination) =>
  sendCodeTo(c, email, to, () =>
    evenly(c, () =>
      c.var.auth.sendCode(() =>
        c.var.auth.api.sendVerificationOTP({ body: { email, type: "sign-in" }, headers: c.req.raw.headers }),
      ),
    ),
  );

/** メールアドレスの登録・変更のコードを、新しいアドレスに送る。ほかの会員が使っているアドレスでも同じ応答（コードは送られない） */
export const sendChangeCode = (c: C, newEmail: string, to: Destination) =>
  sendCodeTo(c, newEmail, to, () =>
    c.var.auth.sendCode(() =>
      c.var.auth.api.requestEmailChangeEmailOTP({ body: { newEmail }, headers: c.req.raw.headers }),
    ),
  );

/** 送らないコードの種類（sendSignUpTakenNotice で作り、新規登録の確かめの画面で確かめる） */
export const NOTICE_OTP_TYPE = "email-verification";

/**
 * 新規登録で入力したメールアドレスがほかの会員のものだったとき、コードの代わりにお知らせを送る（docs/rules.md「会員登録の流れ」）。
 * 画面の応答を会員のいないアドレスと同じにするため、確認コードと同じ回数制限・送り方にし、コードは作るが送らない
 * （確かめの画面で、間違えた回数・有効期限の応答も同じになるように）。作るコードは、会員本人の認証コードとは別の種類
 * （このアプリでは使っていない email-verification）にし、本人の認証コードを上書きしない。provider は登録を始めた方法
 */
export const sendSignUpTakenNotice = (c: C, email: string, provider: "LINE" | "Google", to: Destination) =>
  sendCodeTo(c, email, to, () =>
    evenly(c, async () => {
      await c.var.auth.api.createVerificationOTP({ body: { email, type: NOTICE_OTP_TYPE } });
      await c.var.sendCodeMail(signUpTakenMail(c.env.config, email, provider));
    }),
  );

/** そのメールアドレスに次のコードを送れるまでの秒数（再送ボタンに出す） */
export const emailWait = (c: C, email: string, role: ActorType) =>
  emailWaitOf(c.var.store.throttle, limitName(email, role));

/**
 * role のコードを使い終わった宛先に、次のコードを、間隔を待たずに送れるようにする（src/usecases/send-code.ts の codeUsed）。コードは
 * もう使い終わっているので、できなくても、ログインなどはそのまま進める
 */
export const codeUsed = (c: C, email: string, role: ActorType, checkedAt: number) =>
  codeUsedOf(c.var.store.throttle, limitName(email, role), checkedAt).catch(() =>
    c.var.emit({ event: "code.reset_failed" }),
  );
