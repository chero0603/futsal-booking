// 会員（auth.ts）・サービス管理者（admin-auth.ts）・施設のスタッフ（staff-auth.ts）の Better Auth に共通の設定と、
// 送信待ちのメールの組み立て（mailQueues。画面の処理でも使う。src/app.ts）
import { connect } from "cloudflare:sockets";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, getSessionFromCtx } from "better-auth/api";
import type { EmailOTPOptions } from "better-auth/plugins/email-otp";
import { passkey } from "@better-auth/passkey";
import { z } from "zod";
import type { AppConfig, Bindings } from "../config.ts";
import { CODE_LENGTH, CODE_TRIES } from "../domain/fields.ts";
import { otpMail } from "../domain/mail.ts";
import { isCodeOf } from "./db/codes.ts";
import type { Logger } from "./log.ts";
import { sendCodeMail } from "./mail.ts";
import { notificationQueue, pendingMailSender } from "./notification-outbox.ts";
import { senderOf } from "./sender.ts";

export type AuthBindings = Pick<Bindings, "DB" | "config" | "secrets">;

/** cookiePrefix の既定は、Better Auth の既定と同じ */
export const commonOptions = (
  { DB, config, secrets }: AuthBindings,
  executionCtx: Pick<ExecutionContext, "waitUntil">,
  cookiePrefix = "better-auth",
) =>
  ({
    logger: { disabled: true },
    baseURL: config.baseUrl,
    secret: secrets.authSecret,
    database: DB,
    telemetry: { enabled: false },
    trustedOrigins: [config.baseUrl],
    // better-call は APIError を応答に変換するが、その他の例外はそのまま console に出す。後者だけを createBetterAuth で受ける
    onAPIError: { throw: true },
    rateLimit: { enabled: true, storage: "database", window: 60, max: 60 },
    advanced: {
      cookiePrefix,
      // 要求のたびに作るので、切らないと、画面を開くたびに、表の形を確かめる文が表の数だけ流れる。形は test/schema.test.ts が確かめる
      database: { validateSchema: false },
      useSecureCookies: config.secure,
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      // 送信などを待たずに応答する（会員の確認コードの送信は、画面が auth.ts の sendCode で終わりを待つ）
      backgroundTasks: { handler: (task: Promise<unknown>) => executionCtx.waitUntil(task) },
    },
  }) satisfies BetterAuthOptions;

/** メールを送信待ちに入れて送る関数（queueMail）と、送信待ちのメールを送る関数（sendQueuedMails）。送るのは、応答の後 */
export function mailQueues(
  { DB, config, secrets }: AuthBindings,
  executionCtx: Pick<ExecutionContext, "waitUntil">,
  log: Logger,
) {
  const sender = senderOf(config, secrets);
  const later = (task: Promise<unknown>) => executionCtx.waitUntil(task);
  return {
    queueMail: notificationQueue(DB, sender, later, log),
    sendQueuedMails: pendingMailSender(DB, sender, later, log),
  };
}

/** 確認コードの決まり */
export const CODE_RULES = {
  otpLength: CODE_LENGTH,
  expiresIn: 300,
  allowedAttempts: CODE_TRIES,
  storeOTP: "hashed",
} as const;

/** コードを送る API と、コードを確かめて使い終わる API */
const SENDS = new Set(["/email-otp/send-verification-otp", "/email-otp/request-email-change"]);
const USES = new Set(["/sign-in/email-otp", "/email-otp/change-email"]);
/** コードを確かめるときに送るもの */
const sentCode = z.object({ otp: z.string() });
/** データベースの処理のもとになった、認証の API の呼び出し */
export type CallContext = { path?: string; body?: unknown } | null;
/** Better Auth が消そうとしている行 */
export type CodeRow = { identifier: string; value: string; expiresAt: Date };

/**
 * コードを置く表（verification）の行を、作る前と消す前の処理（databaseHooks）。
 *
 * コードの照合は、いまあるコードを消してから比べ、違えば書き戻す。前のコードを確かめる途中に再送が重なり、書き戻す前に D1 が失敗すると、送った
 * ばかりのコードが消えるので、違うコードは消させない。Better Auth は間違えた回数を数えられなくなるので、照合の前に、必ず src/infra/db/codes.ts の
 * refusal で数える（数えずに照合の API を呼ぶと、3 回の制限が無くなる）。消すコードは行の番号で指すが、番号は宛先ごとに同じなので、読んでから
 * 消すまでに再送が重なっても別の行になるように、送るたびに番号を替える。
 *
 * 期限の切れた行は消させる。照合のはじめに、ほかの人の分もまとめて消すので、1 行でも止めると、すべて残る
 */
export const codeRows = {
  create: {
    before: async (_: unknown, context: CallContext) =>
      SENDS.has(context?.path ?? "") ? { data: { id: crypto.randomUUID() } } : undefined,
  },
  delete: {
    before: async ({ identifier, value, expiresAt }: CodeRow, context: CallContext) =>
      !USES.has(context?.path ?? "") ||
      !identifier.includes("-otp-") ||
      expiresAt < new Date() ||
      isCodeOf(value, sentCode.parse(context?.body).otp),
  },
};

/**
 * サービス管理者とスタッフへの、確認コードの送信。応答の後に行い、送れなくても画面には出さない。待つと、応答の速さと失敗の表示から、
 * 登録のあるアドレスかどうかが分かるため
 */
export const sendCodeQuietly =
  (
    { config, secrets }: Pick<Bindings, "config" | "secrets">,
    appName: string,
    log: Logger,
  ): EmailOTPOptions["sendVerificationOTP"] =>
  ({ email, otp, type }) =>
    sendCodeMail(config, secrets, otpMail({ ...config, appName }, email, otp, type), connect).catch(() =>
      log.background().emit({ event: "code.send_failed" }),
    );

/** rpName は、端末のパスキーの一覧に出る名前 */
export const passkeyPlugin = ({ baseUrl }: AppConfig, rpName: string) =>
  passkey({
    rpID: new URL(baseUrl).hostname,
    rpName,
    origin: baseUrl,
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });

/** 画面のスクリプト（src/client/passkey.client.js）が直接呼ぶ、パスキーの登録 */
const PASSKEY_REGISTRATION = new Set(["/passkey/generate-register-options", "/passkey/verify-registration"]);

/**
 * 残っていた画面から、後でログインした人のパスキーを作らせない（ほかの送信は src/http/opened-by.ts が確かめる）。スクリプトが送る、画面を
 * 開いた人の番号を、ログイン中の人と比べ、番号が無くても断る
 */
export async function refuseSwitched(ctx: Parameters<typeof getSessionFromCtx>[0]) {
  if (!PASSKEY_REGISTRATION.has(ctx.path)) return;
  const current = await getSessionFromCtx(ctx);
  if (current && current.user.id !== ctx.headers?.get("x-opened-by"))
    throw new APIError("CONFLICT", { code: "MEMBER_SWITCHED", message: "Opened by another member" });
}

/**
 * Better Auth を作り、画面の処理に渡す部分（API とリクエストの処理）だけを返す。インスタンスは options（秘密と D1）を持つので、そのまま
 * 渡すと console.log などで実行時に秘密が出る。思いがけない例外は、本文の無い 500 にする（記録するのは、HTTP の共通処理）
 */
export function createBetterAuth<Options extends BetterAuthOptions>(options: Options) {
  const { api, handler } = betterAuth(options);
  return {
    api,
    handler: async (request: Request) => {
      try {
        return await handler(request);
      } catch {
        return new Response(null, { status: 500, statusText: "Internal Server Error" });
      }
    },
  };
}
