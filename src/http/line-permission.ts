// LINE の解除と退会の前に、LINE の画面を通って、LINE に出した許可を取り消す（docs/data-retention.md「退会」）。解除（src/features/link）と退会
// （src/features/account）の画面で使う。取り消しそのものは src/infra/line-revocation.ts
import {
  linePermission,
  type LinePermission,
  REVOKED_COOKIE,
  type RevokeFailure,
  type RevokeFrom,
} from "../domain/line-permission.ts";
import { redirectUrl, redirectWithCookies } from "./auth-response.ts";
import { clearCookie } from "./code-cookies.ts";
import type { C, Session } from "./context.ts";
import { inApp } from "./in-app.ts";
import { isOtherMember, reopen } from "./opened-by.ts";
import { requireFresh } from "./session.ts";
import { BY_YOURSELF } from "./views/line-permission.ts";

/** 会員 userId が LINE に出した許可。アプリの中と、LINE の設定が無い環境では、LINE の画面へ送れない */
export const loadLinePermission = async (c: C, userId: string) =>
  linePermission(
    await c.var.store.lines.list(userId),
    (await c.var.cookies.get(c, REVOKED_COOKIE)) ?? "",
    c.env.config.providers.line && !inApp(c),
  );

/** 解除か退会を終えたら、取り消した印を消す */
export const forgetRevoked = (c: C) => clearCookie(c, REVOKED_COOKIE);

const REASONS: Record<RevokeFailure, string> = {
  cancelled:
    "LINEの画面での手続きが終わらなかったので、許可を取り消していません。もう一度お試しいただくか、許可を残したまま進めてください。",
  failed:
    "LINEとうまくつながらず、許可を取り消せたかを確かめられませんでした。もう一度お試しいただくか、許可を残したまま進めてください。",
  other: `LINEの画面で開いたのは、この会員情報に登録しているLINEとは別のアカウントだったので、何も取り消していません。登録しているLINEで、もう一度お試しください。別のアカウントではじめて許可したときは、その許可が残っています。そのアカウントの${BY_YOURSELF}`,
  more: "LINEへの許可を、1つ取り消しました。この会員情報には、ほかのLINEも登録しているので、その許可が残っています。残っているLINEで、もう一度「LINEの画面へ進む」を押してください。",
};
const FAILURES = new Map(Object.entries(REASONS));
/** LINE の画面から、取り消せずに戻ったわけ（?line=）。続けて送った要求の片方が取り消せていれば、出さない */
export const revokeFailure = (c: C, permission: LinePermission) =>
  permission === "ask" ? (FAILURES.get(c.req.query("line") ?? "") ?? null) : null;

/** 違う LINE でやり直すところか（line-revocation.ts が、戻る画面の URL に付ける） */
const isChoosing = (c: C) => c.req.query("choose") === "1";
/**
 * 「LINEの画面へ進む」の送り先。違う LINE でやり直すときは、LINE の自動ログインを止める。止めないと、また同じ LINE で戻ってくる。はじめから
 * 止めると、LINE のメールアドレスとパスワードを求められて、通れない人が増える
 */
export const revokeAction = (c: C, from: RevokeFrom) => `${from}/revoke${isChoosing(c) ? "?choose=1" : ""}`;
/**
 * 画面 from を開く前か、「LINEの画面へ進む」を押した後に、本人確認をはさんだときの戻り先。LINE の画面から戻ったわけ（line）で、まだ見せて
 * いないものと、違う LINE でやり直すところかを引き継ぐ
 */
export function returnTo(c: C, from: RevokeFrom, line = c.req.query("line") ?? "") {
  const query = [...(FAILURES.has(line) ? [`line=${line}`] : []), ...(isChoosing(c) ? ["choose=1"] : [])].join("&");
  return query ? `${from}?${query}` : from;
}

/**
 * 画面 from で「LINEの画面へ進む」を押したところ。purpose は、本人確認の画面に出す操作の名前、canFinish は、戻った後に、その操作を終えられる
 * 会員か。取り消せるものが無くなっていれば（解除を終えた後に、残っていた画面から押したなど）、いまの画面を見せる
 */
export async function goToLine(c: C, from: RevokeFrom, purpose: string, canFinish: (s: Session) => Promise<boolean>) {
  if (await isOtherMember(c)) return reopen(c, from);
  const s = await requireFresh(c, returnTo(c, from), purpose);
  if (s instanceof Response) return s;
  if (!(await canFinish(s))) return c.redirect("/mypage");
  if ((await loadLinePermission(c, s.user.id)) !== "ask") return c.redirect(from);
  const res = await c.get("auth").api.startLineRevocation({
    body: { from, choose: isChoosing(c) },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  const url = await redirectUrl(res);
  return url ? redirectWithCookies(c, url, res.headers) : c.redirect(returnTo(c, from, "failed"));
}
