// 会員が自分で入れる予約と、お客さんの行との結び付き（migrations/0005_booking.sql、src/infra/db/customers.ts・own-bookings.ts）。
// 決まりは docs/booking.md「予約」「ネットの予約」
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Actor } from "../src/domain/audit.ts";
import { codeText } from "../src/domain/booking.ts";
import { type CustomerFilter, narrowedBy, searchKeys } from "../src/domain/customer.ts";
import { isTwin, mergedBy } from "../src/domain/customer-merge.ts";
import { addDays } from "../src/domain/jst.ts";
import type { Mail } from "../src/domain/mail.ts";
import type { Booker } from "../src/infra/db/customers.ts";
import { enqueueIfChanged } from "../src/infra/db/mail-outbox.ts";
import { confirmReviewer } from "../src/infra/db/reviewers.ts";
import { booked, booking, entered, event, facilityDb, FRIDAY, h, log, noMail, span, STAFF, time } from "./booking.ts";
import { beforeBatch } from "./d1.ts";
import { forReview, REVIEW } from "./review.ts";
import { putCustomer, putEntry, putWait } from "./twins.ts";

const TARO = { name: "山田 太郎", phone: "09000000001" };
/** 2026-12-23 14:30 */
const NOW = new Date("2026-12-23T05:30:00.000Z");
type Db = ReturnType<typeof facilityDb>;
/** 会員登録をせずに、アドレスを確かめて予約する人 */
const HANAKO = { userId: null, email: "hanako@example.jp" };
const bookerLog = (userId: string | null) =>
  ({ actor: { type: userId === null ? "guest" : "member", id: userId ?? "", device: "iPhone・Safari" } }) as const;

/** 本人が、start 時から 1 時間を予約する */
const reserve = (
  { bookings }: Db,
  booker: Booker,
  start: number,
  v: { tenantId?: string; courtId?: string; date?: string; customer?: typeof TARO; mail?: Mail; now?: Date } = {},
) => {
  const { tenantId = "t1", courtId = "A", date = FRIDAY, customer = TARO, mail = null, now = NOW } = v;
  const asked = booking({ ...span(h(start), h(start + 1), date), courtId, detail: `${start}時` });
  return bookings.reserve(
    tenantId,
    { ...asked, customer: { ...customer, ...booker } },
    bookerLog(booker.userId),
    () => mail,
    now,
  );
};
/** スタッフが、start 時から 1 時間の予約を入れる */
const enter = ({ bookings }: Db, start: number, email: string | null, customer = TARO, courtId = "A") =>
  bookings.add(
    "t1",
    booking({ ...span(h(start), h(start + 1)), courtId, customer: { ...customer, email } }),
    log(),
    noMail,
  );
const customers = ({ rows }: Db) => rows("customer", "tenantId", "userId", "email", "name", "phone");

test("会員が予約すると、確かめたアドレスのお客さんの行に結ばれる。同じ施設では、何度予約しても 1 行のまま", async () => {
  const db = facilityDb();
  const taro = db.addUser("u1", "taro@example.jp");
  await enter(db, 10, "taro@example.jp");
  assert.deepEqual(customers(db), [["t1", null, "taro@example.jp", TARO.name, TARO.phone]], "電話の予約だけのとき");
  assert.ok(await reserve(db, taro, 11));
  assert.deepEqual(customers(db), [["t1", "u1", "taro@example.jp", TARO.name, TARO.phone]]);
  const changed = { name: "山田 タロウ", phone: "0300000000" };
  await reserve(db, taro, 12, { customer: changed });
  await enter(db, 13, "taro@example.jp", changed);
  const row = ["t1", "u1", "taro@example.jp", changed.name, changed.phone];
  assert.deepEqual(customers(db), [row], "名前と電話番号は、新しく聞いたものに直す");
  assert.equal(new Set(db.rows("booking", "customerId").flat()).size, 1);

  // ほかの施設では、別の行になる
  await reserve(db, taro, 10, { tenantId: "t2", courtId: "Z" });
  assert.deepEqual(customers(db), [row, ["t2", "u1", "taro@example.jp", TARO.name, TARO.phone]]);
  // アプリを通さずに足しても、同じ会員の 2 行めは、データベースが断る
  const copy = db.db.prepare(
    `INSERT INTO "customer" ("id", "tenantId", "userId", "name", "phone", "createdAt")
       SELECT 'copy', "tenantId", "userId", "name", "phone", "createdAt" FROM "customer" WHERE "tenantId" = 't1'`,
  );
  assert.throws(() => copy.run(), /UNIQUE/);
});

test("ネットで名乗った名前と電話番号だけでは、ほかの人の予約を本人のものにしない。スタッフが後から入れた予約も同じ", async () => {
  const db = facilityDb();
  const taro = db.addUser("u1", "taro@example.jp");
  await enter(db, 10, null);
  await reserve(db, taro, 11);
  const mine = ["t1", "u1", "taro@example.jp", TARO.name, TARO.phone];
  assert.deepEqual(customers(db), [["t1", null, null, TARO.name, TARO.phone], mine]);
  assert.equal(await db.ownBookings.ahead("t1", taro, NOW), 1, "電話の予約は、ほかの人のものかもしれない");

  // ほかの会員と結ばれた行は、もしアドレスが同じでも（アプリからは起こらない）、奪わずに断る
  const jiro = db.addUser("u2", "jiro@example.jp");
  db.db.exec(`UPDATE "customer" SET "email" = 'jiro@example.jp' WHERE "userId" = 'u1'`);
  await assert.rejects(reserve(db, jiro, 12), /UNIQUE/);
  assert.equal(await db.ownBookings.ahead("t1", taro, NOW), 1);

  // 先にネットで名乗り、後でその名前と番号の人から電話を受けた（アドレスは聞いていない）。会員がアドレスを確かめていなくても、
  // 会員でない人でも同じ
  for (const booker of [taro, { ...taro, email: null }, HANAKO]) {
    const other = facilityDb();
    other.addUser("u1", "taro@example.jp");
    if (booker.email === null) other.db.exec('UPDATE "user" SET "emailVerified" = 0');
    await reserve(other, booker, 10);
    await enter(other, 11, null);
    const named = ["t1", booker.userId, booker.email, TARO.name, TARO.phone];
    assert.deepEqual(customers(other), [named, ["t1", null, null, TARO.name, TARO.phone]]);
    assert.equal(await other.ownBookings.ahead("t1", booker, NOW), 1);
  }
});

test("会員でない人の予約は、確かめたアドレスの行に入り、同じアドレスで会員になると、その会員の予約になる", async () => {
  const db = facilityDb();
  const { ownBookings, rows } = db;
  const ahead = (booker: Booker) => ownBookings.ahead("t1", booker, NOW);
  const row = (userId: string | null) => ["t1", userId, HANAKO.email, TARO.name, TARO.phone];
  // 同じ名前と電話番号の、アドレスを聞いていない予約は、本人のものにしない
  await enter(db, 10, null);
  assert.ok(await reserve(db, HANAKO, 11));
  assert.deepEqual(customers(db), [["t1", null, null, TARO.name, TARO.phone], row(null)]);
  assert.equal(await ahead(HANAKO), 1);
  // スタッフが、同じアドレスを聞いて入れた予約は、本人のもの
  await enter(db, 12, HANAKO.email);
  assert.equal(await ahead(HANAKO), 2);
  assert.equal(rows("customer").length, 2);
  assert.deepEqual(rows("auditLog", "actorType", "actorId").slice(0, 2), [
    ["staff", "s1"],
    ["guest", ""],
  ]);

  // 上限の 10 件は、会員でない人にも同じ
  for (let i = 0; i < 8; i++) assert.equal(typeof (await reserve(db, HANAKO, 13 + i)), "object");
  assert.equal(await reserve(db, HANAKO, 21), "full");
  assert.equal(await ahead(HANAKO), 10);

  const member = db.addUser("u1", HANAKO.email);
  assert.equal(await ahead(member), 10);
  assert.ok(await reserve(db, member, 10, { tenantId: "t2", courtId: "Z" }));
  assert.equal(await reserve(db, member, 21), "full");
  await db.bookings.cancel("t1", booked(String(rows("booking", "id")[1]?.[0])), 0, log(), null);
  assert.equal(typeof (await reserve(db, member, 21)), "object");
  assert.deepEqual(customers(db)[1], row("u1"), "行は増えず、会員と結ばれる");
  assert.equal(await ahead(HANAKO), 0, "会員と結ばれた後は、ログインしないと見えない");
});

test("自分の予約は、会員の行か、まだだれとも結んでいない同じアドレスの行のもの。ほかの人の予約は読めない", async () => {
  const db = facilityDb();
  const { ownBookings, uses } = db;
  const taro = db.addUser("u1", "taro@example.jp");
  const jiro = db.addUser("u2", "jiro@example.jp");
  // 会員登録の後でも前でも、スタッフが同じアドレスで入れた予約は、本人のもの
  const entered = (await enter(db, 10, "taro@example.jp")) ?? assert.fail();
  const reserved = await reserve(db, taro, 11);
  assert.ok(typeof reserved === "object");
  await reserve(db, jiro, 12);
  const mine = async (booker: Booker | null) => {
    const found = await uses.between("t1", span(0, 0).startAt, span(0, h(24)).endAt, booker);
    return found.map((use) => use.mine);
  };
  assert.deepEqual(await mine(taro), [true, true, false]);
  assert.deepEqual(await mine(jiro), [false, false, true]);
  assert.deepEqual(await mine(null), [false, false, false], "ログインしていない人");
  const { id, ...shown } = (await ownBookings.find(reserved.id, taro)) ?? assert.fail();
  const [[code] = []] = db
    .rows("booking", "code", "startAt")
    .filter(([, at]) => at === span(h(11), 0).startAt.toISOString());
  assert.deepEqual(
    [id, shown],
    [
      reserved.id,
      {
        ...span(h(11), h(12)),
        tenantId: "t1",
        facility: "t1",
        phone: "",
        address: "",
        access: "",
        point: null,
        slug: null,
        publicSlug: null,
        eventId: null,
        event: null,
        what: "A",
        price: 16000,
        fees: [],
        code,
        status: "booked",
        createdAt: NOW,
        remindedAt: null,
        email: "taro@example.jp",
        cancelFee: null,
        version: 1,
        shareKey: null,
      },
    ],
  );
  for (const id of [entered, reserved.id]) {
    assert.equal((await ownBookings.find(id, taro))?.id, id);
    assert.equal(await ownBookings.find(id, jiro), null, "ほかの会員");
  }
  assert.equal(await ownBookings.find(entered, { ...taro, userId: "u3" }), null, "会員と結んだ後の行");

  // アドレスを確かめていなければ、アドレスでは見分けない
  const unlinked = facilityDb();
  const old = (await enter(unlinked, 10, "taro@example.jp")) ?? assert.fail();
  assert.equal((await unlinked.ownBookings.find(old, { userId: "u1", email: "taro@example.jp" }))?.id, old);
  assert.equal(await unlinked.ownBookings.find(old, { userId: "u1", email: null }), null);
});

test("1 人が持てる先の予約は、1 つの施設で 10 件まで。越えたら、予約も記録もメールも残さない", async () => {
  const db = facilityDb();
  const { bookings, ownBookings, rows } = db;
  const taro = db.addUser("u1", "taro@example.jp");
  // 9 件は会員が、1 件はスタッフが入れる。過ぎた予約と、取り消した予約と、ほかの施設の予約は数えない
  await reserve(db, taro, 10, { date: "2026-12-23", now: new Date("2026-12-22T00:00:00Z") });
  await reserve(db, taro, 10, { tenantId: "t2", courtId: "Z" });
  const canceled = await reserve(db, taro, 9);
  assert.ok(typeof canceled === "object");
  await bookings.cancel("t1", booked(canceled.id), 0, log(), null);
  for (let i = 0; i < 9; i++) assert.equal(typeof (await reserve(db, taro, 10 + i)), "object", `${i + 1} 件め`);
  assert.equal(await ownBookings.ahead("t1", taro, NOW), 9);
  assert.ok(await enter(db, 19, "taro@example.jp"));
  assert.equal(await ownBookings.ahead("t1", taro, NOW), 10);

  const before = ["booking", "courtUse", "auditLog", "mailOutbox"].map((table) => rows(table).length);
  const mail = { to: "taro@example.jp", subject: "予約", text: "受け付けました" };
  const [customer] = customers(db);
  assert.equal(await reserve(db, taro, 20, { mail, customer: { name: "別の名前", phone: "0300000000" } }), "full");
  assert.deepEqual(customers(db)[0], customer, "断った人の入れた名前と電話番号は残さない");
  assert.deepEqual(
    ["booking", "courtUse", "auditLog", "mailOutbox"].map((table) => rows(table).length),
    before,
  );
  assert.ok(await enter(db, 20, "taro@example.jp"), "スタッフは、上限を越えて入れられる");
  assert.equal(typeof (await reserve(db, db.addUser("u2", "jiro@example.jp"), 21)), "object", "ほかの会員");
  // 予約の時刻を過ぎれば、また入れられる
  assert.equal(await ownBookings.ahead("t1", taro, span(h(10), h(11)).startAt), 10);
  const later = span(h(11), h(12)).startAt;
  assert.equal(await ownBookings.ahead("t1", taro, later), 9);
  assert.equal(typeof (await reserve(db, taro, 22, { now: later })), "object");
});

