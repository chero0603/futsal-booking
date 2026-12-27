// 2 人に分かれたお客さんを、1 人にまとめるときの決まり（docs/booking-staff.md「お客さんの画面」）
import assert from "node:assert/strict";
import {
  askedFields,
  isTwin,
  mayBeTwoMembers,
  mergedBy,
  mergeEffects,
  type Pair,
  sharedEvents,
  type Twin,
  type Use,
} from "../src/domain/customer-merge.ts";
import { decision as test } from "./decision.ts";

const PHONE = "09000000001";
const [MARCH, JUNE] = ["2027-03-31", "2027-06-30"];
const twin = (id: string, over: Partial<Twin> = {}): Twin => ({
  id,
  name: "山田 太郎",
  phone: PHONE,
  email: null,
  memberUntil: null,
  note: "",
  caution: "",
  userId: null,
  owner: null,
  emailUsed: false,
  ...over,
});
const pairOf = (a: Partial<Twin> = {}, b: Partial<Twin> = {}): Pair => [twin("a", a), twin("b", b)];
/** 会員（番号は id）と結んだ人 */
const member = (id: string, email: string | null = `${id}@example.jp`) => ({ userId: id, owner: id, email });
/** 登録なしで予約した後に、会員（番号は id）になった人 */
const later = (id: string) => ({ owner: id, email: `${id}@example.jp`, emailUsed: true });
/** 聞く欄と、はじめに選んでおくもの */
const asked = (pair: Pair) => Object.fromEntries(askedFields(pair).map(({ field, picked }) => [field, picked]));
/** はじめに選んであるもののまま（over は変えたもの）、まとめた後 */
function merged(pair: Pair, over: Record<string, string> = {}) {
  const { kept, gone, after } = mergedBy(pair, { ...asked(pair), ...over }) ?? assert.fail("まとめられない");
  return { kept: kept.id, gone: gone.id, ...after };
}

test("同じ人かもしれないのは、電話番号かメールアドレスが同じ 2 人だけ。空どうしは、同じとしない", () => {
  assert.ok(isTwin(pairOf({ name: "山田" }, { name: "佐藤" })), "番号が同じ");
  assert.ok(!isTwin(pairOf({ phone: "" }, { phone: "" })), "名前だけが同じ");
  assert.ok(!isTwin(pairOf({ email: "a@example.jp" }, { phone: "0300000000", email: "b@example.jp" })));
  const other = { phone: "0300000000" };
  assert.ok(isTwin(pairOf({ ...member("u1", null), ...other }, later("u1"))), "本人が使った、その会員のアドレス");
  assert.ok(!isTwin(pairOf({ ...member("u1"), ...other }, later("u2"))), "別の会員");
  assert.ok(!isTwin(pairOf({ ...member("u1"), ...other })));
  assert.ok(!isTwin([twin("a"), twin("a")]), "同じ人の 1 行");
});

test("まとめられないのは、2 人とも、会員か、スタッフがアドレスを入れただけのとき。2 行とも同じ会員のものなら、まとめられる", () => {
  const typed = { email: "typed@example.jp" };
  const guest = { email: "guest@example.jp", emailUsed: true };
  const cases: [a: Partial<Twin>, b: Partial<Twin>, isRefused: boolean][] = [
    [member("u1"), member("u2"), true],
    [member("u1"), later("u2"), true],
    [member("u1", null), later("u1"), false],
    // 会員のものかもしれないので、確かめずに断る
    [member("u1"), typed, true],
    [member("u1", null), typed, true],
    [later("u1"), typed, true],
    [typed, { email: "b@example.jp" }, true],
    // 本人が使ったアドレスで、会員でない人か、アドレスの無い人
    [member("u1"), guest, false],
    [typed, guest, false],
    [guest, { ...guest, email: "b@example.jp" }, false],
    [member("u1"), {}, false],
    [typed, {}, false],
    [{}, {}, false],
  ];
  for (const [i, [a, b, isRefused]] of cases.entries())
    for (const pair of [pairOf(a, b), pairOf(b, a)]) assert.equal(mayBeTwoMembers(pair), isRefused, `${i}`);
});

