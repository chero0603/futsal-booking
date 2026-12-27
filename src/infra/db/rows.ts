// D1 の行を受け取る場所。行はスキーマで検査してから返す（.first<T>() の型引数は検査されないため使わない）
import { z } from "zod";

/** 1 行。無ければ null */
export async function one<T>(stmt: D1PreparedStatement, schema: z.ZodType<T>): Promise<T | null> {
  const row = await stmt.first();
  return row === null ? null : schema.parse(row);
}

/** すべての行 */
export async function all<T>(stmt: D1PreparedStatement, schema: z.ZodType<T>): Promise<T[]> {
  const { results } = await stmt.all();
  return z.array(schema).parse(results);
}

/** 新しい順の一覧の、1 ページの件数 */
const PAGE_SIZE = 50;
/** 1 件多く読んだ行を、1 ページ分と、続きがあるかに分ける */
export const paged = <T>(rows: T[]) => ({ entries: rows.slice(0, PAGE_SIZE), hasNext: rows.length > PAGE_SIZE });
/** page（1 から）を読む、LIMIT と OFFSET の値 */
export const pageRange = (page: number) => [PAGE_SIZE + 1, (page - 1) * PAGE_SIZE];

/** 数えた数（SELECT count(*) AS "n" …） */
export const count = async (stmt: D1PreparedStatement) => z.object({ n: z.number() }).parse(await stmt.first()).n;

/** まとめて行った書き込み（batch）の、index 番目（0 から）の文が、1 行でも変えたか */
export const changes = (results: D1Result[], index = 0) => (results[index]?.meta.changes ?? 0) > 0;

/** 書き込みが、1 行でも変えたか */
export const changed = async (stmt: D1PreparedStatement) => changes([await stmt.run()]);

/** JSON の文字列で持つ値（中身は、続けてスキーマで確かめる） */
export const json = z.string().transform((v): unknown => JSON.parse(v));

/** キャンセル料の段（src/domain/cancel-fee.ts） */
export const fees = json.pipe(
  z.array(z.object({ unit: z.enum(["day", "hour"]), before: z.number(), percent: z.number() })),
);

/** 料金の種類ごとの金額（種類の id から引く。src/domain/court-rate.ts） */
export const prices = z.record(z.string(), z.object({ visitor: z.number(), member: z.number() }));

/** イベントに申し込むか、待つ人数（料金の種類の id から引く。src/domain/event-price.ts） */
export const counts = json.pipe(z.record(z.string(), z.number()));

/** SQLite の真偽値（0 / 1） */
export const flag = z.number().transform((n) => n !== 0);

/** ISO 8601 の文字列で持つ日時 */
export const date = z.string().transform((v) => new Date(v));

/** ISO 8601 の文字列で持つ日時。無ければ null */
export const nullableDate = z
  .string()
  .nullable()
  .transform((v) => (v === null ? null : new Date(v)));