test("予約が重なって送られても、上限を越えず、枠の取り合いにも負けたと分かる。記録には、会員の操作として残る", async () => {
  const db = facilityDb();
  const { rows } = db;
  const taro = db.addUser("u1", "taro@example.jp");
  for (let i = 0; i < 9; i++) await reserve(db, taro, 10 + i);
  beforeBatch(db, "", () => reserve(db, taro, 19));
  assert.equal(await reserve(db, taro, 20), "full");
  assert.equal(rows("booking").length, 10);

  beforeBatch(db, "", () => enter(db, 21, null));
  assert.equal(await reserve(db, db.addUser("u2", "jiro@example.jp"), 21), "taken");
  assert.equal(rows("booking").length, 11);
  const [first] = rows("booking", "id");
  assert.deepEqual(rows("auditLog", "actorType", "actorId", "action", "targetId", "detail", "device")[0], [
    "member",
    "u1",
    "booking.create",
    first?.[0],
    "10時",
    "iPhone・Safari",
  ]);
});

test("予約を送っている間にアドレスを変えても、新しいアドレスの行に入る。前のアドレスを後で使う人の予約とは混ざらない", async () => {
  const db = facilityDb();
  const before = db.addUser("u1", "taro@example.jp");
  // スタッフは、新しいアドレスで、先に予約を入れていた。before は、アドレスを変える前に読んだ会員
  await enter(db, 10, "new@example.jp");
  db.db.exec(`UPDATE "user" SET "email" = 'new@example.jp' WHERE "id" = 'u1'`);
  assert.equal(typeof (await reserve(db, before, 11)), "object");
  const row = ["t1", "u1", "new@example.jp", TARO.name, TARO.phone];
  assert.deepEqual(customers(db), [row]);
  const other = { name: "佐藤 花子", phone: "09000000002" };
  assert.equal(
    typeof (await reserve(db, { userId: null, email: "taro@example.jp" }, 12, { customer: other })),
    "object",
  );
  assert.deepEqual(customers(db), [row, ["t1", null, "taro@example.jp", other.name, other.phone]]);
  assert.equal(await db.ownBookings.ahead("t1", { ...before, email: "new@example.jp" }, NOW), 2);
});

test("二重に送られた予約は、本人が同じ枠に先に入れたものを引ける。取り消した予約は引けない", async () => {
  const db = facilityDb();
  const { bookings, ownBookings } = db;
  const taro = db.addUser("u1", "taro@example.jp");
  const saved = await reserve(db, taro, 19);
  assert.ok(typeof saved === "object");
  const twin = async (booker: Booker, start = 19, courtId = "A") =>
    (await ownBookings.twin("t1", { courtId, ...span(h(start), h(20)) }, booker))?.id;
  assert.equal(await twin(taro), saved.id);
  assert.equal(await ownBookings.twin("t2", { courtId: "A", ...span(h(19), h(20)) }, taro), null, "ほかの施設");
  assert.equal(await twin(taro, 18), undefined, "ほかの枠");
  assert.equal(await twin(taro, 19, "B"), undefined, "ほかのコート");
  assert.equal(await twin({ userId: "u2", email: "jiro@example.jp" }), undefined, "ほかの会員");
  await bookings.cancel("t1", booked(saved.id), 0, log(), null);
  assert.equal(await twin(taro), undefined);
});

test("前に予約した名前と電話番号を、いちばん新しい予約から引ける。どの施設の予約でもよい", async () => {
  const db = facilityDb();
  const taro = db.addUser("u1", "taro@example.jp");
  const at = (minute: number) => new Date(NOW.getTime() + minute * 60_000);
  assert.equal(await db.ownBookings.contact(taro), null);
  await reserve(db, taro, 15, { now: at(1) });
  const latest = { name: "山田 タロウ", phone: "0300000000" };
  await reserve(db, taro, 10, { tenantId: "t2", courtId: "Z", customer: latest, now: at(2) });
  assert.deepEqual(await db.ownBookings.contact(taro), latest);
  assert.equal(await db.ownBookings.contact(db.addUser("u2", "jiro@example.jp")), null);
});

test("スタッフが入れただけの名前と電話番号は、そのアドレスの持ち主にも返さない（アドレスを打ち間違えると、別の人のものになる）", async () => {
  const db = facilityDb();
  const hanako = { name: "鈴木 花子", phone: "09000000002" };
  const contact = () => db.ownBookings.contact(HANAKO);
  await enter(db, 10, HANAKO.email);
  assert.equal(await contact(), null, "山田さんの予約を、花子さんのアドレスで入れた");
  await reserve(db, HANAKO, 11, { customer: hanako });
  assert.deepEqual(await contact(), hanako);
  await enter(db, 12, HANAKO.email, hanako);
  assert.deepEqual(await contact(), hanako, "本人が入れたものと同じなら、そのまま");
  for (const wrong of [
    { ...hanako, name: TARO.name },
    { ...hanako, phone: TARO.phone },
  ]) {
    await enter(db, 13, HANAKO.email, wrong, wrong.phone === TARO.phone ? "B" : "A");
    assert.equal(await contact(), null, JSON.stringify(wrong));
    await reserve(db, HANAKO, 14, { customer: hanako, courtId: wrong.phone === TARO.phone ? "B" : "A" });
    assert.deepEqual(await contact(), hanako);
  }
  // お客さんの画面で、施設が書き足した名前も、ほかの施設の予約の画面には出さない
  const seen = (await db.customers.own("t1", HANAKO)) ?? assert.fail();
  for (const wrong of [{ name: "鈴木 花子（要注意）" }, { phone: TARO.phone }]) {
    assert.equal(await db.customers.change("t1", seen, { ...seen, ...wrong }, STAFF), true);
    assert.equal(await contact(), null, JSON.stringify(wrong));
    await reserve(db, HANAKO, wrong.phone ? 16 : 17, { customer: hanako });
    assert.deepEqual(await contact(), hanako);
  }
  assert.equal(await db.customers.change("t1", seen, { ...seen, memberUntil: "2027-03-31" }, STAFF), true);
  assert.deepEqual(await contact(), hanako, "期限を付けただけなら、本人が入れたもののまま");
  assert.equal(db.rows("customer").length, 1);
});

test("メンバーを登録するときにアドレスを打ち間違えると、そのアドレスの人がネットで予約しても、登録した人の名前と電話番号は返さない", async () => {
  const db = facilityDb();
  await db.customers.add("t1", { ...TARO, email: HANAKO.email, memberUntil: "2027-03-31" }, STAFF);
  // メンバーの予約なので、画面が、施設に登録してある山田さんの名前と電話番号を渡す
  assert.equal(typeof (await reserve(db, HANAKO, 10)), "object");
  assert.deepEqual(customers(db), [["t1", null, HANAKO.email, TARO.name, TARO.phone]]);
  assert.equal(await db.ownBookings.contact(HANAKO), null);
});

test("電話番号から引くのは、スタッフが番号を聞いた人が先。ネットで名乗っただけの人は、ほかにいないときだけ", async () => {
  const db = facilityDb();
  const [taro, hanako] = ["taro", "hanako"].map((name) => ({ userId: null, email: `${name}@example.jp` }));
  assert.ok(taro && hanako);
  let hour = 9;
  /** 1 分後に、ネットで予約する */
  const online = (booker: Booker, name: string, phone = TARO.phone) =>
    reserve(db, booker, ++hour, { customer: { name, phone }, now: new Date(NOW.getTime() + hour * 60_000) });
  const latest = async () => (await db.customers.latest("t1", TARO.phone))?.name;
  await online(hanako, "鈴木 花子");
  assert.equal(await latest(), "鈴木 花子");
  const entered = booking({ ...span(h(9), h(10)), customer: { ...TARO, email: taro.email } });
  await db.bookings.add("t1", entered, log(), noMail, NOW);
  await online(hanako, "鈴木 花子");
  assert.equal(await latest(), TARO.name);
  // 本人が、聞いたとおりの番号と名前でネットの予約をしても、スタッフが聞いた人のまま
  await online(taro, TARO.name);
  await online(hanako, "鈴木 花子");
  assert.equal(await latest(), TARO.name);
  // ネットで名前を変えたら、名乗っただけの人になる
  await online(taro, "山田 タロウ");
  await online(hanako, "鈴木 花子");
  assert.equal(await latest(), "鈴木 花子");
  // 番号を変えたときも同じ
  await db.bookings.add("t1", { ...entered, times: [time({ ...span(h(21), h(22)) })] }, log(), noMail, NOW);
  assert.equal(await latest(), TARO.name);
  await online(taro, TARO.name, "09000000009");
  await online(taro, TARO.name);
  await online(hanako, "鈴木 花子");
  assert.equal(await latest(), "鈴木 花子");
});

test("会員がアドレスを変えると、お客さんの行も新しいアドレスになる。前のアドレスを後で使う人には見えない", async () => {
  const db = facilityDb();
  const taro = db.addUser("u1", "old@example.jp");
  await reserve(db, taro, 10);
  // 会員の行の無い施設 t2 では、スタッフが、前のアドレスで入れている
  await db.bookings.add(
    "t2",
    booking({ courtId: "Z", customer: { ...TARO, email: "old@example.jp" } }),
    log(),
    noMail,
    NOW,
  );
  await reserve(db, db.addUser("u2", "jiro@example.jp"), 11);
  db.db.prepare('UPDATE "user" SET "email" = ? WHERE "id" = ?').run("new@example.jp", "u1");
  assert.deepEqual(
    customers(db).map(([tenantId, userId, email]) => [tenantId, userId, email]),
    [
      ["t1", "u1", "new@example.jp"],
      ["t2", "u1", "new@example.jp"],
      ["t1", "u2", "jiro@example.jp"],
    ],
  );
  const changed = { ...taro, email: "new@example.jp" };
  assert.equal(await db.ownBookings.ahead("t2", changed, NOW), 1);
  assert.equal(typeof (await reserve(db, changed, 12)), "object", "変えた後も、同じ行に予約できる");
  assert.equal(await db.ownBookings.ahead("t1", changed, NOW), 2);
  assert.deepEqual(listed(await db.ownBookings.upcoming(changed, NOW)), [
    "t1 12-25T10 booked",
    "t1 12-25T12 booked",
    "t2 12-25T19 booked",
  ]);
  // 前のアドレスで会員になっても、登録なしで確かめても、見えない
  for (const next of [{ userId: null, email: "old@example.jp" }, db.addUser("u3", "old@example.jp")])
    assert.deepEqual([await db.ownBookings.upcoming(next, NOW), await db.ownBookings.past(next, NOW)], [[], []]);
});

test("変えた先のアドレスで入っていた予約は、会員の行にまとめる。ほかの施設とほかの人の行は、そのまま", async () => {
  const db = facilityDb();
  const { members, rows } = db;
  await reserve(db, db.addUser("u1", "old@example.jp"), 10);
  const entered = (await enter(db, 11, "new@example.jp", { name: "山田", phone: "0300000000" })) ?? assert.fail();
  const inT2 = { ...booking({ courtId: "Z" }), customer: { ...TARO, email: "new@example.jp" }, times: [time()] };
  await db.bookings.add("t2", inT2, log(), noMail);
  await enter(db, 12, null, { name: "別の人", phone: "09000000009" });
  // 管理画面から変えても、同じになる
  const actor = { type: "admin", id: "a1", device: "" } as const;
  assert.equal(await members.changeEmail("u1", "new@example.jp", actor, "問い合わせ 1", [], NOW), true);
  assert.deepEqual(rows("auditLog", "action").at(-1), ["member.change_email"]);
  assert.deepEqual(customers(db), [
    ["t1", "u1", "new@example.jp", TARO.name, TARO.phone],
    ["t2", null, "new@example.jp", TARO.name, TARO.phone],
    ["t1", null, null, "別の人", "09000000009"],
  ]);
  const taro = { userId: "u1", email: "new@example.jp" };
  assert.equal((await db.ownBookings.find(entered, taro))?.id, entered);
  assert.equal(await db.ownBookings.ahead("t1", taro, NOW), 2);
  assert.equal(await db.ownBookings.ahead("t2", taro, NOW), 1);
});

/** スタッフが、施設 tenantId の、アドレスが email の行に、メモと注意を書く */
const write = ({ db }: Db, tenantId: string, email: string, [note, caution]: readonly [string, string]) =>
  db
    .prepare(`UPDATE "customer" SET "note" = ?, "caution" = ? WHERE "tenantId" = ? AND "email" = ?`)
    .run(note, caution, tenantId, email);
const notes = ({ rows }: Db) => rows("customer", "tenantId", "email", "note", "caution");

