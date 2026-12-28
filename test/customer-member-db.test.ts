// スタッフが登録するお客さんと、施設のメンバー（src/infra/db/customers.ts、migrations/0005_booking.sql）。
// 決まりは docs/booking-staff.md「お客さんとメンバー」
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CustomerContent } from "../src/domain/customer.ts";
import type { Booker, Customer } from "../src/infra/db/customers.ts";
import { booked, booking, facilityDb, h, log, noMail, span, STAFF, time } from "./booking.ts";

const NOW = new Date("2026-12-23T05:30:00.000Z");
const UNTIL = "2027-03-31";
const TARO = { name: "山田 太郎", phone: "09000000001" };
const EMAIL = "taro@example.jp";
const MEMBER: CustomerContent = { ...TARO, email: EMAIL, memberUntil: UNTIL };
type Db = ReturnType<typeof facilityDb>;
/** at 分後に、お客さんを足す */
const add = ({ customers }: Db, v: Partial<CustomerContent> = {}, at = 0, tenantId = "t1") =>
  customers.add(tenantId, { ...MEMBER, ...v }, STAFF, new Date(NOW.getTime() + at * 60_000));
const added = async (...v: Parameters<typeof add>) => (await add(...v)) ?? assert.fail("足せない");
/** at 分後に、スタッフが start 時から 1 時間の予約を入れる */
const enter = (
  { bookings }: Db,
  start: number,
  customer: Customer,
  over: Partial<Parameters<typeof booking>[0]> = {},
  at = 0,
) =>
  bookings.add(
    "t1",
    booking({ ...span(h(start), h(start + 1)), customer, ...over }),
    log(),
    noMail,
    new Date(NOW.getTime() + at * 60_000),
  );
/** at 分後に、お客さんがネットで、start 時から 1 時間の予約を入れる */
const reserve = (
  { bookings }: Db,
  start: number,
  customer: Customer & Booker,
  at = 0,
  over: Partial<Parameters<typeof booking>[0]> = {},
) =>
  bookings.reserve(
    "t1",
    { ...booking({ ...span(h(start), h(start + 1)), ...over }), customer },
    { actor: { type: "guest", id: "", device: "" } },
    noMail,
    new Date(NOW.getTime() + at * 60_000),
  );
const audit = ({ rows }: Db) =>
  rows("auditLog", "actorId", "action", "targetId", "detail").map((row) => row.map(String).join(" / "));
/** スタッフが v の人の予約を入れるときか、会員の番号（userId。会員でなければ null）があれば、本人がネットで予約するときの、メンバーの期限 */
const memberOf = async ({ customers }: Db, { userId, ...v }: Customer) =>
  (await (userId === undefined ? customers.match("t1", v) : customers.own("t1", { userId, email: v.email })))
    ?.memberUntil;

test("窓口で登録したメンバーの予約は、電話でも、登録なしでも、会員でも、同じ人の行に入り、メンバーの期限が分かる", async () => {
  const db = facilityDb();
  const id = await added(db);
  const user = db.addUser("u1", EMAIL);
  const phone = { ...TARO, email: null };
  const guest = { ...TARO, email: EMAIL, userId: null };
  for (const v of [phone, { ...TARO, email: EMAIL }, guest, { ...TARO, ...user }])
    assert.equal(await memberOf(db, v), UNTIL, JSON.stringify(v));
  // ネットでは、名乗った名前と電話番号ではなく、確かめたアドレスで見分ける
  assert.equal(await memberOf(db, { name: "", phone: "", email: EMAIL, userId: null }), UNTIL);
  for (const v of [
    { ...TARO, email: "other@example.jp", userId: null },
    { ...TARO, email: null, userId: "u2" },
  ])
    assert.equal(await memberOf(db, v), undefined, `${v.email} では、名前と電話番号が同じでも、別の人`);

  await enter(db, 10, phone);
  await reserve(db, 11, guest);
  await reserve(db, 12, { ...TARO, ...user });
  await enter(db, 13, phone);
  assert.deepEqual(db.rows("customer", "id", "userId", "email", "memberUntil"), [[id, "u1", EMAIL, UNTIL]]);
  assert.deepEqual(new Set(db.rows("booking", "customerId").flat()), new Set([id]));
  assert.equal(await db.ownBookings.ahead("t1", user, NOW), 4, "電話で取った予約も、本人の一覧に出る");
});

