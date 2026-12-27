// 画面を開いた会員と、押したときにログイン中の会員が、同じかを確かめる。画面を残したまま、同じブラウザで別の会員がログインすると、
// 残っていた画面のボタンが、後の会員の操作になるため
import type { C } from "./context.ts";
import { sentValues } from "./forms.ts";
import { getSession } from "./session.ts";

/**
 * ログイン中の会員が、画面を開いた会員と違うか。開いた会員の番号は、画面の欄（src/http/views/layout.ts の openedBy）が送る。番号が無いか、
 * 書き換えられたときも、違うとみなす。ログインしていなければ false。送られた番号の会員がいるかは調べない（ログイン中の会員に、ほかの会員の
 * ことを知らせない）
 */
export async function isOtherMember(c: C) {
  const s = await getSession(c);
  return s !== null && s.user.id !== (await sentValues(c))["member"];
}

/** 会員が違ったときに、ログイン中の会員に見せ直す画面（path）。開くと、switchedNotice が理由を出す */
export const switchedTo = (path: string) => `${path}?switched=1`;
export const switchedNotice = (c: C) =>
  c.req.query("switched") === "1"
    ? "画面を開いた後に、ログインしている方が替わったようなので、まだ何も変えていません。いまログインしている方をマイページで確かめて、その方のまま続けるときだけ、もう一度押してください。"
    : null;
