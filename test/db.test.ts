// D1 の読み書き（src/infra/db/）。本番と同じ表を持つメモリ上の SQLite（test/d1.ts）に対して、SQL をそのまま動かす
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import type { SignUpData } from "../src/domain/signup.ts";
import { sha256 } from "../src/domain/hash.ts";
import { auditLogStore } from "../src/infra/db/audit-log.ts";
import { cleanup } from "../src/infra/db/cleanup.ts";
import { passkeyStore, sessionStore } from "../src/infra/db/credentials.ts";
import { deviceStore } from "../src/infra/db/devices.ts";
import { pushDeviceStore } from "../src/infra/db/push-devices.ts";
import { all, flag, one } from "../src/infra/db/rows.ts";
import { signUpStore } from "../src/infra/db/signups.ts";
import { throttleStore } from "../src/infra/db/throttle.ts";
import { userStore } from "../src/infra/db/users.ts";
import { memoryD1, rowsOf } from "./d1.ts";
import { T0 } from "./helpers.ts";

const NOW = new Date(T0);
const at = (ms: number) => new Date(T0 + ms).toISOString();
const DAY = 24 * 60 * 60 * 1000;
const ONE = "09011112222";
const TWO = "09033334444";
const EMAIL = "taro@example.jp";

/** 会員 u1（taro@example.jp）と u2（Hanako@Example.jp）がいる DB */
function members() {
  const d1 = memoryD1();
  const add = d1.db.prepare(
    'INSERT INTO "user" ("id", "name", "username", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, 1, ?, ?)',
  );
  add.run("u1", "", "たろう", "taro@example.jp", at(0), at(0));
  add.run("u2", "", "はなこ", "Hanako@Example.jp", at(0), at(0));
  const rows = (table: string, ...columns: string[]) => rowsOf(d1, table, ...columns);
  const user = (id: string) => ({ ...d1.db.prepare('SELECT * FROM "user" WHERE "id" = ?').get(id) });
  return { ...d1, rows, user };
}