test("電話の予約は、電話番号と名前の両方が同じメンバーのものになる。聞いたアドレスが違えば、別の人にする", async () => {
  const db = facilityDb();
  await added(db);
  for (const name of [TARO.name, "山田太郎", "山 田 太 郎"])
    assert.equal(await memberOf(db, { ...TARO, name, email: null }), UNTIL, `${name}（空白によらない）`);
  for (const v of [
    { ...TARO, name: "山田 花子", email: null },
    { ...TARO, phone: "09000000002", email: null },
    { ...TARO, email: "other@example.jp" },
  ])
    assert.equal(await memberOf(db, v), undefined, JSON.stringify(v));
  assert.equal(await db.customers.match("t2", { ...TARO, email: null }), null, "ほかの施設");

  // メンバーでない人の行には、アドレスを聞いていなければ入れない（ネットで名乗っただけかもしれない）
  const visitor = facilityDb();
  await reserve(visitor, 10, { ...TARO, email: EMAIL, userId: null });
  assert.equal(await visitor.customers.match("t1", { ...TARO, email: null }), null);
  // 同じ名前と電話番号の人が何人かいれば、どちらが先に入った行でも、メンバーの行にする
  await enter(visitor, 11, { ...TARO, email: null });
  assert.equal(await memberOf(visitor, { ...TARO, email: null }), null);
  for (const isMember of ['"email" IS NOT NULL', '"email" IS NULL']) {
    visitor.db.exec(`UPDATE "customer" SET "memberUntil" = iif(${isMember}, '${UNTIL}', NULL)`);
    assert.equal(await memberOf(visitor, { ...TARO, email: null }), UNTIL, isMember);
  }
});

test("メンバーの名前と電話番号は、ネットの予約では変わらない。ほかの人を名乗っても、その人が電話で取った予約は見えない", async () => {
  const JIRO = { name: "佐藤 次郎", phone: "09000000002" };
  // 期限が切れていても同じ
  for (const memberUntil of [UNTIL, "2026-01-31"])
    for (const isUser of [true, false]) {
      const db = facilityDb();
      const id = await added(db, { memberUntil });
      const booker = isUser ? db.addUser("u1", EMAIL) : { userId: null, email: EMAIL };
      const contact = () => db.rows("customer", "id", "name", "phone")[0];
      assert.ok(await reserve(db, 10, { ...JIRO, ...booker }));
      assert.deepEqual(contact(), [id, TARO.name, TARO.phone]);
      await enter(db, 11, { ...JIRO, email: null });
      assert.equal(await db.ownBookings.ahead("t1", booker, NOW), 1);
      // 施設が本人に聞き直したものには変わる
      await enter(db, 12, { ...JIRO, email: EMAIL });
      assert.deepEqual(contact(), [id, JIRO.name, JIRO.phone]);
    }
});

test("アドレスを聞いていないメンバーが、電話でアドレスを伝えて予約すると、その行にアドレスが入る", async () => {
  const db = facilityDb();
  const id = await added(db, { email: null });
  await enter(db, 10, { ...TARO, email: EMAIL });
  assert.deepEqual(db.rows("customer", "id", "email", "memberUntil"), [[id, EMAIL, UNTIL]]);
});

test("電話番号から名前を引くと、予約がまだ無い、登録しただけのお客さんも見つかる。何人かいれば、新しいほうにする", async () => {
  const db = facilityDb();
  const latest = () => db.customers.latest("t1", TARO.phone);
  assert.equal(await latest(), null);
  await added(db);
  assert.deepEqual(await latest(), { name: TARO.name, teamName: "" });
  await enter(db, 10, { ...TARO, name: "山田 花子", email: null }, { teamName: "はとば" }, 1);
  assert.deepEqual(await latest(), { name: "山田 花子", teamName: "はとば" });
  await added(db, { name: "山田 次郎", email: "jiro@example.jp" }, 2);
  assert.deepEqual(await latest(), { name: "山田 次郎", teamName: "" });
  await enter(db, 11, MEMBER, { teamName: "みなと" }, 3);
  assert.deepEqual(await latest(), { name: TARO.name, teamName: "みなと" });
  assert.equal(await db.customers.latest("t2", TARO.phone), null, "ほかの施設");
});

test("電話番号から名前を引くときは、スタッフが登録したか直した人を、ネットで名乗っただけの人より先にする", async () => {
  const db = facilityDb();
  const latest = async () => (await db.customers.latest("t1", TARO.phone))?.name;
  const web = (name: string) => ({ name, phone: TARO.phone, email: `${name}@example.jp`, userId: null });
  await reserve(db, 10, web("jiro"));
  assert.equal(await latest(), "jiro", "ほかにいなければ、名乗っただけの人");
  await added(db, {}, 1);
  await reserve(db, 11, web("hanako"), 2);
  assert.equal(await latest(), TARO.name);
  // メンバーが、違う名前と電話番号で予約しても、登録した行は変わらず、スタッフが聞いた人のまま
  await reserve(db, 12, { name: "saburo", phone: "09000000002", email: EMAIL, userId: null }, 3);
  await reserve(db, 13, web("hanako"), 4);
  assert.equal(await latest(), TARO.name);
  // ネットで予約した人も、スタッフが確かめて直せば、聞いた人になる
  const hanako = (await db.customers.registered("t1", { ...MEMBER, ...web("hanako") })) ?? assert.fail();
  assert.equal(await db.customers.change("t1", hanako, { ...hanako, name: "山田 花子" }, STAFF), true);
  assert.equal(await latest(), "山田 花子");
});

