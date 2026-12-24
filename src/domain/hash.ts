/** base64url（埋め草の = なし。URL と Cookie にそのまま置ける） */
export const BASE64URL = { alphabet: "base64url", omitPadding: true } as const;

/** SHA-256 の 16 進文字列。端末の識別子や回数制限のキーを、元の値のまま保存しないために使う */
export async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return new Uint8Array(buf).toHex();
}

/** 推測できない乱数（32 バイト）の base64url。端末の識別子や、登録の途中を指す Cookie の値に使う */
export const randomToken = () => crypto.getRandomValues(new Uint8Array(32)).toBase64(BASE64URL);
