import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { CookieOptions } from "hono/utils/cookie";
import { seal, signOf, unseal } from "../domain/seal.ts";

/**
 * 暗号化した Cookie の読み書き（src/domain/seal.ts。中身は利用者にも読めず、書き換えると読めない）。送り先のメールアドレスなど、
 * 画面をまたいで覚える値を置く。画面の欄に入れて送り返してもらう値も、seal と unseal で、同じように暗号化する（name が違えば読めないので、
 * Cookie の値を欄に写しても通らない）。鍵はこの中に閉じ込め、画面の処理には渡さない（src/app.ts が作る）
 */
export const sealedCookies = (secret: string) => ({
  /** 暗号文が正しいときだけ値を返す */
  get: async (c: Context, name: string) => {
    const value = getCookie(c, name);
    return value ? unseal(secret, name, value) : null;
  },
  set: async (c: Context, name: string, value: string, opts: CookieOptions) =>
    setCookie(c, name, await seal(secret, name, value), opts),
  seal: (name: string, value: string) => seal(secret, name, value),
  unseal: (name: string, sealed: string) => unseal(secret, name, sealed),
  /** value ごとに決まる、value の読めない文字列（同じ値かどうかだけを見分ける） */
  signOf: (value: string) => signOf(secret, value),
});

export type SealedCookies = ReturnType<typeof sealedCookies>;