test("前の予約がチーム名を出さないものかは、同じ人の、チーム名のある、いちばん新しい予約で分かる", async () => {
  const db = facilityDb();
  const hides = (teamName = "みなと", over: Partial<Customer> = {}, tenantId = "t1") =>
    db.customers.hidesTeam(tenantId, { ...TARO, email: null, teamName, ...over });
  assert.equal(await hides(), false, "予約が無い");
  let start = 9;
  for (const [teamName, showName, minato, hatoba] of [
    ["みなと", false, true, true],
    // チーム名の無い予約は、出すものになっていても、見ない
    ["", true, true, true],
    // 同じチーム名の予約があれば、それだけを見る
    ["はとば", true, true, false],
    ["みな と", true, false, false],
    ["はとば", false, false, true],
  ] as const) {
    await enter(db, start, { ...TARO, email: EMAIL }, { teamName, showName }, start++);
    assert.deepEqual([await hides(), await hides("はとば")], [minato, hatoba], `${teamName} ${showName}`);
  }
  assert.equal(await hides("うみかぜ"), true, "はじめてのチーム名なら、いちばん新しい予約のとおり");
  // 全角と半角、大文字と小文字だけが違うものは、同じチーム名とする
  await enter(db, start, { ...TARO, email: EMAIL }, { teamName: "はとばFC", showName: true }, start++);
  await enter(db, start, { ...TARO, email: EMAIL }, { teamName: "はとばＦＣ", showName: false }, start++);
  await enter(db, start, { ...TARO, email: EMAIL }, { teamName: "みなと", showName: true }, start++);
  assert.deepEqual([await hides("はとばFC"), await hides("はとば fc"), await hides()], [true, true, false]);
  const moved = { phone: "09099999999", name: "山田" };
  assert.equal(await hides("はとば", moved), false, "ほかの番号");
  assert.equal(await hides("はとばFC", { ...moved, email: EMAIL }), true, "番号が変わっても、アドレスが同じ");
  assert.equal(await hides("はとば", {}, "t2"), false, "ほかの施設");
});

test("毎週の予約は、1 回でもチーム名を出していなければ、出さない予約とする", async () => {
  const db = facilityDb();
  const customer = { ...TARO, email: null };
  const times = ["2026-12-25", "2027-01-01", "2027-01-08"].map((date) => time(span(h(9), h(10), date)));
  await db.bookings.add("t1", { ...booking({ customer, teamName: "みなと" }), times }, log(), noMail, NOW);
  const hides = () => db.customers.hidesTeam("t1", { ...customer, teamName: "みなと" });
  assert.equal(await hides(), false);
  for (const [id] of db.rows("booking", "id")) {
    await db.bookings.showName("t1", String(id), "");
    assert.equal(await hides(), true);
    await db.bookings.showName("t1", String(id), "みなと");
  }
});

test("1 つの番号を何人かで使っていれば、名前かチーム名（どちらも、空白の違いは見ない）が同じ人の予約で決まる。それでも何人かいて、1 人でも出していなければ、出さない", async () => {
  const db = facilityDb();
  const web = (name: string, teamName: string, showName: boolean, at: number) =>
    reserve(db, 9 + at, { name, phone: TARO.phone, email: `${at}@example.jp`, userId: null }, at, {
      teamName,
      showName,
    });
  const hides = (name: string, teamName: string) =>
    db.customers.hidesTeam("t1", { name, teamName, phone: TARO.phone, email: null });
  await web("山田 太郎", "みなと", false, 1);
  await web("山田 花子", "はとば", true, 2);
  for (const [name, teamName, expected] of [
    ["山田 太郎", "", true],
    ["山田　太郎", "うみかぜ", true],
    ["山田 花子", "", false],
    ["山田花子", "うみかぜ", false],
    ["山田 次郎", "み なと", true],
    ["山田 次郎", "は とば", false],
    // 名前は花子さん、チーム名は太郎さんのもの
    ["山田 花子", "みなと", true],
    ["山田 次郎", "うみかぜ", true],
  ] as const)
    assert.equal(await hides(name, teamName), expected, `${name} ${teamName}`);
});

test("お客さんは、名前・電話番号・メールアドレスの一部で探せる。予約の数と、いちばん新しい予約のチーム名とメモも分かる", async () => {
  const db = facilityDb();
  await added(db, { name: "Kato Ken", phone: "0312345678", email: "ken@example.jp", memberUntil: UNTIL });
  await added(db, {}, 1);
  await added(db, { name: "ほかの施設", email: "other@example.jp" }, 2, "t2");
  const first = (await enter(db, 10, MEMBER, { teamName: "はとば", memo: "ビブスを貸す" }, 3)) ?? assert.fail();
  await enter(db, 11, MEMBER, { teamName: "みなと" }, 4);
  await enter(db, 12, { name: "佐藤 花子", phone: "09000000002", email: null }, { memo: "はじめて" }, 5);
  const found = async (name: string, phone: string | null = null, email = name) =>
    (await db.customers.search("t1", { name, phone, email })).people.map((v) => v.name);
  assert.deepEqual(await db.customers.search("t1", { name: "太郎", phone: null, email: "太郎" }), {
    total: 1,
    people: [
      {
        id: String(db.rows("customer", "id")[1]?.[0]),
        ...TARO,
        memberUntil: UNTIL,
        count: 2,
        teamName: "みなと",
        memo: "",
        total: 1,
      },
    ],
  });
  assert.deepEqual(await found(""), ["佐藤 花子", TARO.name, "Kato Ken"], "新しく予約したか、登録された順");
  await enter(db, 13, { name: "Kato Ken", phone: "0312345678", email: "ken@example.jp" }, {}, 6);
  assert.deepEqual(await found(""), ["Kato Ken", "佐藤 花子", TARO.name], "前からのお客さんも、予約すると先頭になる");
  assert.deepEqual(await found("山田太"), [TARO.name], "空白によらない");
  assert.deepEqual(await found("katok"), ["Kato Ken"], "大文字と小文字によらない");
  assert.deepEqual(await found("KATO"), ["Kato Ken"]);
  assert.deepEqual(await found("3456", "3456"), ["Kato Ken"], "電話番号の途中");
  assert.deepEqual(await found("n@example"), ["Kato Ken"], "メールアドレスの途中");
  assert.deepEqual(await found("%"), []);
  assert.deepEqual(await found("ほか"), []);

  await db.bookings.cancel("t1", booked(first), 0, log(), null);
  const [taro] = (await db.customers.search("t1", { name: "太郎", phone: null, email: "太郎" })).people;
  assert.deepEqual([taro?.count, taro?.teamName], [1, "みなと"], "取り消した予約は、数えない");
});

