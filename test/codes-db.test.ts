// 送った確認コードの、時刻を調べる SQL と、入れたコードをためす SQL・コードを作る SQL（src/infra/db/codes.ts）、使い終わったときに間隔を数え直す
// SQL（throttle.ts の endGap）。
// 画面からの動きは test/code-gap.test.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { cleanup } from "../src/infra/db/cleanup.ts";
import { type CodeType, codeStore } from "../src/infra/db/codes.ts";
import { throttleStore } from "../src/infra/db/throttle.ts";
import { memoryD1, rowsOf, writtenRows } from "./d1.ts";
import { TARO } from "./flows.ts";
import { T0 } from "./helpers.ts";

const NEW = "new@example.jp";
const JIRO = "jiro@example.jp";
const SEC = 1000;
const LIMIT = { windowSec: 3600, max: 5, minGapSec: [30, 60, 120] };
/** email に、T0 に 1 回送った記録と、codes（識別子と、送った時刻（T0 からのミリ秒））のある DB */
async function sentCodes(email: string, codes: [string, number][]) {
  const d1 = memoryD1();
  const throttle = throttleStore(d1.binding);
  await throttle.take([{ key: "k", limit: LIMIT }], T0);
  const add = d1.db.prepare(
    `INSERT INTO "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, 'v', ?, ?, ?)`,
  );
  for (const [name, ms] of codes) {
    const iso = (at: number) => new Date(at).toISOString();
    add.run(name, name, iso(T0 + ms + 5 * 60 * SEC), iso(T0 + ms), iso(T0 + ms));
  }
  return {
    ...d1,
    codes: codeStore(d1.binding),
    /** T0 に送ったコードを使い終わった後の、最後に送った時刻（T0 からのミリ秒） */
    afterUse: async () => {
      await throttle.endGap("k", LIMIT, T0, email);
      return Number(rowsOf(d1, "throttle", "lastAt")[0]?.[0]) - T0;
    },
  };
}

test("使っていないコードを送った時刻は、ミリ秒まで合う。ほかのアドレスのコードと、会員のアドレスにだけ作る、お知らせのコードは数えない", async () => {
  const ended = -120 * SEC;
  const cases: [string, [string, number][], number][] = [
    ["無い", [], ended],
    ["ログイン", [[`sign-in-otp-${NEW}`, -30_001]], -30_001],
    ["変更", [[`change-email-otp-aB3:${NEW}`, -31_999]], -31_999],
    [
      "いちばん後",
      [
        [`change-email-otp-u1:${NEW}`, -60_000],
        [`change-email-otp-u2:${NEW}`, -30_457],
        [`sign-in-otp-${NEW}`, -90_000],
      ],
      -30_457,
    ],
    ["お知らせ", [[`email-verification-otp-${NEW}`, -30_000]], ended],
    [
      "ほかのアドレス",
      [
        [`sign-in-otp-x${NEW}`, -30_000],
        [`change-email-otp-u1:x${NEW}`, -30_000],
        [`change-email-otp-u1:${NEW}x`, -30_000],
      ],
      ended,
    ],
    ["期限の切れた古いコード", [[`sign-in-otp-${NEW}`, -3 * 24 * 60 * 60 * SEC]], ended],
  ];
  for (const [name, codes, expected] of cases)
    assert.equal(await (await sentCodes(NEW, codes)).afterUse(), expected, name);
  // どのミリ秒でも、丸めでずれない
  for (let ms = 0; ms < 1000; ms += 7)
    assert.equal(
      await (await sentCodes(NEW, [[`sign-in-otp-${NEW}`, ms - 60_000]])).afterUse(),
      ms - 60_000,
      String(ms),
    );
});

test("使ったコードを送った時刻: 変更のコードは、頼んだ会員のものだけ。ログインのコードは、その後に、お知らせのために作ったコードがあれば、その時刻", async () => {
  const { codes } = await sentCodes(NEW, [
    [`sign-in-otp-${NEW}`, 1],
    [`change-email-otp-aB3:${NEW}`, 2],
    [`sign-in-otp-${TARO}`, 3],
    [`email-verification-otp-${TARO}`, 4],
  ]);
  assert.equal(await codes.sentAt({ email: NEW }), T0 + 1);
  assert.equal(await codes.sentAt({ email: NEW, changedBy: "aB3" }), T0 + 2);
  assert.equal(await codes.sentAt({ email: NEW, changedBy: "ab3" }), null);
  assert.equal(await codes.sentAt({ email: TARO }), T0 + 4);
  assert.equal(await codes.sentAt({ email: JIRO }), null);
});

