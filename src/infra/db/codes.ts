// 会員に送った確認コードを、送った時刻だけ調べる（docs/rules.md「確認コードの再送」）。コードは Better Auth が verification テーブルに置き、
// 使い終わると消す。期限が切れたものも残っていることがある。識別子の形は Better Auth の email-otp が決めている
import { z } from "zod";
import { one } from "./rows.ts";

/** 会員のアドレス email に送ったコード。ログイン・本人確認・会員登録のもの。changedBy があれば、その会員が、アドレスの変更で送ったもの */
export type SentCode = { email: string; changedBy?: string };

const latest = z.object({ at: z.string().nullable() });

export const codeStore = (db: D1Database) => ({
  /**
   * code を送った時刻（ミリ秒）。無ければ null。会員登録で、ほかの会員のアドレスを入れた人がいると、ログインのコードを新しく送る代わりに、
   * お知らせだけを送る（src/http/send-code.ts の sendSignUpTakenNotice）。そのときも、会員のいないアドレスと同じに、送ったことにする
   */
  sentAt: async ({ email, changedBy }: SentCode): Promise<number | null> => {
    const names = changedBy
      ? [`change-email-otp-${changedBy}:${email}`]
      : [`sign-in-otp-${email}`, `email-verification-otp-${email}`];
    const row = await one(
      db
        .prepare(
          `SELECT max("createdAt") AS "at" FROM "verification" WHERE "identifier" IN (${names.map(() => "?").join(", ")})`,
        )
        .bind(...names),
      latest,
    );
    return row?.at ? Date.parse(row.at) : null;
  },
});

/**
 * email（SQL の式）に届いた、まだ使っていないコードのうち、最後に送ったものの時刻（ミリ秒）を表す SQL の式。無ければ NULL。お知らせのために
 * 作っただけのコードは数えない（会員のアドレスにしか無いので、数えると、待ち秒数から会員だと分かる）
 */
export const lastUnusedAt = (email: string) =>
  `(SELECT max(CAST(round((julianday("createdAt") - 2440587.5) * 86400000) AS INTEGER)) FROM "verification"
    WHERE "identifier" = 'sign-in-otp-' || ${email}
      OR ("identifier" > 'change-email-otp-' AND "identifier" < 'change-email-otp.'
        AND substr("identifier", -length(${email}) - 1) = ':' || ${email}))`;