test("1 人のお客さんの予約を、利用日の新しい順に引ける。取り消したものも出る。ほかの人のものは出ない", async () => {
  const db = facilityDb();
  const id = await added(db);
  const canceled = (await enter(db, 12, MEMBER)) ?? assert.fail();
  await enter(db, 14, MEMBER);
  await enter(db, 10, MEMBER);
  await enter(db, 11, { name: "佐藤 花子", phone: "09000000002", email: null });
  await db.bookings.cancel("t1", booked(canceled), 0, log(), null);
  const found = (await db.bookings.ofCustomer("t1", id)).map((v) => [v.startAt.getUTCHours() + 9, v.status, v.name]);
  assert.deepEqual(found, [
    [14, "booked", TARO.name],
    [12, "canceled", TARO.name],
    [10, "booked", TARO.name],
  ]);
  assert.equal((await db.bookings.find("t1", canceled))?.memberUntil, UNTIL);
  assert.deepEqual(await db.bookings.ofCustomer("t2", id), [], "ほかの施設");
});

test("お客さんの一覧は、50 人ずつ引いて、全体の人数も返す", async () => {
  const db = facilityDb();
  for (let i = 0; i < 52; i++) await added(db, { phone: `0900000${1000 + i}`, email: null }, i);
  await added(db, {}, 0, "t2");
  const page = async (at?: number) => {
    const { total, people } = await db.customers.search("t1", { name: "", phone: null, email: "" }, null, at);
    return [total, people.length, people[0]?.phone, people.at(-1)?.phone];
  };
  assert.deepEqual(await page(), [52, 50, "09000001051", "09000001002"]);
  assert.deepEqual(await page(2), [52, 2, "09000001001", "09000001000"]);
  assert.deepEqual(await page(3), [0, 0, undefined, undefined], "だれもいないページでは、人数も分からない");
});

test("お客さんを足すと、操作の記録に残る。メンバーの期限を付けたら、そのことも残る。名前と連絡先は残さない", async () => {
  const db = facilityDb();
  const id = await added(db);
  assert.deepEqual(db.rows("customer", "id", "tenantId", "userId", "email", "name", "phone", "memberUntil"), [
    [id, "t1", null, EMAIL, TARO.name, TARO.phone, UNTIL],
  ]);
  const visitor = await added(db, { name: "佐藤 花子", email: null, memberUntil: null });
  assert.deepEqual(audit(db), [
    `s1 / customer.create / ${id} / null`,
    `s1 / customer.change_member / ${id} / なし → 2027年3月31日`,
    `s1 / customer.create / ${visitor} / null`,
  ]);
});

test("同じアドレスの人と、電話番号と名前が同じ人は、2 人めとして足せない。どちらのアドレスも分かっていて違えば、足せる", async () => {
  const db = facilityDb();
  await reserve(db, 10, { ...TARO, email: EMAIL, userId: null });
  const before = audit(db);
  const same = [{ name: "佐藤 花子", phone: "09000000009" }, {}, { email: null }, { email: null, name: "山田太郎" }];
  for (const v of same) {
    assert.equal(await add(db, v), null, JSON.stringify(v));
    assert.equal((await db.customers.registered("t1", { ...MEMBER, ...v }))?.email, EMAIL);
  }
  assert.deepEqual([db.rows("customer").length, audit(db)], [1, before], "足さなければ、記録もしない");
  const others = [
    { email: "other@example.jp" },
    { email: null, name: "佐藤 花子" },
    { email: null, phone: "09000000009" },
  ];
  for (const v of others) {
    assert.equal(await db.customers.registered("t1", { ...MEMBER, ...v }), null, JSON.stringify(v));
    await added(db, v);
  }
  await added(db, {}, 0, "t2");
  // アドレスが同じ人を、電話番号と名前が同じ人より先に出す
  const both = { ...MEMBER, name: "佐藤 花子" };
  assert.equal((await db.customers.registered("t1", both))?.email, EMAIL);
});

