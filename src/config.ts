// 環境変数（wrangler の vars と secrets）を、Workers の入口で 1 回だけ検査して型の付いた設定にする。
// 秘密を含まない設定（AppConfig）と秘密（Secrets）に分ける。秘密と D1 をそのまま扱うのは、入口（src/index.ts。定期処理の D1）、
// 合成（src/app.ts）、src/infra/ だけ。src/app.ts は、秘密と D1 を閉じ込めた関数（認証、D1 の読み書き、署名付き Cookie
// （src/http/cookies.ts）、送信、Turnstile）を c.var に入れる。画面の処理（src/features/・src/http/）の型には AppConfig しかなく
// （src/http/context.ts）、.secrets・.DB の読み出しは lint で止める。秘密の値と D1 そのものは、実行時にも Hono に渡さない。
// 必須（APP_NAME・BASE_URL・BETTER_AUTH_SECRET）が満たされないときだけ誤りにする。BETTER_AUTH_SECRET は、空だと Better Auth が
// 公開されている既定の鍵で動き、短いと、応答に渡す署名から当て推量で割り出せるので、32 文字に足りなければ起動しない。
// 任意の項目は、空文字や文字列以外なら「設定なし」とする。送信方法・ログイン方法・Turnstile は、必要な値がそろったときだけ使う。
import { z } from "zod";
import { baseUrlForRequest, isLocalBaseUrl } from "./dev-origin.ts";
import { isEmail, isSmtpAddress } from "./domain/email.ts";
import { isReviewCode, normalizeField } from "./domain/fields.ts";

type MailSettings =
  | { transport: "off" }
  // 認証コードをログに出すだけ。BASE_URL が localhost のときだけ（LAN の端末から開いたときも含む。src/dev-origin.ts）。
  // BASE_URL そのものが LAN のアドレスや *.local のときは使わない
  | { transport: "console" }
  // 手元の受信箱（compose.yaml の Mailpit）
  | { transport: "mailpit"; url: string; from: string }
  // Amazon SES（API v2）。鍵は Secrets.ses
  | { transport: "ses"; region: string; from: string }
  // SMTP（レンタルサーバーのメールアカウントなど。src/infra/smtp.ts）。ユーザーとパスワードは Secrets.smtp
  | SmtpSettings;

/**
 * SMTP の送り先。security は、tls = 465 番で最初から TLS、starttls = 587 番で STARTTLS に切り替える、
 * none = 暗号化しない（送り先がこの PC（localhost・127.0.0.1）のときだけ。e2e の仮のサーバーなど）
 */
export type SmtpSettings = {
  transport: "smtp";
  host: string;
  port: number;
  security: "tls" | "starttls" | "none";
  from: string;
};

export type AppConfig = {
  appName: string;
  baseUrl: string;
  /** HTTPS で公開しているか（Cookie の Secure・HSTS） */
  secure: boolean;
  /** マイページとログイン画面に出す利用規約・プライバシーポリシーの URL（https:// か http:// のときだけ） */
  termsUrl: string | undefined;
  privacyUrl: string | undefined;
  /** お問い合わせ先（https: のページか mailto:）。無ければ、お問い合わせの案内を出さない */
  supportUrl: string | undefined;
  mail: MailSettings;
  /** スマホの通知の送り方。expo は Expo に頼み、console は送らずにログに出すだけ（MailSettings の console と同じときだけ） */
  push: "off" | "expo" | "console";
  /** 使われていない、会員でないお客さんと会員や、外れたスタッフなどの情報の自動の削除（docs/data-retention.md）。count は、消さずに、人数をログに出すだけ */
  autoErase: "off" | "count" | "on";
  /** Turnstile のサイトキー（秘密鍵もあるときだけ。無ければ Turnstile を使わない） */
  turnstileSiteKey: string | undefined;
  /** 設定済みのログイン方法 */
  providers: { line: boolean; google: boolean };
  /** ストアの審査用のログインを使うか（アドレスとコードは Secrets.review） */
  reviewLogin: boolean;
};

type OAuthClient = { clientId: string; clientSecret: string };

export type Secrets = {
  /** Better Auth と、暗号化した Cookie の鍵 */
  authSecret: string;
  line: OAuthClient | undefined;
  google: OAuthClient | undefined;
  /** メールの送信方法が ses のときの鍵 */
  ses: { accessKeyId: string; secretAccessKey: string } | undefined;
  /** メールの送信方法が smtp のときのユーザーとパスワード */
  smtp: { user: string; password: string } | undefined;
  turnstileSecretKey: string | undefined;
  /** スマホの通知を Expo に頼むときに付けるアクセストークン（src/infra/push.ts）。無ければ、付けずに頼む */
  expoAccessToken: string | undefined;
  /** ストアの審査用のログイン（docs/rules.md）の、アドレスとコード。画面の欄と同じ形に直してある */
  review: { email: string; code: string } | undefined;
};

