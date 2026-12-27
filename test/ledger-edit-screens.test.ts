// 台帳で、予約を直す画面（src/features/ledger/edit.ts）。DB は test/booking-db.test.ts、JavaScript の動きは e2e/23-ledger.mjs。
// 決まりは docs/booking-staff.md「台帳」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import type { App } from "./app.ts";
import { addMember, MINUTE, press, rows, screen, signIn, type Tab } from "./flows.ts";
import {
  beforeWrite,
  book,
  BUSY,
  cells,
  changeOf,
  type Form,
  FRIDAY,
  h,
  names,
  NOT_LENT,
  NOW,
  opened,
  panelOf,
  plain,
  SAME,
  select,
  send,
  TAKEN,
  teamHint,
} from "./ledger.ts";
import { book as reserve, taken } from "./reserve.ts";

const SATURDAY = "2026-12-26";
const CHECK = "料金と、チーム名が表に出るかを確かめて、もう一度「保存する」を押してください。";

type Edit = Partial<
  Record<
    | "do"
    | "refresh"
    | "date"
    | "start"
    | "end"
    | "court"
    | "kind"
    | "price"
    | "teamName"
    | "hideTeam"
    | "memo"
    | "notify"
    | "quoted"
    | "version",
    string
  >
>;
/** 土曜の 10〜12 時、つなげたコートへ動かす */
const MOVED = {
  date: SATURDAY,
  start: String(h(10)),
  end: String(h(12)),
  court: "AB",
  price: "30000",
  quoted: "30000",
};

/** 台帳に、直す予約が 1 つあるところ。edit は、変えた所だけを渡して送る */
async function booked(t: TestContext, over: Form = {}) {
  const { app, tab } = await opened(t);
  const path = await book(tab, over);
  const edit = (change: Edit = {}, who: Tab = tab) => who.post(`${path}/edit`, { ...SAME, ...change });
  return { app, tab, path, edit };
}
const saved = (app: App) =>
  rows(app, "booking", "startAt", "endAt", "courtId", "kind", "price", "teamName", "memo", "version")[0];
const BEFORE = [`${FRIDAY}T10:00:00.000Z`, `${FRIDAY}T12:00:00.000Z`, "A", "general", 16000, "", "", 1];

test("予約の画面から、日付・時間・コート・種類・料金・チーム名・メモを直せる。受付番号とキャンセル料の段は変わらない", async (t) => {
  const { app, tab, path, edit } = await booked(t, { teamName: "みなとFC", memo: "ビブスを貸す" });
  const kept = rows(app, "booking", "id", "code", "fees", "customerId", "showName");
  assert.match(panelOf((await tab.get(path)).text), new RegExp(`<a class="btn" href="${path}/edit">予約を直す</a>`));

  const open = await tab.get(`${path}/edit`);
  const form = panelOf(open.text);
  assert.match(form, /<h2>予約を直す<\/h2>/);
  assert.equal(changeOf(form), "いまの予約 2026年12月25日（金） 19:00〜21:00 Aコート 一般、16,000円");
  const { date, price, quoted, teamName, version } = screen(open).values;
  assert.deepEqual([date, price, quoted, teamName, version], [FRIDAY, "16000", "16000", "みなとFC", "1"]);
  assert.match(form, /<textarea id="memo"[^>]*>ビブスを貸す<\/textarea>/);
  assert.match(form, /<input id="date"[^>]* min="2026-12-23" max="2027-12-23"/);
  assert.deepEqual(
    ["start", "end", "court", "kind"].map((id) => select(form, id).value),
    [String(h(19)), String(h(21)), "A", "general"],
  );

  const moved = { ...MOVED, court: "A", kind: "student", price: "9,000", quoted: "10000" };
  const res = await edit({ ...moved, teamName: "はとば", memo: "ゴールを足す\r\n2 台" });
  assert.equal(res.location, `${path}?done=changed#d-${SATURDAY}`);
  assert.deepEqual(saved(app), [
    `${SATURDAY}T01:00:00.000Z`,
    `${SATURDAY}T03:00:00.000Z`,
    "A",
    "student",
    9000,
    "はとば",
    "ゴールを足す\n2 台",
    2,
  ]);
  assert.deepEqual(rows(app, "booking", "id", "code", "fees", "customerId", "showName"), kept);
  const page = await tab.get(res.location ?? "");
  assert.deepEqual(screen(page).notices, ["info: 予約を直しました。受付番号は変わりません。"]);
  const facts = plain(/<dl[^>]*>(.*?)<\/dl>/s.exec(panelOf(page.text))?.[1] ?? "");
  assert.match(facts, /^日時 2026年12月26日（土） 10:00〜12:00 コート Aコート チーム名 はとば /);
  assert.match(facts, /料金 9,000円（学生） 受付番号 \d{4} \d{4} メモ ゴールを足す 2 台$/);
  // 元の時間は空き、動かした先がふさがる
  assert.deepEqual(rows(app, "courtUse", "courtId", "startAt"), [["A", `${SATURDAY}T01:00:00.000Z`]]);
});

