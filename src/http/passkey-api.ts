/** 画面のスクリプト（src/client/passkey.client.js）が呼ぶ Better Auth の API。会員・スタッフ・サービス管理者で同じ */
export const PASSKEY_API =
  "/api/auth/passkey/:operation{generate-register-options|verify-registration|generate-authenticate-options|verify-authentication}";
