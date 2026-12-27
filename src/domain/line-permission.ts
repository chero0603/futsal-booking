// LINE でログインするときに会員が LINE に出した許可（LINE アプリの「連動アプリ」に並ぶもの）を、解除か退会の前に取り消す（docs/rules.md「退会」）。
// 取り消しを LINE に送るのは src/infra/line-revocation.ts、画面は src/http/line-permission.ts
import { z } from "zod";

/** 取り消しを始められる画面。LINE の画面から、ここに戻る */
export const revokeFrom = z.enum(["/unlink/line", "/account/delete"]);
export type RevokeFrom = z.infer<typeof revokeFrom>;

/** 取り消せずに戻ったわけ（戻る画面の ?line=）。やめた・LINE が応答しないか断った・登録しているものと違う LINE だった */
export type RevokeFailure = "cancelled" | "failed" | "other";

/** 取り消した印の Cookie（暗号化する）。画面を読み込み直しても、本人確認を挟んでも、LINE の画面をもう一度通らなくてよいようにする */
export const REVOKED_COOKIE = "line_revoked";
/** 印の中身。account は、ログイン方法の行の番号（LINE の識別子は入れない） */
export const revokedMark = (account: string, at: Date) => `${at.getTime()} ${account}`;

/**
 * 会員が LINE に出した許可を、解除か退会の前にどうするか。
 * none: LINE を登録していない。ask: LINE の画面を通って取り消せる。revoked: 取り消した。kept: 取り消せないので残る
 */
export type LinePermission = "none" | "ask" | "revoked" | "kept";
/** このまま解除か退会をすると、LINE に許可が残るか。画面から送られた値も渡せる */
export const isLeft = (permission: string | undefined) => permission === "ask" || permission === "kept";
/** lines は、会員が登録している LINE、mark は、Cookie の印（無ければ null）、canAsk は、LINE の画面へ送れるか */
export function linePermission(
  lines: { id: string; updatedAt: string }[],
  mark: string | null,
  canAsk: boolean,
): LinePermission {
  if (!lines.length) return "none";
  const [at, account] = (mark ?? "").split(" ");
  // 取り消した後に LINE でログインすると、許可がまた付く（行の updatedAt が新しくなる）
  if (lines.every((line) => line.id === account && Date.parse(line.updatedAt) <= Number(at))) return "revoked";
  return canAsk ? "ask" : "kept";
}
