import type { AppConfig } from "../config.ts";

/** ログインが続く時間（秒）。画面を開くと、1 日に 1 回延びる（src/http/session.ts の getSession） */
export const LOGIN_AGE_SEC = 60 * 24 * 60 * 60;

/** 重要操作を受け付ける、ログインからの時間（秒）。docs/rules.md「10分ルール」 */
export const FRESH_AGE_SEC = 600;

export const isFresh = (createdAt: Date, now = Date.now()) => now - createdAt.getTime() < FRESH_AGE_SEC * 1000;

/** 本人確認の後に続ける操作の Cookie の名前（中身は src/http/session.ts の Intent。暗号化） */
export const INTENT_COOKIE = "reauth_intent";

/** 端末（ブラウザ）を見分ける Cookie の名前。新しい端末からのログインの判定に使う */
export const deviceCookieName = (config: AppConfig) => (config.secure ? "__Host-mdev" : "mdev");

/**
 * アプリが置く Cookie の属性（docs/security.md「登録・認証の守り」(3)）。HttpOnly・SameSite=Lax・Path=/ で、https では Secure を付ける。
 * maxAge は秒。消すときは省く
 */
export const cookieOptions = (config: AppConfig, maxAge?: number) => ({
  httpOnly: true,
  secure: config.secure,
  sameSite: "Lax" as const,
  path: "/",
  ...(maxAge === undefined ? {} : { maxAge }),
});