test("値が違う欄だけを聞く。片方しか分からない電話番号・アドレス・メモは、聞かずに、分かっているほうを残す", () => {
  assert.deepEqual(asked(pairOf()), {});
  const [a, b] = [
    { name: "山田 太郎", phone: "0311111111", email: "a@example.jp", memberUntil: MARCH, note: "角" },
    { name: "ヤマダ", phone: "0322222222", email: "b@example.jp", memberUntil: null, note: "窓" },
  ];
  assert.deepEqual(
    askedFields(pairOf(a, b)).map(({ field, choices }) => [field, choices.join()]),
    [
      ["name", "1,2"],
      ["phone", "1,2"],
      ["email", "1,2"],
      ["memberUntil", "1,2"],
      ["note", "both,1,2"],
    ],
  );
  const known = { phone: PHONE, email: "a@example.jp", note: "角" };
  const unknown = { phone: "", email: null, note: "" };
  for (const pair of [pairOf(known, unknown), pairOf(unknown, known)]) {
    assert.deepEqual(asked(pair), {});
    const { phone, email, note } = merged(pair);
    assert.deepEqual({ phone, email, note }, known);
  }
  assert.deepEqual(asked(pairOf({ note: "角" }, { note: "角" })), {}, "同じメモ");
  assert.equal(merged(pairOf({ note: "角" }, { note: "角" })).note, "角");
});

test("はじめは、期限の遅いほうの人のものを選んでおく。同じなら、開いていた人のもの。メモは、両方を残す", () => {
  const picked = (a: string | null, b: string | null) =>
    asked(
      pairOf(
        { name: "a", phone: "1", memberUntil: a, note: "x" },
        { name: "b", phone: "2", memberUntil: b, note: "y" },
      ),
    );
  const same = { note: "both" };
  assert.deepEqual(picked(null, null), { name: "1", phone: "1", ...same });
  assert.deepEqual(picked(MARCH, MARCH), { name: "1", phone: "1", ...same });
  assert.deepEqual(picked(null, MARCH), { name: "2", phone: "2", memberUntil: "2", ...same });
  assert.deepEqual(picked(MARCH, null), { name: "1", phone: "1", memberUntil: "1", ...same });
  assert.deepEqual(picked(MARCH, JUNE), { name: "2", phone: "2", memberUntil: "2", ...same });
  assert.deepEqual(picked(JUNE, MARCH), { name: "1", phone: "1", memberUntil: "1", ...same });
});

test("残すメールアドレスは、本人がネットの予約に使ったものを、はじめに選んでおく。どちらも使ったか、どちらも使っていなければ、期限の遅いほう", () => {
  const picked = (a: Partial<Twin>, b: Partial<Twin>) =>
    asked(pairOf({ email: "a@example.jp", ...a }, { email: "b@example.jp", ...b }))["email"];
  const [used, late] = [{ emailUsed: true }, { memberUntil: MARCH }];
  assert.equal(picked({}, {}), "1");
  assert.equal(picked({}, late), "2");
  assert.equal(picked(used, late), "1");
  assert.equal(picked(late, used), "2");
  assert.equal(picked(used, { ...used, ...late }), "2");
});

test("選んだものを残す。選ばずに送るか、知らない値なら、まとめない", () => {
  const pair = pairOf(
    { name: "a", phone: "1", email: "a@example.jp", memberUntil: MARCH, note: "角" },
    { name: "b", phone: "2", email: "b@example.jp", memberUntil: null, note: "窓" },
  );
  const values = ({ name, phone, email, memberUntil, note }: ReturnType<typeof merged>) =>
    [name, phone, email, memberUntil, note].join("/");
  assert.equal(values(merged(pair)), `a/1/a@example.jp/${MARCH}/角\n窓`);
  const second = { name: "2", phone: "2", email: "2", memberUntil: "2", note: "2" };
  assert.equal(values(merged(pair, second)), "b/2/b@example.jp//窓");
  assert.equal(values(merged(pair, { note: "1" })), `a/1/a@example.jp/${MARCH}/角`);
  // 1 つずつ選べる。残る人（アドレスを残す人）と違うほうの値も残せる
  assert.equal(values(merged(pair, { name: "2" })), `b/1/a@example.jp/${MARCH}/角\n窓`);
  assert.equal(values(merged(pair, { phone: "2" })), `a/2/a@example.jp/${MARCH}/角\n窓`);
  assert.equal(values(merged(pair, { memberUntil: "2" })), "a/1/a@example.jp//角\n窓");
  for (const field of Object.keys(second)) {
    const { [field]: _, ...missing } = asked(pair);
    assert.equal(mergedBy(pair, missing), null, `${field} が無い`);
    assert.equal(mergedBy(pair, { ...asked(pair), [field]: "3" }), null, `${field} が 3`);
  }
  assert.equal(mergedBy(pair, { ...asked(pair), name: "both" }), null, "両方を残せるのは、メモだけ");
});