test("お客さんを直すと、変えた所の名前と、メンバーの期限の前と後が、操作の記録に残る", async () => {
  const db = facilityDb();
  const id = await added(db, { memberUntil: null });
  const now = async () => (await db.customers.find("t1", id)) ?? assert.fail();
  const change = async (over: Partial<CustomerContent>) => {
    const before = await now();
    return db.customers.change("t1", before, { ...before, ...over }, STAFF);
  };
  assert.equal(await change({ name: "山田 タロウ", phone: "0312345678" }), true);
  assert.equal(await change({ memberUntil: UNTIL }), true);
  assert.equal(await change({ email: null, memberUntil: "2028-03-31" }), true);
  assert.equal(await change({ memberUntil: null }), true);
  assert.deepEqual(await now(), {
    id,
    name: "山田 タロウ",
    phone: "0312345678",
    email: null,
    memberUntil: null,
    userId: null,
    note: "",
    caution: "",
    ownsEmail: false,
  });
  assert.deepEqual(audit(db).slice(1), [
    `s1 / customer.change / ${id} / 名前、電話番号`,
    `s1 / customer.change_member / ${id} / なし → 2027年3月31日`,
    `s1 / customer.change / ${id} / メールアドレス`,
    `s1 / customer.change_member / ${id} / 2027年3月31日 → 2028年3月31日`,
    `s1 / customer.change_member / ${id} / 2028年3月31日 → なし`,
  ]);
});

test("メモと注意を書くと、どちらを変えたかだけが、操作の記録に残る。見ていたものから変わった人・ほかの施設の人・退会した人には、何もしない", async () => {
  const db = facilityDb();
  const id = await added(db);
  await added(db, { name: "佐藤 花子", email: "hanako@example.jp" });
  const saved = () => db.rows("customer", "name", "note", "caution");
  const empty = { id, note: "", caution: "" };
  const both = { note: "角を好む\n靴は 27 cm", caution: "大声の苦情あり" };
  assert.equal(await db.customers.changeNote("t2", empty, both, STAFF), false);
  assert.equal(await db.customers.changeNote("t1", empty, both, STAFF), true);
  assert.equal(await db.customers.changeNote("t1", empty, { ...both, note: "x" }, STAFF), false);
  assert.equal(await db.customers.changeNote("t1", { ...both, id }, { ...both, caution: "" }, STAFF), true);
  assert.equal(await db.customers.changeNote("t1", { ...both, id }, both, STAFF), false);
  assert.deepEqual(saved(), [
    [TARO.name, both.note, ""],
    ["佐藤 花子", "", ""],
  ]);
  assert.deepEqual(audit(db).slice(-2), [
    `s1 / customer.change / ${id} / メモ、注意`,
    `s1 / customer.change / ${id} / 注意`,
  ]);
  // 退会した人の行には、書き戻さない
  db.db.prepare(`UPDATE "customer" SET "name" = '', "note" = '' WHERE "id" = ?`).run(id);
  assert.equal(await db.customers.changeNote("t1", empty, both, STAFF), false);
  assert.deepEqual(saved()[0], ["", "", ""]);
  assert.equal(audit(db).filter((row) => row.includes("customer.change")).length, 2 + 2);
});

test("見ている間に変わったお客さんと、ほかの人と同じアドレスへの変更と、ほかの施設からの変更は、何もしない", async () => {
  const db = facilityDb();
  const id = await added(db);
  await added(db, { name: "佐藤 花子", email: "hanako@example.jp" });
  const seen = (await db.customers.find("t1", id)) ?? assert.fail();
  const before = audit(db);
  const after = { ...MEMBER, name: "山田 次郎" };
  assert.equal(await db.customers.change("t1", seen, { ...after, email: "hanako@example.jp" }, STAFF), false);
  assert.equal(await db.customers.change("t2", seen, after, STAFF), false);
  assert.equal(await db.customers.find("t2", id), null);
  // 本人がネットで予約して、電話番号が変わったか、会員と結ばれた
  for (const [column, value] of [
    ["phone", "09000000009"],
    ["userId", "u1"],
  ]) {
    if (column === "userId") db.addUser("u1", EMAIL);
    db.db.prepare(`UPDATE "customer" SET "${column}" = ? WHERE "id" = ?`).run(value ?? "", id);
    assert.equal(await db.customers.change("t1", seen, after, STAFF), false, column);
    db.db.prepare(`UPDATE "customer" SET "phone" = ?, "userId" = NULL WHERE "id" = ?`).run(TARO.phone, id);
  }
  assert.deepEqual(audit(db), before);
  assert.equal(await db.customers.change("t1", seen, after, STAFF), true);
});