/** セッションを置く（expires は NOW からのミリ秒） */
const addSession = ({ db }: ReturnType<typeof members>, id: string, userId: string, expires: number, updated = 0) =>
  db
    .prepare(
      'INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userAgent", "userId") VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(id, at(expires), `token-${id}`, at(0), at(updated), `agent-${id}`, userId);

test("D1 の行は、形を確かめてから返す。1 行も無ければ null か空", async () => {
  const { binding } = members();
  const id = z.object({ id: z.string() });
  assert.equal(await one(binding.prepare(`SELECT "id" FROM "user" WHERE "id" = 'x'`), id), null);
  assert.deepEqual(await one(binding.prepare(`SELECT "id" FROM "user" WHERE "id" = 'u1'`), id), { id: "u1" });
  assert.deepEqual(await all(binding.prepare('SELECT "id" FROM "user" ORDER BY "id"'), id), [
    { id: "u1" },
    { id: "u2" },
  ]);
  assert.deepEqual(await all(binding.prepare(`SELECT "id" FROM "user" WHERE "id" = 'x'`), id), []);
  await assert.rejects(one(binding.prepare('SELECT 1 AS "id"'), id), z.ZodError);
  await assert.rejects(all(binding.prepare('SELECT 1 AS "id"'), id), z.ZodError);
  assert.deepEqual([flag.parse(0), flag.parse(1)], [false, true]);
});

test("電話番号・メールアドレスが使われているか: 自分のものは除く。メールアドレスは、会員を省くと（新規登録）すべての会員から探す", async () => {
  const { db, binding } = members();
  const users = userStore(binding);
  db.prepare('UPDATE "user" SET "phoneNumber" = ? WHERE "id" = ?').run(ONE, "u1");
  assert.deepEqual([await users.phoneTaken(ONE, "u1"), await users.phoneTaken(ONE, "u2")], [false, true]);
  assert.equal(await users.phoneTaken(TWO, "u1"), false);
  const email = "taro@example.jp";
  assert.deepEqual(
    [await users.emailTaken(email), await users.emailTaken(email, "u1"), await users.emailTaken(email, "u2")],
    [true, false, true],
  );
  assert.equal(await users.emailTaken("hanako@example.jp"), true, "大文字で登録されていても見つける");
  assert.equal(await users.emailTaken("other@example.jp"), false);
});

test("お客様情報の保存: その会員だけを書き換え、空の項目は持たない。前の値が違うか、ほかの会員の番号なら、何も変えない", async () => {
  const { binding, user } = members();
  const users = userStore(binding);
  const later = new Date(T0 + 1000);
  const none = { familyName: "", givenName: "", familyNameKana: "", givenNameKana: "", phone: "" };
  const all = { familyName: "山田", givenName: "太郎", familyNameKana: "ヤマダ", givenNameKana: "タロウ", phone: ONE };
  const state = (id: string) => {
    const { name, familyName, givenName, familyNameKana, givenNameKana, phoneNumber, updatedAt } = user(id);
    return [name, familyName, givenName, familyNameKana, givenNameKana, phoneNumber, updatedAt];
  };
  assert.equal(await users.saveCustomer("u1", none, all, later), true);
  assert.deepEqual(state("u1"), ["山田 太郎", "山田", "太郎", "ヤマダ", "タロウ", ONE, at(1000)], "登録する");
  const empty = ["", null, null, null, null, null, at(0)];
  assert.deepEqual(state("u2"), empty, "ほかの会員はそのまま");
  assert.equal(await users.saveCustomer("u2", none, { ...none, phone: ONE }, later), false, "ほかの会員の番号");
  assert.equal(await users.saveCustomer("u2", { ...none, familyName: "佐藤" }, all, later), false, "前の値が違う");
  assert.deepEqual(state("u2"), empty);
  assert.equal(await users.saveCustomer("いない会員", none, { ...none, phone: TWO }, later), false);
  assert.equal(await users.saveCustomer("u1", all, none, new Date(T0 + 2000)), true);
  assert.deepEqual(state("u1"), ["", null, null, null, null, null, at(2000)], "空にして消す");
});

test("お住まいの地域の保存と消去: その会員だけを書き換える", async () => {
  const { binding, user } = members();
  const users = userStore(binding);
  const saved = () => ["u1", "u2"].map((id) => user(id)["homeArea"]);
  assert.deepEqual(saved(), [null, null]);
  await users.saveHomeArea("u1", "13108");
  await users.saveHomeArea("u2", "13");
  assert.deepEqual(saved(), ["13108", "13"]);
  assert.notEqual(user("u1")["updatedAt"], at(0));
  await users.saveHomeArea("u1", null);
  assert.deepEqual(saved(), [null, "13"]);
});

test("知らせを送るアドレスは、確認済みのものだけ", async () => {
  const { binding, db } = members();
  const users = userStore(binding);
  assert.deepEqual(await users.notificationEmail("u1"), "taro@example.jp");
  db.exec(`UPDATE "user" SET "emailVerified" = 0 WHERE "id" = 'u1'`);
  assert.deepEqual([await users.notificationEmail("u1"), await users.notificationEmail("none")], [null, null]);
});

test("操作の記録: 済んだ操作の記録は、直前の文が何も変えていなくても残る", async () => {
  const { binding, db, rows } = members();
  const log = auditLogStore(binding);
  const nothing = () => db.exec('DELETE FROM "auditLog" WHERE 0');
  nothing();
  await log.record("staff.remove", { type: "staff", id: "s1", tenantId: "t1", device: "" }, "s2", NOW);
  nothing();
  await log.recordOwn("account.sign_in", "u1", "", () => assert.fail("記録できなかった"));
  assert.deepEqual(rows("auditLog", "action", "actorType", "actorId", "targetId", "tenantId"), [
    ["staff.remove", "staff", "s1", "s2", "t1"],
    ["account.sign_in", "member", "u1", "u1", null],
  ]);
});

test("端末の記録: 会員と端末の組で見分け、使うたびに最後の日時と名前を書き換える", async () => {
  const { binding, rows } = members();
  const devices = deviceStore(binding);
  assert.deepEqual([await devices.find("u1", "h1"), await devices.count("u1")], [null, 0]);
  await devices.add("u1", "h1", "Windows の Chrome", NOW, false);
  await devices.add("u1", "h2", "iPhone の Safari", NOW, true);
  const columns = ["userId", "deviceIdHash", "label", "lastSeenAt", "notifiedAt"];
  assert.deepEqual(rows("knownDevice", ...columns), [
    ["u1", "h1", "Windows の Chrome", at(0), null],
    ["u1", "h2", "iPhone の Safari", at(0), at(0)],
  ]);
  const id = (await devices.find("u1", "h1")) ?? assert.fail("記録した端末が見つからない");
  assert.deepEqual(
    [await devices.find("u2", "h1"), await devices.count("u1"), await devices.count("u2")],
    [null, 2, 0],
  );
  await devices.touch(id, "Windows の Edge", new Date(T0 + DAY));
  assert.deepEqual(rows("knownDevice", ...columns), [
    ["u1", "h1", "Windows の Edge", at(DAY), null],
    ["u1", "h2", "iPhone の Safari", at(0), at(0)],
  ]);
});

test("最近の新しい端末: その会員の、since より後に知らせたものを、新しい順に 5 件。今の端末は除く", async () => {
  const { binding } = members();
  const devices = deviceStore(binding);
  for (const n of [0, 3, 1, 2, 6, 5, 4, 7]) await devices.add("u1", `h${n}`, `端末${n}`, new Date(T0 + n * DAY), true);
  await devices.add("u1", "first", "最初の端末", new Date(T0 + 8 * DAY), false);
  await devices.add("u2", "other", "ほかの会員の端末", new Date(T0 + 8 * DAY), true);
  const labels = async (since: number, current: string) =>
    (await devices.recentNew("u1", new Date(T0 + since * DAY), current)).map((d) => d.label);
  assert.deepEqual(await labels(0, "h6"), ["端末7", "端末5", "端末4", "端末3", "端末2"]);
  assert.deepEqual(await devices.recentNew("u1", new Date(T0 + 6 * DAY), "x"), [
    { label: "端末7", notifiedAt: at(7 * DAY) },
  ]);
});

test("パスキー: その会員のものだけを、作った順に返す", async () => {
  const { binding, db } = members();
  const passkeys = passkeyStore(binding);
  assert.deepEqual([await passkeys.list("u1"), await passkeys.count("u1")], [[], 0]);
  const add = db.prepare(
    'INSERT INTO "passkey" ("id", "name", "publicKey", "userId", "credentialID", "counter", "deviceType", "backedUp", "createdAt") VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)',
  );
  add.run("p2", null, "k", "u1", "c2", "singleDevice", 0, at(2));
  add.run("p1", "会社の PC", "k", "u1", "c1", "multiDevice", 1, at(1));
  add.run("p3", "ほかの会員", "k", "u2", "c3", "multiDevice", 1, at(0));
  assert.deepEqual(await passkeys.list("u1"), [
    { id: "p1", name: "会社の PC", createdAt: at(1), backedUp: true },
    { id: "p2", name: null, createdAt: at(2), backedUp: false },
  ]);
  assert.deepEqual([await passkeys.count("u1"), await passkeys.count("u2")], [2, 1]);
  assert.deepEqual(
    [await passkeys.find("p1", "u1"), await passkeys.find("p2", "u1"), await passkeys.find("p3", "u1")],
    [{ name: "会社の PC" }, { name: null }, null],
  );
});

test("ログイン中のセッション: その会員の期限内のものを、最後に使った順に返す。消すのは指した 1 つだけで、ほかの会員のものは消さず、通知の設定も移さない", async () => {
  const d1 = members();
  const sessions = sessionStore(d1.binding);
  addSession(d1, "s1", "u1", DAY, 1);
  addSession(d1, "s2", "u1", DAY, 2);
  addSession(d1, "expired", "u1", 0);
  addSession(d1, "other", "u2", DAY);
  assert.deepEqual(await sessions.listActive("u1", NOW), [
    { id: "s2", userAgent: "agent-s2", updatedAt: at(2) },
    { id: "s1", userAgent: "agent-s1", updatedAt: at(1) },
  ]);
  const ids = () => d1.rows("session", "id").flat();
  const phones = pushDeviceStore(d1.binding);
  await phones.add({ id: "s1", userId: "u1" }, "phone", null);
  await phones.add({ id: "other", userId: "u2" }, "phone-other", null);
  await sessions.replace("other", "s2", "u1");
  assert.deepEqual(ids(), ["s1", "s2", "expired", "other"]);
  assert.deepEqual(await Promise.all(["s1", "s2", "other"].map(phones.has)), [true, false, true]);
  await sessions.replace("s1", "s2", "u1");
  assert.equal(await phones.has("s2"), true);
  await sessions.removeByToken("token-other");
  assert.deepEqual(ids(), ["s2", "expired"]);
});

test("毎日の掃除: 期限が切れた記録だけを消す", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const log = t.mock.method(console, "log", () => {});
  const d1 = members();
  const { db, binding, rows } = d1;
  addSession(d1, "old", "u1", -1);
  addSession(d1, "now", "u1", 0);
  // 管理者とスタッフのログインは、だれのものかを用意せずに置く
  db.exec("PRAGMA foreign_keys = OFF");
  const [sessions, codes] = [
    ["session", "adminSession", "staffSession"],
    ["verification", "adminVerification", "staffVerification"],
  ];
  for (const [id, expires] of [
    ["old", at(-1)],
    ["now", at(0)],
  ] as const) {
    for (const table of sessions.slice(1))
      db.prepare(
        `INSERT INTO "${table}" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId") VALUES (?1, ?2, ?1, ?2, ?2, ?1)`,
      ).run(id, expires);
    for (const table of codes)
      db.prepare(
        `INSERT INTO "${table}" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?1, ?1, '', ?2, ?2, ?2)`,
      ).run(id, expires);
  }
  const throttle = db.prepare('INSERT INTO "throttle" ("key", "count", "windowStart", "lastAt") VALUES (?, 1, 0, ?)');
  throttle.run("old", T0 - 2 * DAY - 1);
  throttle.run("now", T0 - 2 * DAY);
  const rate = db.prepare('INSERT INTO "rateLimit" ("id", "key", "count", "lastRequest") VALUES (?, ?, 1, ?)');
  rate.run("old", "a", T0 - DAY - 1);
  rate.run("now", "b", T0 - DAY);
  const devices = deviceStore(binding);
  await devices.add("u1", "old", "old", new Date(T0 - 400 * DAY - 1), false);
  await devices.add("u1", "now", "now", new Date(T0 - 400 * DAY), false);
  // どの表からいくつ消したかをログで見分けられるよう、期限の切れたセッションだけ 1 つ多くする
  addSession(d1, "older", "u2", -DAY);
  await cleanup(binding);
  for (const table of [...sessions, ...codes, "rateLimit"]) {
    assert.deepEqual(rows(table, "id"), [["now"]], table);
  }
  assert.deepEqual(rows("throttle", "key"), [["now"]]);
  assert.deepEqual(rows("knownDevice", "label"), [["now"]]);
  assert.equal(rows("user", "id").length, 2);
  assert.equal(log.mock.callCount(), 0);
});

