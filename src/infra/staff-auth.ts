// 施設のスタッフの認証（Better Auth）。会員（auth.ts）・サービス管理者（admin-auth.ts）とは、テーブル・Cookie・API の経路を分ける。
// ログインはメールのコードかパスキー。施設・所属・招待は organization プラグインの標準の機能を使い、
// 施設を作るのと代表者を招待するのは、サービス管理者だけ（src/infra/db/tenants.ts）
import { connect } from "cloudflare:sockets";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from "better-auth/api";
import { emailOTP } from "better-auth/plugins/email-otp";
import { organization, type OrganizationOptions } from "better-auth/plugins/organization";
import { defaultRoles, memberAc } from "better-auth/plugins/organization/access";
import { passkey } from "@better-auth/passkey";
import type { AppConfig, Bindings } from "../config.ts";
import { type Mail, otpMail, staffPasskeyMail } from "../domain/mail.ts";
import { FRESH_AGE_SEC } from "../domain/session.ts";
import { TENANT_INVITE_DAYS } from "../domain/tenant.ts";
import { deviceLabel, formatJst } from "../domain/ua.ts";
import type { Logger } from "./log.ts";
import { sendCodeMail, sendMail } from "./mail.ts";
import { notificationQueue } from "./notification-outbox.ts";
import { loginAudit } from "./own-audit.ts";
import { staffModels, staffTables, tenantSchema } from "./schema.ts";

const SESSION_SEC = 7 * 24 * 60 * 60;

/** パスキーを登録したら、本人にメールで知らせる（知らないうちに足されたときに、気づけるようにする） */
const passkeyNotice = (config: AppConfig, queueMail: (mail: Mail) => Promise<void>) =>
  createAuthMiddleware(async (ctx) => {
    if (ctx.path !== "/passkey/verify-registration" || isAPIError(ctx.context.returned)) return;
    const current = await getSessionFromCtx(ctx);
    if (!current) return;
    const device = deviceLabel(ctx.headers?.get("user-agent"));
    await queueMail(staffPasskeyMail(config, current.user.email, formatJst(new Date()), device));
  });

/**
 * ログインしたら、その日時をスタッフに残す（スタッフの一覧に出す）。同じ端末でログインし直したときは（本人の確認も）、
 * 前のログインを消す。Cookie を置き換えるだけだと、使えるまま残る
 */
const databaseHooks: NonNullable<BetterAuthOptions["databaseHooks"]> = {
  session: {
    create: {
      after: async ({ userId, createdAt }, ctx) => {
        if (!ctx) return;
        const { internalAdapter } = ctx.context;
        await internalAdapter.updateUser(userId, { lastLoginAt: createdAt });
        const current = await getSessionFromCtx(ctx);
        if (current) await internalAdapter.deleteSession(current.session.token);
      },
    },
  },
};

/** 停止中の施設の招待では、参加できない */
const organizationHooks: OrganizationOptions["organizationHooks"] = {
  beforeAcceptInvitation: async ({ organization: tenant }) => {
    if (tenant["disabledAt"]) throw new APIError("FORBIDDEN");
  },
};

export function createStaffAuth(
  { DB, config, secrets }: Pick<Bindings, "DB" | "config" | "secrets">,
  executionCtx: Pick<ExecutionContext, "waitUntil">,
  log: Logger,
) {
  const appName = `${config.appName} 施設`;
  const origin = new URL(config.baseUrl).origin;
  const queueMail = notificationQueue(
    DB,
    (mail) => sendMail(config, secrets, mail, connect),
    (task) => executionCtx.waitUntil(task),
    log,
  );

  const { api, handler } = betterAuth({
    ...staffModels,
    logger: { disabled: true },
    appName,
    baseURL: config.baseUrl,
    basePath: "/staff/api/auth",
    secret: secrets.authSecret,
    database: DB,
    telemetry: { enabled: false },
    trustedOrigins: [origin],
    onAPIError: { throw: true },
    rateLimit: { enabled: true, storage: "database", window: 60, max: 60 },
    // 使い続けても延ばさない（辞めた人の端末に、ログインが残り続けないようにする）
    session: { ...staffModels.session, expiresIn: SESSION_SEC, disableSessionRefresh: true, freshAge: FRESH_AGE_SEC },
    advanced: {
      cookiePrefix: "staff",
      useSecureCookies: config.secure,
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      backgroundTasks: { handler: (p: Promise<unknown>) => executionCtx.waitUntil(p) },
    },
    hooks: { after: passkeyNotice({ ...config, appName }, queueMail) },
    databaseHooks,
    plugins: [
      emailOTP({
        otpLength: 6,
        expiresIn: 300,
        allowedAttempts: 3,
        storeOTP: "hashed",
        // 送信は応答の後に行う。待つと、応答の速さと失敗の表示から、スタッフのアドレスかどうかが分かるため
        async sendVerificationOTP({ email, otp, type }) {
          const child = log.background();
          await sendCodeMail(config, secrets, otpMail({ ...config, appName }, email, otp, type), connect)
            .catch(() => child.emit({ event: "code.send_failed" }))
            .finally(() => child.finish());
        },
      }),
      passkey({
        rpID: new URL(config.baseUrl).hostname,
        rpName: appName,
        origin,
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
      }),
      organization({
        schema: tenantSchema,
        // 標準の役割（owner・admin・member）に足す、外部スタッフ（src/domain/tenant.ts）。担当者と同じく、だれも扱えない
        roles: { ...defaultRoles, external: memberAc },
        allowUserToCreateOrganization: false,
        disableOrganizationDeletion: true,
        invitationExpiresIn: TENANT_INVITE_DAYS * 24 * 60 * 60,
        requireEmailVerificationOnInvitation: true,
        // cancelPendingInvitationsOnReInvite は付けない: 既定のまま、招待中の人への招待し直しを断る。
        // 付けると前の招待が役割を確かめずに取り消されるため（features/staff/staffing.ts で先に取り消しを求める）
        organizationHooks,
      }),
      staffTables,
      loginAudit(DB, log.emit, "staff"),
    ],
  });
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

export type StaffAuth = ReturnType<typeof createStaffAuth>;