const SECRET = "秘密のチーム";
/** 会員が、ネットの予約（金曜の 19〜21 時）でチーム名を出さないと決めた後に、同じ人の別の予約（10〜12 時）が、台帳にあるところ */
async function hiddenTeam(t: TestContext, over: Form = {}) {
  const { app, tab } = await opened(t);
  addMember(app);
  const guest = app.browser();
  await signIn(app, guest);
  await reserve(guest, { teamName: SECRET, showName: "" });
  t.mock.timers.tick(MINUTE);
  const noon = { start: String(h(10)), end: String(h(12)) };
  const contact = { phone: "09011112222", known: "09011112222" };
  const path = await book(tab, { ...noon, ...contact, teamName: "はとば", hideTeam: "1", ...over });
  await press(tab, path, "チーム名を出す");
  const edit = (change: Edit = {}) => tab.post(`${path}/edit`, { ...SAME, ...noon, teamName: "はとば", ...change });
  return { app, tab, path, edit };
}
const ONLINE = "19時から21時まで、 予約済み";

for (const [what, shown, clear] of [
  ["チーム名を出している", "はとば", false],
  ["チーム名の無い", "予約済み", true],
] as const)
  test(`お客さんが出さないと決めたチーム名は、${what}予約を直して入れても、お客さんの表に出ない`, async (t) => {
    const { app, edit } = await hiddenTeam(t);
    if (clear) await edit({ teamName: "" });
    assert.deepEqual(await taken(app.browser()), [`10時から12時まで、 ${shown}`, ONLINE]);
    const change = { teamName: SECRET, version: clear ? "2" : "1" };
    // 確かめてもらう画面が出たら、もう一度押す
    const res = await edit(change);
    if (!res.location) await edit({ ...change, hideTeam: screen(res).values["hideTeam"] ?? "" });
    assert.equal(rows(app, "booking", "teamName").at(-1)?.[0], SECRET);
    assert.deepEqual(await taken(app.browser()), ["10時から12時まで、 予約済み", ONLINE]);
  });