test("会員がアドレスを変えて 2 つの行が 1 つになるときは、メモと注意を両方とも残す。同じ文なら 1 つだけ。ほかの施設の行は、そのまま", async () => {
  const NEW = "new@example.jp";
  for (const { mine, other, both } of [
    { mine: ["", ""], other: ["", ""], both: ["", ""] },
    { mine: ["角を好む", "大声"], other: ["", ""], both: ["角を好む", "大声"] },
    { mine: ["", ""], other: ["角を好む", "大声"], both: ["角を好む", "大声"] },
    { mine: ["角を好む", "大声"], other: ["角を好む", "大声"], both: ["角を好む", "大声"] },
    { mine: ["角を好む", ""], other: ["靴を貸す", "大声"], both: ["角を好む\n靴を貸す", "大声"] },
    { mine: ["", "遅刻"], other: ["靴を貸す", "大声"], both: ["靴を貸す", "遅刻、大声"] },
  ] as const) {
    const db = facilityDb();
    await reserve(db, db.addUser("u1", "old@example.jp"), 10);
    await enter(db, 11, NEW, { name: "山田", phone: "0300000000" });
    const inT2 = { ...booking({ courtId: "Z" }), customer: { ...TARO, email: NEW }, times: [time()] };
    await db.bookings.add("t2", inT2, log(), noMail);
    write(db, "t1", "old@example.jp", mine);
    write(db, "t1", NEW, other);
    write(db, "t2", NEW, ["ほかの施設", "ほかの施設"]);
    db.db.prepare('UPDATE "user" SET "email" = ?').run(NEW);
    assert.deepEqual(notes(db), [
      ["t1", NEW, ...both],
      ["t2", NEW, "ほかの施設", "ほかの施設"],
    ]);
  }
});

test("確かめていないアドレスから変えたときは、前のアドレスの行を、その会員のものにしない", async () => {
  const db = facilityDb();
  db.addUser("u1", "old@example.jp");
  db.db.exec('UPDATE "user" SET "emailVerified" = 0');
  await enter(db, 10, "old@example.jp");
  db.db.prepare('UPDATE "user" SET "email" = ?, "emailVerified" = 1').run("new@example.jp");
  assert.deepEqual(customers(db), [["t1", null, "old@example.jp", TARO.name, TARO.phone]]);
});

/** 本人の予約の、施設・始まる時・状態 */
const listed = (found: Awaited<ReturnType<Db["ownBookings"]["upcoming"]>>) =>
  found.map((b) => `${b.facility} ${new Date(b.startAt.getTime() + 9 * 36e5).toISOString().slice(5, 13)} ${b.status}`);

test("これからの予約は、どの施設のものも近い順に引ける。終わった・来なかった・取り消した予約は、新しい順に引ける", async () => {
  const db = facilityDb();
  const { bookings, ownBookings } = db;
  const taro = db.addUser("u1", "taro@example.jp");
  const saved = async (...v: Parameters<typeof reserve> extends [Db, Booker, ...infer Rest] ? Rest : never) => {
    const booked = await reserve(db, taro, ...v);
    return typeof booked === "object" ? booked.id : assert.fail(booked);
  };
  const visited = async (id: string, status: "arrived" | "noShow") =>
    bookings.visit("t1", booked(id), { status, cancelFee: null, detail: "" }, log().actor, NOW);
  const canceled = await saved(20);
  const missed = await saved(10, { date: "2026-12-22" });
  await saved(12, { date: "2026-12-20" });
  const arrived = await saved(14, { date: "2026-12-23" });
  await saved(9, { tenantId: "t2", courtId: "Z", date: "2026-12-24" });
  await enter(db, 11, "taro@example.jp");
  await reserve(db, db.addUser("u2", "jiro@example.jp"), 12);
  await bookings.cancel("t1", booked(canceled), 8000, log(), null);
  await visited(missed, "noShow");
  await visited(arrived, "arrived");
  // いまは 14 時 30 分。14〜15 時の予約は、使っている最中
  assert.deepEqual(listed(await ownBookings.upcoming(taro, NOW)), [
    "t1 12-23T14 arrived",
    "t2 12-24T09 booked",
    "t1 12-25T11 booked",
  ]);
  const past = await ownBookings.past(taro, NOW);
  assert.deepEqual(listed(past), ["t1 12-25T20 canceled", "t1 12-22T10 noShow", "t1 12-20T12 booked"]);
  assert.deepEqual([past[0]?.id, past[0]?.cancelFee], [canceled, 8000]);
  // 終わる時刻になったら、これまでの予約に移る
  const end = span(0, h(15), "2026-12-23").endAt;
  assert.equal((await ownBookings.upcoming(taro, new Date(end.getTime() - 1))).length, 3);
  assert.equal((await ownBookings.upcoming(taro, end)).length, 2);
  assert.equal((await ownBookings.past(taro, end)).length, 4);
  const jiro = { userId: "u2", email: "jiro@example.jp" };
  assert.deepEqual(listed(await ownBookings.upcoming(jiro, NOW)), ["t1 12-25T12 booked"]);
  assert.deepEqual(await ownBookings.past(jiro, NOW), []);
});

test("前に予約した施設は、新しく予約した順に 3 つまで引ける。公開していない施設と、停止中の施設は出さない", async () => {
  const db = facilityDb();
  const taro = db.addUser("u1", "taro@example.jp");
  for (const id of ["t3", "t4", "t5"]) {
    db.db.exec(`INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES ('${id}', '${id}', '${id}', '')`);
    db.db.exec(`INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES ('${id}', '${id}', 'A', 1)`);
  }
  db.db.exec(`UPDATE "facility" SET "slug" = 'f-' || "tenantId", "publishedAt" = 'd'`);
  const at = (minute: number) => new Date(NOW.getTime() + minute * 60_000);
  const visit = (tenantId: string, courtId: string, minute: number, start = 10) =>
    reserve(db, taro, start, { tenantId, courtId, now: at(minute) });
  const names = async () => (await db.ownBookings.facilities(taro)).map(({ name, slug }) => `${name} ${slug}`);
  assert.deepEqual(await names(), []);
  await visit("t1", "A", 1);
  await visit("t2", "Z", 2);
  await visit("t3", "t3", 3);
  await visit("t4", "t4", 4);
  await reserve(db, db.addUser("u2", "jiro@example.jp"), 10, { tenantId: "t5", courtId: "t5", now: at(9) });
  assert.deepEqual(await names(), ["t4 f-t4", "t3 f-t3", "t2 f-t2"]);
  // 前の施設をもう一度予約すると、先頭になる。2 回予約しても 1 つだけ出す
  await visit("t1", "A", 5, 12);
  assert.deepEqual(await names(), ["t1 f-t1", "t4 f-t4", "t3 f-t3"]);
  db.db.exec(`UPDATE "facility" SET "publishedAt" = NULL WHERE "tenantId" = 't4'`);
  db.db.exec(`UPDATE "tenant" SET "disabledAt" = 'd' WHERE "id" = 't3'`);
  assert.deepEqual(await names(), ["t1 f-t1", "t2 f-t2"]);
  // 予約そのものは、施設が公開をやめても、停止中でも見える。施設のページへのリンクは出さない
  const upcoming = await db.ownBookings.upcoming(taro, NOW);
  assert.deepEqual(upcoming.map(({ facility, slug }) => `${facility} ${slug}`).sort(), [
    "t1 f-t1",
    "t1 f-t1",
    "t2 f-t2",
    "t3 null",
    "t4 null",
  ]);
});

test("退会すると、どの施設からも、お客さんの行が無くなる。スタッフが同じアドレスで入れた行も。予約とふさがりは、だれでもない行に付いて残る", async () => {
  const db = facilityDb();
  const { ownBookings, rows } = db;
  const taro = db.addUser("u1", "taro@example.jp");
  const jiro = db.addUser("u2", "jiro@example.jp");
  await reserve(db, taro, 10);
  await reserve(db, jiro, 11);
  // t2 では、スタッフが同じアドレスで入れただけで、まだ会員と結んでいない
  const inT2 = { ...booking({ courtId: "Z" }), customer: { ...TARO, email: "taro@example.jp" } };
  await db.bookings.add("t2", inT2, log(), noMail, NOW);
  const kept = () => [rows("booking", "id", "courtId", "startAt", "price", "status"), rows("courtUse", "bookingId")];
  const before = kept();
  const [, [jiroRow] = []] = rows("customer", "id");
  db.db.exec(`DELETE FROM "user" WHERE "id" = 'u1'`);
  assert.deepEqual(customers(db), [
    ["t1", "u2", "jiro@example.jp", TARO.name, TARO.phone],
    ["t1", null, null, "", ""],
    ["t2", null, null, "", ""],
  ]);
  assert.deepEqual(rows("booking", "customerId").flat(), ["nobody:t1", jiroRow, "nobody:t2"]);
  assert.deepEqual(kept(), before);
  // 同じアドレスで登録し直しても、登録なしで確かめても、前の予約は戻らない
  for (const again of [db.addUser("u3", "taro@example.jp"), { userId: null, email: "taro@example.jp" }]) {
    assert.deepEqual([await ownBookings.upcoming(again, NOW), await ownBookings.past(again, NOW)], [[], []]);
    assert.equal(await ownBookings.contact(again), null);
  }
  // 名前の無い行を、後から来た人の行にしない
  await enter(db, 12, null);
  assert.equal(customers(db).length, 4);
  assert.equal(typeof (await reserve(db, { userId: "u3", email: "taro@example.jp" }, 13)), "object");
  assert.equal((await ownBookings.upcoming({ userId: "u3", email: "taro@example.jp" }, NOW)).length, 1);
});

test("退会すると、どの施設のお客さんの行からも、スタッフが書いたメモと注意が消える。ほかの人のものは残る", async () => {
  const KEPT = ["靴を貸す", "遅刻が多い"] as const;
  for (const verified of [1, 0]) {
    const db = facilityDb();
    db.addUser("u1", "taro@example.jp");
    await reserve(db, { userId: "u1", email: "taro@example.jp" }, 10);
    await reserve(db, db.addUser("u2", "jiro@example.jp"), 11);
    // t2 では、スタッフが同じアドレスで入れただけで、まだ会員と結んでいない
    const inT2 = { ...booking({ courtId: "Z" }), customer: { ...TARO, email: "taro@example.jp" } };
    await db.bookings.add("t2", inT2, log(), noMail, NOW);
    write(db, "t1", "taro@example.jp", ["角を好む", "大声"]);
    write(db, "t1", "jiro@example.jp", KEPT);
    write(db, "t2", "taro@example.jp", KEPT);
    db.db.prepare(`UPDATE "user" SET "emailVerified" = ? WHERE "id" = 'u1'`).run(verified);
    db.db.exec(`DELETE FROM "user" WHERE "id" = 'u1'`);
    // アドレスを確かめていない会員なら、結んでいない行は、その人のものか分からないので残す
    const inOther = verified ? ["t2", null, "", ""] : ["t2", "taro@example.jp", ...KEPT];
    assert.deepEqual(
      new Set(notes(db).map((row) => row.join())),
      new Set([["t1", null, "", ""], ["t1", "jiro@example.jp", ...KEPT], inOther].map((row) => row.join())),
    );
  }
});

test("予約の無い会員が退会すると、お客さんの行とキャンセル待ちが消え、何も残らない。ほかの人の行とキャンセル待ちは変わらない", async () => {
  const db = facilityDb();
  db.addUser("u1", "taro@example.jp");
  const id = await open(db, 19);
  const known = { memberUntil: "2027-03-31", note: "角を好む", caution: "大声", bySelf: 1, emailUsed: 1 };
  putCustomer(db.db, "mine", { ...known, userId: "u1", email: "taro@example.jp" });
  putCustomer(db.db, "other", { ...known, email: "jiro@example.jp" });
  for (const customerId of ["mine", "other"]) putWait(db.db, id, customerId);
  const all = () => db.db.prepare('SELECT * FROM "customer" ORDER BY "id"').all();
  const [, other] = all();
  db.db.exec(`DELETE FROM "user" WHERE "id" = 'u1'`);
  assert.deepEqual(all(), [other], "だれでもない行も作らない");
  assert.deepEqual(db.rows("eventWait", "customerId"), [["other"]]);
});

test("確かめていないアドレスの会員が退会しても、同じアドレスのほかの行は消さない", async () => {
  const db = facilityDb();
  db.addUser("u1", "taro@example.jp");
  db.db.exec('UPDATE "user" SET "emailVerified" = 0');
  await reserve(db, { userId: "u1", email: null }, 10);
  await enter(db, 11, "taro@example.jp");
  db.db.exec('DELETE FROM "user"');
  assert.deepEqual(customers(db), [
    ["t1", null, "taro@example.jp", TARO.name, TARO.phone],
    ["t1", null, null, "", ""],
  ]);
});

// ---------- お客さんの行を消しても、予約は残る（docs/data-retention.md「退会」、migrations/0026_erase_customer.sql） ----------