/** wrangler.jsonc の割り当て。環境変数は、下の envSchema で読む */
export type Env = {
  DB: D1Database;
  /** アイコンの画像の置き場所（R2） */
  ICONS: R2Bucket;
  /** 画像の変換（Cloudflare Images） */
  IMAGES: ImagesBinding;
  /** 確認コードの送信と照合の匿名集計（Workers Analytics Engine） */
  METRICS: AnalyticsEngineDataset;
};
/** 入口から合成（src/app.ts の handle）に渡す値（割り当てと、検査済みの設定と秘密）。Hono には渡さない */
export type Bindings = Env & { config: AppConfig; secrets: Secrets };

/** 任意の項目。空文字や文字列以外（数値・null など）は設定なしとして扱う */
const text = z.string().min(1).optional().catch(undefined);

const envSchema = z.object({
  APP_NAME: z.string().min(1),
  // 公開する URL は Origin（スキーム・ホスト・ポート）だけにする。パスなどが付いていると、Better Auth の baseURL と、
  // 画面が比べる Origin や戻り先の URL が食い違うので、設定の誤りにする。スキーム・ホストの大文字と末尾の / は直す
  BASE_URL: z
    .url({ protocol: /^https?$/, abort: true })
    .refine((v) => {
      const u = new URL(v);
      return u.pathname === "/" && !u.search && !u.hash;
    })
    .transform((v) => new URL(v).origin),
  BETTER_AUTH_SECRET: z.string().min(32),
  LINE_CHANNEL_ID: text,
  LINE_CHANNEL_SECRET: text,
  GOOGLE_CLIENT_ID: text,
  GOOGLE_CLIENT_SECRET: text,
  // 空や未知の値なら、メール機能を使わない
  MAIL_TRANSPORT: z.enum(["ses", "smtp", "mailpit", "console", "off"]).catch("off"),
  MAIL_FROM: text,
  MAILPIT_URL: text,
  SES_REGION: text,
  SES_ACCESS_KEY_ID: text,
  SES_SECRET_ACCESS_KEY: text,
  SMTP_HOST: text,
  SMTP_PORT: text,
  SMTP_USER: text,
  SMTP_PASSWORD: text,
  // 空や未知の値なら、スマホの通知を使わない
  PUSH_TRANSPORT: z.enum(["expo", "console", "off"]).catch("off"),
  // 消すと戻せないので、on と count のほかの値（空・大文字・打ち間違い）では、何もしない
  AUTO_ERASE: z.enum(["count", "on", "off"]).catch("off"),
  // 写すときに前後に付いた空白と改行は除く。途中に空白や改行があるか、英数字と記号のほかの文字があれば、写し間違いなので、設定なしに
  // する（改行や全角の文字は、ヘッダーに付けると、送る前に例外になる。その文には、値が入りうる）
  EXPO_ACCESS_TOKEN: z
    .string()
    .trim()
    .regex(/^[\x21-\x7e]+$/)
    .optional()
    .catch(undefined),
  TURNSTILE_SITE_KEY: text,
  TURNSTILE_SECRET_KEY: text,
  TERMS_URL: text,
  PRIVACY_URL: text,
  SUPPORT_URL: text,
  REVIEW_LOGIN_EMAIL: text,
  REVIEW_LOGIN_CODE: text,
});
type ParsedEnv = z.infer<typeof envSchema>;

const OFF = { transport: "off" } as const;

const oauthClient = (clientId: string | undefined, clientSecret: string | undefined) =>
  clientId && clientSecret ? { clientId, clientSecret } : undefined;

/** 審査用のログイン。アドレスの形が違うか、コードが短ければ使わない */
function reviewLogin(e: ParsedEnv): Secrets["review"] {
  const email = normalizeField("email", e.REVIEW_LOGIN_EMAIL);
  const code = normalizeField("code", e.REVIEW_LOGIN_CODE);
  return isEmail(email) && isReviewCode(code) ? { email, code } : undefined;
}