test("直す欄でも、チーム名がお客さんの表に出るかを、保存する前に確かめてもらう。空白などの書き方の違いは見ない", async (t) => {
  const { app, tab, path, edit } = await hiddenTeam(t);
  assert.equal(teamHint((await tab.get(`${path}/edit`)).text), "出ます");
  const change = { teamName: "秘密の チーム" };
  for (const refresh of ["", "teamName"])
    assert.equal(teamHint((await edit({ ...change, do: "draft", refresh })).text), "は出ません");
  const checked = await edit(change);
  assert.deepEqual(
    [checked.status, screen(checked).notices, teamHint(checked.text)],
    [200, [`info: ${CHECK}`], "は出ません"],
  );
  assert.deepEqual(await taken(app.browser()), ["10時から12時まで、 はとば", ONLINE], "まだ変わらない");
  const { hideTeam = "" } = screen(checked).values;
  assert.match((await edit({ ...change, hideTeam })).location ?? "", /\?done=changed#/);
  assert.deepEqual(rows(app, "booking", "teamName", "showName").at(-1), ["秘密の チーム", 0]);
});

test("チーム名を変えなければ、出す・出さないは、前の予約によらず、変わらない。変えても、出していない予約は出さず、出していた予約は出したまま", async (t) => {
  const { app, tab, path, edit } = await hiddenTeam(t, { teamName: SECRET });
  const own = { teamName: SECRET };
  // 前の予約で出していないチーム名でも、スタッフが「出す」にした予約は、ほかの所を直しても、出したまま
  for (const [i, change] of [{ memo: "カギ" }, { memo: "カギ", teamName: ` ${SECRET} `, price: "9000" }].entries()) {
    const version = String(i + 1);
    assert.match((await edit({ ...own, ...change, version })).location ?? "", /\?done=changed#/);
    assert.deepEqual(await taken(app.browser()), [`10時から12時まで、 ${SECRET}`, ONLINE]);
  }
  // 誤りのあるチーム名では、変えていないものとする
  const long = await edit({ teamName: "あ".repeat(31), version: "3" });
  assert.deepEqual([long.status, teamHint(long.text)], [400, "出ます"]);

  await press(tab, path, "チーム名を出さない");
  const now = { quoted: "9000", price: "9000", memo: "カギ", version: "3" };
  assert.equal(teamHint((await tab.get(`${path}/edit`)).text), "は出ません");
  assert.equal(teamHint((await edit({ ...now, do: "draft", teamName: "みなとFC" })).text), "は出ません");
  await edit({ ...now, teamName: "みなとFC", hideTeam: "1" });
  assert.deepEqual(rows(app, "booking", "teamName", "showName").at(-1), ["みなとFC", 0]);

  // 前の予約で出しているチーム名なら、変えても出したまま
  const jiro = { name: "佐藤 次郎", phone: "09000000002", known: "09000000002", court: "B", price: "18000" };
  const shown = await book(tab, { ...jiro, quoted: "18000", teamName: "やまだ会" });
  await tab.post(`${shown}/edit`, { ...SAME, court: "B", price: "18000", quoted: "18000", teamName: "やまだ会 A" });
  assert.deepEqual(rows(app, "booking", "teamName", "showName").at(-1), ["やまだ会 A", 1]);

  // 出していない予約は、前の予約で出しているチーム名に変えても、出さない
  const noon = { court: "B", start: String(h(10)), end: String(h(12)), price: "18000", quoted: "18000" };
  const hidden = await book(tab, { ...jiro, ...noon, teamName: "かもめ会" });
  await press(tab, hidden, "チーム名を出さない");
  const change = { ...SAME, ...noon, teamName: "やまだ会 A", hideTeam: "1" };
  assert.equal(teamHint((await tab.post(`${hidden}/edit`, { ...change, do: "draft" })).text), "は出ません");
  await tab.post(`${hidden}/edit`, change);
  assert.deepEqual(rows(app, "booking", "teamName", "showName").at(-1), ["やまだ会 A", 0]);
});

test("直しているあいだに、ほかの人がチーム名を出すか出さないかを変えたら、チーム名を変えない保存では、変えたとおりに残る", async (t) => {
  const { app, tab, path, edit } = await booked(t, { teamName: "はとば" });
  // 保存を押した後、書き込む直前
  beforeWrite(app, () => press(tab, path, "チーム名を出さない"));
  assert.match((await edit({ teamName: "はとば", memo: "カギ" })).location ?? "", /\?done=changed#/);
  assert.deepEqual(rows(app, "booking", "memo", "showName"), [["カギ", 0]]);
  beforeWrite(app, () => press(tab, path, "チーム名を出す"));
  const memo = { teamName: "はとば", hideTeam: "1", memo: "カギを渡す", version: "2" };
  assert.match((await edit(memo)).location ?? "", /\?done=changed#/);
  assert.deepEqual(rows(app, "booking", "memo", "showName"), [["カギを渡す", 1]]);

  // チーム名も変えるなら、見せたとおりに、出さない
  await press(tab, path, "チーム名を出さない");
  beforeWrite(app, () => press(tab, path, "チーム名を出す"));
  await edit({ ...memo, teamName: "みなとFC", version: "3" });
  assert.deepEqual(rows(app, "booking", "teamName", "showName"), [["みなとFC", 0]]);

  await press(tab, path, "チーム名を出す");
  const open = screen(await tab.get(`${path}/edit`)).values;
  await press(tab, path, "チーム名を出さない");
  const late = await edit({ teamName: "はとば", memo: "カギ", version: open["version"] ?? "" });
  assert.deepEqual([late.status, screen(late).notices, teamHint(late.text)], [200, [`info: ${CHECK}`], "は出ません"]);
});

test("日時・コート・種類を変えると、料金を計算し直して、前と後を見せる。保存するまでは変わらない", async (t) => {
  const { app, edit } = await booked(t, { price: "12000" });
  const own = { price: "12000", quoted: "12000" };
  const draft = async (change: Edit) => {
    const res = await edit({ do: "draft", ...own, ...change });
    assert.deepEqual([res.status, screen(res).errors], [200, {}]);
    const { price, quoted } = screen(res).values;
    return [price, quoted, select(res.text, "kind").value];
  };
  assert.deepEqual(await draft({}), ["12000", "12000", "general"], "元のままなら、予約したときの料金");
  assert.deepEqual(await draft({ end: String(h(22)) }), ["24000", "24000", "general"]);
  assert.deepEqual(await draft({ date: SATURDAY }), ["16000", "16000", "general"]);
  assert.deepEqual(await draft({ court: "B" }), ["18000", "18000", "general"]);
  assert.deepEqual(await draft({ court: "B", price: "15000", quoted: "18000" }), ["15000", "18000", "general"]);
  const noon = { start: String(h(12)), end: String(h(14)) };
  assert.deepEqual(await draft({ ...noon, kind: "student" }), ["10000", "10000", "student"]);
  // 選んだ種類の料金が無い時間なら、ある種類にする
  assert.deepEqual(await draft({ kind: "student" }), ["12000", "12000", "general"]);
  // 途中で変えても、元に戻せば、元の料金になる
  assert.deepEqual(await draft({ price: "24000", quoted: "24000" }), ["12000", "12000", "general"]);
  const before = "いまの予約 2026年12月25日（金） 19:00〜21:00 Aコート 一般、12,000円";
  const shown = async (change: Edit) => changeOf((await edit({ do: "draft", ...own, ...change })).text);
  assert.equal(await shown({ memo: "カギ" }), before, "日時・コート・種類・料金が同じなら、後は出さない");
  assert.equal(
    await shown({ ...noon, date: SATURDAY, court: "B", price: "0", quoted: "18000" }),
    `${before} 直した後 2026年12月26日（土） 12:00〜14:00 Bコート 一般、0円`,
  );
  assert.equal(
    await shown({ price: "9,000" }),
    `${before} 直した後 2026年12月25日（金） 19:00〜21:00 Aコート 一般、9,000円`,
  );
  // 動かせない所か、料金がまだ決まらないなら、後は出さない
  for (const change of [{ start: String(h(22)), end: String(h(24)) }, { price: "" }])
    assert.equal(await shown(change), before);
  assert.deepEqual(saved(app), [...BEFORE.slice(0, 4), 12000, "", "", 1]);
});

test("直している途中で、選んだ種類か料金が使えなくなると、1 分ごとの取り直しで、「直した後」を残したまま、選び直すことも一緒に知らせる。選び直すか、また使えるようになれば、一緒に消える", async (t) => {
  const noon = { start: String(h(12)), end: String(h(14)) };
  const { app, tab, edit } = await booked(t, noon);
  const hideStudent = (hidden: boolean) =>
    app.db.exec(`UPDATE "facility" SET "kinds" = json_set("kinds", '$[1].hidden', json('${hidden}'))`);
  const before = "いまの予約 2026年12月25日（金） 12:00〜14:00 Aコート 一般、16,000円";
  const [friday, saturday] = ["12月25日（金）", "12月26日（土）"].map(
    (day) => `直した後 2026年${day} 12:00〜14:00 Aコート`,
  );
  const again =
    "いまは、この種類と料金では保存できません。種類を選び直すか、「保存する」を押して、いまの料金を確かめてください。";
  const shown = async (change: Edit) => {
    const res = await edit({ do: "draft", ...noon, ...change });
    assert.deepEqual([res.status, screen(res).errors], [200, {}]);
    return changeOf(res.text);
  };
  /** 開いたまま 1 分たった画面。種類と料金の欄は、画面のまま残る */
  const later = (change: Edit) => shown({ refresh: "1", ...change });
  const student = { kind: "student", price: "10000", quoted: "10000" };
  assert.equal(await later(student), `${before} ${friday} 学生、10,000円`);

  hideStudent(true);
  for (const [change, after] of [
    [student, `${friday} 学生、10,000円`],
    [{ ...student, date: SATURDAY }, `${saturday} 学生、10,000円`],
    [{ ...student, date: SATURDAY, price: "9,000" }, `${saturday} 学生、9,000円`],
  ] as const)
    for (const minutes of [1, 2]) assert.equal(await later(change), `${before} ${after} ${again}`, `${minutes} 分後`);
  // チーム名だけを変えたときも、種類と料金の欄は、画面のまま残る
  assert.equal(
    await shown({ refresh: "teamName", ...student, teamName: "みなと" }),
    `${before} ${friday} 学生、10,000円 ${again}`,
  );
  // 「保存する」を押すか、欄を変えると、欄も、いま使える種類と料金になる
  const pressed = await edit({ ...noon, ...student, date: SATURDAY });
  assert.deepEqual(screen(pressed).notices, [`info: ${CHECK}`]);
  const general = { kind: "general", price: "16000", quoted: "16000" };
  assert.deepEqual([select(pressed.text, "kind").value, screen(pressed).values["price"]], ["general", "16000"]);
  for (const text of [
    changeOf(pressed.text),
    await shown({ ...student, date: SATURDAY }),
    await later({ ...general, date: SATURDAY }),
  ])
    assert.equal(text, `${before} ${saturday} 一般、16,000円`);
  assert.equal(await later(general), before);
  hideStudent(false);
  assert.equal(await later(student), `${before} ${friday} 学生、10,000円`);

  // 種類はそのままで、料金の設定が変わったとき。日時とコートと種類が元のままなら、予約したときの料金で保存できる
  app.db.exec(`UPDATE "courtRate" SET "prices" = json_set("prices", '$.general.visitor', 9000)`);
  assert.equal(await later({ ...general, date: SATURDAY }), `${before} ${saturday} 一般、16,000円 ${again}`);
  assert.equal(await later(general), before);
  // 動かす先が埋まれば、「直した後」も案内も出さない
  await book(tab, { ...noon, date: SATURDAY, price: "18000", quoted: "18000", name: "鈴木 花子" });
  const taken = await edit({ do: "draft", refresh: "1", ...noon, ...general, date: SATURDAY });
  assert.deepEqual([changeOf(taken.text), screen(taken).errors], [before, { start: BUSY }]);
});

test("表でつかんで動かした先（URL の日時とコート）で開くと、前と後と、知らせるかだけを先に出して確かめる", async (t) => {
  const { app, tab, path } = await booked(t, { email: "taro@example.jp" });
  await book(tab, { court: "B", price: "18000", quoted: "18000", name: "鈴木 花子" });
  const open = async (query: string) => {
    const res = await tab.get(`${path}/edit?${query}`);
    const [top = "", folded = ""] = panelOf(res.text).split("<summary>ほかの所も直す</summary>");
    return { res, change: changeOf(res.text), top, folded };
  };
  const before = "いまの予約 2026年12月25日（金） 19:00〜21:00 Aコート 一般、16,000円";
  const moved = await open(`date=${SATURDAY}&start=${h(10)}&end=${h(12)}&court=B`);
  assert.deepEqual([moved.res.status, screen(moved.res).errors], [200, {}]);
  assert.equal(moved.change, `${before} 直した後 2026年12月26日（土） 10:00〜12:00 Bコート 一般、18,000円`);
  assert.match(plain(moved.top), /お客さんにメールで知らせる 保存する$/);
  assert.match(moved.top, /<input type="checkbox" id="notify" name="notify" value="1" checked>/);
  assert.match(moved.folded, /<input id="date"[^>]* value="2026-12-26"/);
  assert.equal(names(moved.res.text, /<button type="submit" name="do" value="(save)"/g).length, 1, "ボタンは 1 つだけ");
  assert.deepEqual(saved(app), BEFORE, "開いただけでは変わらない");

  // 端を引いたときは、コートが付かない
  const longer = await open(`date=${FRIDAY}&start=${h(19)}&end=${h(22)}`);
  assert.equal(longer.change, `${before} 直した後 2026年12月25日（金） 19:00〜22:00 Aコート 一般、24,000円`);
  // 動かせない所を開いたときは、欄をたたまずに、理由を出す
  const busy = await open(`date=${FRIDAY}&start=${h(20)}&end=${h(22)}&court=B`);
  assert.deepEqual([busy.res.status, screen(busy.res).errors, busy.folded], [200, { start: BUSY }, ""]);
  // 日時のそろっていない URL では、いまの予約を開く
  for (const query of [`date=${SATURDAY}`, `date=${SATURDAY}&start=600`, "start=600&end=720"]) {
    const none = await open(query);
    assert.deepEqual([none.change, none.folded, screen(none.res).values["date"]], [before, "", FRIDAY], query);
  }
  assert.equal((await tab.get(`${path}/edit?date=${FRIDAY}&start=600&end=720&court=Z`)).status, 404);
});

test("ふさがっている所へは動かせず、元の予約はそのまま残る。選んだ日時は動かさずに、空いているコートが分かる", async (t) => {
  const { app, tab, edit } = await booked(t);
  await send(tab, { do: "close", start: String(h(12)), end: String(h(14)) });
  await book(tab, { start: String(h(16)), end: String(h(18)) });
  for (const [change, error] of [
    [{ start: String(h(13)), end: String(h(15)) }, TAKEN],
    [{ start: String(h(17)), end: String(h(20)) }, TAKEN],
    [{ start: String(h(22)), end: String(h(24)) }, NOT_LENT],
    [{ start: String(h(21)), end: String(h(19)) }, NOT_LENT],
    [{ start: String(h(19, 15)) }, NOT_LENT],
    [{ start: "x", end: "y" }, NOT_LENT],
  ] as const) {
    const res = await edit(change);
    assert.deepEqual([res.status, screen(res).errors["start"]], [400, error], JSON.stringify(change));
    assert.deepEqual(saved(app), BEFORE);
  }
  const draft = await edit({ do: "draft", start: String(h(13)), end: String(h(15)) });
  assert.equal(screen(draft).errors["start"], BUSY);
  assert.deepEqual(
    [select(draft.text, "start").value, select(draft.text, "end").value],
    [String(h(13)), String(h(15))],
  );
  assert.deepEqual(select(draft.text, "court"), {
    options: ["Aコート", "Bコート", "A＋B（空いていません）"],
    disabled: ["A＋B（空いていません）"],
    value: "A",
  });
  assert.equal(rows(app, "courtUse").length, 3);

  // 空きを確かめた後、書き込む直前に、ほかの予約が入る
  beforeWrite(app, () => book(tab, { start: String(h(10)), end: String(h(12)), name: "鈴木 花子" }));
  const late = await edit({ start: String(h(10)), end: String(h(12)) });
  assert.deepEqual([late.status, screen(late).errors["start"]], [400, TAKEN]);
  assert.match(changeOf(late.text), /^いまの予約 2026年12月25日（金） 19:00〜21:00 Aコート 一般、16,000円$/);
  assert.deepEqual(saved(app), BEFORE);
});

test("自分のいる時間に重ねて、少しだけ動かせる。24:00 を越えるおわりは、24:00 にする", async (t) => {
  const { app, edit } = await booked(t);
  assert.match((await edit({ start: String(h(20)), end: String(h(22)) })).location ?? "", /\?done=changed#/);
  assert.equal(saved(app)?.[0], `${FRIDAY}T11:00:00.000Z`);
  app.db.prepare(`UPDATE "courtRate" SET "end" = 1440 WHERE "end" = 1380`).run();
  const late = await edit({ do: "draft", start: String(h(23)), end: String(h(25)) });
  assert.deepEqual(screen(late).errors, {});
  assert.deepEqual(
    [select(late.text, "end").options, select(late.text, "end").value],
    [["23:30（30分）", "24:00（1時間）"], "1440"],
  );
});

test("料金・コート・種類の設定を後から変えても、日時とコートが元のままなら、ほかの所を直せる", async (t) => {
  const { app, tab, path, edit } = await booked(t);
  app.db.prepare(`UPDATE "courtRate" SET "prices" = json_set("prices", '$.general.visitor', 1)`).run();
  app.db.prepare(`UPDATE "court" SET "hidden" = 1 WHERE "id" = 'A'`).run();
  app.db.prepare(`UPDATE "facility" SET "step" = 60, "kinds" = ?`).run(
    JSON.stringify([
      { id: "general", name: "一般", note: "", hidden: true },
      { id: "student", name: "学生", note: "", hidden: false },
    ]),
  );
  const open = panelOf((await tab.get(`${path}/edit`)).text);
  assert.deepEqual(select(open, "court").options.slice(0, 1), ["Aコート"]);
  assert.deepEqual(select(open, "kind").options, ["一般（16,000円）", "学生（この時間の料金がありません）"]);
  assert.match((await edit({ memo: "カギを渡す" })).location ?? "", /\?done=changed#/);
  assert.deepEqual(saved(app), [...BEFORE.slice(0, 6), "カギを渡す", 2]);
  // 隠したコートの、ほかの時間へは動かせない
  const refused = await edit({ start: String(h(10)), end: String(h(12)), version: "2" });
  assert.equal(screen(refused).errors["start"], NOT_LENT);
});

test("直した内容は、アドレスのあるお客さんにだけ、メールで知らせる。知らせないことも選べる。メモだけを直したときは知らせない", async (t) => {
  const { app, tab, path, edit } = await booked(t, { email: "taro@example.jp" });
  await app.settle();
  const before = app.mails().length;
  const notify = (html: string) => /<input type="checkbox" id="notify"[^>]*?( checked)?>/.exec(panelOf(html))?.[0];
  assert.match(notify((await tab.get(`${path}/edit`)).text) ?? "", / checked>$/, "はじめは、知らせる");
  const res = await edit(MOVED);
  assert.equal(res.location, `${path}?done=changed-mailed#d-${SATURDAY}`);
  assert.deepEqual(screen(await tab.get(res.location ?? "")).notices, [
    "info: 予約を直しました。受付番号は変わりません。お客さんにメールで知らせました。",
  ]);
  await app.settle();
  const mails = app.mails().slice(before);
  assert.deepEqual(
    mails.map((mail) => [mail.to, mail.subject]),
    [["taro@example.jp", "【テスト会員】予約の内容が変わりました"]],
  );
  const code = String(rows(app, "booking", "code")[0]?.[0]);
  for (const text of [
    "うみが、次の予約の内容を変えました。",
    "・日時：2026年12月25日（金） 19:00〜21:00 → 2026年12月26日（土） 10:00〜12:00\n",
    "・コート：Aコート → A＋B\n・料金：16,000円 → 30,000円\n",
    `受付番号：${code.slice(0, 4)} ${code.slice(4)}\n`,
    "施設（電話 03-0000-0000）",
  ])
    assert.ok(mails[0]?.text.includes(text), text);

  assert.equal((await edit({ ...MOVED, memo: "ひみつ", version: "2" })).location, `${path}?done=changed#d-${SATURDAY}`);
  await app.settle();
  assert.equal(app.mails().length, before + 1);

  const quiet = { ...MOVED, memo: "ひみつ", teamName: "はとば", notify: "", version: "3" };
  assert.match(notify((await edit({ ...quiet, do: "draft" })).text) ?? "", /value="1">$/, "外したまま");
  assert.equal((await edit(quiet)).location, `${path}?done=changed#d-${SATURDAY}`);
  await app.settle();
  assert.deepEqual([saved(app)?.[5], app.mails().length], ["はとば", before + 1], "知らせないと選んだ");

  const other = await book(tab, { name: "鈴木 花子", phone: "09000000002", known: "09000000002" });
  assert.equal(notify((await tab.get(`${other}/edit`)).text), undefined);
  await tab.post(`${other}/edit`, { ...SAME, teamName: "はとば" });
  await app.settle();
  assert.equal(app.mails().length, before + 1, "アドレスを聞いていないお客さん");
});

test("ほかの人が先に直していたら、上書きせずに、いまの内容を出す。同じ内容を二重に送ったときは、直した予約を見せる", async (t) => {
  const { app, path, edit } = await booked(t);
  const first = await edit({ ...MOVED, memo: "1 人め" });
  assert.equal((await edit({ ...MOVED, memo: "1 人め" })).location, first.location, "二重に送った");
  assert.deepEqual([saved(app)?.[2], saved(app)?.[7]], ["AB", 2]);

  const late = await edit({ memo: "2 人め" });
  assert.equal(late.status, 400);
  assert.match(late.text, /ほかの人が、この予約を先に直しました。いまの内容を出したので、もう一度直してください。/);
  assert.deepEqual([screen(late).values["date"], screen(late).values["version"]], [SATURDAY, "2"]);
  assert.match(late.text, />1 人め<\/textarea>/);
  assert.equal(saved(app)?.[6], "1 人め");

  // 確かめた後、書き込む直前に、ほかの人が直す
  beforeWrite(app, () => edit({ ...MOVED, memo: "3 人め", version: "2" }));
  const race = await edit({ ...MOVED, memo: "4 人め", version: "2" });
  assert.equal(race.status, 400);
  assert.match(race.text, />3 人め<\/textarea>/);
  assert.equal(saved(app)?.[6], "3 人め");
  assert.equal((await edit({ ...MOVED, memo: "4 人め", version: "3" })).location, `${path}?done=changed#d-${SATURDAY}`);
});

test("料金を手で直して動かした予約を、二重に送っても、確かめ直さずに、直した予約を見せる。ほかの人が料金を変えていれば知らせる", async (t) => {
  const { app, edit } = await booked(t);
  const moved = { ...MOVED, price: "20,000" };
  const first = await edit(moved);
  assert.match(first.location ?? "", /\?done=changed#/);
  assert.equal((await edit(moved)).location, first.location);
  assert.deepEqual([saved(app)?.[4], saved(app)?.[7]], [20000, 2]);
  // 2 万円の画面を開いている間に、ほかの人が 25,000 円にした
  const open = { ...MOVED, quoted: "20000", version: "2" };
  assert.match((await edit({ ...open, price: "25000" })).location ?? "", /\?done=changed#/);
  const late = await edit({ ...open, price: "18000" });
  assert.deepEqual([late.status, late.location, screen(late).values["price"]], [200, null, "25000"]);
  assert.equal(saved(app)?.[4], 25000);
});

test("直しているあいだに受け付けられたら、受付を消さずに、いまの内容を出す。受付済みなら、別の日に動かすと戻ることも分かる", async (t) => {
  const { app, tab, path, edit } = await booked(t);
  t.mock.timers.setTime(timeOf(FRIDAY, h(18, 50)).getTime());
  assert.doesNotMatch((await tab.get(`${path}/edit`)).text, /受付済み/);
  await press(tab, "/staff/t/t1", "受付");
  const late = await edit({ date: SATURDAY });
  assert.equal(late.status, 400);
  assert.match(late.text, /ほかの人が、この予約を先に直しました。/);
  assert.deepEqual(rows(app, "booking", "status", "startAt"), [["arrived", BEFORE[0]]]);
  assert.match(changeOf(late.text), /^いまの予約 .* 受付済み$/);
  const own = { version: screen(late).values["version"] ?? "" };
  const draft = async (change: Edit) => changeOf((await edit({ do: "draft", ...own, ...change })).text);
  assert.match(await draft({ end: String(h(22)) }), /受付済み 直した後 .* 受付済み$/);
  assert.match(await draft({ date: SATURDAY }), /受付済み 直した後 (?!.*受付済み)/);
  assert.match((await edit({ ...own, date: SATURDAY })).location ?? "", /\?done=changed#/);
  assert.deepEqual(rows(app, "booking", "status"), [["booked"]]);
});

test("取り消した予約は直せず、予約の画面へ移る。直しているあいだに取り消されたときも同じ", async (t) => {
  const { app, tab, path, edit } = await booked(t);
  beforeWrite(app, () => press(tab, path, "施設の都合で、0円で取り消す"));
  const back = `${path}#d-${FRIDAY}`;
  assert.equal((await edit({ memo: "カギ" })).location, back);
  assert.equal((await tab.get(`${path}/edit`)).location, back);
  assert.equal((await edit(MOVED)).location, back);
  assert.deepEqual(saved(app), BEFORE.with(-1, 2), "版のほかは、直す前のまま");
  assert.deepEqual(rows(app, "courtUse"), []);
  assert.doesNotMatch(panelOf((await tab.get(path)).text), /予約を直す/);
});

test("日付は、今日から 1 年先まで。過ぎた予約は、同じ日の中でなら直せる", async (t) => {
  const { app, tab, path, edit } = await booked(t);
  const bad = "日付は、今日から 1 年先までの日を選んでください。";
  for (const date of ["2026-12-22", "2027-12-24", "2026-02-30", ""]) {
    const res = await edit({ date });
    assert.deepEqual([res.status, screen(res).errors["date"]], [400, bad], date);
    assert.equal(screen(res).values["date"], date, "入れた値を残す");
  }
  assert.deepEqual(saved(app), BEFORE);
  assert.match((await edit({ date: "2027-12-23" })).location ?? "", /#d-2027-12-23$/);
  await edit({ version: "2" });

  t.mock.timers.setTime(timeOf("2026-12-27", h(9)).getTime());
  assert.match((await tab.get(`${path}/edit`)).text, /<input id="date"[^>]* min="2026-12-25" max="2027-12-27"/);
  const longer = { end: String(h(22)), price: "24000", quoted: "24000", version: "3" };
  assert.match((await edit(longer)).location ?? "", /\?done=changed#/);
  assert.equal(saved(app)?.[1], `${FRIDAY}T13:00:00.000Z`);
  assert.equal(screen(await edit({ ...longer, date: SATURDAY })).errors["date"], bad, "過ぎたほかの日");
  t.mock.timers.setTime(NOW.getTime());
});

test("料金を見る前に送られたら、保存せずに見せて、もう一度押してもらう（JavaScript が動かないとき）。誤りのある欄は、入れた値を残す", async (t) => {
  const { app, edit } = await booked(t);
  const again = `info: ${CHECK}`;
  const res = await edit({ court: "B" });
  assert.deepEqual([res.status, screen(res).notices, screen(res).values["price"]], [200, [again], "18000"]);
  assert.deepEqual(screen(await edit({ kind: "x" })).notices, [again]);
  for (const [change, errors] of [
    [{ price: "" }, { price: "料金を、0〜24,000,000 の数字で入力してください。" }],
    [{ teamName: "あ".repeat(31) }, { teamName: "チーム名は30文字以内で入力してください。" }],
    [{ memo: "あ".repeat(201) }, { memo: "メモは200文字以内で入力してください。" }],
  ] as const) {
    const page = await edit({ memo: "カギ", ...change });
    assert.deepEqual([page.status, screen(page).errors], [400, errors]);
    assert.match(page.text, /(カギ|あ)<\/textarea>/);
  }
  assert.deepEqual(saved(app), BEFORE);
  assert.equal((await edit({ court: "Z" })).status, 404);
});

test("直しているあいだは、表の、いまの予約と、動かす先に印が付く", async (t) => {
  const { edit } = await booked(t);
  const marked = (html: string) =>
    [...html.slice(html.indexOf('<div class="board')).matchAll(/<a [^>]*aria-current="true"[^>]*>(.*?)<\/a>/g)].length;
  const { text } = await edit({ do: "draft", start: String(h(14)), end: String(h(16)) });
  assert.equal(marked(text), 3, "19〜21 時の予約と、14 時と 15 時の空き");
  assert.equal(cells(text).filter((cell) => cell).length, 1);
});
