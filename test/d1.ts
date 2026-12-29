// D1 の代わりに、メモリ上の SQLite（本番と同じ migrations/ を当てる）を使う。画面まで動かすテストは test/app.ts から、DB の
// 読み書きだけのテストは直接使う
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { z } from "zod";

const migrations = new URL("../migrations/", import.meta.url);

/**
 * D1 に問い合わせる直前に呼ぶ。待つと、その問い合わせの前に、ほかの処理を割り込ませられる（D1 も問い合わせのあいだに割り込める）。
 * まとめて流すとき（batch）は、sql は "BEGIN" で、batch にその中の文が入る
 */
type Before = (sql: string, batch?: string[]) => Promise<void> | void;

/** DB を作ってから、これまでに書いた行の数（索引の分は入らない） */
export const writtenRows = (db: DatabaseSync) => Number(db.prepare("SELECT total_changes() AS n").get()?.["n"]);

/** メモリ上の SQLite を、アプリと Better Auth が使う範囲の D1 の形にする */
function d1(db: DatabaseSync, before: Before) {
  const run = (sql: string, values: SQLInputValue[]) => {
    const start = writtenRows(db);
    const results = db.prepare(sql).all(...values);
    const written = writtenRows(db) - start;
    return { success: true, results, meta: { changes: written, rows_written: written } };
  };
  const prepare = (sql: string, values: SQLInputValue[] = []) => ({
    sql,
    // D1 は真偽値も受け取る
    bind: (...next: (SQLInputValue | boolean)[]) =>
      prepare(
        sql,
        next.map((v) => (typeof v === "boolean" ? Number(v) : v)),
      ),
    now: () => run(sql, values),
    all: async () => {
      await before(sql);
      return run(sql, values);
    },
    run: async () => {
      await before(sql);
      return run(sql, values);
    },
    first: async () => {
      await before(sql);
      return run(sql, values).results[0] ?? null;
    },
  });
  return {
    prepare: (sql: string) => prepare(sql),
    // Better Auth は、exec があることで D1 と見分ける
    exec: (sql: string) => db.exec(sql),
    /** まとめて流す。1 つのトランザクションなので、途中には割り込めない */
    batch: async (statements: ReturnType<typeof prepare>[]) => {
      await before(
        "BEGIN",
        statements.map((s) => s.sql),
      );
      db.exec("BEGIN");
      try {
        const results = statements.map((s) => s.now());
        db.exec("COMMIT");
        return results;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

/** まとめて流す文に match を含むものがある、次の書き込みの直前に、run を 1 回だけ割り込ませる（"" なら、どの書き込みでも） */
export function beforeBatch({ hook }: { hook: { before: Before } }, match: string, run: () => unknown) {
  hook.before = async (_, batch = []) => {
    if (!batch.some((sql) => sql.includes(match))) return;
    hook.before = () => {};
    await run();
  };
}

/** 表の行（見たい列だけを、並べた順で） */
export const rowsOf = ({ db }: { db: DatabaseSync }, table: string, ...columns: string[]) =>
  db
    .prepare(`SELECT * FROM "${table}"`)
    .all()
    .map((r) => columns.map((c) => r[c]));

/** db に、migrations/ の from から to の前まで（番号。決めなければ、すべて）を順に当てる */
export function migrate(db: DatabaseSync, { from = "", to = "~" }: { from?: string; to?: string } = {}) {
  for (const file of readdirSync(migrations).sort())
    if (from <= file && file < to) db.exec(readFileSync(new URL(file, migrations), "utf8"));
}

/** 読み込んだときの setImmediate。テストが時計をすべて差し替えても、問い合わせが止まらないように使う */
const immediate = setImmediate;
/**
 * D1 は外にあるので、どの問い合わせも、すぐには答えず、そのあいだに、ほかの処理が進む。待たずに答えると、応答の後に続く処理を待ち忘れた
 * テストが、たまたま間に合って通り、混んだ機械でだけ落ちる（#224）
 */
const turn = () => new Promise<void>((resolve) => void immediate(resolve));

/** 空の DB を作る。db で中身を直接見て、hook.before で問い合わせの前に割り込む。アプリには binding を渡す */
export function memoryD1() {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  return d1Of(db);
}

/** すでにある DB を、アプリに渡せる形にする */
export function d1Of(db: DatabaseSync) {
  const hook: { before: Before } = { before: () => {} };
  const before: Before = async (...query) => {
    await turn();
    await hook.before(...query);
  };
  return { db, hook, binding: z.custom<D1Database>().parse(d1(db, before)) };
}
