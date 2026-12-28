// 新規登録の途中の情報（docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。Better Auth の verification テーブルに
// 期限つきで置き、期限の過ぎたものは毎日の掃除（cleanup.ts）が消す。識別子は Cookie の値のハッシュで、値そのものは置かない
import { z } from "zod";
import { randomToken, sha256 } from "../../domain/hash.ts";
import { type SignUpData, signUpDataSchema, signUpExpiresAt } from "../../domain/signup.ts";
import { one } from "./rows.ts";

/** 途中の情報の行の "identifier" */
export const signUpKey = (tokenHash: string) => `signup:${tokenHash}`;
/**
 * 登録を完了する処理が受け取った印。「登録をやめる」や、ほかの画面からの完了は、もう受け付けない。後から届いた「登録をやめる」に
 * やめたと答えないよう、受け取った時点から、それを指す Cookie より長く残す。会員の情報は残さず、中身は処理中か済んだかだけ
 */
const claimed = (tokenHash: string) => `signup-claimed:${tokenHash}`;
const row = z.object({ identifier: z.string(), value: z.string(), expiresAt: z.string() });

/** 受け取った印の中身。left は、処理中に、この端末がこの登録から離れた（leaveMark） */
const PROCESSING = "processing";
const LEFT = "left";
const DONE = "";

/** 取り合いの結果。done は取れた、busy は登録を完了する処理が先に受け取った（完了した後も）、gone は無い（取り消し・期限切れ） */
type Taken = "done" | "busy" | "gone";