test("回数制限: 上限と間隔の中で 1 回分ずつ数え、窓が過ぎたら数え直す", async () => {
  const { binding, rows } = members();
  const throttle = throttleStore(binding);
  const limit = { windowSec: 3600, max: 3, minGapSec: [30, 60] };
  const take = (sec: number) => throttle.take([{ key: "k", limit }], T0 + sec * 1000);
  const row = () => rows("throttle", "key", "count", "windowStart", "lastAt")[0];
  assert.equal(await throttle.waitSec("k", limit, T0), 0);
  assert.deepEqual(await take(0), { ok: true });
  assert.deepEqual(row(), ["k", 1, T0, T0]);
  assert.equal(await throttle.waitSec("k", limit, T0 + 10_000), 20);
  assert.deepEqual(await take(29), { ok: false, reason: "gap", retryAfterSec: 1 });
  assert.deepEqual(row(), ["k", 1, T0, T0], "制限にかかったら足さない");
  assert.deepEqual(await take(30), { ok: true });
  assert.deepEqual(row(), ["k", 2, T0, T0 + 30_000]);
  assert.deepEqual(await take(89), { ok: false, reason: "gap", retryAfterSec: 1 });
  assert.deepEqual(await take(90), { ok: true });
  assert.deepEqual(await take(3599), { ok: false, reason: "max", retryAfterSec: 1 });
  assert.deepEqual(await take(3600), { ok: true });
  assert.deepEqual(row(), ["k", 1, T0 + 3_600_000, T0 + 3_600_000]);
});