const USES = ["booking", "eventEntry", "courtUse"];
const sizes = ({ rows }: Db) => USES.map((table) => rows(table, "id").length);
/** 施設 t1 の、a・b の 2 人と、t2 の z。どの人にも、受付済み・取り消し・これからの予約と、イベントの申し込みがある */
async function visited() {
  const db = facilityDb();
  const joined = await open(db, 19);
  for (const [i, id] of ["a", "b"].entries()) {
    putCustomer(db.db, id, { email: `${id}@example.jp`, phone: `0900000000${i}` });
    const who = { ...TARO, name: id, phone: `0900000000${i}` };
    const [arrived, canceled] = [
      (await enter(db, 9 + i, `${id}@example.jp`, who)) ?? assert.fail(),
      (await enter(db, 11 + i, `${id}@example.jp`, who)) ?? assert.fail(),
      (await enter(db, 13 + i, `${id}@example.jp`, who, "AB")) ?? assert.fail(),
    ];
    await db.bookings.visit("t1", booked(arrived), { status: "arrived", cancelFee: null, detail: "" }, STAFF);
    await db.bookings.cancel("t1", booked(canceled), 500, log(), null);
    putEntry(db.db, joined, id, "arrived");
  }
  putCustomer(db.db, "z", { tenantId: "t2" });
  await db.bookings.add("t2", booking({ courtId: "Z", customer: { ...TARO, name: "z", email: null } }), log(), noMail);
  return db;
}

