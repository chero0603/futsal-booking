// LINE でログインするときに会員が LINE に出した許可（LINE アプリの「連動アプリ」に並ぶもの）を、解除か退会の前に取り消す（docs/data-retention.md「退会」）。
// 取り消しを LINE に送るのは src/infra/line-revocation.ts、画面は src/http/line-permission.ts
import { z } from "zod";

/** 会員が、自分で許可を外す所。名前は、LINE の案内と同じ */
export const BY_YOURSELF = "LINEアプリの「設定」→「アカウント」→「連動アプリ」から、ご自分で外せます。";

/** 取り消しを始められる画面。LINE の画面から、ここに戻る */
export const revokeFrom = z.enum(["/unlink/line", "/account/delete"]);
export type RevokeFrom = z.infer<typeof revokeFrom>;

/**
 * まだ許可が残っているわけ（戻る画面の ?line=）。やめた・LINE が応答しないか断った・登録しているものと違う LINE だった・取り消したが、登録して
 * いる LINE がほかにもある
 */
export type RevokeFailure = "cancelled" | "failed" | "other" | "more";

/** 取り消した印の Cookie（暗号化する）。画面を読み込み直しても、本人確認を挟んでも、LINE の画面をもう一度通らなくてよいようにする */
export const REVOKED_COOKIE = "line_revoked";
/** 印の中身。取り消した時刻を、ログイン方法の行の番号（LINE の識別子は入れない）から引く */
const readMark = (mark: string) =>
  new Map([...mark.matchAll(/(\d+) (\S+)/g)].map(([, at, account]) => [account, Number(at)]));
/** 前の印 mark（無ければ空）に、ログイン方法の行 account の許可を at に取り消したことを足す。LINE を 2 つ以上登録している会員は、1 つずつ取り消す */
export const revokedMark = (mark: string, account: string, at: Date) =>
  [...readMark(mark).set(account, at.getTime())].map(([id, time]) => `${time} ${id}`).join("\n");

/**
 * 会員が LINE に出した許可を、解除か退会の前にどうするか。
 * none: LINE を登録していない。ask: LINE の画面を通って取り消せる。revoked: 取り消した。kept: 取り消せないので残る
 */
export type LinePermission = "none" | "ask" | "revoked" | "kept";
/** このまま解除か退会をすると、LINE に許可が残るか。画面から送られた値も渡せる */
export const isLeft = (permission: string | undefined) => permission === "ask" || permission === "kept";
/** lines は、会員が登録している LINE、mark は、Cookie の印（無ければ空）、canAsk は、LINE の画面へ送れるか */
export function linePermission(
  lines: { id: string; updatedAt: Date }[],
  mark: string,
  canAsk: boolean,
): LinePermission {
  if (!lines.length) return "none";
  const revokedAt = readMark(mark);
  // 取り消した後に LINE でログインすると、許可がまた付く（行の updatedAt が新しくなる）
  if (lines.every(({ id, updatedAt }) => updatedAt.getTime() <= (revokedAt.get(id) ?? 0))) return "revoked";
  return canAsk ? "ask" : "kept";
}