test("使っていないコードは、索引で引く（ほかのアドレスのコードと、登録の途中の情報を読まない）", async () => {
  const { hook, db, codes, afterUse } = await sentCodes(NEW, []);
  const plan: string[] = [];
  hook.before = (sql) => {
    for (const row of db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all()) plan.push(String(row["detail"]));
  };
  await codes.sentAt({ email: NEW });
  await afterUse();
  const read = plan.filter((step) => /^(SCAN|SEARCH) verification\b/.test(step));
  assert.ok(read.length >= 3);
  for (const step of read) assert.match(step, /^SEARCH .*verification_identifier_idx/);
});

/** ログインのコードが NEW に、お知らせのコードが TARO に、T0 に作られたところ。count は、間違えた回数（NEW、TARO）。table は、だれのコードかで違う */
function made(table = "verification") {
  const d1 = memoryD1();
  const add = d1.db.prepare(
    `INSERT INTO "${table}" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const now = new Date(T0).toISOString();
  const value = `${createHash("sha256").update("123456").digest("base64url")}:0`;
  for (const name of [`sign-in-otp-${NEW}`, `email-verification-otp-${TARO}`])
    add.run(name, name, value, new Date(T0 + 5 * 60 * SEC).toISOString(), now, now);
  const count = () =>
    rowsOf(d1, table, "identifier", "value").flatMap(([name, v]) =>
      String(name).includes("-otp-") ? [String(v).split(":")[1]] : [],
    );
  return { ...d1, count, ...codeStore(d1.binding) };
}

test("コードをためす: 合えば null。違えば、そのアドレスの、その種類のコードだけ、間違えた回数を数える", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { count, refusal } = made();
  assert.equal(await refusal("sign-in", NEW, "123456"), null);
  assert.equal(await refusal("email-verification", TARO, "123456"), null);
  assert.deepEqual(count(), ["0", "0"], "合ったときは、数えない");
  assert.equal(await refusal("sign-in", NEW, "000000"), "INVALID_OTP");
  assert.deepEqual(count(), ["1", "0"]);
  assert.equal(await refusal("sign-in", TARO, "123456"), "NO_CODE", "ほかの種類のコードは使えない");
  assert.equal(await refusal("email-verification", NEW, "123456"), "NO_CODE");
  assert.deepEqual(count(), ["1", "0"]);
  t.mock.timers.setTime(T0 + 5 * 60 * SEC);
  assert.equal(await refusal("sign-in", NEW, "123456"), null, "ちょうど 5 分");
  t.mock.timers.setTime(T0 + 5 * 60 * SEC + 1);
  assert.equal(await refusal("sign-in", NEW, "123456"), "OTP_EXPIRED");
});

test("コードをためす: 同時に何度間違えても、数えるのは 3 回まで。その後は、正しいコードも通さず、合ったら消す", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { count, refusal } = made();
  const tried = await Promise.all(Array.from({ length: 8 }, () => refusal("sign-in", NEW, "000000")));
  const times = (reason: string) => tried.filter((code) => code === reason).length;
  assert.deepEqual([times("INVALID_OTP"), times("TOO_MANY_ATTEMPTS")], [3, 5]);
  assert.deepEqual(count(), ["3", "0"]);
  assert.equal(await refusal("sign-in", NEW, "123456"), "MATCHED_TOO_LATE");
  assert.deepEqual(count(), ["0"], "使い終わったので、残さない。ほかの種類のコードは残す");
  assert.equal(await refusal("sign-in", NEW, "123456"), "NO_CODE");
});

test("コードをためす: 間違えすぎた後に期限が切れたら、合っていても、期限切れのまま残す", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { count, refusal } = made();
  for (let i = 0; i < 3; i++) await refusal("sign-in", NEW, "000000");
  t.mock.timers.setTime(T0 + 5 * 60 * SEC + 1);
  assert.equal(await refusal("sign-in", NEW, "123456"), "OTP_EXPIRED");
  assert.deepEqual(count(), ["3", "0"]);
});

test("コードをためす: 違うコードなら、コードの残り方によらず、書くのは 1 行で、DB の中身が変わる。行は増え続けず、だれが試したかも残らない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const d1 = made();
  const all = () => rowsOf(d1, "verification", "id", "identifier", "value", "expiresAt", "createdAt", "updatedAt");
  /** 6 回続けて間違えたときの、1 回ごとの、書いた行の数 */
  const miss = async (type: CodeType, email: string) => {
    const written: number[] = [];
    for (let i = 0; i < 6; i++) {
      const [before, start] = [all(), writtenRows(d1.db)];
      await d1.refusal(type, email, "000000");
      written.push(writtenRows(d1.db) - start);
      assert.notDeepEqual(all(), before, "同じ中身の書き直しは、SQLite が書き込みを省く");
    }
    return written;
  };
  const each = Array<number>(6).fill(1);
  assert.deepEqual(await miss("sign-in", NEW), each, "3 回までと、間違えすぎた後");
  assert.deepEqual(await miss("sign-in", JIRO), each, "コードが無い");
  t.mock.timers.setTime(T0 + 6 * 60 * SEC);
  assert.deepEqual(await miss("email-verification", TARO), each, "期限切れ");
  assert.equal(all().length, 3, "コードの 2 行のほかは、1 行だけ");
  assert.ok(!JSON.stringify(all()).includes(JIRO));
  // 毎日の掃除で消えない（消えると、次に作り直すときだけ、索引も書くので重くなる）
  await cleanup(d1.binding);
  assert.equal(all().length, 1);
});

test("コードをためす: 問い合わせは、合う・違う・間違えすぎ・期限切れ・コードが無いのどれでも、同じ 1 回", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { hook, refusal } = made();
  const queries: string[] = [];
  hook.before = (sql, batch) => {
    queries.push(batch?.join(";") ?? sql);
  };
  for (const otp of ["123456", "000000", "000000", "000000", "000000", "123456", "123456"])
    await refusal("sign-in", NEW, otp);
  await refusal("sign-in", TARO, "000000");
  t.mock.timers.setTime(T0 + 6 * 60 * SEC);
  await refusal("email-verification", TARO, "123456");
  assert.deepEqual([queries.length, new Set(queries).size], [9, 1]);
});

test("コードをためす: アドレスの変更のコードは、間違えすぎた後に合っても、使い終わったことにせず、残す", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { db, count, refusal } = made();
  db.exec(
    `UPDATE "verification" SET "identifier" = 'change-email-otp-u1:${NEW}' WHERE "identifier" = 'sign-in-otp-${NEW}'`,
  );
  const change = (otp: string) => refusal("change-email", `u1:${NEW}`, otp);
  assert.equal(await change("123456"), null);
  for (let i = 0; i < 3; i++) assert.equal(await change("000000"), "INVALID_OTP");
  for (let i = 0; i < 2; i++) assert.equal(await change("123456"), "TOO_MANY_ATTEMPTS");
  assert.deepEqual(count(), ["3", "0"]);
});

test("コードを作る: 会員では、同じ種類の前のコードだけが使えなくなる（登録の画面でアドレスを入れられても、本人のログインのコードは残る）。問い合わせは 1 回で、書くのは 2 行", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const { db, hook, issue, refusal } = made();
  let queries = 0;
  hook.before = () => {
    queries++;
  };
  const make = async (type: CodeType, email: string, fixed?: string) => {
    const start = [queries, writtenRows(db)] as const;
    const otp = await issue(type, email, "member", fixed);
    assert.deepEqual([queries - start[0], writtenRows(db) - start[1]], [1, 2], `${type} ${email}`);
    return otp;
  };
  const notice = await make("email-verification", NEW);
  const change = await make("change-email", `u1:${NEW}`);
  assert.equal(await refusal("sign-in", NEW, "123456"), null, "本人のログインのコード");
  const [first, second] = [await make("sign-in", NEW), await make("sign-in", NEW)];
  assert.match(second, /^\d{6}$/);
  if (first !== second) assert.equal(await refusal("sign-in", NEW, first), "INVALID_OTP");
  assert.equal(await refusal("sign-in", NEW, second), null);
  assert.equal(await refusal("email-verification", NEW, notice), null);
  assert.equal(await refusal("change-email", `u1:${NEW}`, change), null);
  const review = "01234567890123456789";
  assert.equal(await make("sign-in", NEW, review), review, "審査用のコード");
  assert.equal(await refusal("sign-in", NEW, review), null);
});

for (const [role, table] of [
  ["staff", "staffVerification"],
  ["admin", "adminVerification"],
] as const) {
  test(`コードをためす: スタッフとサービス管理者も、自分の表のコードだけを、会員と同じに数える（${role}）`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: T0 });
    const d1 = made(table);
    const code = (await sentCodes(NEW, [])).codes;
    assert.equal(await code.refusal("sign-in", NEW, "123456", role), "NO_CODE");
    assert.equal(await d1.refusal("sign-in", NEW, "123456"), "NO_CODE", "会員の表には無い");
    assert.equal(await d1.refusal("sign-in", NEW, "123456", role), null);
    for (let i = 0; i < 6; i++) {
      const start = writtenRows(d1.db);
      assert.equal(await d1.refusal("sign-in", NEW, "000000", role), i < 3 ? "INVALID_OTP" : "TOO_MANY_ATTEMPTS");
      assert.equal(writtenRows(d1.db) - start, 1);
    }
    assert.equal(await d1.refusal("sign-in", NEW, "123456", role), "MATCHED_TOO_LATE");
    assert.deepEqual(d1.count(), ["0"]);
  });

  test(`コードを作る: 前のコードは、どちらの種類でも使えなくなる。前のコードが無くても、問い合わせは 1 回で、書くのは 2 行。ほかのアドレスのコードは残す（${role}）`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: T0 });
    const d1 = made(table);
    let queries = 0;
    d1.hook.before = () => {
      queries++;
    };
    const issue = async (type: "sign-in" | "email-verification", email: string) => {
      const start = [queries, writtenRows(d1.db)] as const;
      const otp = await d1.issue(type, email, role);
      assert.deepEqual([queries - start[0], writtenRows(d1.db) - start[1]], [1, 2], `${type} ${email}`);
      assert.match(otp, /^\d{6}$/);
      return otp;
    };
    await issue("sign-in", JIRO);
    for (const type of ["sign-in", "email-verification", "email-verification", "sign-in"] as const) {
      const otp = await issue(type, NEW);
      const other = type === "sign-in" ? "email-verification" : "sign-in";
      assert.equal(await d1.refusal(other, NEW, otp, role), "NO_CODE", "前の種類のコードは残っていない");
      assert.equal(await d1.refusal(type, NEW, otp, role), null);
    }
    const names = rowsOf(d1, table, "identifier").flat().map(String).toSorted();
    assert.deepEqual(names, [
      `email-verification-otp-${TARO}`,
      `sign-in-otp-${JIRO}`,
      `sign-in-otp-${NEW}`,
      "spare-code",
    ]);
    // 毎日の掃除で消えない（消えると、次に作り直すときだけ、索引も書くので重くなる）
    await cleanup(d1.binding);
    assert.ok(rowsOf(d1, table, "id").flat().includes("spare-code"));
  });

  test(`コードを作る: 5 分で切れる。作る途中で失敗したら、前のコードがそのまま使える（${role}）`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: T0 });
    const d1 = made(table);
    d1.db.exec(
      `CREATE TRIGGER "fail" BEFORE INSERT ON "${table}" WHEN NEW."id" <> 'spare-code' BEGIN SELECT RAISE(ABORT, 'x'); END`,
    );
    await assert.rejects(d1.issue("sign-in", NEW, role));
    assert.equal(await d1.refusal("sign-in", NEW, "123456", role), null);
    d1.db.exec('DROP TRIGGER "fail"');
    const otp = await d1.issue("sign-in", NEW, role);
    t.mock.timers.setTime(T0 + 5 * 60 * SEC);
    assert.equal(await d1.refusal("sign-in", NEW, otp, role), null);
    t.mock.timers.setTime(T0 + 5 * 60 * SEC + 1);
    assert.equal(await d1.refusal("sign-in", NEW, otp, role), "OTP_EXPIRED");
  });
}