test("回数制限: コードを使い終わったら、間隔だけを解き、回数は残す（毎日の掃除でも消えない）。使ったコードより後に送っていれば解かない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 + 1000 });
  const { binding, rows } = members();
  const throttle = throttleStore(binding);
  const limit = { windowSec: 3600, max: 3, minGapSec: [30, 60] };
  const take = (sec: number, key = "k") => throttle.take([{ key, limit }], T0 + sec * 1000);
  await take(0);
  await take(0, "other");
  await throttle.endGap("k", limit, T0 - 1, EMAIL);
  assert.equal((await take(1)).ok, false, "後に送ったコードは、まだ使っていない");
  await throttle.endGap("k", limit, T0 + 1000, EMAIL);
  assert.equal(await throttle.waitSec("k", limit, T0 + 1000), 0);
  await cleanup(binding);
  assert.deepEqual(await take(1), { ok: true });
  assert.equal((await take(1, "other")).ok, false, "ほかの宛先の間隔は、そのまま");
  assert.deepEqual(rows("throttle", "key", "count", "windowStart", "lastAt"), [
    ["k", 2, T0, T0 + 1000],
    ["other", 1, T0, T0],
  ]);
  assert.equal(await throttle.waitSec("k", limit, T0 + 1000), 60, "次の間隔は、送った回数で延びる");
  await throttle.endGap("k", limit, T0 + 1000, EMAIL);
  assert.deepEqual(await take(1), { ok: true });
  await throttle.endGap("k", limit, T0 + 1000, EMAIL);
  assert.deepEqual(await take(1), { ok: false, reason: "max", retryAfterSec: 3599 }, "上限は解けない");
  // 記録の無い宛先では、何も作らない
  await throttle.endGap("none", limit, T0, EMAIL);
  assert.equal(rows("throttle", "key").length, 2);
});

