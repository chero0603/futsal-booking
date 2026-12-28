// 送った確認コードの、時刻を調べる（docs/rules.md「確認コードの再送」。会員だけ）のと、入れたコードが合うかを確かめる。コードは、だれのコードかで
// 違う表（TABLES）に置く。作るのは issue、照合して使い終わる（消す）のは Better Auth。期限が切れたものも残っていることがある。識別子と値の形は
// Better Auth の email-otp が決めていて、issue の行が同じ形かは test/schema.test.ts が確かめる
import { generateRandomString } from "better-auth/crypto";
import { z } from "zod";
import { MATCHED_TOO_LATE, NO_CODE } from "../../domain/code-outcome.ts";
import { CODE_LENGTH, CODE_SEC, CODE_TRIES, isReviewCode } from "../../domain/fields.ts";
import { BASE64URL } from "../../domain/hash.ts";
import { date, one } from "./rows.ts";

/** 会員のアドレス email に送ったコード。ログイン・本人確認・会員登録のもの。changedBy があれば、その会員が、アドレスの変更で送ったもの */
export type SentCode = { email: string; changedBy?: string };

/** コードの種類。email-verification は、だれにも送らないコード（src/http/send-code.ts の NOTICE_OTP_TYPE） */
export type CodeType = "sign-in" | "email-verification" | "change-email";

/** だれのコードかと、それを置く表（src/infra/schema.ts） */
const TABLES = { member: "verification", staff: "staffVerification", admin: "adminVerification" } as const;
export type CodeRole = keyof typeof TABLES;

const latest = z.object({ at: z.string().nullable() });

/** コードの値の形（storeOTP: hashed）。「SHA-256 の base64url:間違えた回数」 */
const code = z.object({ value: z.string().regex(/^[\w-]+:\d+$/), expiresAt: date });
const hashOf = async (otp: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(otp))).toBase64(BASE64URL);
/** 置いた値 value が、otp のものか（間違えた回数は見ない） */
export const isCodeOf = async (value: string, otp: string) => value.startsWith(`${await hashOf(otp)}:`);
/** 値のうち、ハッシュ（「:」まで）と、間違えた回数を表す SQL の式 */
const HASH = `substr("value", 1, instr("value", ':'))`;
const TRIES = `CAST(substr("value", instr("value", ':') + 1) AS INTEGER)`;
/**
 * 書く行（間違えた回数を数える行・消す行）が無いときに、代わりに書く行の "id"。書き込みは読み取りより遅いので、書かないと、応答の時間の差から、
 * コードの残り方が分かる。表に 1 行だけで、増えない。だれが、どのアドレスで送ったか・間違えたかは残さない
 */
const SPARE = "spare-code";
/**
 * table に、where に当たる行（?3 から後が values）が無ければ、代わりの行に書く文。同じ値で書き直すと、SQLite は書き込みを省くので、毎回 0 と 1 を
 * 入れ替える。はじめの 1 回だけ、行を作る
 */