const webUrl = (s: string | undefined) => (s && /^https?:\/\//.test(s) ? s : undefined);

/** お問い合わせ先。https: のページか mailto: のアドレスだけを受け付け、それ以外（javascript: など）はリンクにしない */
const supportUrl = (s: string | undefined) =>
  s && (/^https:\/\/[^\s/]+\S*$/.test(s) || /^mailto:[^\s@]+@[^\s@]+$/.test(s)) ? s : undefined;

const mailpitUrl = (e: ParsedEnv) => (e.MAILPIT_URL ?? "http://localhost:8025").replace(/\/+$/, "");

function mailSettings(e: ParsedEnv): MailSettings {
  switch (e.MAIL_TRANSPORT) {
    case "console":
      return isLocalBaseUrl(e.BASE_URL) ? { transport: "console" } : OFF;
    // Mailpit は手元の PC でしか届かないので、本番で選んでも外へは送られない
    case "mailpit":
      return { transport: "mailpit", url: mailpitUrl(e), from: e.MAIL_FROM ?? "no-reply@localhost" };
    case "ses":
      return e.MAIL_FROM && e.SES_REGION && e.SES_ACCESS_KEY_ID && e.SES_SECRET_ACCESS_KEY
        ? { transport: "ses", region: e.SES_REGION, from: e.MAIL_FROM }
        : OFF;
    case "smtp":
      return smtpSettings(e);
    case "off":
      return OFF;
  }
}

/** ホスト名（英数字とハイフンのラベルを . でつなぐ。ラベルの先頭と末尾にハイフンを置かない） */
const HOSTNAME = /^(?!-)[A-Za-z0-9-]{1,63}(?<!-)(?:\.(?!-)[A-Za-z0-9-]{1,63}(?<!-))*$/;

/**
 * SMTP は、送信元・ホスト・ポート・ユーザー・パスワードがそろい、暗号化して送れるときだけ使う（ユーザーとパスワードを
 * 送るため）。ポートで決め、465 は TLS、587 は STARTTLS。25 番は Cloudflare が止めているので使えない。
 * 暗号化しないのは、送り先がこの PC のときだけ
 */
function smtpSettings(e: ParsedEnv): MailSettings {
  const { MAIL_FROM: from, SMTP_HOST: host, SMTP_PORT: portText } = e;
  if (!from || !host || !e.SMTP_USER || !e.SMTP_PASSWORD) return OFF;
  // 形が違うと、送信が使えるように見えたまま、送るたびに失敗するので止める（表示名つきの MAIL_FROM、URL の形の SMTP_HOST など）
  if (!isSmtpAddress(from) || !HOSTNAME.test(host)) return OFF;
  const port = /^[0-9]{1,5}$/.test(portText ?? "") ? Number(portText) : 0;
  if (port < 1 || port > 65535) return OFF;
  if (host === "localhost" || host === "127.0.0.1") return { transport: "smtp", host, port, security: "none", from };
  if (port === 465) return { transport: "smtp", host, port, security: "tls", from };
  if (port === 587) return { transport: "smtp", host, port, security: "starttls", from };
  return OFF;
}

/** 必須の項目が無いか誤っていれば null。req は、来た要求（定期処理なら無い） */
export function loadBindings({ DB, ICONS, IMAGES, METRICS, ...vars }: Env, req?: Request): Bindings | null {
  const e = envSchema.safeParse(vars).data;
  if (!e) return null;
  // ローカル開発で LAN のアドレスから開いたときは、そのアドレスを使う（src/dev-origin.ts）
  const baseUrl = req ? baseUrlForRequest(req, e.BASE_URL) : e.BASE_URL;
  const line = oauthClient(e.LINE_CHANNEL_ID, e.LINE_CHANNEL_SECRET);
  const google = oauthClient(e.GOOGLE_CLIENT_ID, e.GOOGLE_CLIENT_SECRET);
  const turnstile = e.TURNSTILE_SITE_KEY && e.TURNSTILE_SECRET_KEY ? e.TURNSTILE_SECRET_KEY : undefined;
  const ses =
    e.SES_ACCESS_KEY_ID && e.SES_SECRET_ACCESS_KEY
      ? { accessKeyId: e.SES_ACCESS_KEY_ID, secretAccessKey: e.SES_SECRET_ACCESS_KEY }
      : undefined;
  const smtp = e.SMTP_USER && e.SMTP_PASSWORD ? { user: e.SMTP_USER, password: e.SMTP_PASSWORD } : undefined;
  const review = reviewLogin(e);

  return {
    DB,
    ICONS,
    IMAGES,
    METRICS,
    config: {
      appName: e.APP_NAME,
      baseUrl,
      secure: baseUrl.startsWith("https://"),
      termsUrl: webUrl(e.TERMS_URL),
      privacyUrl: webUrl(e.PRIVACY_URL),
      supportUrl: supportUrl(e.SUPPORT_URL),
      mail: mailSettings(e),
      push: e.PUSH_TRANSPORT === "console" && !isLocalBaseUrl(e.BASE_URL) ? "off" : e.PUSH_TRANSPORT,
      autoErase: e.AUTO_ERASE,
      turnstileSiteKey: turnstile ? e.TURNSTILE_SITE_KEY : undefined,
      providers: { line: Boolean(line), google: Boolean(google) },
      reviewLogin: Boolean(review),
    },
    secrets: {
      authSecret: e.BETTER_AUTH_SECRET,
      line,
      google,
      ses,
      smtp,
      turnstileSecretKey: turnstile,
      expoAccessToken: e.EXPO_ACCESS_TOKEN,
      review,
    },
  };
}