test("回数制限: 間隔の決め方（無し・1 つ・送った回数ごと。最後より後は最後の値）ごとに、SQL が判定と食い違わない", async () => {
  for (const [minGapSec, gaps] of [
    [undefined, [0, 0, 0, 0]],
    [[20], [20, 20, 20, 20]],
    [
      [10, 20, 30],
      [10, 20, 30, 30],
    ],
  ] satisfies [number[] | undefined, number[]][]) {
    const throttle = throttleStore(members().binding);
    const limit = { windowSec: 3600, max: 9, ...(minGapSec ? { minGapSec } : {}) };
    let now = T0;
    const take = (at: number) => throttle.take([{ key: "k", limit }], at);
    assert.deepEqual(await take(now), { ok: true });
    for (const gap of gaps) {
      if (gap > 0) assert.equal((await take(now + gap * 1000 - 1)).ok, false, `${JSON.stringify(minGapSec)} ${gap}`);
      now += gap * 1000;
      assert.deepEqual(await take(now), { ok: true }, `${JSON.stringify(minGapSec)} ${gap}`);
    }
  }
});

test("回数制限をまとめて確かめる: 1 つでもかかれば、どれにも足さない。理由は並べた順で最初にかかったもの", async () => {
  const { binding, rows } = members();
  const throttle = throttleStore(binding);
  const address = { key: "address", limit: { windowSec: 3600, max: 1 } };
  const ip = { key: "ip", limit: { windowSec: 60, max: 5 } };
  const counts = () => rows("throttle", "key", "count");
  assert.deepEqual(await throttle.take([address, ip], T0), { ok: true });
  assert.deepEqual(await throttle.take([ip, address], T0 + 1000), { ok: false, reason: "max", retryAfterSec: 3599 });
  assert.deepEqual(counts(), [
    ["address", 1],
    ["ip", 1],
  ]);
  assert.deepEqual(await throttle.take([ip], T0 + 1000), { ok: true });
  assert.deepEqual(counts(), [
    ["address", 1],
    ["ip", 2],
  ]);
  // 記録は鍵ごとに見る（後ろの制限だけが上限のとき）
  const loose = { ...address, limit: { windowSec: 3600, max: 9 } };
  const full = { ...ip, limit: { windowSec: 60, max: 2 } };
  assert.deepEqual(await throttle.take([loose, full], T0 + 1000), { ok: false, reason: "max", retryAfterSec: 59 });
  // 窓の長さは制限ごとに見る（ip は 60 秒で数え直し、address はまだ数え続ける）
  assert.deepEqual(await throttle.take([loose, ip], T0 + 60_000), { ok: true });
  assert.deepEqual(counts(), [
    ["address", 2],
    ["ip", 1],
  ]);
});

