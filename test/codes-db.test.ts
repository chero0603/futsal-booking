// 会員に送った確認コードの、送った時刻を調べる SQL（src/infra/db/codes.ts）と、使い終わったときに間隔を数え直す SQL（throttle.ts の endGap）。
// 画面からの動きは test/code-gap.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { codeStore } from "../src/infra/db/codes.ts";
import { throttleStore } from "../src/infra/db/throttle.ts";
import { memoryD1, rowsOf } from "./d1.ts";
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
