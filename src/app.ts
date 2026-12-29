// アプリの合成。外部との接続（D1・R2・Images・秘密・送信）は、ここで秘密を閉じ込めた関数にして c.var に入れる。
// 秘密の値と D1 そのものは Hono に渡さない（handle）。features には設定（AppConfig）と c.var だけを見せる（src/http/context.ts）
import type { Logger } from "./infra/log.ts";
import { connect } from "cloudflare:sockets";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import type { AppConfig, Bindings } from "./config.ts";
import { IMPORT_KINDS } from "./domain/import.ts";
import { account } from "./features/account/routes.ts";
import { admin } from "./features/admin/routes.ts";
import { api } from "./features/api/routes.ts";
import { booking } from "./features/booking/routes.ts";
import { checkin } from "./features/checkin/routes.ts";
import { customers } from "./features/customers/routes.ts";
import { emailChange } from "./features/email-change/routes.ts";
import { events } from "./features/events/routes.ts";
import { facility } from "./features/facility/routes.ts";
import { firstPhone } from "./features/first-phone/routes.ts";
import { help } from "./features/help/routes.ts";
import { icons } from "./features/icons/routes.ts";
import { imports } from "./features/import/routes.ts";
import { ledger } from "./features/ledger/routes.ts";
import { link } from "./features/link/routes.ts";
import { login } from "./features/login/routes.ts";
import { more } from "./features/more/routes.ts";
import { mypage } from "./features/mypage/routes.ts";
import { passkeys } from "./features/passkeys/routes.ts";
import { push } from "./features/push/routes.ts";
import { reauth } from "./features/reauth/routes.ts";
import { rates } from "./features/rates/routes.ts";
import { reservations } from "./features/reservations/routes.ts";
import { search } from "./features/search/routes.ts";
import { settings } from "./features/settings/routes.ts";
import { share } from "./features/share/routes.ts";
import { signup } from "./features/signup/routes.ts";
import { staff } from "./features/staff/routes.ts";
import { stats } from "./features/stats/routes.ts";
import { today } from "./features/today/routes.ts";
import { assets } from "./http/assets.ts";
import type { AppEnv, C, Services } from "./http/context.ts";
import { sealedCookies } from "./http/cookies.ts";
import {
  CHECKIN_REFERRER,
  CSP_BASE,
  PERMISSIONS_LOCATION,
  SECRET_URL_HEADERS,
  SECURITY_HEADERS,
} from "./http/headers.ts";
import { inApp, topLink } from "./http/in-app.ts";
import { endReopened } from "./http/opened-by.ts";
import { layout } from "./http/render.ts";
import { isCheckin } from "./http/session.ts";
import { messageBody } from "./http/views/pages.ts";
import { createAdminAuth } from "./infra/admin-auth.ts";
import { createAuth } from "./infra/auth.ts";
import { mailQueues } from "./infra/auth-common.ts";
import { createStaffAuth } from "./infra/staff-auth.ts";
import { sendCodeMail } from "./infra/mail.ts";
import { iconStore } from "./infra/icons.ts";
import { securityMetrics } from "./infra/security-metrics.ts";
import { createStore } from "./infra/store.ts";
import { verifyTurnstile } from "./infra/turnstile.ts";

type CreateServices = (req: Request, executionCtx: Pick<ExecutionContext, "waitUntil">) => Services;

/** 秘密と D1 を閉じ込めた関数（Services）を、リクエストごとに作る関数を返す */
const servicesFor =
  ({ DB, ICONS, IMAGES, METRICS, config, secrets }: Bindings, log: Logger): CreateServices =>
  (req, executionCtx) => {
    return {
      auth: createAuth({ DB, ICONS, IMAGES, config, secrets }, executionCtx, log, req.cf),
      adminAuth: createAdminAuth({ DB, config, secrets }, executionCtx, log),
      staffAuth: createStaffAuth({ DB, config, secrets }, executionCtx, log),
      store: createStore(DB),
      ...mailQueues({ DB, config, secrets }, executionCtx, log),
      icons: iconStore(ICONS, IMAGES, log),
      cookies: sealedCookies(secrets.authSecret),
      verifyTurnstile: (token) =>
        verifyTurnstile(secrets.turnstileSecretKey, token, req.headers.get("cf-connecting-ip") ?? undefined),
      sendCodeMail: (mail) => sendCodeMail(config, secrets, mail, connect),
      countFor: securityMetrics(METRICS, new URL(config.baseUrl).host, log.emit),
    };
  };

/** Hono が受け取る値。秘密の値と D1 そのものは含めず、それを閉じ込めた関数を作る関数だけを渡す */
type AppBindings = { config: AppConfig; log: Logger; createServices: CreateServices };

const app = new Hono<{ Bindings: AppBindings; Variables: AppEnv["Variables"] }>();