test("回数制限: 時刻を省くと今の時刻で数える", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  const throttle = throttleStore(members().binding);
  const limit = { windowSec: 60, max: 1 };
  assert.deepEqual(await throttle.take([{ key: "k", limit }]), { ok: true });
  t.mock.timers.setTime(T0 + 1000);
  assert.equal(await throttle.waitSec("k", limit), 59);
});

test("回数制限: 加算されず、判定でも理由が分からなければ、通さずに失敗にする", async () => {
  const { binding, db } = members();
  // 加算だけを黙って捨てる（SQL と判定が食い違ったとき）
  db.exec('CREATE TRIGGER "drop" BEFORE INSERT ON "throttle" BEGIN SELECT RAISE(IGNORE); END');
  await assert.rejects(
    throttleStore(binding).take([{ key: "k", limit: { windowSec: 60, max: 1 } }], T0),
    /回数制限の SQL と判定.*が食い違っています/,
  );
});

const DATA = { email: "taro@example.jp" };
const HOUR = 60 * 60 * 1000;
/** 登録の途中を now に始め、置いた情報を引くハッシュを返す */
const started = async (signUps: ReturnType<typeof signUpStore>, now: Date) =>
  sha256((await signUps.start(DATA, undefined, now)).token);

test("新規登録の途中の情報: 置いた中身を読み、書き換えても期限は変わらない。ハッシュが違えば見つからない", async () => {
  const { binding, rows } = members();
  const signUps = signUpStore(binding);
  const expiresAt = new Date(T0 + HOUR);
  const h1 = await started(signUps, NOW);
  const columns = ["identifier", "expiresAt", "createdAt", "updatedAt"];
  assert.deepEqual(rows("verification", ...columns), [[`signup:${h1}`, at(HOUR), at(0), at(0)]]);
  assert.deepEqual(await signUps.find(h1), { claimed: false, done: false, data: DATA, expiresAt });
  assert.equal(await signUps.find("h2"), null);
  const h2 = await started(signUps, NOW);
  const changed = { email: "jiro@example.jp" };
  assert.deepEqual(await signUps.save(h1, () => changed, new Date(T0 + 1000)), { before: DATA, after: changed });
  assert.deepEqual(await signUps.save(h1, () => null, new Date(T0 + 2000)), { before: changed, after: null });
  assert.equal(await signUps.save("h3", () => changed, NOW), null, "もう無い");
  assert.deepEqual((await signUps.find(h1))?.data, changed);
  assert.deepEqual((await signUps.find(h2))?.data, DATA);
  assert.deepEqual(rows("verification", ...columns), [
    [`signup:${h1}`, at(HOUR), at(0), at(1000)],
    [`signup:${h2}`, at(HOUR), at(0), at(0)],
  ]);
});

test("新規登録の途中の情報: 壊れた中身は null にする", async () => {
  const { binding, db } = members();
  const signUps = signUpStore(binding);
  const h1 = await started(signUps, NOW);
  for (const value of ["{", '{"email":1}']) {
    db.prepare('UPDATE "verification" SET "value" = ?').run(value);
    assert.equal((await signUps.find(h1))?.data, null, value);
  }
});

/** いまの中身のまま受け取る */
const asIs = (data: SignUpData) => data;

