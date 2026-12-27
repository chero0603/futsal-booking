// 送った確認コードの、時刻を調べる（docs/rules.md「確認コードの再送」。会員だけ）のと、入れたコードが合うかを確かめる。コードは Better Auth が
// だれのコードかで違う表（TABLES）に置き、使い終わると消す。期限が切れたものも残っていることがある。識別子と値の形は Better Auth の email-otp が
// 決めている
import { z } from "zod";
import { MATCHED_TOO_LATE, NO_CODE } from "../../domain/code-outcome.ts";
import { CODE_TRIES, isReviewCode } from "../../domain/fields.ts";
import { BASE64URL } from "../../domain/hash.ts";
import { date, one } from "./rows.ts";

/** 会員のアドレス email に送ったコード。ログイン・本人確認・会員登録のもの。changedBy があれば、その会員が、アドレスの変更で送ったもの */
export type SentCode = { email: string; changedBy?: string };

/** Better Auth で作るコードの種類。email-verification は、だれにも送らないコード（src/http/send-code.ts の NOTICE_OTP_TYPE） */
export type CodeType = "sign-in" | "email-verification" | "change-email";

/** だれのコードかと、Better Auth がそれを置く表（src/infra/schema.ts） */
const TABLES = { member: "verification", staff: "staffVerification", admin: "adminVerification" } as const;
export type CodeRole = keyof typeof TABLES;

const latest = z.object({ at: z.string().nullable() });

/** コードの値の形（storeOTP: hashed）。「SHA-256 の base64url:間違えた回数」 */
const code = z.object({ value: z.string().regex(/^[\w-]+:\d+$/), expiresAt: date });
const hashOf = async (otp: string) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(otp))).toBase64(BASE64URL);
/** Better Auth が置いた値 value が、otp のものか（間違えた回数は見ない） */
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
   * スタッフかサービス管理者の email に、新しいコードを作る前に、前のコードを、どちらの種類（使える人の sign-in と、使えない人の
   * email-verification）でも消す。無くても 1 行書く（SPARE）。Better Auth に任せると、前のコードがあるときだけ消すので、問い合わせと書く行の
   * 数から、本人がコードを使ったと分かる
   */
  drop: async (email: string, role: Exclude<CodeRole, "member">) => {
    const table = TABLES[role];
    const names = [`sign-in-otp-${email}`, `email-verification-otp-${email}`];
    await db.batch([
      writeSpare(db, table, new Date(), '"identifier" IN (?3, ?4)', ...names),
      db.prepare(`DELETE FROM "${table}" WHERE "identifier" IN (?, ?)`).bind(...names),
    ]);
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
