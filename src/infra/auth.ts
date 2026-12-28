// 認証設定（Better Auth）。リクエストごとに作る。
import type { Logger } from "./log.ts";
import { connect } from "cloudflare:sockets";
import type { BetterAuthOptions } from "better-auth";
import { APIError, createAuthMiddleware, getOAuthState, getSessionFromCtx, isAPIError } from "better-auth/api";
import { admin } from "better-auth/plugins/admin";
import { emailOTP, type EmailOTPOptions } from "better-auth/plugins/email-otp";
import { z } from "zod";
import type { Bindings } from "../config.ts";
import { regionLabel } from "../domain/area.ts";
import { randomToken, sha256 } from "../domain/hash.ts";
import type { Emit } from "../domain/log.ts";
import { memberChangedMail, newDeviceMail, otpMail, type Mail } from "../domain/mail.ts";
import { canUseEmailLogin, isGmail, mailEnabled, providerSchema, SUSPENDED } from "../domain/member.ts";
import { cookieOptions, deviceCookieName, FRESH_AGE_SEC, isFresh, LOGIN_AGE_SEC } from "../domain/session.ts";
import { signUpCookieName, signUpGate } from "../domain/signup.ts";
import { deviceLabel, formatJst } from "../domain/ua.ts";
import {
  type CallContext,
  canDropCode,
  CODE_RULES,
  type CodeRow,
  commonOptions,
  createBetterAuth,
  mailQueues,
  passkeyPlugin,
  refuseRegistrationSession,
  refuseSwitched,
} from "./auth-common.ts";
import { codeStore } from "./db/codes.ts";
import { sessionStore } from "./db/credentials.ts";
import { deviceStore } from "./db/devices.ts";
import { memberStore } from "./db/members.ts";
import { pushDeviceStore } from "./db/push-devices.ts";
import { draftIconOf } from "./db/signups.ts";
import { userStore } from "./db/users.ts";
import { type Notices, preparedNotices } from "./notification-outbox.ts";
import { throttleStore } from "./db/throttle.ts";
import { type IconStore, iconStore } from "./icons.ts";
import { lineRevocation } from "./line-revocation.ts";
import { sendCodeMail } from "./mail.ts";
import { isAccountAdded, memberAudit } from "./member-audit.ts";
import { oidcChecks } from "./oidc-checks.ts";
import { reviewLogin } from "./review-login.ts";
import { appTables } from "./schema.ts";
import { SIGNUP_COMPLETE_PATH, signUpCompletion } from "./signup-completion.ts";
import { dropSignUp, startSocialSignUp } from "./social-signup.ts";

const DAY = 24 * 60 * 60;
/** コードを送るアドレスの形。Better Auth の、送る API と、アドレスを変える API と同じ（記号が続くものなどを断る） */
const sendable = z.email();

/**
 * Better Auth 自身は「ログイン直後」を確かめない API のうち、再認証の対象にするもの。
 * unlink-account・passkey の登録は freshAge で Better Auth が確かめる。
 */
const FRESH_ONLY_PATHS = new Set([
  "/link-social",
  "/passkey/delete-passkey",
  "/change-email",
  "/email-otp/request-email-change",
  "/email-otp/change-email",
]);

/** 会員に知らせる、パスキーの変更 */
const PASSKEY_CHANGES = new Set(["/passkey/verify-registration", "/passkey/delete-passkey"]);

/**
 * LINE・Google のログイン。鍵が設定されているものだけ使う。ID トークンを直接受け取るログインと追加は止める（disableIdTokenSignIn）。受け取ると、
 * どこかで漏れた ID トークンだけで、LINE・Google の画面を通らずにログインでき、10分ルールも抜けられる
 */