test("登録なしで予約した人が会員になったら、そのアドレスは、スタッフには変えられない（予約が、別の人のものになる）", async () => {
  const db = facilityDb();
  const GUEST = { ...TARO, email: EMAIL, userId: null };
  assert.ok(await reserve(db, 10, GUEST));
  const id = (await db.customers.own("t1", GUEST))?.id ?? assert.fail();
  const now = async () => (await db.customers.find("t1", id)) ?? assert.fail();
  const change = async (over: Partial<CustomerContent>, seen?: Awaited<ReturnType<typeof now>>) => {
    const before = seen ?? (await now());
    return db.customers.change("t1", before, { ...before, ...over }, STAFF);
  };
  // 会員でない人のアドレスは、本人が変えられる画面が無いので、頼まれたスタッフが変える
  assert.equal((await now()).ownsEmail, false);
  assert.equal(await change({ name: "山田 タロウ" }), true);
  const seen = await now();
  db.addUser("u1", EMAIL);
  db.db.exec(`UPDATE "user" SET "emailVerified" = 0`);
  assert.equal((await now()).ownsEmail, false, "まだ確かめていない人は、本人と限らない");
  db.db.exec(`UPDATE "user" SET "emailVerified" = 1`);
  assert.equal((await now()).ownsEmail, true);
  for (const email of ["other@example.jp", null]) {
    assert.equal(await change({ email }), false);
    assert.equal(await change({ email }, seen), false, "画面を開いた後に、会員になった");
  }
  assert.equal(await change({ phone: "0312345678", memberUntil: UNTIL }), true, "ほかの所は直せる");
  assert.deepEqual(await now(), { ...seen, phone: "0312345678", memberUntil: UNTIL, ownsEmail: true });
});

test("登録なしで予約した後に会員になった人のアドレスは、スタッフがその人の予約を、少し違う名前で入れた後も、変えられない", async () => {
  const db = facilityDb();
  const GUEST = { ...TARO, email: EMAIL, userId: null };
  assert.ok(await reserve(db, 10, GUEST));
  db.addUser("u1", EMAIL);
  await enter(db, 12, { ...TARO, name: "山田太郎", email: EMAIL });
  const seen = (await db.customers.own("t1", GUEST)) ?? assert.fail();
  assert.equal(seen.name, "山田太郎");
  assert.equal((await db.customers.find("t1", seen.id))?.ownsEmail, true);
  assert.equal(await db.customers.change("t1", seen, { ...seen, email: "other@example.jp" }, STAFF), false);
  assert.equal((await db.ownBookings.upcoming({ userId: "u1", email: EMAIL }, NOW)).length, 2);
});

test("スタッフが入れただけのアドレスは、そのアドレスの会員がいても直せる（打ち間違えると、別の人に予約が見える）", async () => {
  const db = facilityDb();
  db.addUser("u1", EMAIL);
  db.addUser("u2", "hanako@example.jp");
  const hanako = { name: "佐藤 花子", phone: "0300000000", email: "hanako@example.jp" };
  await enter(db, 14, hanako);
  const entered = (await db.customers.match("t1", hanako)) ?? assert.fail();
  assert.equal(
    await db.customers.change("t1", entered, { ...entered, email: null }, STAFF),
    true,
    "電話の予約で入れた",
  );
  const id = await added(db, { memberUntil: null });
  await enter(db, 10, { ...TARO, email: EMAIL });
  const typed = (await db.customers.find("t1", id)) ?? assert.fail();
  assert.equal(typed.ownsEmail, false);
  assert.equal(await db.customers.change("t1", typed, { ...typed, email: "taro2@example.jp" }, STAFF), true);
  // 本人がネットで使っていたアドレスを直したら、直した先のアドレスは、まだだれも使っていない
  assert.ok(await reserve(db, 12, { ...TARO, email: "taro2@example.jp", userId: null }));
  const marks = () => db.rows("customer", "id", "email", "bySelf", "emailUsed").filter(([row]) => row === id);
  assert.deepEqual(marks(), [[id, "taro2@example.jp", 1, 1]]);
  const used = (await db.customers.find("t1", id)) ?? assert.fail();
  assert.equal(await db.customers.change("t1", used, { ...used, email: "taro3@example.jp" }, STAFF), true);
  assert.deepEqual(marks(), [[id, "taro3@example.jp", 0, 0]]);
});

test("退会すると、メンバーの期限も消える。施設の一覧に出ず、開けなくなる", async () => {
  const db = facilityDb();
  const id = await added(db);
  await reserve(db, 10, { ...TARO, ...db.addUser("u1", EMAIL) });
  db.db.exec(`DELETE FROM "user" WHERE "id" = 'u1'`);
  assert.deepEqual(db.rows("customer", "userId", "email", "name", "phone", "memberUntil"), [
    [null, null, "", "", null],
  ]);
  assert.deepEqual(await db.customers.search("t1", { name: "", phone: null, email: "" }), { total: 0, people: [] });
  assert.equal(await db.customers.find("t1", id), null);
});

test("会員がアドレスを変えて、2 つの行が 1 つになるときは、メンバーの期限が遅いほうの、名前・電話番号・期限と、スタッフが聞いたかを残す", async () => {
  const OTHER = { name: "窓口で登録した行", phone: "09000000002" };
  for (const [mine, other, contact, kept] of [
    [null, UNTIL, OTHER, UNTIL],
    [UNTIL, null, TARO, UNTIL],
    [UNTIL, "2027-04-30", OTHER, "2027-04-30"],
    [UNTIL, "2027-02-28", TARO, UNTIL],
    [null, null, TARO, null],
  ] as const) {
    const db = facilityDb();
    await reserve(db, 10, { ...TARO, ...db.addUser("u1", "old@example.jp") });
    db.db.prepare(`UPDATE "customer" SET "memberUntil" = ?`).run(mine);
    await add(db, { ...OTHER, memberUntil: other });
    await add(db, { memberUntil: "2030-01-01" }, 0, "t2");
    db.db.prepare(`UPDATE "user" SET "email" = ?`).run(EMAIL);
    assert.deepEqual(
      db.rows("customer", "tenantId", "userId", "email", "name", "phone", "byStaff", "memberUntil"),
      [
        ["t1", "u1", EMAIL, contact.name, contact.phone, Number(contact === OTHER), kept],
        ["t2", null, EMAIL, TARO.name, TARO.phone, 1, "2030-01-01"],
      ],
      `${mine} と ${other}`,
    );
  }
});