const writeSpare = (db: D1Database, table: string, now: Date, where: string, ...values: (string | number)[]) =>
  db
    .prepare(
      `INSERT INTO "${table}" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
       SELECT ?1, ?1, '0', '9999-12-31T00:00:00.000Z', ?2, ?2 WHERE NOT EXISTS (SELECT 1 FROM "${table}" WHERE ${where})
       ON CONFLICT ("id") DO UPDATE SET "value" = 1 - "value"`,
    )
    .bind(SPARE, now.toISOString(), ...values);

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

  /**
   * role の email に送った type のコードを、otp で 1 回ためす（change-email なら、email は「会員の番号:アドレス」）。合えば null。合わなければ、
   * 間違えた回数を数えて、Better Auth と同じ理由の code を返す。使えるコードが無ければ NO_CODE。
   * 問い合わせは、コードが無い・期限切れ・間違えすぎのどれでも、同じ 1 回だけにする（Better Auth の照合は、コードの残り方で問い合わせの数が
   * 変わるので、応答の速さから、会員のアドレスか、コードを使えるアドレスか分かる）。違うコードなら、数える行が無くても、必ず 1 行書く（SPARE）。
   * 確かめるのと数えるのは、まとめて流す（D1 のトランザクション）。同時に何度送っても、数え漏れない。合ったコードは、ここでは使い終わらない。
   * 続けて Better Auth に渡すと、もう一度確かめて消し、1 人だけを通す。ただし、間違えすぎた後に合ったコードは、使い終わったことにして、ここで
   * 消し、MATCHED_TOO_LATE で断る（src/domain/code-outcome.ts の isCodeUsed）。審査用のコードは毎回同じなので、合ったと分かると、3 回を
   * 超えて試して当てられる。違うコードと同じに断る。アドレスの変更でも、使い終わったことにしない（再送の間隔を解かない。docs/rules.md）
   */
  refusal: async (type: CodeType, email: string, otp: string, role: CodeRole = "member") => {
    const table = TABLES[role];
    const identifier = `${type}-otp-${email}`;
    const hash = await hashOf(otp);
    /** 間違えすぎた後にも、使い終わったことにしてよいコードのハッシュ。無ければ、どれにも合わない null */
    const late = isReviewCode(otp) || type === "change-email" ? null : hash;
    const now = new Date();
    const [before] = await db.batch([
      db
        .prepare(`SELECT "value", "expiresAt" FROM "${table}" WHERE "identifier" = ? ORDER BY "createdAt" DESC LIMIT 1`)
        .bind(identifier),
      writeSpare(db, table, now, `"identifier" = ?3 AND ${TRIES} < ?4`, identifier, CODE_TRIES),
      db
        .prepare(
          `UPDATE "${table}" SET "value" = ${HASH} || (${TRIES} + 1) WHERE "identifier" = ? AND ${HASH} <> ? AND ${TRIES} < ?`,
        )
        .bind(identifier, `${hash}:`, CODE_TRIES),
      db
        .prepare(`DELETE FROM "${table}" WHERE "identifier" = ? AND ${HASH} = ? AND ${TRIES} >= ? AND "expiresAt" >= ?`)
        .bind(identifier, late && `${late}:`, CODE_TRIES, now.toISOString()),
    ]);
    const [sent] = z.array(code).parse(before?.results ?? []);
    if (!sent) return NO_CODE;
    if (sent.expiresAt < now) return "OTP_EXPIRED";
    const [right, tries] = sent.value.split(":");
    if (Number(tries) >= CODE_TRIES) return right === late ? MATCHED_TOO_LATE : "TOO_MANY_ATTEMPTS";
    return right === hash ? null : "INVALID_OTP";
  },

  /**
   * role の email に、type の新しいコードを置いて、そのコードを返す（change-email なら、email は「会員の番号:アドレス」）。送るのは呼び出し元で、
   * 送るまでに、ほかの問い合わせをはさまない（失敗すると、届いているコードも、送っていない新しいコードも使えない）。コードは、fixed（審査用の
   * コード）があれば、それにする。
   * 前のコードを消し、無くても 1 行書く（SPARE）。Better Auth に任せると、前のコードがあるときだけ消すので、問い合わせと書く行の数から、本人が
   * コードを使ったと分かる。スタッフとサービス管理者では、どちらの種類（使える人の sign-in と、使えない人の email-verification）でも消す。会員では、
   * 同じ種類だけを消す（登録の画面でアドレスを入れられても、会員本人のログインのコードは残す）。
   * 消すのと置くのは、まとめて流す（D1 のトランザクション）。途中で失敗しても、届いているコードが残る。行の番号は、前のコードを確かめる途中に
   * 重なっても、新しいコードが消えないように、毎回替える（src/infra/auth-common.ts）
   */
  issue: async (type: CodeType, email: string, role: CodeRole = "member", fixed?: string) => {
    const table = TABLES[role];
    const identifier = `${type}-otp-${email}`;
    const names =
      role === "member" ? [identifier, identifier] : [`sign-in-otp-${email}`, `email-verification-otp-${email}`];
    const otp = fixed ?? generateRandomString(CODE_LENGTH, "0-9");
    const now = new Date();
    const at = now.toISOString();
    const expiresAt = new Date(now.getTime() + CODE_SEC * 1000).toISOString();
    await db.batch([
      writeSpare(db, table, now, '"identifier" IN (?3, ?4)', ...names),
      db.prepare(`DELETE FROM "${table}" WHERE "identifier" IN (?, ?)`).bind(...names),
      db
        .prepare(
          `INSERT INTO "${table}" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
           VALUES (?1, ?2, ?3, ?4, ?5, ?5)`,
        )
        .bind(crypto.randomUUID(), identifier, `${await hashOf(otp)}:0`, expiresAt, at),
    ]);
    return otp;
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
