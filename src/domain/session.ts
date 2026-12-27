import type { AppConfig } from "../config.ts";

/** 会員のログインが続く時間（秒）。画面を開くか、フォームを送ると、1 日に 1 回まで延びる（docs/rules.md、src/http/session.ts の getSession） */
export const LOGIN_AGE_SEC = 60 * 24 * 60 * 60;

/** 重要操作を受け付ける、ログインからの時間（秒）。docs/rules.md「10分ルール」 */
export const FRESH_AGE_SEC = 600;

export const isFresh = (createdAt: Date, now = Date.now()) => now - createdAt.getTime() < FRESH_AGE_SEC * 1000;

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