test("メンバーが登録なしで入れた予約は、会員になって、そのアドレスに変えた後も、自分で入れたもの。スタッフがアドレスを変えたら、新しい持ち主が入れたものではない", async () => {
  const db = facilityDb();
  const slot = { courtId: "A", ...span(h(10), h(11)) };
  const isOwn = async (who: Booker) => (await db.ownBookings.twin("t1", slot, who))?.isOwn;
  const guest = { userId: null, email: "new@example.jp" };
  // 窓口で、会員のアドレスで登録した行に、本人が登録なしで（別のアドレスで）入れた予約が、まとまる
  await added(db, { email: "old@example.jp" });
  await added(db, { email: guest.email });
  assert.ok(await reserve(db, 10, { ...TARO, ...guest }));
  assert.equal(await isOwn(guest), true);
  const user = db.addUser("u1", "old@example.jp");
  db.db.prepare(`UPDATE "user" SET "email" = ?`).run(guest.email);
  assert.deepEqual(db.rows("customer", "userId", "email", "emailUsed"), [["u1", guest.email, 0]]);
  assert.equal(await isOwn({ ...user, email: guest.email }), true);

  const other = facilityDb();
  const id = await added(other);
  assert.ok(await reserve(other, 10, { ...TARO, email: EMAIL, userId: null }));
  const before = (await other.customers.find("t1", id)) ?? assert.fail();
  assert.ok(await other.customers.change("t1", before, { ...before, email: "hanako@example.jp" }, STAFF));
  const hanako = { userId: null, email: "hanako@example.jp" };
  assert.equal((await other.ownBookings.twin("t1", slot, hanako))?.isOwn, false);
});

// ---------- 名簿から移ってきた、電話番号の無い人が、本人で番号を入れる ----------

const GUEST: Booker = { userId: null, email: EMAIL };
const SELF = { type: "guest", id: "", device: "iPhone の Safari" } as const;
/** 施設 t1 を公開して、電話番号の無いメンバー（山田 太郎）を取り込んだところ */
async function imported() {
  const db = facilityDb();
  db.db.exec(`UPDATE "facility" SET "slug" = "tenantId", "publishedAt" = 'x'`);
  await db.imports.add("t1", ["r"], [{ n: "2", ...MEMBER, phone: "" }], STAFF);
  const contacts = () => db.rows("customer", "id", "phone");
  /** who が、id の行に番号を入れる */
  const enters = (phone: string, who = GUEST, id = "r-2") => db.firstPhones.add(id, who, phone, SELF, NOW);
  return { ...db, contacts, enters };
}

test("本人が番号を入れられるのは、確かめたアドレスか会員の番号が同じ、番号が空の行だけ。もう番号のある行と、ほかの人の行は変わらない", async () => {
  const db = await imported();
  const { firstPhones, contacts, enters } = db;
  await db.imports.add("t1", ["r"], [{ n: "3", ...TARO, email: "jiro@example.jp", memberUntil: null }], STAFF);
  await db.imports.add(
    "t1",
    ["r"],
    [{ n: "4", ...TARO, phone: "", email: "aki@example.jp", memberUntil: null }],
    STAFF,
  );
  const before = contacts();
  await enters("09000000009", GUEST, "r-3");
  await enters("09000000009", GUEST, "r-4");
  await enters("09000000009", { userId: null, email: "jiro@example.jp" });
  await enters("09000000009", { userId: null, email: "jiro@example.jp" }, "r-3");
  assert.deepEqual(contacts(), before);
  assert.deepEqual(await firstPhones.find("t1", GUEST), { id: "r-2", skipped: false });
  assert.equal(await firstPhones.find("t2", GUEST), null, "ほかの施設");

  await enters("09000000002");
  assert.deepEqual(contacts(), [["r-2", "09000000002"], ...before.slice(1)]);
  assert.equal(await firstPhones.find("t1", GUEST), null);
  assert.deepEqual(audit(db).at(-1), " / customer.add_phone / r-2 / null");
  const records = audit(db).length;
  await enters("09000000003");
  assert.deepEqual(contacts()[0], ["r-2", "09000000002"], "2 回めは変えない");
  assert.equal(audit(db).length, records, "変えなければ、記録も残さない");
  // 会員の番号で結んだ行
  const user = db.addUser("u1", "aki@example.jp");
  db.db.exec(`UPDATE "customer" SET "userId" = 'u1' WHERE "id" = 'r-4'`);
  await enters("09000000004", { ...user, email: null }, "r-4");
  assert.deepEqual(contacts()[2], ["r-4", "09000000004"]);
});