test("新規登録の途中の情報を書き換えるときに、読んでから書くまでの間に、別の送信が書き換えたら、その中身に重ね直す。受け取られたか、取り消されたら、書かない", async () => {
  const { binding, hook, rows } = members();
  const signUps = signUpStore(binding);
  const start = new Date();
  const mark = new Date(start.getTime() + DAY);
  /** 読んだ後、書く直前に work を済ませる */
  const during = (hash: string, work: () => Promise<unknown>) =>
    signUps.save(
      hash,
      (data) => {
        hook.before = async () => {
          hook.before = () => {};
          await work();
        };
        return { ...data, next: "/reservations" };
      },
      start,
    );
  const h1 = await started(signUps, start);
  const rename = () => signUps.save(h1, (current) => ({ ...current, username: "はなこ" }), start);
  const result = await during(h1, rename);
  const named = { ...DATA, username: "はなこ" };
  assert.deepEqual(result, { before: named, after: { ...named, next: "/reservations" } });
  assert.deepEqual((await signUps.find(h1))?.data, { ...named, next: "/reservations" });

  const h2 = await started(signUps, start);
  assert.equal(await during(h2, () => signUps.claim(h2, mark, asIs)), null, "受け取られた");
  const claimed = await signUps.find(h2);
  assert.deepEqual([claimed?.claimed, claimed?.data], [true, null]);
  const h3 = await started(signUps, start);
  assert.equal(await during(h3, () => signUps.cancel(h3)), null, "取り消された");
  assert.ok(!rows("verification", "identifier").flat().includes(`signup:${h3}`));
});

test("新規登録を受け取るときに選ぶ: いまの中身から選んだものを返す。選べなければ受け取らない。選んでいる間に書き換わったら、選び直す", async () => {
  const { binding, hook, rows } = members();
  const signUps = signUpStore(binding);
  const start = new Date();
  const mark = new Date(start.getTime() + DAY);
  const h1 = await started(signUps, start);
  const before = rows("verification", "identifier", "value", "expiresAt");
  assert.deepEqual(await signUps.claim(h1, mark, () => null), { taken: "unready", data: null });
  assert.deepEqual(rows("verification", "identifier", "value", "expiresAt"), before);

  const changed = { ...DATA, username: "はなこ2" };
  const seen: SignUpData[] = [];
  const claimed = await signUps.claim(h1, mark, (data) => {
    if (!seen.length)
      hook.before = async () => {
        hook.before = () => {};
        await signUps.save(h1, () => changed, start);
      };
    seen.push(data);
    return { ...data, editing: true };
  });
  assert.deepEqual(seen, [DATA, changed]);
  assert.deepEqual(claimed, { taken: "done", data: { ...changed, editing: true } });

  // 選んでいる間に、ほかの送信が受け取るか、取り消したら、受け取れない
  for (const [taken, work] of [
    ["busy", (hash: string) => signUps.claim(hash, mark, asIs)],
    ["gone", (hash: string) => signUps.cancel(hash)],
  ] as const) {
    const hash = await started(signUps, start);
    const result = await signUps.claim(hash, mark, (data) => {
      hook.before = async () => {
        hook.before = () => {};
        await work(hash);
      };
      return data;
    });
    assert.deepEqual(result, { taken, data: null });
  }
});

test("新規登録を受け取る: 期限内の 1 回だけ。受け取ると中身は消え、やめる操作は busy になる。戻せばやり直せる", async () => {
  const { binding, rows } = members();
  const signUps = signUpStore(binding);
  // 期限は D1 の時計で比べるので、今を基準にする
  const start = new Date();
  const expiresAt = new Date(start.getTime() + HOUR);
  const mark = new Date(start.getTime() + DAY);
  const [h1, h2] = [await started(signUps, start), await started(signUps, start)];
  const old = await started(signUps, new Date(start.getTime() - HOUR - 1000));
  assert.deepEqual(await signUps.claim(old, mark, asIs), { taken: "gone", data: null });
  assert.deepEqual(await signUps.claim("無い", mark, asIs), { taken: "gone", data: null });
  assert.deepEqual(await signUps.claim(h1, mark, asIs), { taken: "done", data: DATA });
  assert.deepEqual(await signUps.find(h1), { claimed: true, done: false, data: null, expiresAt: mark });
  assert.deepEqual(await signUps.claim(h1, mark, asIs), { taken: "busy", data: null });
  assert.deepEqual(await signUps.cancel(h1), { taken: "busy", draftIcon: null });
  assert.equal((await signUps.find(h2))?.claimed, false);

  const draftIcon = "a".repeat(43);
  const changed = { email: "jiro@example.jp", draftIcon };
  assert.equal(await signUps.release(h1, changed, new Date(T0), expiresAt), true);
  assert.deepEqual(await signUps.find(h1), { claimed: false, done: false, data: changed, expiresAt });
  assert.equal(rows("verification", "identifier", "updatedAt").find(([i]) => i === `signup:${h1}`)?.[1], at(0));
  assert.deepEqual(await signUps.cancel(h1), { taken: "done", draftIcon }, "消した情報の一時画像も返す");
  assert.deepEqual(await signUps.cancel(h1), { taken: "gone", draftIcon: null });
  assert.equal(await signUps.find(h1), null);
  assert.notEqual(await signUps.find(h2), null);
});

