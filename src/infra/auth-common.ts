// 会員（auth.ts）・サービス管理者（admin-auth.ts）・施設のスタッフ（staff-auth.ts）の Better Auth に共通の設定と、
// 送信待ちのメールの組み立て（mailQueues。画面の処理でも使う。src/app.ts）
import { connect } from "cloudflare:sockets";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, getSessionFromCtx } from "better-auth/api";
import type { EmailOTPOptions } from "better-auth/plugins/email-otp";
import { passkey } from "@better-auth/passkey";
import { z } from "zod";
import type { AppConfig, Bindings } from "../config.ts";
import { CODE_LENGTH, CODE_SEC, CODE_TRIES } from "../domain/fields.ts";
import { otpMail } from "../domain/mail.ts";
import { seal, signOf } from "../domain/seal.ts";
import { cookieOptions, FRESH_AGE_SEC } from "../domain/session.ts";
import { insiderPerson, memberPerson, SWITCHED, switchedValue } from "../domain/switched.ts";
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
      // 送信などを待たずに応答する（会員の確認コードの送信は、画面が auth.ts の sendLoginCode・sendChangeCode で終わりを待つ）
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
  expiresIn: CODE_SEC,
  allowedAttempts: CODE_TRIES,
  storeOTP: "hashed",
} as const;

/** コードを確かめて使い終わる API */
const USES = new Set(["/sign-in/email-otp", "/email-otp/change-email"]);
/** コードを確かめるときに送るもの */
const sentCode = z.object({ otp: z.string() });
/** データベースの処理のもとになった、認証の API の呼び出し */
export type CallContext = { path?: string; body?: unknown } | null;
/** Better Auth が消そうとしている行 */
export type CodeRow = { identifier: string; value: string; expiresAt: Date };

/**
 * コードを置く表（verification）の行を、Better Auth が消してよいか（databaseHooks の delete.before）。
 *
 * コードの照合は、いまあるコードを消してから比べ、違えば書き戻す。前のコードを確かめる途中に再送が重なり、書き戻す前に D1 が失敗すると、送った
 * ばかりのコードが消えるので、違うコードは消させない。Better Auth は間違えた回数を数えられなくなるので、照合の前に、必ず src/infra/db/codes.ts の
 * refusal で数える（数えずに照合の API を呼ぶと、3 回の制限が無くなる）。消すコードは行の番号で指すので、コードを作るたびに番号を替えないと、読んで
 * から消すまでに再送が重なったときに、新しいコードが消える。
 *
 * 期限の切れた行は消させる。照合のはじめに、ほかの人の分もまとめて消すので、1 行でも止めると、すべて残る
 */
export const canDropCode = async ({ identifier, value, expiresAt }: CodeRow, context: CallContext) =>
  !USES.has(context?.path ?? "") ||
  !identifier.includes("-otp-") ||
  expiresAt < new Date() ||
  isCodeOf(value, sentCode.parse(context?.body).otp);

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
export const VERIFY_REGISTRATION = "/passkey/verify-registration";
const PASSKEY_REGISTRATION = new Set(["/passkey/generate-register-options", VERIFY_REGISTRATION]);

/** Better Auth の、処理の途中で呼ぶ関数が受け取るもの */
type AuthContext = Parameters<typeof getSessionFromCtx>[0];

/**
 * 残っていた画面から、後でログインした人のパスキーを作らせない（ほかの送信は src/http/opened-by.ts が確かめる）。スクリプトが送る、画面を
 * 開いた人の番号を、ログイン中の人と比べ、番号が無くても断る。page は、断られたスクリプトが開き直す、登録の画面
 */
export async function refuseSwitched(
  ctx: AuthContext,
  auth: Pick<AuthBindings, "config" | "secrets">,
  page: "/passkeys/add" | "/staff/passkey" | "/admin/passkey",
) {
  if (!PASSKEY_REGISTRATION.has(ctx.path)) return;
  const current = await getSessionFromCtx(ctx);
  const opener = ctx.headers?.get("x-opened-by") ?? null;
  if (!current || current.user.id === opener) return;
  const person = page === "/passkeys/add" ? memberPerson : insiderPerson;
  // 番号を送るのは画面のスクリプトだけなので、ほかのサイトのリンクから API を開いた人には、わけを出さない
  if (opener !== null) await leaveSwitched(ctx, auth, person(current.user.id), page);
  // ここで置いた Cookie は、エラーに添えないと応答に残らない
  const body = { code: "MEMBER_SWITCHED", message: "Opened by another member" };
  throw new APIError("CONFLICT", body, ctx.responseHeaders);
}

/**
 * パスキーの登録と同時に、ログインさせない（画面のスクリプトは頼まない）。応答の本文にログインのトークンと会員の情報が入り、サービス管理者では、
 * 新しいログインで登録の後の確かめをすり抜けるため
 */
export function refuseRegistrationSession(ctx: Pick<AuthContext, "path" | "body">) {
  if (ctx.path !== VERIFY_REGISTRATION) return;
  if (z.object({ createSession: z.unknown() }).safeParse(ctx.body).data?.createSession) throw new APIError("FORBIDDEN");
}

/** 次に画面 pathname を開いたいまの人（person）に、使う人が替わったわけを 1 回だけ出す（src/http/opened-by.ts の reopen と同じ印を置く） */
export async function leaveSwitched(
  ctx: Pick<AuthContext, "setCookie">,
  { config, secrets }: Pick<AuthBindings, "config" | "secrets">,
  person: string,
  pathname: string,
) {
  const value = switchedValue(await signOf(secrets.authSecret, person), pathname);
  ctx.setCookie(SWITCHED, await seal(secrets.authSecret, SWITCHED, value), cookieOptions(config, FRESH_AGE_SEC));
}

/**
 * Better Auth を作り、画面の処理に渡す部分（API とリクエストの処理）だけを返す。インスタンスは options（秘密と D1）を持つので、そのまま
 * 渡すと console.log などで実行時に秘密が出る。思いがけない例外は、本文の無い 500 にする（記録するのは、HTTP の共通処理）。
 *
 * アドレスの字を %xx に変えた要求は、渡さずに断る。Hono は %xx を字に戻してから API を選ぶが、Better Auth は戻さないアドレスごとに
 * 回数を数えるので、渡すと、書き方のぶんだけ、制限の表に行が増える。開けている API のアドレスは、英字と記号だけで、% は要らない
 */
export function createBetterAuth<Options extends BetterAuthOptions>(options: Options) {
  const { api, handler } = betterAuth(options);
  return {
    api,
    handler: async (request: Request) => {
      if (new URL(request.url).pathname.includes("%")) return new Response(null, { status: 404 });
      try {
        return await handler(request);
      } catch {
        return new Response(null, { status: 500, statusText: "Internal Server Error" });
      }
    },
  };
}
