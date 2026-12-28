// 画面のスクリプト（src/client/passkey.client.js）が直接呼ぶ、パスキーの登録とログインの API。会員・スタッフ・サービス管理者で同じ
import { addCookies } from "./auth-response.ts";
import type { C } from "./context.ts";

/** 開けておく Better Auth の API */
export const PASSKEY_API =
  "/api/auth/passkey/:operation{generate-register-options|verify-registration|generate-authenticate-options|verify-authentication}";

/**
 * Better Auth の応答 res を、画面に返す形にする。ログインできたときは、済んだことだけを返す。Better Auth は、ログインのトークンと、その人の情報の
 * すべてを本文に入れるが、画面のスクリプトは使わない。HttpOnly の Cookie に置くトークンを、スクリプトから読める所に出さない
 */
export function passkeyResponse(c: C, res: Response) {
  if (!res.ok || c.req.param("operation") !== "verify-authentication") return res;
  addCookies(c, res.headers);
  return c.json({ ok: true });
}