function socialProviders(secrets: Bindings["secrets"]) {
  return {
    ...(secrets.line
      ? {
          line: {
            ...secrets.line,
            // 新規登録はログイン画面のボタン（requestSignUp: true）からだけ受け付ける
            disableImplicitSignUp: true,
            disableIdTokenSignIn: true,
            // LINE からはメールアドレスを受け取らない（email 権限の申請も不要）。
            // LINE のメールアドレスは「未確認」扱いになり、同じアドレスでメールのコードで
            // ログインされると Better Auth が LINE の連携を消してしまうため。
            // メールアドレスは、新規登録の画面で確認コードを使って登録してもらう。
            disableDefaultScope: true,
            scope: ["openid", "profile"],
            // Better Auth はメールアドレスの無い認証を断るので、仮の値を渡す（会員には保存しない）
            mapProfileToUser: (profile) => ({
              email: `line-${profile.sub}@noemail.invalid`,
              emailVerified: false,
            }),
          },
        }
      : {}),
    ...(secrets.google
      ? {
          google: {
            ...secrets.google,
            disableImplicitSignUp: true,
            disableIdTokenSignIn: true,
            prompt: "select_account" as const,
            // 同じ Google Cloud のプロジェクトの、ほかの機能で許した権限を、ログインのトークンに混ぜない
            includeGrantedScopes: false,
            // 明示的な連携は Better Auth が元のログイン状態を確かめる。自動連携では
            // Google が現在の所有者を保証できる Gmail と Workspace だけを信用する。
            mapProfileToUser: async (profile) => ({
              emailVerified:
                profile.email_verified === true &&
                (isGmail(profile.email) ||
                  (typeof profile.hd === "string" && profile.hd.trim().length > 0) ||
                  Boolean((await getOAuthState())?.link)),
            }),
          },
        }
      : {}),
  } satisfies BetterAuthOptions["socialProviders"];
}