app.use("*", async (c, next) => {
  const { config } = c.env;
  c.set("emit", c.env.log.emit);
  // Hono の中で作る（ここで出た例外も app.onError が受ける）
  const services = c.env.createServices(c.req.raw, c.executionCtx);
  c.set("auth", services.auth);
  c.set("adminAuth", services.adminAuth);
  c.set("staffAuth", services.staffAuth);
  c.set("store", services.store);
  c.set("queueMail", services.queueMail);
  c.set("sendQueuedMails", services.sendQueuedMails);
  c.set("icons", services.icons);
  c.set("cookies", services.cookies);
  c.set("verifyTurnstile", services.verifyTurnstile);
  c.set("sendCodeMail", services.sendCodeMail);
  c.set("countFor", services.countFor);
  c.set("csp", CSP_BASE);
  c.set("location", false);
  c.set("secretUrl", false);
  await next();
  // c.header は、ヘッダーを変更できない Response でも作り直して設定する
  c.header("Content-Security-Policy", c.get("csp"));
  const headers = { ...SECURITY_HEADERS, ...(c.get("secretUrl") ? SECRET_URL_HEADERS : {}) };
  for (const [name, value] of Object.entries(headers)) c.header(name, value);
  // 受付の画面と、本人を確かめて受付に戻る途中の画面（ログイン画面など）
  if ([c.req.path, c.req.query("next") ?? ""].some(isCheckin)) c.header("Referrer-Policy", CHECKIN_REFERRER);
  if (c.get("location")) c.header("Permissions-Policy", PERMISSIONS_LOCATION);
  if (config.secure) c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  // 画面と、会員の情報を返す JSON、予約の入ったカレンダーのファイルは、ブラウザや途中のキャッシュに残さない
  if (/^(text\/(html|calendar|csv)|application\/json)/.test(c.res.headers.get("content-type") ?? ""))
    c.header("Cache-Control", "no-store");
});

// ここから下は features と同じ型（秘密と D1 は見えない）
const site = new Hono<AppEnv>();

// 他サイトからのフォーム送信を拒否（403）。受け付けるのは BASE_URL（ローカル開発では LAN のアドレス）の Origin だけ
const sameOrigin: MiddlewareHandler<AppEnv> = (c, next) => csrf({ origin: c.env.config.baseUrl })(c, next);
site.use("*", sameOrigin);

/** 送られた本文の大きさの上限。これを超えるのは、画像と取り込みの送信だけ */
const MAX_BODY = 10 * 1024 * 1024;
/** 自前の上限と、欄のそばに出す文のある送り先（画像は src/http/public-profile.ts、取り込みは src/features/import） */
const OWN_LIMIT = new RegExp(`^/(signup|mypage/public-profile|staff/t/[^/]+/import/(${IMPORT_KINDS.join("|")}))$`);
const limitBody = bodyLimit({ maxSize: MAX_BODY });
/** 大きすぎる送信を、だれが送っても、ログインを読む前に断る（413）。溜めて読むと、ログインしていない人にも、メモリと時間を使われるため */
const withinLimit: MiddlewareHandler<AppEnv> = (c, next) => (OWN_LIMIT.test(c.req.path) ? next() : limitBody(c, next));
site.use("*", withinLimit);
site.use("*", endReopened);

site.route("/", assets);
for (const feature of [
  api,
  search,
  login,
  signup,
  mypage,
  push,
  reauth,
  link,
  passkeys,
  emailChange,
  account,
  help,
  icons,
  facility,
  firstPhone,
  booking,
  reservations,
  share,
  checkin,
  admin,
  staff,
  settings,
  rates,
  ledger,
  today,
  events,
  customers,
  imports,
  stats,
  more,
]) {
  site.route("/", feature);
}
app.route("/", site);

/** 画面が無いか、送信を断ったか、失敗したときの画面。D1 が使えなくても出せるよう、ログイン状態で変わるメニューは出さない */
const failure = (c: Pick<C, "env" | "req">, title: string, text: string, heading = title) =>
  layout({
    title,
    app: c.env.config.appName,
    frame: inApp(c) ? null : { menu: [] },
    body: messageBody({ heading, text, ...topLink(c) }),
  });

app.notFound((c) => c.html(failure(c, "ページが見つかりません", "URLを確かめてください。"), 404));

app.onError((err, c) => {
  // 他サイトからのフォーム送信（csrf）などは、その状態コードのまま返す
  if (err instanceof HTTPException) {
    const text = "このページを開き直してから、もう一度お試しください。";
    return c.html(failure(c, "受け付けられませんでした", text), err.status);
  }
  c.env.log.emit({ event: "http.failed", http_status: 500 });
  return c.html(failure(c, "エラー", "時間をおいて、もう一度お試しください。", "エラーが発生しました"), 500);
});

/** Workers の入口（src/index.ts）から呼ぶ。Hono には設定と、秘密と D1 を閉じ込めた関数を作る関数だけを渡す */
export const handle = async (req: Request, bindings: Bindings, executionCtx: ExecutionContext, log: Logger) => {
  const response = await app.fetch(
    req,
    { log, config: bindings.config, createServices: servicesFor(bindings, log) },
    executionCtx,
  );
  log.finish(response.status);
  return response;
};
