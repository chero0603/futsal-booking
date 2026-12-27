// Cookie に置く値の暗号化（AES-GCM）。中身は利用者にも読めず、書き換えると読めない。鍵は秘密の値から HKDF で作る。
// name（Cookie の名前）を暗号文に結び付け、ある Cookie の値を別の Cookie に付け替えても読めないようにする。
// 読み戻さずに、同じ値かどうかだけを見分けるときは、signOf（HMAC）を使う
import { BASE64URL } from "./hash.ts";

const encoder = new TextEncoder();
const IV_BYTES = 12;

/** 秘密の値から作る鍵。use（使いみち）が違えば、別の鍵になる */
async function deriveKey(
  secret: string,
  use: string,
  algorithm: AesKeyGenParams | HmacKeyGenParams,
  usages: KeyUsage[],
): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);
  const info = encoder.encode(`futsal-booking ${use}`);
  const params = { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info };
  return crypto.subtle.deriveKey(params, base, algorithm, false, usages);
}
const keyOf = (secret: string) =>
  deriveKey(secret, "sealed cookie", { name: "AES-GCM", length: 256 }, ["encrypt", "decrypt"]);

/** value を暗号化した文字列（base64url。Cookie にそのまま置ける）。同じ値でも毎回違う */
export async function seal(secret: string, name: string, value: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(name) },
    await keyOf(secret),
    encoder.encode(value),
  );
  const out = new Uint8Array(IV_BYTES + encrypted.byteLength);
  out.set(iv);
  out.set(new Uint8Array(encrypted), IV_BYTES);
  return out.toBase64(BASE64URL);
}

/** seal した値を戻す。書き換えられた・別の名前・別の秘密・壊れた値なら null */
export async function unseal(secret: string, name: string, sealed: string): Promise<string | null> {
  try {
    const bytes = Uint8Array.fromBase64(sealed, BASE64URL);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, IV_BYTES), additionalData: encoder.encode(name) },
      await keyOf(secret),
      bytes.slice(IV_BYTES),
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

/**
 * value ごとに決まる文字列（base64url）。value が同じならいつも同じで、違えば違う。value は読めず、秘密を知らなければ、当て推量を
 * 確かめることもできない。利用者が書ける値も渡すときは、値の前に種類を付ける（書いた値で、ほかの種類の署名を作れないように）
 */
export async function signOf(secret: string, value: string): Promise<string> {
  const key = await deriveKey(secret, "sign", { name: "HMAC", hash: "SHA-256", length: 256 }, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value))).toBase64(BASE64URL);
}
