// 確認コードの送信と照合の結果の分類（匿名の集計に使う。書き込みは src/infra/security-metrics.ts）。
// 会員・宛先・IP アドレスに結び付く値は持たない。分類できない結果は unknown にまとめる
import type { ActorType } from "./audit.ts";
import { SUSPENDED } from "./member.ts";

/**
 * sent: 送った、recent: 少し前に送ったので送らなかった（再送待ち）、limited: 送信回数の上限、failed: 送信の障害
 */
type SendOutcome = "sent" | "recent" | "limited" | "failed";

/**
 * success: 正しいコード、mismatch: 違うコード、expired: 期限切れ、limited: 間違えすぎて使えない、failed: 処理の障害（5xx）、
 * unknown: そのほか（正しいコードのあとで、アドレスがほかの会員に使われていたなど）
 */
type VerifyOutcome = "success" | "mismatch" | "expired" | "limited" | "failed" | "unknown";

export type Metric =
  { operation: "code.send"; outcome: SendOutcome } | { operation: "code.verify"; outcome: VerifyOutcome };

/** 結果を 1 件数える（失敗しても例外を出さない） */
export type Count = (metric: Metric) => void;

/** 誰（会員・サービス管理者・施設のスタッフ）のコードかを決めて、結果を数える関数を返す。管理者への総当たりを会員の利用と分けて見るため */
export type CountFor = (role: ActorType) => Count;

/** コードは合ったが、間違えすぎた後なので断った（src/infra/db/codes.ts の refusal と、src/http/auth-response.ts の signInWithCode） */
export const MATCHED_TOO_LATE = "MATCHED_TOO_LATE";
/** 使えるコードが無い（一度も送っていないか、使い終わったか、期限が切れて消えた）。何を入れても通らない */
export const NO_CODE = "NO_CODE";

// Better Auth の確認コードのエラー。SIGNUP_REQUIRED は、コードは正しく、会員を作るところで止めたとき（src/infra/auth.ts）
const VERIFY_CODES = new Map<string, VerifyOutcome>([
  ["SIGNUP_REQUIRED", "success"],
  ["INVALID_OTP", "mismatch"],
  [NO_CODE, "mismatch"],
  ["OTP_EXPIRED", "expired"],
  ["TOO_MANY_ATTEMPTS", "limited"],
  [MATCHED_TOO_LATE, "limited"],
]);

/** コードを確かめた応答の状態コードとエラーのコードから、照合の結果を決める */
export function verifyOutcome(status: number, code: string | undefined): VerifyOutcome {
  if (status < 300) return "success";
  if (status >= 500) return "failed";
  return (code && VERIFY_CODES.get(code)) || "unknown";
}

type AuthError = { code?: string | undefined; message?: string | undefined };
/** メールアドレスの変更で、コードが合った後に、そのアドレスがほかの会員に使われていて断られたときの message（code は付かない） */
export const EMAIL_IN_USE = "Email already in use";
/**
 * 合ったコードを消した後にだけ返す、断りの誤り（code。無ければ message）: 利用を停止した会員、変更の途中で会員が退会したかアドレスが変わった、
 * 変更先のアドレスがほかの会員に使われている、間違えすぎた後に合った。照合の前の誤りと同じものは入れない
 */
const REFUSED_AFTER_MATCH = new Set<string | undefined>([SUSPENDED, "USER_NOT_FOUND", EMAIL_IN_USE, MATCHED_TOO_LATE]);

/**
 * コードが合って、使い終わったか（同じコードは、もう使えない）。会員登録へ進むときと、合った後に断ったときも含む。違う・期限切れ・
 * 間違えすぎと、合ったかが分からない障害は含まない（docs/rules.md「確認コードの再送」）。間違えすぎた後に合ったときを含むのは、登録の画面で
 * ほかの人が間違えすぎても、会員本人のコードは使えて、間隔が解けるため。会員のいないアドレスで解けないと、待ち秒数から、会員かどうかが分かる
 */
export const isCodeUsed = (status: number, { code, message }: AuthError) =>
  verifyOutcome(status, code) === "success" || REFUSED_AFTER_MATCH.has(code ?? message);