test("本人が番号を入れるのと同時に、スタッフが番号を入れたら、スタッフの番号のまま。本人が先なら、スタッフは直せる", async () => {
  const db = await imported();
  const [first] = (await db.customers.search("t1", { name: "山田", phone: null, email: "" })).people;
  const row = (await db.customers.find("t1", first?.id ?? "")) ?? assert.fail("お客さんがいない");
  assert.equal(await db.customers.change("t1", row, { ...row, phone: "09000000001" }, STAFF), true);
  await db.enters("09000000002");
  assert.deepEqual(db.contacts(), [["r-2", "09000000001"]]);

  const late = await imported();
  const seen = (await late.customers.find("t1", "r-2")) ?? assert.fail("お客さんがいない");
  await late.enters("09000000002");
  assert.equal(
    await late.customers.change("t1", seen, { ...seen, phone: "09000000001" }, STAFF),
    false,
    "見直してもらう",
  );
  assert.deepEqual(late.contacts(), [["r-2", "09000000002"]]);
  const now = (await late.customers.find("t1", "r-2")) ?? assert.fail("お客さんがいない");
  assert.equal(await late.customers.change("t1", now, { ...now, phone: "09000000001" }, STAFF), true);
  assert.deepEqual(late.contacts(), [["r-2", "09000000001"]]);
});

test("本人が入れた番号と、登録してある名前で電話の予約をすると、メンバーの行に入る。ほかの人の番号を入れても、名前が違えば、その人の電話の予約は見えない", async () => {
  const db = await imported();
  await db.enters(TARO.phone);
  assert.equal(await memberOf(db, { ...TARO, email: null }), UNTIL);
  await enter(db, 10, { ...TARO, email: null });
  assert.equal(await db.ownBookings.ahead("t1", GUEST, NOW), 1);

  const other = await imported();
  const JIRO = { name: "佐藤 次郎", phone: "09000000002" };
  await other.enters(JIRO.phone);
  await enter(other, 10, { ...JIRO, email: null });
  assert.equal(await other.ownBookings.ahead("t1", GUEST, NOW), 0);
});

test("本人が入れた番号は、電話番号から名前を引くとき、スタッフが聞いた番号より後にする。次の予約の欄には、番号だけが入り、登録してある名前は入らない", async () => {
  const db = await imported();
  await add(db, { name: "佐藤 次郎", phone: "09000000002", email: null, memberUntil: null }, -10);
  assert.equal(await db.ownBookings.contact(GUEST), null);
  await db.enters("09000000002");
  assert.equal((await db.customers.latest("t1", "09000000002"))?.name, "佐藤 次郎");
  assert.deepEqual(await db.ownBookings.contact(GUEST), { name: "", phone: "09000000002" });
  // 本人が名前と番号を入れた予約が、ほかの施設にあれば、そちらを使う
  const own = { name: "たろう", phone: "09000000003" };
  await db.bookings.reserve(
    "t2",
    { ...booking({ ...span(h(10), h(11)), courtId: "Z" }), customer: { ...own, ...GUEST } },
    { actor: SELF },
    noMail,
    new Date(NOW.getTime() - 60_000),
  );
  assert.deepEqual(await db.ownBookings.contact(GUEST), own);
  db.db.exec(`DELETE FROM "customer" WHERE "tenantId" = 't2'`);
  // スタッフが直した番号は、本人が入れたものではないので、出さない
  const row = (await db.customers.find("t1", "r-2")) ?? assert.fail("お客さんがいない");
  assert.equal(await db.customers.change("t1", row, { ...row, phone: "09000000004" }, STAFF), true);
  assert.equal(await db.ownBookings.contact(GUEST), null);
});

test("「この施設は使っていません」は、番号の無い自分の行にだけ付く。スタッフがアドレスを直すと消え、ほかの所を直しただけなら残る", async () => {
  const db = await imported();
  const skipped = async (email = EMAIL) => (await db.firstPhones.find("t1", { userId: null, email }))?.skipped;
  await db.firstPhones.skip("r-2", { userId: null, email: "jiro@example.jp" });
  assert.equal(await skipped(), false, "ほかの人には押せない");
  assert.equal(await db.firstPhones.asked(GUEST, null), "t1");
  await db.firstPhones.skip("r-2", GUEST);
  assert.equal(await skipped(), true);
  assert.equal(await db.firstPhones.asked(GUEST, null), null);
  assert.equal(await db.firstPhones.asked(GUEST, "t1"), "t1", "その施設で予約するとき");
  assert.equal(await db.firstPhones.asked(GUEST, "t2"), null, "ほかの施設で予約するとき");
  for (const [over, isKept] of [
    [{ name: "山田 次郎" }, true],
    [{ email: "jiro@example.jp" }, false],
  ] as const) {
    const row = (await db.customers.find("t1", "r-2")) ?? assert.fail("お客さんがいない");
    assert.equal(await db.customers.change("t1", row, { ...row, ...over }, STAFF), true);
    assert.equal(await skipped("email" in over ? over.email : EMAIL), isKept);
  }
});