/** 認証の前後の処理: 重要な操作の前の確認（10分ルール）と通知。ログインしたときは、同じ端末の前の人の確認を切り、端末を記録する */
function authHooks(
  { DB, config, secrets }: Pick<Bindings, "DB" | "config" | "secrets">,
  icons: IconStore,
  queueMail: (mail: Mail) => Promise<void>,
  notices: Notices,
  cf: unknown,
  emit: Emit,
) {
  return {
    before: createAuthMiddleware(async (ctx) => {
      if (FRESH_ONLY_PATHS.has(ctx.path)) {
        const current = await getSessionFromCtx(ctx);
        if (current && !isFresh(current.session.createdAt)) {
          throw new APIError("FORBIDDEN", { code: "SESSION_NOT_FRESH", message: "Session is not fresh" });
        }
      }
      await refuseSwitched(ctx, { config, secrets }, "/passkeys/add");
      refuseRegistrationSession(ctx);
      if (PASSKEY_CHANGES.has(ctx.path)) {
        const current = await getSessionFromCtx(ctx);
        if (current && canUseEmailLogin(config, current.user)) {
          const mail = memberChangedMail(config, current.user.email, formatJst(new Date()), "パスキー");
          await notices.hold(ctx.path, mail);
        }
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (!isAPIError(ctx.context.returned)) await notices.send(ctx.path);

      const created = ctx.context.newSession;
      if (!created) return;
      const { user } = created;
      const cookieName = deviceCookieName(config);
      let deviceId = ctx.getCookie(cookieName);
      const label = deviceLabel(ctx.headers?.get("user-agent"));
      const keepDevice = (id: string) => ctx.setCookie(cookieName, id, cookieOptions(config, 400 * DAY));
      // ログインの期限を延ばしただけのときは、この端末の Cookie と記録も延ばす。使い続けているのに 400 日で消えると、次にほかの端末から
      // ログインされたときに、最初の端末と取り違えて知らせないため
      if (Date.now() - new Date(created.session.createdAt).getTime() > 60_000) {
        if (deviceId && (await touchDevice(DB, emit, created.session, await sha256(deviceId), label)))
          keepDevice(deviceId);
        return;
      }

      // 共用の端末で、前の人が確かめた状態（登録の途中の情報と一時画像）を切り、Cookie も消す。その人の登録を受け付けている間なら、その登録が
      // 失敗しても途中の情報は戻らず、会員ができても、この端末のログインは替わらない。登録の完了でのログインは、本人のものなので残す（二重に送った
      // ときに、受け付けたと答える）
      const signUpCookie = signUpCookieName(config);
      const signUp = ctx.getCookie(signUpCookie);
      if (signUp && ctx.path !== SIGNUP_COMPLETE_PATH) {
        await dropSignUp(DB, icons, signUp);
        ctx.setCookie(signUpCookie, "", cookieOptions(config, 0));
      }

      if (!deviceId || !/^[A-Za-z0-9_-]{32,64}$/.test(deviceId)) deviceId = randomToken();
      keepDevice(deviceId);

      const hash = await sha256(deviceId);
      // 前の人が、ログアウトせずに使い終えていたら、その人のログインを終わらせ、その人への通知も、この端末に送らない。ログインを残すと、
      // 前の人のときに送った要求の応答（期限を延ばした Cookie）が遅れて届いたときに、前の人の画面に戻る
      const previous = await ctx.getSignedCookie(ctx.context.authCookies.sessionToken.name, ctx.context.secret);
      if (previous) await sessionStore(DB).endOther(previous, user.id);
      const phones = pushDeviceStore(DB);
      await phones.leave(hash, user.id);
      await phones.follow(hash, created.session, previous || null, new Date());
      await trackDeviceLogin({ DB, config }, user, hash, label, regionLabel(cf), queueMail);
    }),
  };
}

/**
 * ログインの期限を延ばしたときに、その端末の記録も延ばす。延ばせたら true（記録の無い端末では、何もしない）。通知を受け取る設定も、延ばした
 * ログインに移す。もう一度ログインした時点では、前のログインに残すことがあり（push-devices.ts の follow）、そのままでは、前のログインの期限が
 * 切れたときに届かなくなるため。ログインは続いているので、D1 の障害でどちらかができなくても、もう一方は行い、例外は出さず（開いた画面を
 * 止めない）、診断ログに device.touch_failed を出す。次に延ばす日に、もう一度行う
 */
async function touchDevice(
  DB: D1Database,
  emit: Emit,
  login: { id: string; userId: string },
  hash: string,
  label: string,
) {
  const [devices, phones, now] = [deviceStore(DB), pushDeviceStore(DB), new Date()];
  const touch = async () => {
    const known = await devices.find(login.userId, hash);
    if (known) await devices.touch(known, label, now);
    return known !== null;
  };
  // このログインの設定がもうあれば、移さない（設定は、ログイン 1 つに 1 台）
  const movePush = async () => (await phones.has(login.id)) || phones.follow(hash, login, null, now);
  const [touched, moved] = await Promise.allSettled([touch(), movePush()]);
  if (touched.status === "rejected" || moved.status === "rejected") emit({ event: "device.touch_failed" });
  return touched.status === "fulfilled" && touched.value;
}

/** 新しい端末を記録し、初回以外は、確認済みのメールアドレスに知らせる（会員ごとに1時間3通まで） */
async function trackDeviceLogin(
  { DB, config }: Pick<Bindings, "DB" | "config">,
  user: { id: string; email: string; emailVerified: boolean },
  hash: string,
  label: string,
  region: string | null,
  queueMail: (mail: Mail) => Promise<void>,
) {
  const devices = deviceStore(DB);
  const now = new Date();
  const known = await devices.find(user.id, hash);
  if (known) return devices.touch(known, label, now);
  const isSignUp = (await devices.count(user.id)) === 0;
  await devices.add(user.id, hash, label, now, !isSignUp);
  if (isSignUp || !canUseEmailLogin(config, user)) return;
  const allowed = await throttleStore(DB).take([{ key: `notify:${user.id}`, limit: { windowSec: 3600, max: 3 } }]);
  if (allowed.ok) await queueMail(newDeviceMail(config, user.email, formatJst(now), label, region));
}

type Account = { providerId: string; userId: string };

/**
 * LINE・Google のトークンと期限は、ログイン方法の行を作るときも、ログインや追加で書き直すときも、残さない（本人を確かめるときだけに使う）。
 * null にするのは、undefined だと更新の文から外れて、前の値が残るため
 */
const withoutTokens = async () => ({
  data: {
    accessToken: null,
    refreshToken: null,
    idToken: null,
    accessTokenExpiresAt: null,
    refreshTokenExpiresAt: null,
  },
});

function accountDatabaseHooks(DB: D1Database, config: Bindings["config"], notices: Notices, icons: IconStore) {
  /** ログイン方法を足したとき（解除は src/features/link/routes.ts） */
  const added = {
    before: async (account: Account, context: { path: string } | null) => {
      if (!context || !isAccountAdded(context.path)) return;
      if (!providerSchema.safeParse(account.providerId).success) return;
      // 停止中の会員には、LINE・Google の自動のつなぎ込みでもログイン方法を足さず、ほかのログイン方法と同じ案内にする
      // （同時の停止は、DB のトリガー account_refuse_suspended でも断る）
      if ((await memberStore(DB).find(account.userId))?.suspended)
        throw new APIError("FORBIDDEN", { code: SUSPENDED, message: SUSPENDED });
      const email = await userStore(DB).notificationEmail(account.userId);
      if (!email || !mailEnabled(config)) return;
      const mail = memberChangedMail(config, email, formatJst(new Date()), "ログイン方法");
      await notices.hold(`add:${account.providerId}`, mail);
    },
    after: (account: Account) => notices.send(`add:${account.providerId}`),
  };
  return {
    account: {
      create: {
        before: async (account: Account, context: { path: string } | null) => {
          await added.before(account, context);
          return withoutTokens();
        },
        after: added.after,
      },
      update: { before: withoutTokens },
    },
    /**
     * 消してよいかは、スタッフ・サービス管理者と同じ（canDropCode）。期限の切れた登録の途中の情報が消えるときは、それだけが知っている一時画像も
     * 消す
     */
    verification: {
      delete: {
        before: async (row: CodeRow, context: CallContext) => {
          if (!(await canDropCode(row, context))) return false;
          const icon = draftIconOf(row.value);
          if (icon) await icons.remove(icon, true);
          return true;
        },
      },
    },
  } satisfies NonNullable<BetterAuthOptions["databaseHooks"]>;
}

/**
 * 会員を作るのは新規登録の完了の処理だけ。Better Auth が自分で作る経路（メールのコード、LINE・Google のコールバック）は止めて登録の途中に
 * 回す（src/domain/signup.ts）。LINE・Google は、ここで確かめた識別子を登録の途中の情報にする
 */
function stopSignUp(
  DB: D1Database,
  config: Bindings["config"],
  icons: IconStore,
  emit: Emit,
): NonNullable<NonNullable<BetterAuthOptions["user"]>["validateUserInfo"]> {
  return async ({ user, source }, ctx) => {
    const verdict = signUpGate(source);
    if (verdict && source.method === "oauth" && source.oauth) {
      await startSocialSignUp(DB, config, ctx, { user, oauth: source.oauth }, icons, emit);
    }
    return verdict;
  };
}

/**
 * 画面の処理に渡す Better Auth。API とリクエストの処理と、確認コードを送る関数（sendLoginCode・sendChangeCode）などだけを返す。cf は、
 * Cloudflare が要求に付ける位置情報
 */
export function createAuth(
  { DB, ICONS, IMAGES, config, secrets }: Omit<Bindings, "METRICS">,
  executionCtx: Pick<ExecutionContext, "waitUntil">,
  log: Logger,
  cf?: unknown,
) {
  const { queueMail, sendQueuedMails } = mailQueues({ DB, config, secrets }, executionCtx, log);
  const notices = preparedNotices(DB, sendQueuedMails);
  const codes = codeStore(DB);
  /** コードを送り、終わりを待つ。画面を閉じられても、送り終わるまで続ける。送れなければ、例外にする（画面で知らせるため） */
  const sendCode: EmailOTPOptions["sendVerificationOTP"] = ({ email, otp, type }) => {
    const sent = sendCodeMail(config, secrets, otpMail(config, email, otp, type), connect);
    executionCtx.waitUntil(sent.catch(() => {}));
    return sent;
  };
  const review = reviewLogin(DB, secrets.review);
  const icons = iconStore(ICONS, IMAGES, log);

  const auth = createBetterAuth({
    ...commonOptions({ DB, config, secrets }, executionCtx),
    appName: config.appName,
    socialProviders: socialProviders(secrets),

    account: {
      // LINE・Google の画面にいる間の情報（state・PKCE の値・戻り先。追加では会員の番号とメールアドレスも）は、D1 に置かず、暗号化した
      // 10 分の Cookie に置く。D1 では、相手の画面で閉じると、期限を過ぎても、次の掃除（1 日 1 回）まで平文で残る
      storeStateStrategy: "cookie",
      accountLinking: {
        enabled: true,
        // Google は上の判定と既存会員側の確認が両方必要なため、信頼済みに含めない。
        // LINE には会員ごとに違う仮のアドレスを渡すので、メールアドレスで別の会員に
        // つながることはない。LINE のアドレスは常に「未確認」なので、マイページからの
        // 追加登録を通すために信頼済みに含める。
        trustedProviders: ["line"],
        // マイページからの追加登録は、メールアドレスが違っていても受け付ける
        allowDifferentEmails: true,
        // 最後のログイン方法を外せないことは、画面側で「ほかのログイン方法が残るか」で確かめる
        allowUnlinkingAll: true,
      },
    },

    session: {
      expiresIn: LOGIN_AGE_SEC,
      updateAge: DAY,
      freshAge: FRESH_AGE_SEC,
      // ログインを読むだけでは、期限を延ばさない（延ばすときかどうかだけを返す）。延ばすのは src/http/session.ts の extend だけ。ほかの API が
      // 中で延ばすと、D1 の期限だけが延びて、端末の Cookie が先に切れる
      deferSessionRefresh: true,
    },

    user: { validateUserInfo: stopSignUp(DB, config, icons, log.emit) },

    // OAuth の途中で失敗したときの戻り先（errorCallbackURL がない場合）
    onAPIError: { throw: true, errorURL: `${config.baseUrl}/login` },

    databaseHooks: accountDatabaseHooks(DB, config, notices, icons),

    hooks: authHooks({ DB, config, secrets }, icons, queueMail, notices, cf, log.emit),

    plugins: [
      emailOTP({
        ...CODE_RULES,
        changeEmail: { enabled: true },
        sendVerificationOTP: sendCode,
      }),
      passkeyPlugin(config, config.appName),
      appTables,
      // 会員の利用停止（docs/rules.md「会員の利用停止」）。停止中の会員は、どの方法でも本人を確かめた後、ログインの状態を作る
      // 直前で止まる（BANNED_USER）。停止・再開はサービス管理者の画面（src/features/admin/members.ts）から行う
      admin(),
      signUpCompletion(review.signedUp),
      oidcChecks,
      lineRevocation({ config, secrets }, log.emit),
      memberAudit(DB, log.emit),
      review.plugin,
    ],
  });
  return {
    ...auth,
    /**
     * ログイン・本人確認のコードを email に送る（会員がいるかは調べない）。Better Auth の送る API には頼まない。前のコードを消してから新しい
     * コードを置くので、途中で D1 が失敗すると、どちらのコードも使えなくなる（src/infra/db/codes.ts の issue）
     */
    async sendLoginCode(email: string): Promise<void> {
      const type = "sign-in";
      const fixed = review.codeFor(email);
      const otp = await codes.issue(type, sendable.parse(email), "member", fixed);
      if (!fixed) await sendCode({ email, otp, type });
    },
    /**
     * 会員 user がアドレスを email に変えるコードを送る。ほかの会員のアドレスなら、コードは作るが、送らない。会員のいないアドレスと同じに、
     * 間違えすぎ・期限切れの文と、再送の間隔が出るようにする（会員かどうかを画面で知らせない）
     */
    async sendChangeCode(user: { id: string; email: string }, email: string): Promise<void> {
      const type = "change-email";
      if (email === user.email.toLowerCase()) throw new Error("今と同じメールアドレスです");
      const taken = await userStore(DB).emailTaken(email);
      const otp = await codes.issue(type, `${user.id}:${sendable.parse(email)}`);
      if (!taken) await sendCode({ email, otp, type });
    },
    /**
     * ログイン中の会員の API を call で呼ぶ。ログインを確かめた後に、ほかのタブでログアウトしていれば null（Better Auth は、消えたログインを
     * 例外にする）
     */
    async whileSignedIn<T>(call: () => Promise<T>): Promise<T | null> {
      try {
        return await call();
      } catch (error) {
        if (isAPIError(error) && error.status === "UNAUTHORIZED") return null;
        throw error;
      }
    },
  };
}

export type Auth = ReturnType<typeof createAuth>;