test("新規登録を受け取った後に端末が離れると、途中の情報を戻さず、済んだら、登録で作ったログインだけを消す。受け取る前なら、途中の情報を消す", async () => {
  const { binding, db, rows } = members();
  const signUps = signUpStore(binding);
  const start = new Date();
  const expiresAt = new Date(start.getTime() + HOUR);
  const mark = new Date(start.getTime() + DAY);
  const [h1, h2] = [await started(signUps, start), await started(signUps, start)];
  for (const token of ["made", "other"])
    db.prepare(
      'INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId") VALUES (?, ?, ?, ?, ?, ?)',
    ).run(token, at(DAY), token, at(0), at(0), "u1");

  assert.deepEqual(await signUps.leave(h1), { taken: "done", draftIcon: null });
  assert.deepEqual(await signUps.leave(h1), { taken: "gone", draftIcon: null });
  await signUps.claim(h2, mark, asIs);
  assert.deepEqual(await signUps.leave(h2), { taken: "busy", draftIcon: null });
  assert.deepEqual(await signUps.find(h2), { claimed: true, done: false, data: null, expiresAt: mark });
  assert.equal(await signUps.release(h2, DATA, start, expiresAt), false);
  assert.deepEqual(rows("verification"), []);

  const h3 = await started(signUps, start);
  await signUps.claim(h3, mark, asIs);
  await signUps.leave(h3);
  const devices = deviceStore(binding);
  await devices.add("u1", "登録した端末", "iPhone", start, false);
  await devices.add("u1", "その間にログインした端末", "Mac", start, true);
  assert.equal(await signUps.finish(h3, "made"), true);
  assert.deepEqual(rows("session", "token"), [["other"]]);
  assert.equal(rows("knownDevice").length, 2, "本人がほかでログインしていれば、どちらの端末の記録も残す");
  assert.equal((await signUps.find(h3))?.done, true, "離れても、登録が済んだと答えられる");
  assert.equal(await signUps.finish(h3, "other"), false, "済んだ後に離れても、消さない");
  assert.equal(rows("knownDevice").length, 2);
  await signUps.leave(h3);
  assert.equal((await signUps.find(h3))?.done, true);
  assert.deepEqual(rows("session", "token"), [["other"]]);

  const h4 = await started(signUps, start);
  await signUps.claim(h4, mark, asIs);
  await signUps.leave(h4);
  assert.equal(await signUps.finish(h4, "other"), true);
  assert.deepEqual(rows("session", "token"), []);
  assert.deepEqual(rows("knownDevice", "deviceIdHash"), [["その間にログインした端末"]], "知らせた分は残す");
});

test("新規登録を受け取った印: 済んだら done にし、続けられなければ印だけを消す", async () => {
  const { binding, rows } = members();
  const signUps = signUpStore(binding);
  const start = new Date();
  const later = new Date(start.getTime() + DAY);
  const [h1, h2] = [await started(signUps, start), await started(signUps, start)];
  for (const hash of [h1, h2]) assert.equal((await signUps.claim(hash, later, asIs)).taken, "done");
  assert.equal(await signUps.finish(h1, null), false);
  assert.deepEqual(await signUps.find(h1), { claimed: true, done: true, data: null, expiresAt: later });
  assert.equal((await signUps.find(h2))?.done, false);
  assert.equal((await signUps.cancel(h1)).taken, "busy");
  await signUps.discard(h2);
  assert.deepEqual(rows("verification", "identifier"), [[`signup-claimed:${h1}`]]);
});