test("お客さんの行を、どの文で消しても、予約・申し込み・コートのふさがりは 1 件も減らず、ほかの人の行は変わらない", async () => {
  const db = await visited();
  const before = sizes(db);
  assert.deepEqual(before, [7, 2, 8], "見本に、どの表の行もある");
  const others = () =>
    USES.slice(0, 2).map((table) => db.db.prepare(`SELECT * FROM "${table}" WHERE "customerId" = 'b'`).all());
  const kept = others();
  db.db.exec(`DELETE FROM "customer" WHERE "id" = 'a'`);
  assert.deepEqual([sizes(db), others()], [before, kept]);
  db.db.exec(`DELETE FROM "customer" WHERE "name" <> ''`);
  assert.deepEqual(sizes(db), before, "残りを、まとめて消しても");
  assert.deepEqual(new Set(db.rows("customer", "id").flat()), new Set(["nobody:t1", "nobody:t2"]), "施設に 1 行ずつ");
  assert.deepEqual(db.db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("だれでもない行は、消せず、変えられない。施設ごと消すときだけ、予約と一緒に消え、ほかの施設のものは残る", async () => {
  const db = await visited();
  db.db.exec(`DELETE FROM "customer"`);
  const before = [...sizes(db), db.db.prepare('SELECT * FROM "customer"').all()];
  for (const sql of [
    `DELETE FROM "customer" WHERE "id" = 'nobody:t1'`,
    `DELETE FROM "customer"`,
    `UPDATE "customer" SET "name" = '山田'`,
    `UPDATE "customer" SET "email" = 'a@example.jp' WHERE "tenantId" = 't1'`,
    `UPDATE "customer" SET "id" = 'someone' WHERE "tenantId" = 't1'`,
  ]) {
    assert.throws(() => db.db.exec(sql), /nobody/, sql);
    assert.deepEqual([...sizes(db), db.db.prepare('SELECT * FROM "customer"').all()], before, sql);
  }
  db.db.exec(`DELETE FROM "tenant" WHERE "id" = 't1'`);
  assert.deepEqual([db.rows("customer", "id"), sizes(db)], [[["nobody:t2"]], [1, 0, 1]]);
  // お客さんがいるままの施設も、残さずに消える
  const open = await visited();
  open.db.exec(`DELETE FROM "tenant" WHERE "id" = 't1'`);
  assert.deepEqual([open.rows("customer", "id"), sizes(open)], [[["z"]], [1, 0, 1]]);
});

test("審査用の人（審査用のコードで確かめたアドレスの人）が予約できるのは、審査用の施設だけ。会員は、書き込むときのアドレスで見分ける", async () => {
  const db = facilityDb();
  forReview(db, "t2");
  const taro = db.addUser("u1", "taro@example.jp");
  const yama = { tenantId: "t2", courtId: "Z" };
  await confirmReviewer(db.binding, REVIEW.email, bookerLog(null).actor, NOW);
  const reviewer = { userId: null, email: REVIEW.email };
  const saved = async (result: ReturnType<typeof reserve>) => typeof (await result) === "object";
  assert.equal(await saved(reserve(db, reviewer, 10)), false);
  for (const who of [taro, HANAKO]) assert.equal(await saved(reserve(db, who, 10, yama)), false);
  assert.deepEqual([customers(db), db.taken()], [[], []], "断った人の名前も残さない");
  assert.ok(await saved(reserve(db, reviewer, 10, yama)));
  assert.ok(await saved(reserve(db, taro, 10)));
  // 送ったときは taro のアドレスでも、書き込むときに審査用のアドレスなら、審査用の人
  db.db.prepare('UPDATE "user" SET "email" = ?').run(REVIEW.email);
  assert.equal(await saved(reserve(db, taro, 11)), false);
  assert.ok(await saved(reserve(db, taro, 11, yama)));
  // スタッフは、だれの予約でも入れられる
  assert.ok(await enter(db, 12, REVIEW.email));
});

// ---------- お客さんの書き出し（docs/booking-staff.md「お客さんの画面」） ----------

/** 絞り込みと、さがす文字で書き出した人（名前・電話番号・メールアドレス・メンバーの期限）。from と until は、ファイルの範囲 */
const exported = async (
  { customers }: Db,
  v: { filter?: CustomerFilter | null; text?: string; from?: string; until?: string } = {},
  tenantId = "t1",
) => {
  const { filter = null, text = "", from = "", until = null } = v;
  const wanted = { keys: searchKeys(text), narrow: filter && narrowedBy(filter, "2026-12-23") };
  const people = await customers.exported(tenantId, wanted, { from, until }, staffAt(tenantId), NOW);
  return people ?? assert.fail("1 つのファイルに入らない");
};
/** 施設の、名簿と一覧を使うスタッフ */
const staffAt = (tenantId: string): Actor => ({ type: "staff", id: "s1", device: "Windows の Chrome", tenantId });
/** スタッフが、名簿の人を足す */
const register = (
  { customers }: Db,
  name: string,
  v: { phone?: string; email?: string | null; memberUntil?: string | null } = {},
  tenantId = "t1",
  now = NOW,
) => customers.add(tenantId, { name, phone: "", email: null, memberUntil: null, ...v }, staffAt(tenantId), now);
const exports = ({ rows }: Db) =>
  rows("auditLog", "action", "actorType", "actorId", "device", "targetType", "targetId", "tenantId", "detail")
    .filter(([action]) => action === "customer.export")
    .map((row) => row.slice(1).join(" / "));

test("お客さんを書き出すと、だれが、どの絞り込みで、何人を書き出したかが、操作の記録に残る。さがした文字と連絡先は残さない", async () => {
  const db = facilityDb();
  await register(db, "山田 太郎", { ...TARO, email: "taro@example.jp", memberUntil: "2027-03-31" });
  await register(db, "佐藤 花子", { phone: "0312345678" }, "t1", new Date(NOW.getTime() + 1));
  assert.deepEqual(await exported(db), [
    ["山田 太郎", TARO.phone, "taro@example.jp", "2027-03-31"],
    ["佐藤 花子", "0312345678", "", ""],
  ]);
  assert.deepEqual(await exported(db, { filter: "member" }), [
    ["山田 太郎", TARO.phone, "taro@example.jp", "2027-03-31"],
  ]);
  assert.deepEqual(await exported(db, { text: "花子" }), [["佐藤 花子", "0312345678", "", ""]]);
  assert.equal((await exported(db, { text: "taro@", filter: "member" })).length, 1);
  const by = "staff / s1 / Windows の Chrome / tenant / t1 / t1";
  assert.deepEqual(exports(db), [
    `${by} / 全員、2 人`,
    `${by} / メンバー、1 人`,
    `${by} / さがした人、1 人`,
    `${by} / メンバーのうち、さがした人、1 人`,
  ]);
  // 番号は、全体で見る（"090" だけだと、対象の ID にたまたま入ることがある）
  const left = JSON.stringify(db.rows("auditLog", "detail", "reason", "targetId"));
  for (const word of ["山田", "花子", TARO.phone, "0312345678", "taro@"]) assert.ok(!left.includes(word), word);
});

test("退会した人と、ほかの施設の人は、書き出しに入らない。一覧にも出ない", async () => {
  const db = facilityDb();
  const [taro, jiro] = [db.addUser("u1", "taro@example.jp"), db.addUser("u2", "jiro@example.jp")];
  // 会員が自分で予約した人と、名簿から入れただけの、同じアドレスの人
  await reserve(db, taro, 10);
  await reserve(db, jiro, 11, { customer: { name: "鈴木 次郎", phone: "09000000002" } });
  await register(db, "名簿 三郎", { email: "saburo@example.jp", memberUntil: "2026-12-31" });
  await register(db, "名簿 四郎", { email: "shiro@example.jp", memberUntil: "2026-12-31" });
  await register(db, "かわ 五郎", { phone: "09000000005", memberUntil: "2026-12-31" }, "t2");
  db.addUser("u3", "saburo@example.jp");
  db.db.exec(`UPDATE "customer" SET "caution" = '大声'`);
  const names = async (filter: CustomerFilter | null) => (await exported(db, { filter })).map(([name]) => name);
  assert.deepEqual(new Set(await names(null)), new Set([TARO.name, "鈴木 次郎", "名簿 三郎", "名簿 四郎"]));
  db.db.exec(`DELETE FROM "user" WHERE "id" IN ('u1', 'u3')`);
  for (const [filter, left] of [
    [null, ["名簿 四郎", "鈴木 次郎"]],
    ["member", ["名簿 四郎"]],
    ["expiring", ["名簿 四郎"]],
    ["caution", ["名簿 四郎", "鈴木 次郎"]],
  ] as const) {
    assert.deepEqual(new Set(await names(filter)), new Set(left), `${filter}`);
    const listed = await db.customers.search("t1", searchKeys(""), filter && narrowedBy(filter, "2026-12-23"));
    assert.deepEqual(new Set(listed.people.map(({ name }) => name)), new Set(left), `${filter}`);
    assert.equal(listed.total, left.length, `${filter}`);
  }
  assert.deepEqual(exports(db).at(-1), "staff / s1 / Windows の Chrome / tenant / t1 / t1 / 注意のあるお客さん、2 人");
  assert.deepEqual(await exported(db, {}, "t2"), [["かわ 五郎", "09000000005", "", "2026-12-31"]]);
});

test("記録を書けなければ、書き出さない。当てはまる人がいなければ、記録も残さない", async () => {
  const db = facilityDb();
  assert.deepEqual(await exported(db), []);
  await register(db, "山田 太郎", TARO);
  assert.deepEqual(await exported(db, { filter: "lapsed" }), []);
  assert.deepEqual(await exported(db, { from: "9999" }), [], "範囲に、だれもいない");
  assert.deepEqual(exports(db), []);
  db.db.exec(`CREATE TRIGGER "broken" BEFORE INSERT ON "auditLog" BEGIN SELECT RAISE(ABORT, '障害'); END`);
  await assert.rejects(exported(db), /障害/);
});

// ---------- 予約が残っている会員の退会（docs/data-retention.md「退会」） ----------

type Seen = Awaited<ReturnType<Db["ownBookings"]["upcoming"]>>;
/**
 * 会員が、残っている予約を見て、まとめて取り消して退会する。始まる前の予約は、1 件 500 円で取り消す。meanwhile は、見てから確定するまでに
 * 起きること
 */
async function leave({ ownBookings }: Db, who: Booker, meanwhile: (seen: Seen) => unknown = () => {}) {
  const seen = await ownBookings.upcoming(who, NOW);
  const cancels = seen
    .filter(({ startAt }) => NOW < startAt)
    .map((own) => {
      const mail = { to: "taro@example.jp", subject: `取り消し ${own.code}`, text: "" };
      return { booking: own, fee: 500, detail: "キャンセル料 500円", mail, opened: null };
    });
  await meanwhile(seen);
  const mail = { to: "taro@example.jp", subject: "退会", text: "" };
  return ownBookings.leave(who, seen, cancels, bookerLog(who.userId).actor, mail, NOW);
}
/** 金曜の 19〜21 時の（over で変えられる）、C コートのイベントに、who が 2 人で申し込む */
async function join({ events, entries }: Db, who: Booker, over: Parameters<typeof event>[0] = {}, now = NOW) {
  const eventId = (await events.add("t1", event(over), STAFF)) ?? assert.fail();
  const found = (await events.find("t1", eventId)) ?? assert.fail();
  const counts = { general: 2 };
  const v = { event: { ...found, courtIds: ["C"] }, customer: { ...TARO, ...who }, counts, price: 3000, fees: [] };
  const id = await entries.add("t1", v, { ...bookerLog(who.userId), detail: "" }, noMail, now);
  return { eventId, id: id ?? assert.fail("申し込みが入らない") };
}
const dayBefore = "2026-12-23";
/** 会員 u1 と、残っている予約: 使っている最中のコート、始まる前のコート 2 件（t2 は、スタッフが同じアドレスで入れたもの）とイベント */
async function remaining() {
  const db = facilityDb();
  const taro = db.addUser("u1", "taro@example.jp");
  const idOf = (added: Awaited<ReturnType<typeof reserve>>) =>
    typeof added === "object" ? added.id : assert.fail(added);
  const using = idOf(await reserve(db, taro, 14, { date: dayBefore, now: new Date("2026-12-22T00:00:00.000Z") }));
  const court = idOf(await reserve(db, taro, 10));
  const inT2 = booking({ courtId: "Z", customer: { ...TARO, email: "taro@example.jp" } });
  const byStaff = (await db.bookings.add("t2", inT2, log(), noMail, NOW)) ?? assert.fail();
  const entry = await join(db, taro);
  return { db, taro, using, court, byStaff, entry };
}
const TABLES = ["user", "customer", "booking", "eventEntry", "courtUse", "auditLog", "mailOutbox"];
/** 退会で変わる表の、すべての行。ふさがりは、同じものに作り直すことがあるので、ID を除く */
const contents = ({ db }: Db) =>
  TABLES.map((table) =>
    db
      .prepare(`SELECT * FROM "${table}"`)
      .all()
      .map((row) => JSON.stringify(table === "courtUse" ? { ...row, id: "" } : row))
      .sort(),
  );

test("退会すると、始まる前の予約と申し込みは、スタッフが同じアドレスで入れたものも取り消しになり、キャンセル料と一緒に残る。使っている最中の予約は、取り消さずに残す。どれも、だれのものか分からなくなる", async () => {
  const { db, taro, using, court, byStaff, entry } = await remaining();
  // 受付番号は、退会すると消えるので、先に控える
  const codes = [...db.rows("booking", "id", "code"), ...db.rows("eventEntry", "id", "code")];
  assert.equal(await leave(db, taro), true);
  assert.deepEqual(db.rows("user"), []);
  const facts = async (tenantId: string, id: string) => {
    const found = (await db.bookings.find(tenantId, id)) ?? assert.fail();
    return [found.status, found.cancelFee, found.name, found.phone, found.email];
  };
  assert.deepEqual(await facts("t1", using), ["booked", null, "", "", null], "使っている最中");
  assert.deepEqual(await facts("t1", court), ["canceled", 500, "", "", null]);
  assert.deepEqual(await facts("t2", byStaff), ["canceled", 500, "", "", null], "スタッフが入れた予約");
  assert.deepEqual(
    (await db.entries.ofEvent("t1", entry.eventId)).map((v) => [v.id, v.status, v.cancelFee, v.name, v.phone, v.email]),
    [[entry.id, "canceled", 500, "", "", null]],
    "イベントの名簿",
  );
  assert.equal((await db.events.find("t1", entry.eventId))?.entered, 0, "定員が空く");
  assert.deepEqual(
    db.rows("courtUse", "bookingId", "eventId"),
    [
      [using, null],
      [null, entry.eventId],
    ],
    "空くのは、取り消した枠だけ",
  );
  const logs = db.rows("auditLog", "action", "targetId", "actorType", "actorId", "tenantId", "detail").slice(-4);
  assert.deepEqual(
    new Set(logs.map((row) => row.join())),
    new Set([
      "account.delete,u1,member,u1,,",
      ...[court, byStaff].map((id) => `booking.cancel,${id},member,u1,,キャンセル料 500円`),
      `entry.cancel,${entry.id},member,u1,,キャンセル料 500円`,
    ]),
  );
  const canceled = codes.filter(([id]) => id !== using).map(([, code]) => `取り消し ${String(code)}`);
  assert.deepEqual(
    new Set(db.rows("mailOutbox", "to", "subject").map((row) => row.join())),
    new Set([...canceled, "退会"].map((subject) => `taro@example.jp,${subject}`)),
  );
});

test("毎週の予約が 1 年分いくつもあっても、1 回の書き込みで、すべて取り消して退会できる", async () => {
  const db = facilityDb();
  const taro = db.addUser("u1", "taro@example.jp");
  const customer = { ...TARO, email: "taro@example.jp" };
  const starts = [10, 12, 14, 16];
  for (const start of starts) {
    const times = Array.from({ length: 52 }, (_, i) =>
      time({ ...span(h(start), h(start + 2), addDays(FRIDAY, 7 * i)), price: 16000 }),
    );
    assert.ok(await db.bookings.add("t1", { ...booking({ courtId: "AB", customer }), times }, log(), noMail, NOW));
  }
  const all = starts.length * 52;
  assert.equal(db.rows("courtUse").length, all * 2);
  let calls = 0;
  const done = await leave(db, taro, () => {
    db.hook.before = () => {
      calls++;
    };
  });
  assert.deepEqual([done, calls], [true, 1], "途中に、ほかの書き込みが入らない");
  assert.deepEqual(
    [...new Set(db.rows("booking", "status", "cancelFee").map((row) => row.join()))],
    ["canceled,500"],
    "取り消し残しが無い",
  );
  assert.deepEqual(db.rows("courtUse"), []);
  assert.equal(db.rows("auditLog", "action").filter(([action]) => action === "booking.cancel").length, all);
  assert.equal(db.rows("mailOutbox").length, all + 1);
});

test("見た後に、残っている予約がどう変わっても、退会せず、1 件も取り消さない。見直せば、退会できる", async () => {
  const later = {
    ...span(h(20), h(21)),
    courtId: "A",
    kind: "general",
    price: 100,
    teamName: "",
    showName: true,
    memo: "",
  };
  const changes: Record<string, (found: Awaited<ReturnType<typeof remaining>>) => Promise<unknown>> = {
    "ほかの端末で、予約が増えた": ({ db, taro }) => reserve(db, taro, 12),
    "スタッフが、同じアドレスで予約を入れた": ({ db }) => enter(db, 12, "taro@example.jp"),
    "スタッフが、使っている最中の予約を入れた": ({ db }) => {
      const now = booking({ ...span(h(14), h(15), dayBefore), courtId: "B" });
      return db.bookings.add("t1", { ...now, customer: { ...TARO, email: "taro@example.jp" } }, log(), noMail, NOW);
    },
    "スタッフが、予約の日時と料金を直した": ({ db, court }) =>
      db.bookings.change("t1", { id: court, version: 1 }, later, log(), null),
    "スタッフが、予約の料金だけを直した": ({ db, court }) =>
      db.bookings.change("t1", { id: court, version: 1 }, { ...later, ...span(h(10), h(11)) }, log(), null),
    "スタッフが、予約を取り消した": ({ db, court }) => db.bookings.cancel("t1", booked(court), 0, log(), null, NOW),
    "スタッフが、使っている最中の予約を受け付けた": ({ db, using }) =>
      db.bookings.visit("t1", booked(using), { status: "arrived", cancelFee: null, detail: "" }, STAFF, NOW),
    "スタッフが、申し込みを取り消した": ({ db, entry }) =>
      db.entries.cancel("t1", { ...entered(entry.id), eventId: entry.eventId }, 0, log(), null, null, NOW),
    "スタッフが、申し込みを受け付けた": ({ db, entry }) =>
      db.entries.visit("t1", entered(entry.id), { status: "arrived", cancelFee: null, detail: "" }, STAFF, NOW),
    "施設が、イベントを中止した": ({ db, entry }) => {
      const notices = { entered: { subject: "中止", text: "" }, waiting: null };
      return db.events.cancel("t1", { id: entry.eventId, version: 1, decidedAt: null }, log(), notices, NOW);
    },
  };
  for (const [name, change] of Object.entries(changes)) {
    const found = await remaining();
    const { db, taro } = found;
    let before: string[][] = [];
    const done = await leave(db, taro, async () => {
      assert.ok(await change(found).then((result) => result !== false && result !== null), name);
      before = contents(db);
    });
    assert.deepEqual([done, contents(db)], [false, before], name);
    assert.equal(await leave(db, taro), true, name);
    const left = [...db.rows("booking", "status", "startAt"), ...db.rows("eventEntry", "status")];
    assert.ok(
      left.every(([status, startAt]) => status === "canceled" || (startAt && String(startAt) < NOW.toISOString())),
      name,
    );
  }
});

test("使っている最中に、先の予約と申し込みも残して退会した人も、後で受付を付ければ、「はじめての人」に数える", async () => {
  // 始まっているかは、データベースの時計で見分ける（使っている NOW は過ぎた日、先の予約は、まだ来ない日）
  const [asked, future] = [new Date("2026-12-22T00:00:00.000Z"), "2099-01-05"];
  const visited = { status: "arrived", cancelFee: null, detail: "" } as const;
  const today = { first: dayBefore, last: dayBefore };
  for (const using of ["booking", "eventEntry"] as const) {
    const db = facilityDb();
    const taro = db.addUser("u1", "taro@example.jp");
    /** date の 14 時からの、コートの予約か、イベントの申し込みを入れて、その ID を返す */
    const use = async (table: typeof using, date: string) => {
      const times = [{ ...span(h(14), h(15), date), detail: "" }];
      if (table === "eventEntry") return (await join(db, taro, { times }, asked)).id;
      const added = await reserve(db, taro, 14, { date, now: asked });
      return typeof added === "object" ? added.id : assert.fail(added);
    };
    const id = await use(using, dayBefore);
    for (const table of ["booking", "eventEntry"] as const) await use(table, future);
    assert.equal(await leave(db, taro), true);
    const left = [...db.rows("booking", "id", "status"), ...db.rows("eventEntry", "id", "status")];
    assert.deepEqual(
      new Set(left.map(([each, status]) => [each === id, status].join())),
      new Set(["true,booked", "false,canceled"]),
    );
    if (using === "booking") assert.ok(await db.bookings.visit("t1", booked(id), visited, STAFF));
    else assert.ok(await db.entries.visit("t1", entered(id), visited, STAFF));
    const { now } = await db.stats.read("t1", { now: today, before: today });
    assert.deepEqual([now.uses?.arrived, now.uses?.newcomers], [1, 1], using);
  }
});

test("退会の途中のどこで失敗しても、会員も予約も、何も変わらない", async () => {
  const { db, taro } = await remaining();
  const before = contents(db);
  for (const at of [
    'DELETE ON "user"',
    'DELETE ON "customer"',
    'INSERT ON "customer"',
    'UPDATE ON "booking"',
    'UPDATE ON "eventEntry"',
    // 人の情報を消した後の、取り消し
    `UPDATE ON "booking" WHEN new."status" = 'canceled'`,
    `UPDATE ON "eventEntry" WHEN new."status" = 'canceled'`,
    'DELETE ON "courtUse"',
    `INSERT ON "auditLog" WHEN new."action" = 'entry.cancel'`,
    `INSERT ON "mailOutbox" WHEN new."subject" = '退会'`,
  ]) {
    db.db.exec(`CREATE TRIGGER "broken" BEFORE ${at} BEGIN SELECT RAISE(ABORT, '障害'); END`);
    await assert.rejects(leave(db, taro), /障害/, at);
    db.db.exec('DROP TRIGGER "broken"');
    assert.deepEqual(contents(db), before, at);
  }
  assert.equal(await leave(db, taro), true);
});

// ---------- 2 人に分かれたお客さんを、1 人にまとめる ----------

const PICKS = { name: "1", phone: "1", email: "1", memberUntil: "1", note: "both" };
/** 見比べる 2 人（a が、開いていた人） */
async function pairOf({ customers }: Db, a = "a", b = "b") {
  const [first, second] = await customers.pair("t1", a, b);
  return first && second ? ([first, second] as const) : assert.fail("2 人いない");
}
/** 2 人を見比べて、まとめる。meanwhile は、見てから書き込むまでに起きること */
async function merge(
  db: Db,
  v: { a?: string; b?: string; picks?: Partial<typeof PICKS>; meanwhile?: () => unknown } = {},
) {
  const { a, b, picks = {}, meanwhile = () => {} } = v;
  const merged = mergedBy(await pairOf(db, a, b), { ...PICKS, ...picks }) ?? assert.fail("選んでいない");
  await meanwhile();
  return db.customers.merge("t1", merged, STAFF, NOW);
}
/** 金曜の start 時から、courts のコートでイベントを開く */
const open = async ({ events }: Db, start: number) =>
  (await events.add("t1", event({ times: [{ ...span(h(start), h(start + 1)), detail: "" }] }), STAFF)) ?? assert.fail();
/** 名前が name の人の予約を、スタッフが start 時から入れる */
const enterFor = async (db: Db, name: string, start: number, email: string | null = null) =>
  (await enter(db, start, email, { ...TARO, name })) ?? assert.fail();
const MERGE_TABLES = [...TABLES, "eventWait"];
/** まとめると変わる表の、すべての行 */
const all = ({ db }: Db) => MERGE_TABLES.map((table) => db.prepare(`SELECT * FROM "${table}"`).all());
/** 表の、お客さんの番号のほかの、すべての列 */
const unowned = ({ db }: Db, table: string) =>
  db
    .prepare(`SELECT * FROM "${table}"`)
    .all()
    .map((row) => ({ ...row, customerId: "" }));

test("2 人をまとめると、予約・申し込み・キャンセル待ち・メモと注意が 1 人に集まる。予約の料金・版・受付番号・状態は変わらない", async () => {
  const db = facilityDb();
  putCustomer(db.db, "a", { note: "角を好む", caution: "大声", createdAt: "2026-01-01" });
  putCustomer(db.db, "b", { email: "b@example.jp", note: "靴を貸す", caution: "遅刻", memberUntil: "2027-03-31" });
  putCustomer(db.db, "c");
  const [first] = [await enterFor(db, "a", 10), await enterFor(db, "a", 11), await enterFor(db, "b", 12)];
  await enterFor(db, "c", 13);
  await db.bookings.cancel("t1", booked(first), 500, log(), null);
  const [joined, waited] = [await open(db, 10), await open(db, 12)];
  putEntry(db.db, joined, "a", "arrived");
  putEntry(db.db, joined, "c");
  putWait(db.db, waited, "a");
  const before = ["booking", "eventEntry", "courtUse"].map((table) => unowned(db, table));

  const merged = mergedBy(await pairOf(db), { ...PICKS, memberUntil: "2" }) ?? assert.fail();
  assert.equal(await db.customers.merge("t1", merged, STAFF, NOW), true);
  // 残るのは、アドレスのある b の行。登録した日も、b のもの
  assert.deepEqual(db.rows("customer", "id", "name", "phone", "email", "memberUntil", "note", "caution", "createdAt"), [
    ["b", "a", TARO.phone, "b@example.jp", "2027-03-31", "靴を貸す\n角を好む", "遅刻、大声", "2026-12-01 b"],
    ["c", "c", TARO.phone, null, null, "", "", "2026-12-01 c"],
  ]);
  assert.deepEqual(db.rows("booking", "customerId").flat(), ["b", "b", "b", "c"]);
  assert.deepEqual(db.rows("eventEntry", "customerId").flat(), ["b", "c"]);
  assert.deepEqual(db.rows("eventWait", "eventId", "customerId"), [[waited, "b"]]);
  assert.deepEqual(
    ["booking", "eventEntry", "courtUse"].map((table) => unowned(db, table)),
    before,
  );
  // 二重に送られても、何も変わらない
  const after = all(db);
  assert.equal(await db.customers.merge("t1", merged, STAFF, NOW), false);
  assert.deepEqual(all(db), after);
});

test("同じ人かもしれない人として出すのは、見比べられる 2 人だけ。退会した人と、ほかの施設の人は、出さず、見比べられない", async () => {
  const db = facilityDb();
  db.addUser("u1", "new@example.jp");
  db.addUser("u2", "known@example.jp");
  db.addUser("u3", "typed@example.jp");
  const ids = ["a", "b", "old", "new", "none", "known", "空", "空 2", "none 2", "typed"];
  for (const [id, over] of Object.entries({
    a: {},
    b: { email: "b@example.jp" },
    // 会員のいまのアドレスではなく、行にあるアドレスで見る
    old: { phone: "1", userId: "u1", email: "old@example.jp" },
    new: { phone: "2", email: "new@example.jp" },
    // 会員の行にアドレスが無いときは、本人がネットの予約に使ったアドレスだけを、その会員のものとする
    none: { phone: "3", userId: "u2" },
    known: { phone: "4", email: "known@example.jp", emailUsed: 1 },
    "none 2": { phone: "5", userId: "u3" },
    typed: { phone: "6", email: "typed@example.jp" },
    空: { phone: "" },
    "空 2": { phone: "" },
    退会した人: { name: "" },
    ほかの施設の人: { tenantId: "t2" },
  }))
    putCustomer(db.db, id, over);
  const found: string[] = [];
  for (const id of ids)
    for (const other of ids.filter((one) => one !== id)) {
      const pair = await pairOf(db, id, other);
      const isListed = (await db.customers.twins("t1", pair[0])).some((one) => one.id === other);
      assert.equal(isListed, isTwin(pair), `${id} から ${other}`);
      if (isListed) found.push(`${id} ${other}`);
    }
  assert.deepEqual(found, ["a b", "b a", "none known", "known none"]);
  const [a] = await pairOf(db);
  assert.deepEqual(
    (await db.customers.twins("t1", a)).map(({ id }) => id),
    ["b"],
  );
  for (const id of ["退会した人", "ほかの施設の人", "a"])
    assert.deepEqual(
      (await db.customers.pair("t1", "a", id)).map((one) => one.id),
      ["a"],
      id,
    );
});

test("片方が申し込み、もう片方が待っていたイベントは、待つのを終える。2 人とも待っていたら、1 つにする。ほかの人の待ちは、そのまま", async () => {
  const db = facilityDb();
  for (const id of ["a", "b", "c"]) putCustomer(db.db, id);
  const [ofA, ofB, both, canceled] = [await open(db, 10), await open(db, 12), await open(db, 14), await open(db, 16)];
  putEntry(db.db, ofA, "a");
  putWait(db.db, ofA, "b");
  putEntry(db.db, ofB, "b");
  putWait(db.db, ofB, "a");
  for (const id of ["a", "b", "c"]) putWait(db.db, both, id);
  putEntry(db.db, canceled, "a", "canceled");
  putWait(db.db, canceled, "b");
  assert.equal(await merge(db), true);
  assert.deepEqual(db.rows("eventEntry", "eventId", "customerId", "status"), [
    [ofA, "a", "booked"],
    [ofB, "a", "booked"],
    [canceled, "a", "canceled"],
  ]);
  assert.deepEqual(db.rows("eventWait", "eventId", "customerId", "createdAt"), [
    [both, "a", "a"],
    [both, "c", "c"],
    [canceled, "a", "b"],
  ]);
});

test("残さないアドレスの人の、共有のリンクは止まり、送信待ちのお知らせは取りやめて、残る人に知らせ直す。残る人のものは続く", async () => {
  const db = facilityDb();
  for (const id of ["a", "b"]) {
    putCustomer(db.db, id, { email: `${id}@example.jp`, emailUsed: 1 });
    const booking = await enterFor(db, id, id === "a" ? 10 : 12, `${id}@example.jp`);
    const mail = { to: `${id}@example.jp`, subject: "明日の予約", text: id };
    await db.binding.batch([
      db.binding.prepare(`UPDATE "booking" SET "shareKey" = ?, "remindedAt" = 'x' WHERE "id" = ?`).bind(id, booking),
      enqueueIfChanged(db.binding, mail, NOW, { id: booking, expiresAt: new Date("2026-12-25T00:00:00Z") }),
    ]);
  }
  assert.equal(await merge(db), true);
  assert.deepEqual(db.rows("booking", "customerId", "shareKey", "remindedAt"), [
    ["a", "a", "x"],
    ["a", null, null],
  ]);
  assert.deepEqual(db.rows("mailOutbox", "to"), [["a@example.jp"]]);
});

test("残った人の名前と電話番号が、もう片方のものになったら、本人がネットで入れたものとはしない。そのままなら、本人のもののまま", async () => {
  for (const [name, bySelf] of [
    ["1", 1],
    ["2", 0],
  ] as const) {
    const db = facilityDb();
    const taro = db.addUser("u1", "a@example.jp");
    putCustomer(db.db, "a", { email: "a@example.jp", userId: "u1", byStaff: 0, bySelf: 1, emailUsed: 1 });
    putCustomer(db.db, "b", { note: "靴を貸す" });
    await enterFor(db, "a", 10, "a@example.jp");
    // まとめるときに、スタッフが確かめたことになる
    db.db.exec(`UPDATE "customer" SET "byStaff" = 0 WHERE "id" = 'a'`);
    assert.equal(await merge(db, { picks: { name } }), true);
    assert.deepEqual(db.rows("customer", "byStaff", "bySelf", "emailUsed"), [[1, bySelf, 1]]);
    const contact = bySelf ? { name: "a", phone: TARO.phone } : null;
    assert.deepEqual(await db.ownBookings.contact(taro), contact);
  }
});

const RUN = "11111111-1111-4111-8111-111111111111";
test("名簿から取り込んだ人をまとめても、その回を取り消したときに消えない", async () => {
  // 残る行が、取り込んだ人でも、前からいる人でも同じ
  for (const [kept, gone] of [
    ["a", `${RUN}-2`],
    [`${RUN}-2`, "a"],
  ] as const) {
    const db = facilityDb();
    const person = { n: "2", name: "取り込んだ人", phone: TARO.phone, email: null, memberUntil: null };
    await db.imports.add("t1", [RUN], [person], STAFF);
    putCustomer(db.db, "a");
    assert.equal(await merge(db, { a: kept, b: gone }), true);
    assert.deepEqual(db.rows("customer", "id", "importId", "asImported"), [[kept, RUN, 0]]);
    await db.imports.cancel("t1", RUN, STAFF);
    assert.deepEqual(db.rows("customer", "id"), [[kept]]);
    assert.equal(db.rows("auditLog", "detail").at(-1)?.[0], "0 人を消し、1 人を残した");
  }
});

test("2 人をまとめると、登録した日は、新しいほうになる（名簿に入れたばかりの人が、長く使っていない人に見えないため）", async () => {
  for (const [a, b] of [
    ["2026-01-01", "2026-12-01"],
    ["2026-12-01", "2026-01-01"],
  ] as const) {
    const db = facilityDb();
    putCustomer(db.db, "a", { createdAt: a });
    putCustomer(db.db, "b", { createdAt: b });
    assert.equal(await merge(db), true);
    assert.deepEqual(db.rows("customer", "id", "createdAt"), [["a", "2026-12-01"]]);
  }
});

test("分けたファイルを書き出している間に 2 人をまとめても、残った人は、どれか 1 つのファイルに、1 回だけ出る", async () => {
  const wanted = { keys: searchKeys(""), narrow: null };
  // 1 つめのファイルにいる a に、2 つめのファイルにいる b をまとめる。どちらのファイルを先に書き出しても、a は 1 つめにだけ出る
  for (const order of [
    ["1 つめ", "2 つめ"],
    ["2 つめ", "1 つめ"],
  ]) {
    const db = facilityDb();
    putCustomer(db.db, "a", { createdAt: "2026-01-01" });
    db.db.exec("BEGIN");
    for (let i = 0; i < 999; i++) putCustomer(db.db, `客${i}`, { createdAt: "2026-02-01" });
    db.db.exec("COMMIT");
    putCustomer(db.db, "c", { createdAt: "2026-12-01" });
    putCustomer(db.db, "b", { createdAt: "2026-12-02" });
    const { total, starts } = await db.customers.fileStarts("t1", wanted);
    const [second = "", ...rest] = starts;
    assert.deepEqual([total, rest], [1002, []]);
    const files: Record<string, string[]> = {};
    for (const part of order) {
      const people = await exported(db, part === "1 つめ" ? { until: second } : { from: second });
      files[part] = people.map(([name = ""]) => name);
      if (part === order[0]) assert.equal(await merge(db), true);
    }
    assert.deepEqual([files["1 つめ"]?.length, files["1 つめ"]?.[0]], [1000, "a"], order[0]);
    // b は、まとめる前に 2 つめを書き出したときだけ、出ている
    assert.deepEqual(files["2 つめ"], order[0] === "1 つめ" ? ["c"] : ["c", "b"], order[0]);
  }
});

test("取り込んだ予約のある人をまとめても、その回の取り消しで、取り込んだ予約だけが取り消しになる。残った人と、ほかの予約はそのまま", async () => {
  const db = facilityDb();
  putCustomer(db.db, "a", { email: "a@example.jp" });
  await enterFor(db, "a", 10, "a@example.jp");
  const row = { n: "2", courtId: "A", ...span(h(12), h(13)), name: "b", phone: TARO.phone, email: null, memo: "" };
  const linked = { customerId: null, who: "2", known: null, guestMark: 0, tie: "2" };
  const imported = { ...row, ...linked, kind: "general", price: 8000, teamName: "" };
  const options = { fees: [], showTeam: true, noReminder: true };
  await db.importUses.addBookings("t1", RUN, [imported], options, STAFF);
  const added = String(db.rows("customer", "id")[1]?.[0]);
  assert.equal(await merge(db, { b: added }), true);
  assert.deepEqual(db.rows("booking", "customerId", "importId", "version", "asImported", "noReminder"), [
    ["a", null, 1, 0, 0],
    ["a", RUN, 1, 1, 1],
  ]);
  await db.importUses.cancelBookings("t1", RUN, STAFF);
  assert.deepEqual(db.rows("booking", "customerId", "status"), [
    ["a", "booked"],
    ["a", "canceled"],
  ]);
  assert.deepEqual(db.taken(), ["A 01:00-02:00"]);
  assert.deepEqual(db.rows("customer", "id", "name", "email"), [["a", "a", "a@example.jp"]]);
});

test("見ている間に、どちらかの名前・連絡先・期限・メモ・注意・会員かどうかが変わったか、退会していたら、何も変えない", async () => {
  const set = (id: string, sql: string) => `UPDATE "customer" SET ${sql} WHERE "id" = '${id}'`;
  const changes = ["a", "b"].flatMap((id) =>
    [
      ...["name", "phone", "email", "memberUntil", "note", "caution"].map((column) => `"${column}" = 'x'`),
      `"userId" = 'u1'`,
    ].map((sql) => set(id, sql)),
  );
  for (const sql of [
    ...changes,
    // 登録なしで予約した後に、そのアドレスで会員になった
    `INSERT INTO "user" ("id", "name", "email", "emailVerified", "username", "createdAt", "updatedAt")
     VALUES ('u2', '', 'b@example.jp', 1, 'u2', '', '')`,
    `DELETE FROM "customer" WHERE "id" = 'a'`,
    `DELETE FROM "customer" WHERE "id" = 'b'`,
  ]) {
    const db = facilityDb();
    db.addUser("u1", "u1@example.jp");
    putCustomer(db.db, "a", { email: "a@example.jp" });
    putCustomer(db.db, "b", { email: "b@example.jp", emailUsed: 1 });
    const [entered, waited] = [await open(db, 12), await open(db, 14)];
    await enterFor(db, "b", 10, "b@example.jp");
    putEntry(db.db, entered, "b");
    putWait(db.db, waited, "b");
    // 申し込んだイベントの待ちが残っていても、まとめないなら、そのまま
    putEntry(db.db, waited, "a");
    putWait(db.db, waited, "a");
    let before: unknown;
    const meanwhile = () => {
      db.db.exec(sql);
      before = all(db);
    };
    assert.equal(await merge(db, { meanwhile }), false, sql);
    assert.deepEqual(all(db), before, sql);
  }
});

test("メモと注意のつなげ方は、会員がアドレスを変えて 1 人にまとまるときと同じ", async () => {
  for (const [mine, other] of [
    ["", ""],
    ["角", ""],
    ["", "靴"],
    ["角", "角"],
    ["角", "靴"],
  ] as const) {
    const [byStaff, byMember] = [facilityDb(), facilityDb()];
    for (const { db, addUser } of [byStaff, byMember]) {
      addUser("u1", "a@example.jp");
      putCustomer(db, "a", { userId: "u1", email: "a@example.jp", note: mine, caution: mine });
      putCustomer(db, "b", { email: "b@example.jp", emailUsed: 1, note: other, caution: other });
    }
    assert.equal(await merge(byStaff), true);
    byMember.db.exec(`UPDATE "user" SET "email" = 'b@example.jp'`);
    const written = ({ rows }: Db) => rows("customer", "id", "note", "caution");
    assert.deepEqual(written(byStaff), written(byMember));
  }
});

test("片方が会員なら、まとめた予約が、その会員の予約の一覧に出る。会員のアドレスは変わらない", async () => {
  for (const [a, b] of [
    ["a", "b"],
    ["b", "a"],
  ] as const) {
    const db = facilityDb();
    const taro = db.addUser("u1", "taro@example.jp");
    putCustomer(db.db, "a", { userId: "u1", email: taro.email });
    putCustomer(db.db, "b", { email: "b@example.jp", emailUsed: 1 });
    await enterFor(db, "b", 10, "b@example.jp");
    const seen = async (booker: Booker) => (await db.ownBookings.upcoming(booker, NOW)).length;
    const other = { userId: null, email: "b@example.jp" };
    assert.deepEqual([await seen(taro), await seen(other)], [0, 1]);
    assert.equal(await merge(db, { a, b }), true);
    assert.deepEqual([await seen(taro), await seen(other)], [1, 0]);
    assert.deepEqual(db.rows("customer", "id", "userId", "email"), [["a", "u1", taro.email]]);
  }
});

test("会員の行にアドレスが無くて、その会員が確かめたアドレスの行が別にあれば、同じ人として、まとめられる", async () => {
  const db = facilityDb();
  db.addUser("u1", "taro@example.jp");
  putCustomer(db.db, "a", { userId: "u1", phone: "0300000000" });
  putCustomer(db.db, "b", { email: "taro@example.jp", emailUsed: 1 });
  const [a, b] = await pairOf(db);
  assert.deepEqual([a.owner, a.email, b.owner, b.email], ["u1", null, "u1", "taro@example.jp"]);
  // 会員と結んだほうの行は、消せない
  const { kept, gone, after } = mergedBy([b, a], PICKS) ?? assert.fail();
  assert.equal(await db.customers.merge("t1", { kept: gone, gone: kept, after }, STAFF), false);
  assert.equal(db.rows("customer").length, 2);
  assert.equal(await merge(db, { a: "b", b: "a" }), true);
  assert.deepEqual(db.rows("customer", "id", "userId", "email"), [["a", "u1", "taro@example.jp"]]);
  // 聞いていないメールアドレスも、残った人のものが変われば、記録に残る
  assert.deepEqual(db.rows("auditLog", "action", "detail").slice(1), [
    ["customer.change", "名前、電話番号、メールアドレス"],
  ]);
});

test("2 人とも会員なら、まとめられない。会員のほうを消すこともできない", async () => {
  const db = facilityDb();
  db.addUser("u1", "a@example.jp");
  db.addUser("u2", "b@example.jp");
  putCustomer(db.db, "a", { userId: "u1", email: "a@example.jp" });
  putCustomer(db.db, "b", { userId: "u2", email: "b@example.jp" });
  putCustomer(db.db, "c", { email: "c@example.jp", emailUsed: 1 });
  putCustomer(db.db, "d");
  const before = all(db);
  assert.equal(await merge(db), false);
  // c は、登録なしで予約した後に、会員になった人
  db.addUser("u3", "c@example.jp");
  assert.equal(await merge(db, { b: "c" }), false);
  assert.equal(await merge(db, { a: "c", b: "a" }), false);
  // 消えるほうと残るほうを、逆にして渡しても、会員の行は消えない
  for (const id of ["a", "c"]) {
    const { kept, gone, after } = mergedBy(await pairOf(db, id, "d"), PICKS) ?? assert.fail();
    assert.equal(kept.id, id);
    assert.equal(await db.customers.merge("t1", { kept: gone, gone: kept, after }, STAFF), false);
    assert.equal(await db.customers.merge("t1", { kept, gone: kept, after }, STAFF), false, "同じ人");
    assert.equal(await db.customers.merge("t2", { kept, gone, after }, STAFF), false, "ほかの施設");
  }
  assert.deepEqual(all(db).slice(1), before.slice(1));
});

/** スタッフがアドレスを入れただけの人（b）と見比べる人（a）の種類と、まとめられるか。会員は u1 */
const KINDS: [kind: string, a: Parameters<typeof putCustomer>[2], isMerged: boolean][] = [
  ["会員", { userId: "u1", email: "u1@example.jp" }, false],
  ["アドレスの無い会員", { userId: "u1" }, false],
  ["登録なしで予約した後に会員になった人", { email: "u1@example.jp", emailUsed: 1 }, false],
  ["会員でない人のネットの予約", { email: "a@example.jp", emailUsed: 1 }, true],
  ["スタッフがアドレスを入れただけの人", { email: "a@example.jp" }, false],
  ["アドレスの無い人", {}, true],
];
/** a と b が、同じ人として出るか・まとめられるかと、その後の中身。u1 と u2 は、確かめたアドレス（無ければ、会員でない） */
async function outcomeOf(a: (typeof KINDS)[number][1], b: { phone: string }, u1: string, u2: string | null) {
  const db = facilityDb();
  db.addUser("u1", u1);
  if (u2) db.addUser("u2", u2);
  putCustomer(db.db, "a", a);
  putCustomer(db.db, "b", { email: "typed@example.jp", ...b });
  const pair = await pairOf(db);
  const twins = await Promise.all(pair.map((one) => db.customers.twins("t1", one)));
  const [isMerged, isMergedAgain] = [
    await merge(db),
    db.rows("customer").length === 2 && (await merge(db, { a: "b", b: "a" })),
  ];
  return {
    pair,
    twins,
    isListed: isTwin(pair),
    isMerged,
    isMergedAgain,
    after: [db.rows("customer", "id", "userId", "email"), db.rows("auditLog", "action", "detail")],
  };
}
test("スタッフが入れただけのアドレスが会員のものかどうかで、同じ人として出るか・まとめられるかは変わらない。会員かどうかを探れない", async () => {
  for (const [kind, a, isMerged] of KINDS)
    for (const phone of [TARO.phone, "0300000000"]) {
      const nobody = await outcomeOf(a, { phone }, "u1@example.jp", null);
      assert.deepEqual(await outcomeOf(a, { phone }, "u1@example.jp", "typed@example.jp"), nobody, `${kind} ${phone}`);
      // その会員のアドレスが、行に無い人だけは、b のアドレスの持ち主のことがある
      if (!a?.["email"]) assert.deepEqual(await outcomeOf(a, { phone }, "typed@example.jp", null), nobody, kind);
      assert.equal(nobody.isListed, phone === TARO.phone, kind);
      assert.deepEqual([nobody.isMerged, nobody.isMergedAgain], [isMerged, false], kind);
    }
});

test("別の会員の画面に出ている予約は、スタッフが入れただけのアドレスの人のものでも、まとめて消えない。アドレスを消せば、まとめられる", async () => {
  const db = facilityDb();
  const members = ["u1", "u2", "u3", "u4"].map((id) => db.addUser(id, `${id}@example.jp`));
  // a は会員と結んだ人、b と c は、スタッフがアドレスを入れただけの人、d は、登録なしで予約した後に会員になった人
  putCustomer(db.db, "a", { userId: "u1", email: "u1@example.jp" });
  putCustomer(db.db, "b", { email: "u2@example.jp" });
  putCustomer(db.db, "c", { email: "u3@example.jp" });
  putCustomer(db.db, "d", { email: "u4@example.jp", emailUsed: 1 });
  await enterFor(db, "b", 10, "u2@example.jp");
  await enterFor(db, "c", 11, "u3@example.jp");
  const seen = () => Promise.all(members.map(async (one) => (await db.ownBookings.upcoming(one, NOW)).length));
  assert.deepEqual(await seen(), [0, 1, 1, 0]);
  const before = all(db);
  for (const [a, b] of [
    ["a", "b"],
    ["b", "a"],
    ["b", "c"],
    ["b", "d"],
    ["d", "b"],
  ] as const)
    for (const email of ["1", "2"])
      assert.equal(await merge(db, { a, b, picks: { email } }), false, `${a} ${b} ${email}`);
  assert.deepEqual(all(db), before);
  // 見てから書き込むまでの間に、本人が、そのアドレスをネットの予約に使った
  putCustomer(db.db, "e");
  const meanwhile = () => db.db.exec(`UPDATE "customer" SET "emailUsed" = 1 WHERE "id" = 'c'`);
  assert.equal(await merge(db, { a: "e", b: "c", meanwhile }), false);

  // スタッフがアドレスを消したら、もう、だれの画面にも出ていない
  const [b] = await pairOf(db, "b", "c");
  assert.equal(await db.customers.change("t1", b, { ...b, email: null }, STAFF, NOW), true);
  assert.deepEqual(await seen(), [0, 0, 1, 0]);
  assert.equal(await merge(db), true);
  assert.deepEqual(await seen(), [1, 0, 1, 0]);
});

test("同じイベントに 2 人とも申し込んでいたら、まとめられない。片方を取り消せば、まとめられる", async () => {
  for (const [status, other] of [
    ["booked", "booked"],
    ["arrived", "booked"],
    ["booked", "noShow"],
    ["noShow", "arrived"],
  ] as const) {
    const db = facilityDb();
    putCustomer(db.db, "a");
    putCustomer(db.db, "b");
    const id = await open(db, 10);
    putEntry(db.db, id, "a", status);
    putEntry(db.db, id, "b", other);
    // 終わったイベントでも同じ
    db.db.exec(`UPDATE "event" SET "startAt" = '2026-01-01T00:00:00.000Z', "endAt" = '2026-01-01T01:00:00.000Z'`);
    const before = all(db);
    assert.equal(await merge(db), false, `${status} ${other}`);
    assert.deepEqual(all(db), before);
    db.db.exec(`UPDATE "eventEntry" SET "status" = 'canceled' WHERE "customerId" = 'b'`);
    assert.equal(await merge(db), true);
    assert.deepEqual(db.rows("eventEntry", "customerId", "status"), [
      ["a", status],
      ["a", "canceled"],
    ]);
  }
});

test("まとめたことと、残った人の変えた所の名前・期限の前と後が、操作の記録に残る。名前・電話番号・メールアドレス・メモ・注意は残らない", async () => {
  const db = facilityDb();
  const secret = {
    name: "秘密の名前",
    phone: "09099998888",
    email: "secret@example.jp",
    note: "秘密のメモ",
    caution: "秘密の注意",
  };
  putCustomer(db.db, "a", secret);
  const other = { name: "秘密の別名", phone: "09099997777", note: "秘密の別のメモ", caution: "秘密の別の注意" };
  putCustomer(db.db, "b", { ...other, memberUntil: "2027-03-31" });
  assert.equal(await merge(db, { picks: { name: "2", phone: "2", memberUntil: "2" } }), true);
  const log = () => db.rows("auditLog", "action", "actorId", "tenantId", "targetId", "detail");
  assert.deepEqual(log(), [
    ["customer.merge", "s1", "t1", "a", "消えたほうの ID b"],
    ["customer.change", "s1", "t1", "a", "名前、電話番号、メモ、注意"],
    ["customer.change_member", "s1", "t1", "a", "なし → 2027年3月31日"],
  ]);
  const written = JSON.stringify(db.db.prepare(`SELECT * FROM "auditLog"`).all());
  assert.doesNotMatch(written, /秘密|0909999|secret@/);
  assert.doesNotMatch(written, /merge [\w-]{8}/, "その場の印も残らない");

  // 残った人の中身が変わらなければ、まとめたことだけを残す
  putCustomer(db.db, "c");
  assert.equal(await merge(db, { b: "c" }), true);
  assert.deepEqual(log().slice(3), [["customer.merge", "s1", "t1", "a", "消えたほうの ID c"]]);
  // 1 つだけ変わったとき
  putCustomer(db.db, "d", { phone: "09099997777", caution: "秘密の 3 つめの注意" });
  assert.equal(await merge(db, { b: "d" }), true);
  assert.deepEqual(log().at(-1), ["customer.change", "s1", "t1", "a", "注意"]);
});

test("まとめる途中のどこで失敗しても、何も変わらない", async () => {
  const db = facilityDb();
  putCustomer(db.db, "a");
  putCustomer(db.db, "b", { note: "靴を貸す" });
  await enterFor(db, "b", 10);
  putEntry(db.db, await open(db, 12), "b");
  putWait(db.db, await open(db, 14), "b");
  const before = all(db);
  for (const at of [
    'UPDATE ON "booking"',
    'UPDATE ON "eventEntry"',
    'UPDATE ON "eventWait"',
    `UPDATE ON "customer" WHEN new."id" = 'a'`,
    'DELETE ON "customer"',
    'INSERT ON "auditLog"',
  ]) {
    db.db.exec(`CREATE TRIGGER "broken" BEFORE ${at} BEGIN SELECT RAISE(ABORT, '障害'); END`);
    await assert.rejects(merge(db), /障害/, at);
    db.db.exec('DROP TRIGGER "broken"');
    assert.deepEqual(all(db), before, at);
  }
  assert.equal(await merge(db), true);
});

// ---------- 自分では消せない人を、運営が消す（docs/operations.md「情報を消してほしいと頼まれたとき」） ----------

const GUIDE = readFileSync(new URL("../docs/operations.md", import.meta.url), "utf8");
/** 手順書の、start で始まる文を、番号を id にして流し、出た番号を返す */
function follow({ db }: Db, start: string, id: string) {
  const found = GUIDE.split("\n").find((line) => line.includes(`--command "${start} WHERE id = '<`));
  const sql = found?.match(/--command "([^"]+)"$/)?.[1]?.replace(/<[^>']+の番号>/, id);
  return db
    .prepare(sql ?? assert.fail(`${start} の文が無い`))
    .all()
    .map((row) => row["id"]);
}
/** 手順の文は、流したときの時刻で決めるので、前と先のどちらも、十分に離す */
const [PAST, FUTURE] = ["2020-01-03", "2999-01-04"];
/** お客さん who の、date の予約を足す。名前のほかに、人の情報が入る列は、すべて埋める */
function putBooking({ db }: Db, who: string, date: string, over: { courtId?: string; tenantId?: string } = {}) {
  const { courtId = "A", tenantId = "t1" } = over;
  const { startAt, endAt } = span(h(10), h(11), date);
  const id = `${who}/${date}`;
  db.prepare(
    `INSERT INTO "booking" ("id", "tenantId", "courtId", "customerId", "startAt", "endAt", "kind", "price", "fees", "teamName",
       "showName", "memo", "code", "status", "shareKey", "createdAt", "remindedAt", "guestMark")
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'general', 8000, '[]', 'FC ' || ?4, 1, '電話で受けた', ?1, 'booked', ?1, ?5, ?5, 123)`,
  ).run(id, tenantId, courtId, who, startAt.toISOString(), endAt.toISOString());
}
/** お客さん who の、date のイベントへの申し込みを足す */
async function putEntryOn(db: Db, who: string, date: string, courtId = "C") {
  const times = [{ ...span(h(19), h(21), date), detail: "" }];
  putEntry(db.db, (await db.events.add("t1", event({ times, courtIds: [courtId] }), STAFF)) ?? assert.fail(), who);
}

test("手順の文で、会員でないお客さんを消すと、退会したときと同じものだけが残る。もう一度流しても、何も変わらない", async () => {
  /** 予約・申し込み・キャンセル待ちのある人 gone。userId があれば会員の行 */
  const seed = async (userId: string | null) => {
    const db = facilityDb();
    db.addUser("u1", "taro@example.jp");
    const known = { memberUntil: "2020-03-31", note: "角を好む", caution: "大声" };
    putCustomer(db.db, "gone", { ...known, userId, email: "taro@example.jp" });
    putBooking(db, "gone", PAST);
    await putEntryOn(db, "gone", PAST);
    putWait(db.db, await open(db, 15), "gone");
    putCustomer(db.db, "other", { ...known, email: "jiro@example.jp" });
    putBooking(db, "other", PAST, { courtId: "B" });
    return db;
  };
  /** 残ったもの。イベントの ID は、流すたびに変わるので除く */
  const kept = ({ db }: Db) =>
    ["customer", "booking", "eventEntry", "eventWait"].map((table) =>
      db
        .prepare(`SELECT * FROM "${table}"`)
        .all()
        .map((row) => (table === "eventEntry" ? { ...row, id: "", code: "", eventId: "" } : row)),
    );
  const db = await seed(null);
  assert.deepEqual(follow(db, "SELECT id FROM customer", "gone"), ["gone"]);
  assert.deepEqual(follow(db, "DELETE FROM customer", "gone"), ["gone"]);
  const [row] = db.db.prepare(`SELECT * FROM "booking" WHERE "customerId" = 'nobody:t1'`).all();
  assert.deepEqual(
    [row?.["teamName"], row?.["memo"], row?.["shareKey"], row?.["remindedAt"], row?.["guestMark"], row?.["price"]],
    ["", "", null, null, null, 8000],
  );
  const after = all(db);
  for (const start of ["SELECT id FROM customer", "DELETE FROM customer"])
    assert.deepEqual(follow(db, start, "gone"), []);
  assert.deepEqual(all(db), after);
  const left = await seed("u1");
  left.db.exec(`DELETE FROM "user" WHERE "id" = 'u1'`);
  assert.deepEqual(kept(db), kept(left));
});

test("手順の文で、利用停止中の会員を消すと、スタッフが同じアドレスで入れた行も消え、予約は、だれのものか分からない形で残る", async () => {
  const db = facilityDb();
  db.addUser("u1", "taro@example.jp");
  db.db.exec(`UPDATE "user" SET "banned" = 1, "banReason" = '2026-12-20 迷惑行為'`);
  putCustomer(db.db, "mine", { userId: "u1", email: "taro@example.jp" });
  putCustomer(db.db, "same", { tenantId: "t2", email: "taro@example.jp" });
  putBooking(db, "mine", PAST);
  putBooking(db, "same", PAST, { courtId: "Z", tenantId: "t2" });
  assert.deepEqual(follow(db, "SELECT id FROM user", "u1"), ["u1"]);
  assert.deepEqual(follow(db, "DELETE FROM user", "u1"), ["u1"]);
  assert.deepEqual(db.rows("user"), []);
  assert.deepEqual(db.rows("booking", "customerId", "teamName", "memo", "price"), [
    ["nobody:t1", "", "", 8000],
    ["nobody:t2", "", "", 8000],
  ]);
  assert.deepEqual(db.rows("customer", "id", "name", "phone", "email"), [
    ["nobody:t1", "", "", null],
    ["nobody:t2", "", "", null],
  ]);
});

test("手順の文は、これからの予約か申し込みがある人・停止していない会員・違う番号・だれでもない行では、1 件も返さず、何も変えない", async () => {
  const db = facilityDb();
  for (const id of ["free", "booked", "entered", "same", "member"]) db.addUser(id, `${id}@example.jp`);
  db.db.exec(`UPDATE "user" SET "banned" = 1 WHERE "id" <> 'free'`);
  putCustomer(db.db, "of-free", { userId: "free", email: "free@example.jp" });
  // どちらにも、これからのものがある。会員の番号なら、スタッフが同じアドレスで入れただけの行も見る
  for (const id of ["booked", "entered"]) putCustomer(db.db, `of-${id}`, { userId: id, email: `${id}@example.jp` });
  putCustomer(db.db, "of-same", { tenantId: "t2", email: "same@example.jp" });
  for (const id of ["guest-booked", "guest-entered", "erased"]) putCustomer(db.db, id);
  putBooking(db, "of-booked", FUTURE);
  putBooking(db, "guest-booked", FUTURE, { courtId: "B" });
  putBooking(db, "of-same", FUTURE, { courtId: "Z", tenantId: "t2" });
  await putEntryOn(db, "of-entered", FUTURE);
  await putEntryOn(db, "guest-entered", FUTURE, "B");
  putBooking(db, "erased", PAST);
  db.db.exec(`DELETE FROM "customer" WHERE "id" = 'erased'`);
  const before = all(db);
  for (const [table, ids] of [
    ["customer", ["guest-booked", "guest-entered", "of-free", "nobody:t1", "erased", "free"]],
    ["user", ["free", "booked", "entered", "same", "of-booked", "none"]],
  ] as const)
    for (const id of ids)
      for (const start of [`SELECT id FROM ${table}`, `DELETE FROM ${table}`])
        assert.deepEqual([follow(db, start, id), all(db)], [[], before], `${start} ${id}`);
  // 取り消せば、消せる
  db.db.exec(`UPDATE "booking" SET "status" = 'canceled'; UPDATE "eventEntry" SET "status" = 'canceled'`);
  for (const id of ["guest-booked", "guest-entered"]) assert.deepEqual(follow(db, "DELETE FROM customer", id), [id]);
  for (const id of ["booked", "entered", "same"]) assert.deepEqual(follow(db, "DELETE FROM user", id), [id]);
});

/** 手順書の、語 word を含むコマンドの文に、番号を入れて流す */
function look({ db }: Db, word: string, id: string) {
  const line = GUIDE.split("\n").find((text) => text.includes("--command") && text.includes(word));
  const sql = line?.match(/--command "([^"]+)"$/)?.[1] ?? assert.fail(`${word} の文が無い`);
  return db.prepare(sql.replaceAll(/<[^>']*番号>/g, id)).all();
}

test("手順の文で、受付番号（メールと同じ、空白の入った形でも）かお客さんの番号から引くと、その人の、同じアドレスの行だけが、どの施設のものも、アドレスと一緒に出る", async () => {
  const db = facilityDb();
  putCustomer(db.db, "a", { email: "taro@example.jp" });
  putCustomer(db.db, "a2", { tenantId: "t2", email: "taro@example.jp" });
  putCustomer(db.db, "b", { email: "jiro@example.jp" });
  for (const id of ["none", "none2"]) putCustomer(db.db, id);
  putBooking(db, "a", PAST);
  putBooking(db, "none", PAST, { courtId: "B" });
  await putEntryOn(db, "b", PAST);
  db.db.exec(
    `UPDATE "booking" SET "code" = '12345678' WHERE "customerId" = 'a'; UPDATE "eventEntry" SET "code" = '87654321'`,
  );
  const found = (number: string) =>
    look(db, "<受付番号", number)
      .map((row) => [row["id"], row["email"] ?? "null"].join(" "))
      .sort();
  const taro = ["a taro@example.jp", "a2 taro@example.jp"];
  for (const number of ["12345678", codeText("12345678"), "a", "a2"]) assert.deepEqual(found(number), taro, number);
  assert.deepEqual(
    [found(codeText("87654321")), found("none"), found("違う")],
    [["b jiro@example.jp"], ["none null"], []],
  );
});

test("手順の文で、会員の番号から、予約と申し込みの施設・日本時間の日時・状態が出る。スタッフが同じアドレスで入れたものも出て、ほかの人のものは出ない", async () => {
  const db = facilityDb();
  db.addUser("u1", "taro@example.jp");
  putCustomer(db.db, "mine", { userId: "u1", email: "taro@example.jp" });
  putCustomer(db.db, "same", { tenantId: "t2", email: "taro@example.jp" });
  putCustomer(db.db, "other", { email: "jiro@example.jp" });
  await putEntryOn(db, "mine", PAST);
  putBooking(db, "same", FUTURE, { courtId: "Z", tenantId: "t2" });
  putBooking(db, "other", PAST);
  const names = new Map(db.rows("tenant", "id", "name").map(([id, name]) => [id, name]));
  assert.deepEqual(
    look(db, "WITH mine", "u1").map((row) => Object.values(row)),
    [
      [names.get("t2"), "booked", `${FUTURE} 10:00`, `${FUTURE} 11:00`],
      [names.get("t1"), "booked", `${PAST} 19:00`, `${PAST} 21:00`],
    ],
  );
  assert.deepEqual(look(db, "WITH mine", "none"), []);
});