test("聞いていない欄は、送られても使わない", () => {
  const sent = { phone: "2", email: "2", memberUntil: "2", note: "2" };
  // 聞く欄が無いときと、名前だけを聞くとき
  for (const name of ["山田 太郎", "ヤマダ"]) {
    const pair = pairOf({ email: "a@example.jp", note: "角" }, { name, phone: "" });
    assert.deepEqual(merged(pair, sent), merged(pair));
    const { phone, email, note } = merged(pair, sent);
    assert.deepEqual([phone, email, note], [PHONE, "a@example.jp", "角"]);
  }
});

test("残るのは、会員の行。会員がいなければ、残すアドレスの行。どちらにもアドレスが無ければ、開いていた人の行", () => {
  const keeps = (a: Partial<Twin>, b: Partial<Twin>, over = {}) => {
    const { kept, gone } = merged(pairOf(a, b), over);
    assert.deepEqual([kept, gone].sort(), ["a", "b"]);
    return kept;
  };
  assert.equal(keeps({}, {}), "a");
  assert.equal(keeps({}, { memberUntil: MARCH }), "a", "期限では決めない");
  assert.equal(keeps({}, { email: "b@example.jp" }), "b");
  assert.equal(keeps({ email: "a@example.jp" }, {}), "a");
  const both = [{ email: "a@example.jp" }, { email: "b@example.jp" }] as const;
  assert.equal(keeps(...both, { email: "1" }), "a");
  assert.equal(keeps(...both, { email: "2" }), "b");
  assert.equal(keeps({ email: "a@example.jp" }, member("u1")), "b");
  assert.equal(keeps(member("u1"), { email: "b@example.jp", memberUntil: MARCH }), "a");
  assert.equal(keeps({ email: "a@example.jp" }, later("u1")), "b");
  // 同じ会員の 2 行なら、会員と結んだほう
  assert.equal(keeps(later("u1"), member("u1", null)), "b");
  assert.equal(keeps(member("u1", null), later("u1")), "a");
});

test("会員がいれば、メールアドレスは聞かず、会員のものを残す。会員の行にアドレスが無ければ、その会員のアドレスだけを引き継ぐ", () => {
  const other = { email: "b@example.jp" };
  for (const pair of [pairOf(member("u1"), other), pairOf(other, member("u1"))]) {
    assert.deepEqual(asked(pair), {});
    assert.equal(merged(pair).email, "u1@example.jp");
  }
  assert.deepEqual(asked(pairOf(other, later("u1"))), {}, "登録なしで予約した後に会員になった人のアドレス");
  assert.equal(merged(pairOf(member("u1", null), other)).email, null, "ほかの人のアドレスは、会員のものにしない");
  assert.equal(merged(pairOf(member("u1", null), later("u1"))).email, "u1@example.jp");
});

test("注意は両方をつなげ、同じ文なら 1 つにする。つなげる順は、メモも注意も、残る人が先", () => {
  const cautions = (a: string, b: string) => merged(pairOf({ caution: a }, { caution: b })).caution;
  assert.equal(cautions("", ""), "");
  assert.equal(cautions("大声", ""), "大声");
  assert.equal(cautions("", "遅刻"), "遅刻");
  assert.equal(cautions("大声", "大声"), "大声");
  assert.equal(cautions("大声", "遅刻"), "大声、遅刻");
  const second = merged(pairOf({ caution: "大声", note: "角" }, { caution: "遅刻", note: "窓", ...member("u1") }));
  assert.deepEqual([second.caution, second.note], ["遅刻、大声", "窓\n角"]);
});

