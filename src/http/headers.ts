// 応答に付けるヘッダー（CSP と、位置情報を使えるかは、画面ごとに src/http/render.ts で選ぶ）
const FORM_ACTION = "'self' https://access.line.me https://accounts.google.com";
export const CSP_BASE = `default-src 'none'; style-src 'self'; img-src 'self' data:; form-action ${FORM_ACTION}; frame-ancestors 'none'; base-uri 'none'`;
export const CSP_SCRIPT = `${CSP_BASE}; script-src 'self'`;
/** スクリプトが、自分のサイトの API や画面を読む画面（パスキー、スケジュール表、「今日」） */
export const CSP_FETCH = `${CSP_SCRIPT}; connect-src 'self'`;
export const CSP_TURNSTILE = `${CSP_BASE}; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src https://challenges.cloudflare.com`;
/** 同じ画面で両方を使うとき（管理画面のログイン）。パスキーの API は自分のサイトにある */
export const CSP_PASSKEY_TURNSTILE = `${CSP_TURNSTILE} 'self'`;

const permissions = (geolocation: string) => `camera=(), microphone=(), geolocation=(${geolocation}), payment=()`;
/** 現在地を使うボタンのある画面の Permissions-Policy。ほかの画面では、位置情報を使えない（SECURITY_HEADERS） */
export const PERMISSIONS_LOCATION = permissions("self");

/** すべての応答に付けるヘッダー（CSP・HSTS・Cache-Control は応答ごとに決める） */
export const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Permissions-Policy": permissions(""),
};
/** URL に合い言葉の入る画面（予約の共有のリンク）で、上のものに代えて付けるヘッダー。ほかのサイトに URL を渡さず、検索サイトに載せない */
export const SECRET_URL_HEADERS = { "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };
/**
 * URL に店頭の QR の合い言葉の入る画面で付けるもの。次に開く画面に、このサイトの中でも、URL のパスとクエリを渡さない。フォームのある画面なので、
 * no-referrer にはしない（ブラウザが、フォームの送信の Origin も null にするので、Sec-Fetch-Site を送らないブラウザの送信を、ほかのサイトからの
 * ものと見分けられず、断ってしまう）
 */
export const CHECKIN_REFERRER = "strict-origin";
