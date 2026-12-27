// ログイン中の会員と、重要操作の前の本人確認（docs/rules.md「10分ルール」）
import { z } from "zod";
import { cookieOptions, FRESH_AGE_SEC, isFresh, LOGIN_AGE_SEC } from "../domain/session.ts";
import { addCookies } from "./auth-response.ts";
import { clearCookie } from "./code-cookies.ts";
import type { C, Session } from "./context.ts";

/**
 * ログイン中の会員。同じリクエストの中では1回だけ読む（画面の処理と、共通のメニュー（src/http/frame.ts）の両方で使うため）。
 * 画面を開くか、フォームを送ると、1 日に 1 回、ログインの期限が延びる（extend）。ログイン・ログアウトの Cookie も置く画面では、これを先に
 * 呼ぶ（後から足した Cookie が残る。redirectWithCookies）
 */
export async function getSession(c: C): Promise<Session | null> {
  const cached = c.get("session");
  if (cached !== undefined) return cached;
  // ログインが無ければ、Better Auth は Cookie を消そうとするが、足さない。前の Cookie で送った要求が遅れて届くと、新しいログインを消すため
  const found = await c.get("auth").api.getSession({ headers: c.req.raw.headers });
  // needsRefresh は、延ばすときかどうか（前に延ばしてから 1 日たったか）。Better Auth の型には出ていない
  const isDue = found !== null && "needsRefresh" in found && found.needsRefresh === true;
  const s = isDue && isNavigation(c) ? await extend(c) : found;
  c.set("session", s);
  if (s) await endPrevious(c, s);
  return s;
}

/**
 * 画面を開くか、フォームを送った要求か。スクリプトの fetch（スケジュール表の裏の取り直しなど）なら false。裏の要求の応答は、ログインと重なり
 * やすく、延ばした Cookie が後に届くと、新しいログインの Cookie を置き換えてしまうので、期限を延ばさない。この印を付けない古いブラウザでは、
 * 見分けられないので、延ばす（使っているのにログインが切れるより、よい）
 */
const isNavigation = (c: C) => (c.req.header("sec-fetch-mode") ?? "navigate") === "navigate";

/**
 * ログインの期限を延ばす。D1 の期限だけでなく端末の Cookie も延ばすように、Better Auth が返す Cookie を応答に足す。それが、別の会員のログイン
 * より後に届いても、前の会員には戻らない（ログインのときに、前の会員のログインを終わらせる。src/infra/auth.ts）。読んだ後に、ほかのタブで
 * ログアウトしていれば null
 */
async function extend(c: C): Promise<Session | null> {
  const auth = c.get("auth");
  const extended = await auth.whileSignedIn(() =>
    auth.api.getSession({ method: "POST", headers: c.req.raw.headers, returnHeaders: true }),
  );
  if (!extended?.response) return null;
  addCookies(c, extended.headers);
  return extended.response;
}

// ---------- 本人を確かめた後に戻る画面（next） ----------
// 会員登録をしなくても使える画面（docs/booking.md「ネットの予約」「予約の一覧」）だけで使う。URL で引き継ぎ、LINE・Google からの
// 会員登録では、登録の途中の情報に入れて運ぶ

/** 予約の一覧の画面 */
export const RESERVATIONS = "/reservations";
/** キャンセル待ちに登録した後の、予約の一覧 */
export const WAITING = `${RESERVATIONS}?done=waiting`;

/** コートの予約と、イベントの申し込みと、キャンセル待ちを、確かめる画面と、予約か申し込みが入った後の画面 */
const BOOKING = /^\/f\/[a-z0-9-]+\/((book|events\/[\w-]+\/(entry|wait))\?[\w=&%-]*|booked\/[\w-]+)$/;
/** 店頭の QR で受付する画面（src/features/checkin）のパスか */
export const isCheckin = (path: string) => /^\/f\/[a-z0-9-]+\/in\/[0-9a-f]+$/.test(path);

/** URL の next。予約を確かめる画面・予約が入った後の画面・予約の一覧・店頭の QR で受付する画面のほかは受け付けない（オープンリダイレクト防止） */
export function nextOf(c: C) {
  const next = c.req.query("next");
  return next && ([RESERVATIONS, WAITING].includes(next) || BOOKING.test(next) || isCheckin(next)) ? next : null;
}