const MOVES = "2 人の予約・イベントの申し込み・キャンセル待ちが、1 人に集まります。予約の料金は、変わりません。";

test("片方が会員なら、もう片方の予約が、その会員の画面に出るようになることと、残らないアドレスの人が見られなくなることを伝える", () => {
  const seen = (mine: number, other: number) =>
    `${mine} 人目は、ネットで会員登録をしている人です。${other} 人目の予約と申し込みも、この会員の画面に出て、本人が見たり、取り消したりできるようになります。`;
  assert.deepEqual(mergeEffects(pairOf(member("u1"))), [MOVES, seen(1, 2)]);
  assert.deepEqual(mergeEffects(pairOf({}, member("u1"))), [MOVES, seen(2, 1)]);
  assert.deepEqual(mergeEffects(pairOf({ email: "a@example.jp" }, member("u1"))), [
    MOVES,
    seen(2, 1),
    "1 人目のメールアドレス（a@example.jp）は残りません。そのアドレスの人は、予約を見られなくなり、共有したリンクも使えなくなります。",
  ]);
  assert.deepEqual(mergeEffects(pairOf(member("u1", null), later("u1"))), [MOVES, seen(1, 2)], "同じ会員のアドレス");
});

test("会員がいなくて、片方だけにアドレスがあれば、そのアドレスの人が、2 人分の予約を見られるようになることを伝える", () => {
  assert.deepEqual(mergeEffects(pairOf()), [MOVES]);
  const sees = "メールアドレス（a@example.jp）の人は、2 人分の予約を見て、取り消せるようになります。";
  assert.deepEqual(mergeEffects(pairOf({ email: "a@example.jp" })), [MOVES, sees]);
  assert.deepEqual(mergeEffects(pairOf({}, { email: "a@example.jp" })), [MOVES, sees]);
  // 2 人ともあれば、どちらを残すかの欄で伝える
  assert.deepEqual(mergeEffects(pairOf({ email: "a@example.jp" }, { email: "b@example.jp" })), [MOVES]);
});

test("同じイベントに 2 人とも申し込んでいれば、そのイベントと 2 つの申し込みを出す。取り消した申し込みと、コートの予約は数えない", () => {
  const [startAt, endAt] = [new Date("2026-12-25T10:00:00Z"), new Date("2026-12-25T12:00:00Z")];
  const entered = (customerId: string, eventId: string, status: Use["status"] = "booked"): Use => ({
    customerId,
    status,
    startAt,
    entry: { id: `${customerId}-${eventId}`, eventId, event: `${eventId} の会`, endAt },
  });
  const booked = (customerId: string): Use => ({ customerId, status: "booked", startAt, entry: null });
  const shared = (...uses: Use[]) => sharedEvents(pairOf(), uses);
  assert.deepEqual(shared(), []);
  assert.deepEqual(shared(booked("a"), booked("b"), entered("a", "e1"), entered("b", "e2")), []);
  const found = { eventId: "e1", event: "e1 の会", startAt, endAt, entries: ["a-e1", "b-e1"], isMissed: false };
  assert.deepEqual(shared(entered("b", "e1"), entered("a", "e1"), entered("a", "e2")), [found]);
  assert.deepEqual(shared(entered("a", "e1", "arrived"), entered("b", "e1")), [found]);
  assert.deepEqual(shared(entered("a", "e1", "noShow"), entered("b", "e1")), [{ ...found, isMissed: true }]);
  assert.deepEqual(shared(entered("a", "e1"), entered("b", "e1", "noShow")), [{ ...found, isMissed: true }]);
  assert.deepEqual(shared(entered("a", "e1", "canceled"), entered("b", "e1")), []);
  assert.deepEqual(shared(entered("a", "e1"), entered("b", "e1", "canceled")), []);
  // 取り消した後に、申し込み直した人
  assert.deepEqual(
    shared(
      entered("a", "e1", "canceled"),
      { ...entered("a", "e1"), entry: { ...found, id: "again" } },
      entered("b", "e1"),
    ).map(({ entries }) => entries),
    [["again", "b-e1"]],
  );
});