/** 置いた JSON を読む。形が違えば（壊れた行など）null */
function parseData(value: string): SignUpData | null {
  try {
    const parsed = signUpDataSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** 文が取った行（RETURNING "value"）の中身。取れなければ null */
const takenValue = (result?: D1Result) =>
  z.array(z.object({ value: z.string() })).parse(result?.results ?? [])[0]?.value ?? null;
/** 登録を完了する処理が受け取っていれば、1 行を返す文 */
const isClaimed = (db: D1Database, tokenHash: string) =>
  db.prepare('SELECT 1 FROM "verification" WHERE "identifier" = ?').bind(claimed(tokenHash));
/** 途中の情報を消す文。登録を完了する処理が受け取った印は、消さない */
const drop = (db: D1Database, tokenHash: string) =>
  db.prepare('DELETE FROM "verification" WHERE "identifier" = ? RETURNING "value"').bind(signUpKey(tokenHash));
/**
 * 登録を完了する処理が受け取っていれば、この端末がこの登録から離れた（始め直し・会員のログイン・ログアウト・退会）ことを、印に残す文。会員を作れ
 * なくても、途中の情報を戻さず（指す Cookie が無く、だれも消せない）、会員ができても、この端末ではログインさせない（後から使う人のログインを
 * 置き換えない）
 */
const leaveMark = (db: D1Database, tokenHash: string) =>
  db
    .prepare('UPDATE "verification" SET "value" = ? WHERE "identifier" = ? AND "value" = ?')
    .bind(LEFT, claimed(tokenHash), PROCESSING);
/** 消した行（消す行）の中身が指す一時画像。無ければ null */
export const draftIconOf = (value: string | null) => (value && parseData(value)?.draftIcon) || null;

/**
 * 途中の情報を取る文（UPDATE か DELETE。取った行の "value" を返す）を流し、取れたか（taken）と、その行の中身を返す。取れなかった理由も、
 * 割り込まれないよう一緒に調べる。rest は、続けて流す文
 */
async function take(db: D1Database, tokenHash: string, statement: D1PreparedStatement, ...rest: D1PreparedStatement[]) {
  const [found, busy] = await db.batch([statement, isClaimed(db, tokenHash), ...rest]);
  const value = takenValue(found);
  const taken: Taken = value === null ? (busy?.results.length ? "busy" : "gone") : "done";
  return { taken, value };
}

/**
 * 本人を確かめた情報を、登録の途中の情報として置く。previous（この端末の Cookie の値）が指す、前の人か前の回のものは、だれも消せなく
 * なるので、一緒に消す（登録を完了する処理が先に受け取っていれば、離れたことだけを残す）。まとめて流すので、置けなければ、前のものも残る。
 * token は、新しいものを指す Cookie の値。draftIcon は、消した情報が指していた一時画像（無ければ null）。呼び出し元が、続けて消す
 */
async function start(db: D1Database, data: SignUpData, previous: string | undefined, now: Date) {
  const token = randomToken();
  const put = db
    .prepare(
      'INSERT INTO "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(
      crypto.randomUUID(),
      signUpKey(await sha256(token)),
      JSON.stringify(data),
      signUpExpiresAt(now).toISOString(),
      now.toISOString(),
      now.toISOString(),
    );
  const old = previous && (await sha256(previous));
  const [, dropped] = await db.batch(old ? [put, drop(db, old), leaveMark(db, old)] : [put]);
  return { token, draftIcon: draftIconOf(takenValue(dropped)) };
}

/**
 * 登録を完了する前に受け取り、markExpiresAt まで残る印にする。受け取れるのは 1 回だけで、その後の cancel は効かない。期限が過ぎていれば
 * 受け取れない（文が届くまでに過ぎた分も断るよう、D1 の時計で比べる）。
 * choose は、いまの中身（画面が読んだ後に、別のタブで直されていることがある）から、登録に使う内容を選ぶ。選べなければ（null）、受け取らずに
 * unready を返す。受け取ってから戻すと、その間に届いた次の送信を、処理が進んでいるものとして断ってしまう
 */
async function claim<T extends SignUpData>(
  db: D1Database,
  tokenHash: string,
  markExpiresAt: Date,
  choose: (data: SignUpData) => T | null,
): Promise<{ taken: "done"; data: T } | { taken: "busy" | "gone" | "unready"; data: null }> {
  const isOpen = `"identifier" = ? AND "expiresAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;
  const [open, busy] = await db.batch([
    db.prepare(`SELECT "value" FROM "verification" WHERE ${isOpen}`).bind(signUpKey(tokenHash)),
    isClaimed(db, tokenHash),
  ]);
  const value = takenValue(open);
  const current = value === null ? null : parseData(value);
  if (value === null || !current) return { taken: busy?.results.length ? "busy" : "gone", data: null };
  const data = choose(current);
  if (!data) return { taken: "unready", data: null };
  const { meta } = await db
    .prepare(`UPDATE "verification" SET "identifier" = ?, "value" = ?, "expiresAt" = ? WHERE ${isOpen} AND "value" = ?`)
    .bind(claimed(tokenHash), PROCESSING, markExpiresAt.toISOString(), signUpKey(tokenHash), value)
    .run();
  // 選んだ後に、直されたか、受け取られたか、消えたか、期限が過ぎたら、読み直す
  return meta.changes > 0 ? { taken: "done", data } : claim(db, tokenHash, markExpiresAt, choose);
}

/**
 * 途中の情報を、いまの中身から change で作ったものに書き換え（期限はそのまま）、前と後の中身を返す。画面が読んだものをまるごと書くと、その間に別の
 * 送信が直した内容が消えるため。change が null なら、書き換えない（after も null）。取り消されたか、登録を完了する処理が受け取っていて、もう無ければ null
 */
async function save(
  db: D1Database,
  tokenHash: string,
  change: (current: SignUpData) => SignUpData | null,
  now: Date,
): Promise<{ before: SignUpData; after: SignUpData | null } | null> {
  const key = signUpKey(tokenHash);
  const found = await one(
    db.prepare('SELECT "value" FROM "verification" WHERE "identifier" = ?').bind(key),
    z.object({ value: z.string() }),
  );
  const before = found && parseData(found.value);
  if (!before) return null;
  const after = change(before);
  if (!after) return { before, after };
  const { meta } = await db
    .prepare('UPDATE "verification" SET "value" = ?, "updatedAt" = ? WHERE "identifier" = ? AND "value" = ?')
    .bind(JSON.stringify(after), now.toISOString(), key, found.value)
    .run();
  // 読んだ後に、直されたか、受け取られたか、消えたら、読み直す
  return meta.changes > 0 ? { before, after } : save(db, tokenHash, change, now);
}

export const signUpStore = (db: D1Database) => ({
  start: (data: SignUpData, previous?: string, now = new Date()) => start(db, data, previous, now),

  /**
   * 登録の途中の情報（期限が過ぎていても返す）。無ければ null。claimed は、登録を完了する処理が受け取ったか（完了した後も）。
   * done は、その登録が済んだか。data は、受け取った後と、読めないときは null
   */
  find: async (tokenHash: string) => {
    const found = await one(
      db
        .prepare('SELECT "identifier", "value", "expiresAt" FROM "verification" WHERE "identifier" IN (?, ?)')
        .bind(signUpKey(tokenHash), claimed(tokenHash)),
      row,
    );
    return (
      found && {
        claimed: found.identifier === claimed(tokenHash),
        done: found.value === DONE,
        data: parseData(found.value),
        expiresAt: new Date(found.expiresAt),
      }
    );
  },

  /** 途中の情報を、いまの中身から change で作ったものに書き換える（save） */
  save: (tokenHash: string, change: (current: SignUpData) => SignUpData | null, now: Date) =>
    save(db, tokenHash, change, now),

  claim: <T extends SignUpData>(tokenHash: string, markExpiresAt: Date, choose: (data: SignUpData) => T | null) =>
    claim(db, tokenHash, markExpiresAt, choose),

  /**
   * 受け取った途中の情報を、入力し直せるよう data にして戻す。expiresAt は、受け取る前の期限。その間に端末が離れていれば（leaveMark）、
   * 戻さずに印を消して false。data の一時画像は、呼び出し元が消す
   */
  release: async (tokenHash: string, data: SignUpData, now: Date, expiresAt: Date) => {
    const mark = claimed(tokenHash);
    const [released] = await db.batch([
      db
        .prepare(
          'UPDATE "verification" SET "identifier" = ?, "value" = ?, "updatedAt" = ?, "expiresAt" = ? WHERE "identifier" = ? AND "value" = ?',
        )
        .bind(signUpKey(tokenHash), JSON.stringify(data), now.toISOString(), expiresAt.toISOString(), mark, PROCESSING),
      db.prepare('DELETE FROM "verification" WHERE "identifier" = ?').bind(mark),
    ]);
    return Boolean(released?.meta.changes);
  },

  /**
   * 受け取った印を、登録が済んだ印にする。その間に端末が離れていれば（leaveMark）、登録で作ったログイン（session。トークン。作れなければ null）と
   * 端末の記録を消して true。その Cookie は、端末に渡さない。端末の記録を残すと、次のログインが、はじめてなのに「新しい端末」になる
   */
  finish: async (tokenHash: string, session: string | null) => {
    const mark = claimed(tokenHash);
    const left = 'SELECT 1 FROM "verification" WHERE "identifier" = ? AND "value" = ?';
    const [found] = await db.batch([
      db.prepare(left).bind(mark, LEFT),
      // 登録で作った端末の記録。その間に、本人が別のタブかほかの端末でログインしていれば、残す（同じ端末なら、同じ記録を使っている。消すと、次に
      // 新しい端末でログインされたときに、最初の端末と取り違えて知らせない）。もうログアウトしていても分かるように、操作の記録に残った、ログインの
      // 数も見る（登録そのものの分が 1 つある）。ほかの端末でログインして知らせた分（notifiedAt）も残す
      db
        .prepare(
          `DELETE FROM "knownDevice" WHERE "userId" = (SELECT "userId" FROM "session" WHERE "token" = ?1)
            AND "notifiedAt" IS NULL
            AND NOT EXISTS (SELECT 1 FROM "session" WHERE "userId" = "knownDevice"."userId" AND "token" <> ?1)
            AND (SELECT count(*) FROM "auditLog"
                  WHERE "actorId" = "knownDevice"."userId" AND "action" = 'account.sign_in') <= 1
            AND EXISTS (SELECT 1 FROM "verification" WHERE "identifier" = ?2 AND "value" = ?3)`,
        )
        .bind(session, mark, LEFT),
      db.prepare(`DELETE FROM "session" WHERE "token" = ? AND EXISTS (${left})`).bind(session, mark, LEFT),
      db.prepare('UPDATE "verification" SET "value" = ? WHERE "identifier" = ?').bind(DONE, mark),
    ]);
    return Boolean(found?.results.length);
  },

  /** 受け取った印を消す（ほかで登録が済んでいて、この登録は続けられない） */
  discard: async (tokenHash: string) => {
    await db.prepare('DELETE FROM "verification" WHERE "identifier" = ?').bind(claimed(tokenHash)).run();
  },

  /**
   * 途中の情報を消す（取り消し・期限切れ）。登録を完了する処理が先に受け取っていれば、消さずに busy。
   * draftIcon は、消した情報が指していた一時画像（無ければ null）。呼び出し元が、続けて消す
   */
  cancel: async (tokenHash: string) => {
    const { taken, value } = await take(db, tokenHash, drop(db, tokenHash));
    return { taken, draftIcon: draftIconOf(value) };
  },

  /** この端末が離れたとき（会員のログイン・ログアウト・退会）に、途中の情報を消す（cancel）。busy なら、離れたことを印に残す（leaveMark） */
  leave: async (tokenHash: string) => {
    const { taken, value } = await take(db, tokenHash, drop(db, tokenHash), leaveMark(db, tokenHash));
    return { taken, draftIcon: draftIconOf(value) };
  },
});