/** path に、query と next を付けた URL */
export function withNext(path: string, next: string | null | undefined, query: Record<string, string> = {}) {
  const params = new URLSearchParams({ ...query, ...(next ? { next } : {}) }).toString();
  return params ? `${path}?${params}` : path;
}

/** 本人を確かめていない人を、ログイン画面へ移す */
export const toLogin = (c: C) => c.redirect(withNext("/login", nextOf(c)));

// ---------- 再認証（重要操作の前の本人確認） ----------
// 続きの操作（intent）で操作へ戻るのは本人確認の画面（src/features/reauth）だけだが、Cookie の形と戻り先の一覧は
// 書く側の requireFresh（各機能から呼ぶ）と同じものでなければならないので、ここにまとめて置く

const INTENT_COOKIE = "reauth_intent";
const intentSchema = z.object({
  ret: z.string(),
  purpose: z.string(),
  uid: z.string(),
  sid: z.string(),
  exp: z.number(),
});
type Intent = z.infer<typeof intentSchema>;

/** 戻り先として受け付けるパス（オープンリダイレクト防止） */
const RETURN_PATHS = [
  /^\/link\/(line|google)$/,
  /^\/unlink\/(line|google)$/,
  /^(\/unlink\/line|\/account\/delete)\?(line=[a-z]+(&choose=1)?|choose=1)$/,
  /^\/passkeys\/add$/,
  /^\/passkeys\/[A-Za-z0-9_-]+\/delete$/,
  /^\/email\/change$/,
  /^\/mypage\?edit=customer#customer$/,
  /^\/account\/delete$/,
];

/** Cookie に残っている続きの操作。戻ってよいか（期限と戻り先）は readIntent で確かめる */
async function savedIntent(c: C): Promise<Intent | null> {
  const raw = await c.var.cookies.get(c, INTENT_COOKIE);
  if (typeof raw !== "string") return null;
  try {
    const parsed = intentSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** 本人確認が済んだら続ける操作。期限（10 分）を過ぎていれば null */
export async function readIntent(c: C): Promise<Intent | null> {
  const intent = await savedIntent(c);
  return intent && intent.exp >= Date.now() && RETURN_PATHS.some((r) => r.test(intent.ret)) ? intent : null;
}

/** 続きの操作を、いまから 10 分のあいだ続けられるように覚える。maxAge は、Cookie を残す時間（秒） */
const saveIntent = (c: C, intent: Omit<Intent, "exp">, maxAge: number) =>
  c.var.cookies.set(
    c,
    INTENT_COOKIE,
    JSON.stringify({ ...intent, exp: Date.now() + FRESH_AGE_SEC * 1000 }),
    cookieOptions(c.env.config, maxAge),
  );

/**
 * コードが通り、いまのログイン（s）が新しいものに替わるとき、続きの操作を覚え直す。通信が切れて、次に開くのが何日後でも、いまの
 * ログインを終わらせられるように（endPrevious）、Cookie はログインが続くあいだ残す
 */
export const keepIntent = (c: C, intent: Intent, s: Session) =>
  saveIntent(c, { ...intent, sid: s.session.id }, LOGIN_AGE_SEC);

/**
 * 本人確認で新しいログインに替わっていたら、前のログインを終わらせる（端末の一覧に、同じ端末を 2 つ並べない。通知を受け取る設定は
 * 引き継ぐ）。新しいログインの Cookie が端末に届いたと分かるのは、それで次の画面を開いたとき。それが続きの画面とは限らないので、
 * どの画面でも行う
 */
async function endPrevious(c: C, s: Session) {
  const intent = await savedIntent(c);
  if (!intent || intent.sid === s.session.id) return;
  await c.var.store.sessions.replace(intent.sid, s.session.id, s.user.id);
  if (intent.exp < Date.now()) clearIntent(c);
}

/**
 * 重要操作の入口。ログインから10分以内ならセッションを返す。
 * 過ぎていれば続きの操作を Cookie に保存し、本人確認画面へ転送する。
 */
export async function requireFresh(c: C, ret: string, purpose: string): Promise<Session | Response> {
  const s = await getSession(c);
  if (!s) return toLogin(c);
  if (isFresh(s.session.createdAt)) return s;
  await saveIntent(c, { ret, purpose, uid: s.user.id, sid: s.session.id }, FRESH_AGE_SEC);
  return c.redirect("/reauth");
}

export const clearIntent = (c: C) => clearCookie(c, INTENT_COOKIE);
