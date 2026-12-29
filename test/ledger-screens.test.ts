// スタッフの台帳の画面（src/features/ledger）。空きの数え方は test/schedule.test.ts、DB は test/booking-db.test.ts。
// 決まりは docs/booking-staff.md「台帳」
import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { timeOf } from "../src/domain/jst.ts";
import {
  addMember,
  addStaff,
  addTenant,
  button,
  MINUTE,
  press,
  rows,
  screen,
  signedInStaff,
  signIn,
  staffTab,
  type Tab,
} from "./flows.ts";
import {
  addCourts,
  beforeWrite,
  book,
  BUSY,
  canceledOn,
  cells,
  FORM,
  type Form,
  FRIDAY,
  h,
  joined,
  names,
  NO_DATE,
  NOT_LENT,
  NOW,
  opened,
  panelOf,
  PHONE,
  plain,
  SAME,
  select,
  send,
  TAKEN,
  teamHint,
  TOP,
} from "./ledger.ts";
import { book as reserve, taken } from "./reserve.ts";

const { ledger } = await import("../src/features/ledger/routes.ts");

test("台帳には、お客さんと同じ形の表が、名前・チーム名・休業の理由の入った形で出る。週と日を切り替えられる", async (t) => {
  const { tab } = await opened(t);
  const booked = await book(tab, { teamName: "みなとFC" });
  await send(tab, { do: "close", court: "B", start: String(h(10)), end: String(h(12)), note: "ネットの張り替え" });
  const week = await tab.get(`${TOP}/schedule`);
  assert.equal(screen(week).heading, "台帳");
  assert.equal(names(week.text, /<h2 class="day-name"[^>]*>([^<]*)</g).length, 7);
  assert.deepEqual(
    cells(week.text, 0).filter((cell) => cell),
    ["19時から21時まで、 山田 太郎 みなとFC"],
    "空きは、文を出さず、読み上げの名前だけを付ける",
  );
  assert.equal(cells(week.text, 1)[0], "10時から12時まで、 休業 ネットの張り替え");
  assert.match(week.text, new RegExp(`href="${booked}#d-2026-12-25"`));
  // 台帳のスクリプトは、自分のサイトにだけ送る
  assert.deepEqual(names(week.text, /<script src="([^"?]*)/g), [
    "/assets/field-rules.js",
    "/assets/form.js",
    "/assets/ledger.js",
    "/assets/ledger-drag.js",
    "/assets/schedule.js",
  ]);
  assert.match(week.headers.get("content-security-policy") ?? "", /; script-src 'self'; connect-src 'self'$/);
  assert.match(
    week.text,
    /href="\/staff\/t\/t1\/schedule\/new\?court=A&amp;date=2026-12-25&amp;start=600#d-2026-12-25" aria-label="12月25日（金） Aコート 10時から、空き"/,
  );

  const day = await tab.get(`${TOP}/schedule?date=${FRIDAY}&view=day`);
  assert.deepEqual(names(day.text, /<h2 class="day-name"[^>]*>([^<]*)</g), ["12月25日"]);
  assert.match(day.text, new RegExp(`href="${booked}\\?view=day#d-2026-12-25"`), "日の表から開いても、日の表のまま");
  const around = names(day.text, /<a class="btn btn-small" href="([^"]*)">[前次]の日/g);
  assert.deepEqual(around, [
    "/staff/t/t1/schedule?date=2026-12-24&amp;view=day",
    "/staff/t/t1/schedule?date=2026-12-26&amp;view=day",
  ]);
});

test("前と次の週へ移れる。過ぎた週は見るだけで、空きを押せない。日付でない値では今日の週を出す", async (t) => {
  const { tab } = await opened(t);
  const period = async (query: string) => {
    const { text } = await tab.get(`${TOP}/schedule${query}`);
    return [names(joined(text), /<strong>([^<]*)<\/strong>/g)[0], names(text, /<li class="(free) /g).length > 0];
  };
  assert.deepEqual(await period(""), ["12月23日〜12月29日", true]);
  assert.deepEqual(await period("?date=2026-12-22"), ["12月16日〜12月22日", false]);
  assert.deepEqual(await period("?date=2027-01-01"), ["12月30日〜1月5日", true]);
  for (const date of ["x", "2026-02-30", "", "9999-12-31", "2025-12-22", "2027-12-24"])
    assert.deepEqual(await period(`?date=${date}`), ["12月23日〜12月29日", true], date);
  const { text } = await tab.get(`${TOP}/schedule?date=2027-12-23`);
  assert.doesNotMatch(text, />次の週</, "1 年より先は無い");
  assert.match(text, />前の週</);
});

test("空きを押すと、選べるはじまりとおわり、コート、種類ごとの料金が出る。長さは、ネットの上限を超えて選べる", async (t) => {
  const { app, tab } = await opened(t);
  app.db.prepare(`UPDATE "facility" SET "minMinutes" = 60, "maxMinutes" = 120, "closeHours" = 24`).run();
  await book(tab, { start: String(h(10)), end: String(h(12)), price: "16000" });
  const open = async (query: string) => panelOf((await tab.get(`${TOP}/schedule/new?${query}`)).text);
  const html = await open(`court=A&date=${FRIDAY}&start=${h(12)}`);
  assert.match(html, /<h2>12月25日（金）<\/h2>/);
  const [start, end] = [select(html, "start"), select(html, "end")];
  assert.deepEqual([start.options[0], start.options.at(-1), start.value], ["12:00", "22:30", String(h(12))]);
  assert.deepEqual(
    [end.options[0], end.options.at(-1), end.value],
    ["12:30（30分）", "23:00（11時間）", String(h(14))],
  );
  assert.deepEqual(select(html, "court"), { options: ["Aコート", "Bコート", "A＋B"], disabled: [], value: "A" });
  assert.deepEqual(select(html, "kind"), {
    options: ["一般（16,000円）", "学生（10,000円）"],
    disabled: [],
    value: "general",
  });
  assert.match(html, /<input id="price"[^>]* value="16000"/);

  // その時間に、空いていないコートと、金額の無い種類は選べない
  const evening = await open(`court=B&date=${FRIDAY}&start=${h(10)}`);
  const busy = ["Aコート（空いていません）", "A＋B（空いていません）"];
  assert.deepEqual(select(evening, "court"), { options: [busy[0], "Bコート", busy[1]], disabled: busy, value: "B" });
  assert.deepEqual(select(evening, "kind").disabled, ["学生（この時間の料金がありません）"]);
  // 押した後に埋まっていたら、次に空いている時刻を選んでおく
  const late = await open(`court=A&date=${FRIDAY}&start=${h(10)}`);
  assert.equal(select(late, "start").value, String(h(12)));
  assert.ok(late.includes(TAKEN));
});

test("表をなぞった長さ（URL のおわり）で開くと、その長さを選んだ欄が出る。借りられない長さなら、理由を出す", async (t) => {
  const { tab } = await opened(t);
  await book(tab, { start: String(h(15)), end: String(h(17)) });
  const open = (end: number) => tab.get(`${TOP}/schedule/new?court=A&date=${FRIDAY}&start=${h(11)}&end=${end}`);
  const page = await open(h(14, 30));
  assert.deepEqual([screen(page).errors, screen(page).values["price"]], [{}, "28000"]);
  assert.deepEqual(
    [select(page.text, "start").value, select(page.text, "end").value],
    [String(h(11)), String(h(14, 30))],
  );
  // 選んでおくのは、なぞった長さの手前で、借りられる所まで。長さが無ければ、2 時間
  for (const [end, error, picked] of [
    [h(16), TAKEN, h(15)],
    [h(11), NOT_LENT, h(13)],
  ] as const) {
    const refused = await open(end);
    assert.deepEqual([refused.status, screen(refused).errors["start"]], [200, error]);
    assert.equal(select(refused.text, "end").value, String(picked));
  }
});

test("台帳の表には、つかんで動かすのに使う、目盛りと、面と、マスのほんとうの時間と、置ける所が付く", async (t) => {
  const { app, tab } = await opened(t);
  app.db.prepare(`UPDATE "facility" SET "step" = 15`).run();
  await book(tab, { start: String(h(12)), end: String(h(13, 45)), price: "14000", quoted: "14000" });
  await send(tab, { do: "close", scope: "day", date: "2026-12-26" });
  const { text } = await tab.get(`${TOP}/schedule`);
  assert.match(text, /<div class="table" data-fresh data-start="600" data-end="1380" data-step="15" data-drops="/);
  const drops = z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(names(text, /data-drops="([^"]*)"/g)[0]?.replaceAll("&quot;", '"') ?? ""));
  assert.equal(Object.keys(drops).length, 7);
  const night = [h(10), h(23)];
  assert.deepEqual(drops[`d-${FRIDAY}`], {
    fixed: false,
    courts: [
      { id: "A", on: ["A"], open: [night, [h(10), h(17)]] },
      { id: "B", on: ["B"], open: [night] },
      { id: "AB", on: ["A", "B"], open: [night] },
    ],
  });
  const day = (date: string) => text.split(`id="d-${date}"`)[1]?.split('class="day"')[0] ?? "";
  assert.deepEqual(names(day(FRIDAY), /<div class="court [^"]*" data-court="([^"]*)"/g), ["A", "B"]);
  const spans = (html: string) =>
    names(html, /<li class="(?:free|taken|shut) [^"]*" data-start="(\d+" data-end="\d+)"/g);
  assert.deepEqual(spans(day(FRIDAY)).slice(1, 5), [
    '660" data-end="720',
    '720" data-end="825',
    '825" data-end="900',
    '900" data-end="960',
  ]);
  // 1 日の休業は、表の外まで続いている
  assert.deepEqual(spans(day("2026-12-26")), ['0" data-end="1440', '0" data-end="1440']);
});

test("入れたメールアドレスの人が登録されていれば、番号が登録されていなくても、別の人のものでも、名前を知らせる。1 分たっても消えない", async (t) => {
  const { app, tab } = await opened(t);
  await book(tab, { email: "taro@example.jp" });
  addMember(app, { id: "u9", name: "会員の人", email: "kaiin@example.jp", phoneNumber: "09077778888" });
  addTenant(app, "t2", "やま");
  app.db.exec(`INSERT INTO "customer" ("id", "tenantId", "name", "phone", "email", "byStaff", "createdAt")
    VALUES ('yama', 't2', 'やまの人', '09055556666', 'yama@example.jp', 1, '')`);
  const jiro = { name: "佐藤 次郎", phone: "0312345678", known: "0312345678" };
  await book(tab, { ...jiro, start: String(h(13)), end: String(h(15)) });
  const time = { start: String(h(10)), end: String(h(12)) };
  const own = "同じメールアドレスで、山田 太郎 様が登録されています。";
  const first = "はじめてのお客さんです。";
  for (const [over, hint] of [
    [{ ...jiro, known: "" }, own],
    [{ ...jiro, name: "佐藤 三郎", known: "" }, own],
    [{ phone: "09011112222", name: "山田 花子" }, own],
    [{ phone: "09011112222", name: "山田太郎" }, "登録済みのお客さんです。"],
    [{ phone: "09011112222", name: "山田 花子", email: "hanako@example.jp" }, first],
    // ほかの施設のお客さんと、この施設ではまだ登録の無い会員のことは、出さない
    [{ phone: "09011112222", name: "山田 花子", email: "yama@example.jp" }, first],
    [{ phone: "09011112222", name: "山田 花子", email: "kaiin@example.jp" }, first],
  ] as const) {
    const drawn = await send(tab, { do: "draft", email: "taro@example.jp", ...time, ...over });
    const later = await send(tab, { ...screen(drawn).values, do: "draft", ...time, refresh: "1" });
    const shown = [drawn, later].map(({ text }) => /id="found"[^>]*>([^<]*)</.exec(text)?.[1]);
    assert.deepEqual(shown, [hint, hint], JSON.stringify(over));
    assert.doesNotMatch(drawn.text, /やまの人|会員の人/);
  }

  // メンバーなら、料金のことも一緒に出す
  app.db.exec(`UPDATE "customer" SET "memberUntil" = '2027-03-31' WHERE "email" = 'taro@example.jp'`);
  const other = { ...time, phone: "09011112222", name: "山田 花子", email: "taro@example.jp", price: "14000" };
  const drawn = await send(tab, { ...other, do: "draft" });
  const hint = /id="found"[^>]*>([^<]*)</.exec(drawn.text)?.[1];
  assert.equal(hint, `${own}メンバーの料金です（期限は2027年3月31日）。`);
  // 知らせるだけで、止めない。予約は、いままでどおり、アドレスの持ち主のものになる
  await book(tab, { ...other, known: "09011112222", quoted: "14000" });
  assert.deepEqual(rows(app, "customer", "tenantId", "name", "phone", "email"), [
    ["t1", "山田 花子", "09011112222", "taro@example.jp"],
    ["t2", "やまの人", "09055556666", "yama@example.jp"],
    ["t1", "佐藤 次郎", "0312345678", null],
  ]);
});

test("電話番号を入れると、前に予約した人の名前とチーム名が入る。先に入れた名前とチーム名は、変えずに残す", async (t) => {
  const { tab } = await opened(t);
  const customer = { name: "鈴木 花子", phone: "03-1234-5678", known: "0312345678", email: "hanako@example.jp" };
  await book(tab, { ...customer, teamName: "はとば", start: String(h(10)), end: String(h(12)) });
  const draft = async (over: Form) => {
    const res = await send(tab, { do: "draft", name: "", known: "", ...over });
    assert.equal(res.status, 200);
    const { name, teamName, email, phone, known, matched } = screen(res).values;
    return {
      filled: [name, teamName, email, phone],
      known,
      matched,
      hint: /id="found"[^>]*>([^<]*)</.exec(res.text)?.[1],
    };
  };
  // アドレスは、画面に出さない（ネットで番号を名乗った、別の人のものかもしれない）。聞いて入れたものは残す
  const found = {
    filled: ["鈴木 花子", "はとば", "", "0312345678"],
    known: "0312345678",
    matched: "鈴木 花子",
    hint: "登録済みのお客さんです。",
  };
  assert.deepEqual(await draft({ phone: "０３ー１２３４ー５６７８" }), found);
  assert.deepEqual(await draft({ phone: "0312345678", name: "鈴木 花子" }), found);
  const asked = await draft({ phone: "0312345678", teamName: "すずき会", email: "suzuki@example.jp" });
  assert.deepEqual(asked.filled, ["鈴木 花子", "すずき会", "suzuki@example.jp", "0312345678"]);
  // 同じ番号を使う別の人の名前を、先に入れてあった
  assert.deepEqual(await draft({ phone: "0312345678", name: "鈴木 一郎" }), {
    ...found,
    filled: ["鈴木 一郎", "", "", "0312345678"],
    hint: "同じ番号で、鈴木 花子 様が登録されています。",
  });
  const relative = screen(await send(tab, { do: "draft", known: "", phone: "0312345678", name: "鈴木 一郎" })).values;
  const typed = await draft({ ...relative, teamName: "はとば", phone: "09099999999" });
  assert.deepEqual(typed.filled.slice(0, 2), ["鈴木 一郎", "はとば"], "手で入れたチーム名は、その人と同じでも残す");
  const unknown = { known: "09099999999", matched: "", hint: "はじめてのお客さんです。" };
  assert.deepEqual(await draft({ phone: "09099999999", name: "田中 一郎", teamName: "たなか会" }), {
    filled: ["田中 一郎", "たなか会", "", "09099999999"],
    ...unknown,
  });
  // 番号を打ち直して、はじめての人になったら、前の番号で入った名前とチーム名、その人に聞いたアドレスを残さない
  const filled = screen(await send(tab, { do: "draft", name: "", known: "", phone: "0312345678" })).values;
  const retyped = { ...filled, email: "hanako@example.jp", phone: "09099999999" };
  assert.deepEqual(await draft(retyped), { filled: ["", "", "", "09099999999"], ...unknown });
  // 先に入れ直した名前は、番号を打ち直しても残す。チーム名は、入れ直したときだけ残す
  assert.deepEqual(await draft({ ...retyped, name: "佐藤 次郎" }), {
    filled: ["佐藤 次郎", "", "hanako@example.jp", "09099999999"],
    ...unknown,
    hint: "同じメールアドレスで、鈴木 花子 様が登録されています。",
  });
  const renamedTeam = await draft({ ...retyped, name: "佐藤 次郎", teamName: "さとうFC" });
  assert.deepEqual(renamedTeam.filled.slice(0, 2), ["佐藤 次郎", "さとうFC"]);
  await book(tab, {
    ...unknown,
    name: "佐藤 次郎",
    phone: "09099999999",
    teamName: "じろう会",
    start: String(h(13)),
    end: String(h(14)),
    price: "8000",
    quoted: "8000",
  });
  assert.deepEqual((await draft({ ...retyped, name: "佐藤 次郎" })).filled.slice(0, 2), ["佐藤 次郎", "じろう会"]);
  // 同じ番号のままなら、手で直した名前を変えない
  const renamed = await draft({ ...customer, name: "鈴木 華子", matched: "鈴木 花子" });
  assert.deepEqual([renamed.filled[0], renamed.hint], ["鈴木 華子", "同じ番号で、鈴木 花子 様が登録されています。"]);
  // 途中の番号では引かない
  assert.deepEqual(await draft({ phone: "031234", name: "田中" }), {
    filled: ["田中", "", "", "031234"],
    known: "",
    matched: "",
    hint: "",
  });
});

/** start 時から 2 時間 */
const from = (start: number) => ({ start: String(h(start)), end: String(h(start + 2)) });
/** 電話番号だけを入れて引いた欄を、そのまま（over があれば、それに直して）保存する。返すのは、引いたときの teamHint */
async function phoned(tab: Tab, phone: string, start: number, over: Form = {}) {
  const found = await send(tab, { ...from(start), do: "draft", phone, name: "", known: "" });
  await book(tab, { ...screen(found).values, ...from(start), ...over });
  return teamHint(found.text);
}
/** ネットで予約する会員の電話番号と、チーム名 */
const GUEST = "09011112222";
const SECRET = "秘密のチーム";

test("お客さんが出さないと決めたチーム名は、電話番号から入れた次の予約でも、お客さんの表に出ない。スタッフが出さないようにした予約でも同じ", async (t) => {
  const { app, tab } = await opened(t);
  addMember(app);
  const guest = app.browser();
  await signIn(app, guest);
  await reserve(guest, { teamName: SECRET, showName: "" });
  const hanako = { name: "鈴木 花子", phone: "0312345678", known: "0312345678", teamName: "はとば" };
  await press(tab, await book(tab, { ...hanako, ...from(10) }), "チーム名を出さない");

  const hints = [await phoned(tab, GUEST, 13), await phoned(tab, hanako.phone, 15)];
  assert.deepEqual(
    [rows(app, "booking", "teamName"), hints, await taken(app.browser())],
    [
      [[SECRET], ["はとば"], [SECRET], ["はとば"]],
      ["は出ません", "は出ません"],
      [
        "10時から12時まで、 予約済み",
        "13時から15時まで、 予約済み",
        "15時から17時まで、 予約済み",
        "19時から21時まで、 予約済み",
      ],
    ],
  );
});

for (const [who, enter, before] of [
  [
    "前に電話で予約したお客さん",
    (tab: Tab) => book(tab, { ...from(10), phone: GUEST, known: GUEST, teamName: SECRET }),
    [`10時から12時まで、 ${SECRET}`],
  ],
  [
    "施設が登録しただけのお客さん",
    (tab: Tab) => tab.post(`${TOP}/customers/new`, { name: FORM.name, phone: GUEST }),
    [],
  ],
] as const)
  test(`${who}が、ネットでチーム名を出さないと決めたら、次の電話の予約から、お客さんの表に出ない`, async (t) => {
    const { app, tab } = await opened(t);
    await enter(tab);
    addMember(app);
    const guest = app.browser();
    await signIn(app, guest);
    t.mock.timers.tick(MINUTE);
    await reserve(guest, { name: "山田太郎", teamName: SECRET, showName: "" });
    const found = await send(tab, { ...from(13), do: "draft", phone: GUEST, name: "", known: "" });
    const renamed = await send(tab, { ...from(13), ...screen(found).values, name: "山田 太朗", do: "draft" });
    assert.equal(teamHint(renamed.text), "は出ません", "引いた名前を打ち直しても、もとの人のチーム名は欄に残っている");
    const hints: (string | undefined)[] = [];
    // 2 回めは、チーム名を消して入れる。チーム名の無いその予約から引く 3 回めも、出さない
    for (const [start, teamName] of [
      [13, SECRET],
      [15, ""],
      [17, SECRET],
    ] as const) {
      t.mock.timers.tick(MINUTE);
      hints.push(await phoned(tab, GUEST, start, { teamName }));
    }
    const hidden = [13, 15, 17, 19].map((start) => `${start}時から${start + 2}時まで、 予約済み`);
    assert.deepEqual(
      [hints, await taken(app.browser())],
      [
        ["は出ません", "は出ません", "は出ません"],
        [...before, ...hidden],
      ],
    );
  });

test("もとの予約でチーム名を出していなければ、その人が、後のネットの予約で別のチーム名を出していても、次の電話の予約では出さない", async (t) => {
  const { app, tab } = await opened(t);
  await press(
    tab,
    await book(tab, { ...from(10), phone: GUEST, known: GUEST, teamName: SECRET }),
    "チーム名を出さない",
  );
  addMember(app);
  const guest = app.browser();
  await signIn(app, guest);
  t.mock.timers.tick(MINUTE);
  await reserve(guest, { teamName: "はとば" });
  assert.equal(await phoned(tab, GUEST, 13), "は出ません");
  assert.deepEqual(await taken(app.browser()), [
    "10時から12時まで、 予約済み",
    "13時から15時まで、 予約済み",
    "19時から21時まで、 はとば",
  ]);
});

test("電話番号から引いて保存するまでの間に、お客さんがネットでチーム名を出さないと決めたら、確かめてもらい、お客さんの表に出さない", async (t) => {
  const { app, tab } = await opened(t);
  addMember(app);
  const guest = app.browser();
  await signIn(app, guest);
  await book(tab, { ...from(10), phone: GUEST, known: GUEST, teamName: SECRET });
  const found = await send(tab, { ...from(13), do: "draft", phone: GUEST, name: "", known: "" });
  assert.equal(teamHint(found.text), "出ます");
  t.mock.timers.tick(MINUTE);
  await reserve(guest, { teamName: SECRET, showName: "" });
  const typed = { ...screen(found).values, ...from(13), do: "draft", refresh: "teamName" };
  assert.equal(teamHint((await send(tab, typed)).text), "は出ません", "チーム名だけを変えたとき");
  const checked = await send(tab, { ...screen(found).values, ...from(13) });
  const again = "info: お客さんと料金を確かめて、もう一度「予約を入れる」を押してください。";
  assert.deepEqual([checked.status, screen(checked).notices, teamHint(checked.text)], [200, [again], "は出ません"]);
  await book(tab, { ...screen(checked).values, ...from(13) });
  assert.deepEqual(await taken(app.browser()), [
    `10時から12時まで、 ${SECRET}`,
    "13時から15時まで、 予約済み",
    "19時から21時まで、 予約済み",
  ]);
});

test("1 つの番号を何人かで使っていれば、チーム名を表に出すかは、名前かチーム名が同じ人の、前の予約のとおりになる", async (t) => {
  const { app, tab } = await opened(t);
  addMember(app);
  const guest = app.browser();
  await signIn(app, guest);
  await reserve(guest, { teamName: SECRET, showName: "" });
  // はじめての人は、同じ番号の人のとおり。出すようにすれば、次からは、その人の予約のとおり
  const hanako = { ...from(10), phone: GUEST, known: GUEST, name: "山田 花子", teamName: "はとば" };
  await press(tab, await book(tab, { ...hanako, hideTeam: "1" }), "チーム名を出す");

  const lookup = { do: "draft", phone: GUEST, known: "", name: "" };
  const found = await send(tab, { ...from(13), ...lookup });
  assert.deepEqual([screen(found).values["name"], teamHint(found.text)], ["山田 花子", "出ます"]);
  const taro = { name: "山田太郎", teamName: SECRET };
  const renamed = await send(tab, { ...from(13), ...screen(found).values, ...taro, do: "draft" });
  assert.equal(teamHint(renamed.text), "は出ません", "引いた名前を、出さない人の名前に直す");
  assert.equal(teamHint((await send(tab, { ...from(13), ...lookup, ...taro })).text), "は出ません", "先に名前を入れる");
  await book(tab, { ...screen(renamed).values, ...from(13) });
  assert.deepEqual(await taken(app.browser()), [
    "10時から12時まで、 はとば",
    "13時から15時まで、 予約済み",
    "19時から21時まで、 予約済み",
  ]);
});

test("欄をどの順に直しても、チーム名を表に出すかは、いまの番号かアドレスの人の、前の予約のとおりになる", async (t) => {
  const { app, tab } = await opened(t);
  const [taro, hanako, unknown] = [{ phone: PHONE }, { phone: "0312345678" }, { phone: "09099999999" }];
  const email = "taro@example.jp";
  await press(tab, await book(tab, { teamName: "みなとFC", email }), "チーム名を出さない");
  await book(tab, { ...hanako, ...from(10), known: hanako.phone, name: "鈴木 花子", teamName: "はとば" });

  /** 空の欄を、steps の順に変えていった後の、名前・チーム名と、チーム名の説明 */
  const typed = async (steps: Form[]) => {
    let values: Form = { name: "", known: "" };
    let hint: string | undefined;
    for (const step of steps) {
      const res = await send(tab, { ...values, ...step, do: "draft" });
      values = screen(res).values;
      hint = teamHint(res.text);
    }
    return `${values.name}・${values.teamName}・${hint}`;
  };
  const team = { teamName: "やまだ会" };
  const other = { ...team, name: "佐藤 次郎" };
  const flows: Record<string, Form[][]> = {
    "山田 太郎・みなとFC・は出ません": [[taro], [taro, {}], [taro, { phone: "" }, taro], [taro, hanako, taro]],
    "山田 花子・みなとFC・は出ません": [[taro, { name: "山田 花子" }]],
    "山田 太郎・やまだ会・は出ません": [
      [taro, team, {}],
      [team, taro],
      // 打ち間違えた名前を、「同じ番号で、山田 太郎 様が登録されています」を見て直す
      [{ name: "山田 太朗" }, taro, { ...team, name: "山田 太郎" }],
      [other, taro, { name: "山田 太郎" }],
    ],
    // 名前もチーム名も違う人。番号を消す・1 桁消す（10 桁の別の番号になる）・別の人の番号にする、のどれを通って戻しても同じ
    "佐藤 次郎・やまだ会・は出ません": [
      [taro, other],
      [other, taro],
      ...["", "090000000", "0900000000", hanako.phone, unknown.phone].map((phone) => [taro, other, { phone }, taro]),
      [other, { ...unknown, email }],
    ],
    "佐藤 次郎・やまだ会・出ます": [
      [taro, other, unknown],
      [taro, other, hanako],
    ],
    "鈴木 花子・はとば・出ます": [
      [taro, hanako],
      [taro, { phone: "" }, hanako],
    ],
    "・・出ます": [[taro, unknown]],
  };
  for (const [expected, all] of Object.entries(flows))
    for (const steps of all) assert.equal(await typed(steps), expected, JSON.stringify(steps));
  const facility = (showTeam: 0 | 1) => app.db.exec(`UPDATE "facility" SET "showTeam" = ${showTeam}`);
  facility(0);
  assert.equal(await typed([hanako]), "鈴木 花子・はとば・は出ません", "施設の設定");
  // 施設の設定で出していない間に入れた予約も、出さない予約とする
  await book(tab, { ...hanako, ...from(13), known: hanako.phone, name: "鈴木 花子", teamName: "はとば" });
  facility(1);
  assert.equal(await typed([hanako]), "鈴木 花子・はとば・は出ません", "出すように変えた後");
});

test("料金は、時間・コート・種類を変えると計算し直す。手で直した金額は、ほかの欄を変えても残る", async (t) => {
  const { tab } = await opened(t);
  const price = async (over: Form) => {
    const res = await send(tab, { do: "draft", ...over });
    const { price: shown, quoted } = screen(res).values;
    return [shown, quoted, select(res.text, "kind").value];
  };
  assert.deepEqual(await price({}), ["16000", "16000", "general"]);
  assert.deepEqual(await price({ price: "12000" }), ["12000", "16000", "general"]);
  assert.deepEqual(await price({ price: "12000", phone: "09099999999" }), ["12000", "16000", "general"]);
  assert.deepEqual(await price({ price: "12000", end: String(h(22)) }), ["24000", "24000", "general"]);
  assert.deepEqual(await price({ price: "12000", court: "AB" }), ["30000", "30000", "general"]);
  const noon = { start: String(h(12)), end: String(h(14)), quoted: "16000" };
  assert.deepEqual(await price({ ...noon, kind: "student" }), ["10000", "10000", "student"]);
  // 選んだ種類の料金が無い時間に変えたら、ある種類にする
  assert.deepEqual(await price({ kind: "student", quoted: "10000" }), ["16000", "16000", "general"]);
});

test("予約を入れると、受付番号・料金・電話番号の出た画面へ移り、アドレスを入れていれば確認のメールが届く", async (t) => {
  const { app, tab } = await opened(t);
  const before = app.mails().length;
  const path = await book(tab, {
    phone: "090-0000-0001",
    email: " Taro@Example.jp ",
    teamName: "みなとFC",
    price: "15,000",
    court: "AB",
    quoted: "30000",
  });
  const page = await tab.get(`${path}?done=booked`);
  const panel = panelOf(page.text);
  assert.match(panel, /<h2>山田 太郎 様<\/h2>/);
  assert.deepEqual(screen(page).notices, ["info: 予約を入れました。"]);
  const code = String(rows(app, "booking", "code")[0]?.[0]);
  const facts = plain(/<dl[^>]*>(.*?)<\/dl>/s.exec(panel)?.[1] ?? "");
  assert.equal(
    facts,
    `日時 2026年12月25日（金） 19:00〜21:00 コート A＋B チーム名 みなとFC 電話番号 09000000001 メールアドレス taro@example.jp 料金 15,000円（一般） 受付番号 ${code.slice(0, 4)} ${code.slice(4)}`,
  );
  await app.settle();
  const mails = app.mails().slice(before);
  assert.deepEqual(
    mails.map((mail) => [mail.to, mail.subject]),
    [["taro@example.jp", "【テスト会員】予約を受け付けました"]],
  );
  for (const text of ["うみで、", "19:00〜21:00", "A＋B", "15,000円", "3日前から 50%", "03-0000-0000", code.slice(4)])
    assert.ok(mails[0]?.text.includes(text), text);
  // つなげて貸すコートなので、使う 2 面の行に出る。選んだ予約のマスに印が付く
  const board = page.text.slice(page.text.indexOf('<div class="board'));
  const current = names(board, /<a href="[^"]*" aria-current="true">(.*?)<\/a>/g).map(plain);
  assert.deepEqual(current, Array(2).fill("19時から21時まで、 山田 太郎 みなとFC"));

  await book(tab, { start: String(h(10)), end: String(h(12)) });
  await app.settle();
  assert.equal(app.mails().length, before + 1, "アドレスを入れていない予約では送らない");
});

test("誤りのある欄は、入れた値を残して、そばに誤りを出す。何も入らない", async (t) => {
  const { app, tab } = await opened(t);
  for (const [over, errors] of [
    [{ phone: "", known: "" }, { phone: "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。" }],
    [{ phone: "0312", known: "" }, { phone: "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。" }],
    [{ name: " " }, { name: "名前を入力してください。" }],
    [{ name: "あ".repeat(61) }, { name: "名前は60文字以内で入力してください。" }],
    [{ teamName: "あ".repeat(31) }, { teamName: "チーム名は30文字以内で入力してください。" }],
    [{ email: "taro" }, { email: "メールアドレスは、taro@example.com のような形で入力してください。" }],
    [{ price: "" }, { price: "料金を、0〜24,000,000 の数字で入力してください。" }],
    [{ price: "-1" }, { price: "料金を、0〜24,000,000 の数字で入力してください。" }],
    [{ price: "24000001" }, { price: "料金は、24,000,000 以下にしてください。" }],
  ] as const) {
    const res = await send(tab, over);
    const page = screen(res);
    assert.equal(page.status, 400, JSON.stringify(over));
    assert.deepEqual(page.errors, errors);
    assert.equal(page.values["name"], { ...FORM, ...over }.name.trim());
    assert.match(res.text, /class="board/, "表も出る");
  }
  assert.deepEqual([rows(app, "booking"), rows(app, "customer"), rows(app, "courtUse")], [[], [], []]);
});

test("名前を引く前か、料金を見る前に送られたら、入れずに見せて、もう一度押してもらう（JavaScript が動かないとき）", async (t) => {
  const { app, tab } = await opened(t);
  await book(tab, { start: String(h(10)), end: String(h(12)), teamName: "みなとFC" });
  const again = "info: お客さんと料金を確かめて、もう一度「予約を入れる」を押してください。";
  for (const over of [
    { known: "", name: "" },
    { quoted: "8000", price: "8000" },
    { quoted: "", price: "" },
    { kind: "student" },
    { kind: "x" },
  ]) {
    const res = await send(tab, over);
    const page = screen(res);
    assert.deepEqual([page.status, page.notices], [200, [again]], JSON.stringify(over));
    assert.equal(select(res.text, "kind").value, "general", "この時間に金額のある種類");
    const { name, price, known, quoted } = page.values;
    assert.deepEqual([name, price, known, quoted], ["山田 太郎", "16000", PHONE, "16000"]);
  }
  assert.equal(rows(app, "booking").length, 1);
});

test("埋まった枠には入らず、入れた値を残したまま「先に予約が入りました」と出る。同じ内容を二重に送ったときは、入った予約を見せる", async (t) => {
  const { app, tab } = await opened(t);
  const first = await book(tab, { start: String(h(20)), end: String(h(22)) });
  const refused = await send(tab, { name: "鈴木 花子", phone: "09000000002", known: "09000000002" });
  const page = screen(refused);
  assert.equal(page.status, 400);
  assert.equal(page.errors["start"], TAKEN);
  assert.equal(page.values["name"], "鈴木 花子");
  const timeOn = ({ text }: { text: string }) => ["start", "end"].map((id) => Number(select(text, id).value));
  assert.deepEqual(timeOn(refused), [h(19), h(21)]);

  // 空きを確かめた後、書き込む直前に、ほかの予約が入る
  beforeWrite(app, () => send(tab, { start: String(h(10)), end: String(h(12)), price: "16000" }));
  const late = await send(tab, { start: String(h(11)), end: String(h(13)), name: "鈴木 花子" });
  assert.equal(screen(late).errors["start"], TAKEN);
  assert.deepEqual(timeOn(late), [h(11), h(13)]);
  assert.equal(rows(app, "booking").length, 2);

  assert.equal(await book(tab, { start: String(h(20)), end: String(h(22)) }), first);
  // どこかを直して送り直したものは、同じ予約とみなさない（直したことが、黙って消えてしまうため）
  for (const over of [{ price: "15000" }, { teamName: "みなと" }, { memo: "カギ" }, { email: "taro@example.jp" }]) {
    const other = await send(tab, { start: String(h(20)), end: String(h(22)), ...over });
    assert.deepEqual([other.status, screen(other).errors["start"]], [400, TAKEN], JSON.stringify(over));
  }
  assert.equal(rows(app, "booking").length, 2);

  // 書き込む直前に入ったほかの予約が、すぐに取り消されて、いまは空いていても、入らなかったことを知らせる
  beforeWrite(app, async () => {
    const other = await book(tab, { start: String(h(13)), end: String(h(15)) });
    app.hook.before = async () => {
      app.hook.before = () => {};
      await press(tab, other, "施設の都合で、0円で取り消す");
    };
  });
  const missed = await send(tab, { start: String(h(14)), end: String(h(16)), name: "鈴木 花子" });
  assert.deepEqual([missed.status, screen(missed).errors, timeOn(missed)], [400, { start: TAKEN }, [h(14), h(16)]]);
});

test("予約を入れる途中で、選んだ時間が埋まったら、選んだ時間を変えずに、欄のそばで知らせる。表の印も、その時間の外には付かない", async (t) => {
  const { tab } = await opened(t);
  /** 欄を変えたときと、1 分ごとの取り直しの返事: 選んである時間、誤り、料金、表で選んである所 */
  const draft = async (over: Form = {}) => {
    const res = await send(tab, { do: "draft", ...over });
    const board = res.text.slice(res.text.indexOf('<div class="board'));
    return {
      time: [select(res.text, "start").value, select(res.text, "end").value].map(Number),
      errors: screen(res).errors,
      price: screen(res).values["price"],
      picked: names(board, /aria-label="12月25日（金） Aコート ([^"]*)から、空き" aria-current="true"/g),
    };
  };
  const chosen = { time: [h(19), h(21)], price: "16000" };
  assert.deepEqual(await draft(), { ...chosen, errors: {}, picked: ["19時", "20時"] });
  // 一部だけが埋まったとき、全部が埋まったとき
  await book(tab, { start: String(h(20)), end: String(h(22)) });
  assert.deepEqual(await draft(), { ...chosen, errors: { start: BUSY }, picked: ["19時"] });
  await book(tab, { start: String(h(18)), end: String(h(20)) });
  assert.deepEqual(await draft(), { ...chosen, errors: { start: BUSY }, picked: [] });
  assert.deepEqual(await draft({ price: "12000" }), {
    ...chosen,
    price: "12000",
    errors: { start: BUSY },
    picked: [],
  });
  // 空いている時間を選び直すと、消える
  const other = { start: String(h(16)), end: String(h(18)) };
  assert.deepEqual(await draft(other), {
    time: [h(16), h(18)],
    errors: {},
    price: "16000",
    picked: ["16時", "17時"],
  });
});

test("その日の最後の空きを競り負けても、入れた値が残り、ほかの時間かコートを選び直せる", async (t) => {
  const { app, tab } = await opened(t);
  for (const [start, end] of [
    [h(10), h(19)],
    [h(21), h(23)],
  ])
    await send(tab, { do: "close", start: String(start), end: String(end) });
  const typed = { name: "鈴木 花子", phone: "09000000002", known: "09000000002", memo: "ゴールを 2 つ使う" };
  beforeWrite(app, () => book(tab));
  const late = await send(tab, typed);
  assert.deepEqual([late.status, screen(late).errors], [400, { start: TAKEN }]);
  const { name, phone, price } = screen(late).values;
  assert.deepEqual([name, phone, price], ["鈴木 花子", "09000000002", "16000"]);
  assert.match(late.text, />ゴールを 2 つ使う<\/textarea>/);
  assert.deepEqual([select(late.text, "start").value, select(late.text, "end").value], [String(h(19)), String(h(21))]);
  assert.deepEqual(select(late.text, "court"), {
    options: ["Aコート", "Bコート", "A＋B（空いていません）"],
    disabled: ["A＋B（空いていません）"],
    value: "A",
  });
  assert.deepEqual(select(late.text, "kind").options, ["一般（16,000円）", "学生（この時間の料金がありません）"]);
  const other = await send(tab, { ...typed, do: "draft", court: "B" });
  assert.deepEqual([screen(other).values["name"], screen(other).values["price"]], ["鈴木 花子", "18000"]);

  // 送る前に、もう埋まっていたときも、選んだ種類のまま。ほかのコートを選び直すと、その種類の料金になる
  app.db.exec(`UPDATE "courtRate" SET "prices" = '{"student":{"visitor":6000,"member":6000}}' WHERE "courtId" = 'B'`);
  const daytime = { ...typed, kind: "student", start: String(h(14)), end: String(h(16)) };
  const student = await send(tab, { ...daytime, price: "10000", quoted: "10000" });
  assert.deepEqual([student.status, screen(student).errors], [400, { start: TAKEN }]);
  assert.deepEqual([select(student.text, "kind").value, screen(student).values["price"]], ["student", "10000"]);
  assert.equal(screen(await send(tab, { ...daytime, do: "draft", court: "B" })).values["price"], "12000");
  // はじまりと一緒に動いたおわりが 24:00 を越えたら、24:00 にする
  const evening = await send(tab, { ...typed, do: "draft", start: String(h(22, 30)), end: String(h(24, 30)) });
  assert.deepEqual(
    [select(evening.text, "start").value, select(evening.text, "end").value],
    [String(h(22, 30)), String(h(24))],
  );

  // 空いているうちに出した表の、空きを押した
  const old = await tab.get(`${TOP}/schedule/new?court=A&date=${FRIDAY}&start=${h(19)}`);
  assert.deepEqual([old.status, screen(old).errors], [200, { start: TAKEN }]);
  const { options, value } = select(old.text, "start");
  assert.deepEqual([options.at(0), value, select(old.text, "end").value], ["10:00", String(h(19)), String(h(19, 30))]);
});

test("使えない時間とコートでは、入らない", async (t) => {
  const { app, tab } = await opened(t);
  const bad = "この時間は、このコートを借りられません。はじまりとおわりを選び直してください。";
  for (const over of [
    { start: String(h(9)), end: String(h(11)) },
    { start: String(h(22)), end: String(h(24)) },
    { start: String(h(19)), end: String(h(19)) },
    { start: String(h(21)), end: String(h(19)) },
    { start: String(h(19, 15)), end: String(h(20, 15)) },
    { start: "x", end: "y" },
  ])
    assert.equal(screen(await send(tab, over)).errors["start"], bad, JSON.stringify(over));
  // 料金の無い時間でも、選んである種類は選べる形のまま残す（選べない形にすると、ブラウザが送らない）
  const closed = "学生（この時間の料金がありません）";
  assert.deepEqual(select((await send(tab, { start: String(h(9)), end: String(h(10)) })).text, "kind"), {
    options: ["一般", closed],
    disabled: [closed],
    value: "general",
  });
  for (const over of [{ court: "Z" }, { court: "" }]) assert.equal((await send(tab, over)).status, 404);
  assert.equal((await tab.get(`${TOP}/schedule/new?court=Z&date=${FRIDAY}&start=1140`)).status, 404);
  assert.deepEqual(rows(app, "booking"), []);
  // 今日なら、過ぎた時刻にも入れられる（来てから入れる人）
  await book(tab, { date: "2026-12-23", start: String(h(13)), end: String(h(15)) });
  assert.equal(rows(app, "booking").length, 1);
});

test("入れる日は、日付の欄で選び直せて、見出しと表も、その日になる。今日から 1 年先までのほかの日なら、今日を出して、そばで知らせる", async (t) => {
  const { app, tab } = await opened(t);
  /** 日付の欄・見出し・やめるリンク・表の期間 */
  const shown = (res: Awaited<ReturnType<Tab["get"]>>) => {
    const panel = panelOf(res.text);
    const [close] = names(panel, /<a class="btn btn-small" href="([^"]*)">閉じる</g);
    const [period] = names(joined(res.text), /<strong>([^<]*)<\/strong>/g);
    return [screen(res).values["date"], names(panel, /<h2>([^<]*)</g)[0], close, period];
  };
  const link = (date: string) => `${TOP}/schedule?date=${date}#d-${date}`;
  const open = (date: string) => tab.get(`${TOP}/schedule/new?court=A&date=${date}&start=${h(19)}`);
  const friday = await open(FRIDAY);
  assert.deepEqual(shown(friday), [FRIDAY, "12月25日（金）", link(FRIDAY), "12月23日〜12月29日"]);
  assert.match(friday.text, /<input id="date" name="date" type="date" required min="2026-12-23" max="2027-12-23"/);
  const later = await send(tab, { do: "draft", date: "2027-12-23" });
  assert.deepEqual([later.status, screen(later).errors], [200, {}]);
  assert.deepEqual(shown(later), ["2027-12-23", "12月23日（木）", link("2027-12-23"), "12月22日〜12月28日"]);

  const today = ["12月23日（水）", link("2026-12-23"), "12月23日〜12月29日"];
  for (const date of ["2026-12-22", "2027-12-24", "x"]) {
    for (const [res, status] of [
      [await open(date), 200],
      [await send(tab, { do: "draft", date }), 200],
      [await send(tab, { date }), 400],
      [await send(tab, { do: "close", date }), 400],
      [await send(tab, { do: "close", scope: "day", date }), 400],
    ] as const)
      assert.deepEqual([res.status, screen(res).errors, ...shown(res)], [status, { date: NO_DATE }, date, ...today]);
  }
  assert.deepEqual(rows(app, "courtUse"), []);

  // 今日に同じ内容のものがあっても、それを、入れたものとして見せない
  for (const over of [{}, { do: "close", court: "B" }]) {
    assert.match((await send(tab, { ...over, date: "2026-12-23" })).location ?? "", /\?done=(booked#|closed&)/);
    const refused = await send(tab, { ...over, date: "x" });
    assert.deepEqual([refused.status, screen(refused).errors["date"]], [400, NO_DATE], JSON.stringify(over));
  }
});

test("予約を入れられない時間でも、つなげて貸すコートを借りられるなら、その 1 面を休業にできる", async (t) => {
  const { app, tab } = await opened(t);
  app.db.exec(`DELETE FROM "courtRate" WHERE "courtId" = 'A' AND "start" = ${h(17)}`);
  const draft = await send(tab, { do: "draft" });
  assert.deepEqual([draft.status, screen(draft).errors], [200, {}], "どちらを入れるかは、まだ決まっていない");
  const booking = await send(tab);
  assert.deepEqual([booking.status, screen(booking).errors], [400, { start: NOT_LENT }]);
  assert.match((await send(tab, { do: "close" })).location ?? "", /\?done=closed&date=/);
  assert.deepEqual(rows(app, "courtUse", "courtId"), [["A"]]);
  // 表の空きを押したときは、予約を入れられる時間を選んでおくので、押した時間から変えたことを知らせる
  const pressed = await tab.get(`${TOP}/schedule/new?court=A&date=2026-12-26&start=${h(19)}`);
  assert.deepEqual([screen(pressed).errors, select(pressed.text, "end").value], [{ start: NOT_LENT }, String(h(17))]);
});

test("休業を、1 面の選んだ時間、全コートの選んだ時間、全コートの 1 日で入れられる。ふさがっている所があれば、どこかを出して入れない", async (t) => {
  const { app, tab } = await opened(t);
  const close = (over: Form) => send(tab, { do: "close", phone: "", name: "", ...over });
  const taken = () =>
    rows(app, "courtUse", "courtId", "startAt", "endAt", "note")
      .map(([id, start, end, note]) =>
        [id, `${String(start).slice(8, 13)}-${String(end).slice(8, 13)}`, note].map(String).join(" "),
      )
      .sort();
  const page = await tab.get((await close({ note: "点検" })).location ?? "");
  assert.deepEqual(screen(page).notices, ["info: 休業を入れました。"]);
  assert.match(plain(panelOf(page.text)), /日時 2026年12月25日（金） 19:00〜21:00 コート Aコート 理由 点検/);
  assert.deepEqual(taken(), ["A 25T10-25T12 点検"]);
  await close({ scope: "all", start: String(h(10)), end: String(h(12)) });
  assert.deepEqual(taken(), ["A 25T01-25T03 ", "A 25T10-25T12 点検", "B 25T01-25T03 "]);

  const conflict = async (over: Form) => {
    const page = screen(await close({ scope: "day", ...over }));
    assert.equal(page.status, 400);
    return page.errors["scope"];
  };
  await book(tab, { court: "B", price: "18000", quoted: "18000" });
  assert.equal(
    await conflict({}),
    "ふさがっている所があるので、休業にできません。Aコート 10:00〜12:00（休業）、Bコート 10:00〜12:00（休業）、Aコート 19:00〜21:00（休業）、Bコート 19:00〜21:00（予約）",
  );
  assert.equal(taken().length, 4);

  const { location } = await close({ scope: "day", date: "2026-12-26", note: "大会" });
  assert.match(location ?? "", /^\/staff\/t\/t1\/closures\/[0-9a-f]+\?done=closed&date=2026-12-26#d-2026-12-26$/);
  assert.deepEqual(
    taken().filter((use) => use.includes("大会")),
    ["A 25T15-26T15 大会", "B 25T15-26T15 大会"],
  );
  const noon = { start: String(h(13)), end: String(h(14)) };
  assert.equal((await close({ note: "あ".repeat(31), ...noon })).status, 400);
  await close({ court: "AB", note: "つなげたコート", ...noon });
  assert.deepEqual(
    taken().filter((use) => use.includes("つなげたコート")),
    ["A 25T04-25T05 つなげたコート", "B 25T04-25T05 つなげたコート"],
  );
});

test("休業を押すと、やめられる。まとめて入れた休業は、1 面だけでも、全部でもやめられる", async (t) => {
  const { app, tab } = await opened(t);
  await send(tab, { do: "close", scope: "day", note: "大会" });
  const table = await tab.get(`${TOP}/schedule`);
  const path =
    /href="(\/staff\/t\/t1\/closures\/[^"#]*)#d-2026-12-25"/.exec(table.text)?.[1] ?? assert.fail("休業が無い");
  const page = await tab.get(path);
  const panel = panelOf(page.text);
  assert.equal(
    plain(/<dl[^>]*>(.*?)<\/dl>/s.exec(panel)?.[1] ?? ""),
    "日時 2026年12月25日（金） 0:00〜24:00 コート Aコート 理由 大会",
  );
  assert.deepEqual(names(panel, /<button[^>]*>([^<]*)</g), ["この休業をやめる", "同じ時間の 2 面の休業をやめる"]);
  const back = `${TOP}/schedule?date=${FRIDAY}&done=reopened#top`;
  assert.equal((await press(tab, path, "この休業をやめる")).location, back);
  const reopened = await tab.get(back);
  assert.deepEqual(screen(reopened).notices, ["info: 休業をやめました。12月25日の表を見る"]);
  assert.match(reopened.text, /<a href="#d-2026-12-25">12月25日の表を見る<\/a>/);
  assert.deepEqual(rows(app, "courtUse", "courtId"), [["B"]]);
  assert.equal((await tab.get(path)).location, `${TOP}/schedule?date=${FRIDAY}&done=gone#top`, "やめた休業");
  assert.equal((await tab.post(`${path}/remove`)).status, 404);

  const morning = { do: "close", start: String(h(10)), end: String(h(12)) };
  await send(tab, { ...morning, note: "大会" });
  await send(tab, { ...morning, scope: "all", date: "2026-12-26" });
  const next = await tab.get(`${TOP}/schedule?date=2026-12-26&view=day`);
  const both =
    /href="(\/staff\/t\/t1\/closures\/[^"?#]*)\?date=2026-12-26&amp;view=day#/.exec(next.text)?.[1] ??
    assert.fail("休業が無い");
  await press(tab, both, "同じ時間の 2 面の休業をやめる");
  assert.deepEqual(rows(app, "courtUse", "courtId").flat().map(String).sort(), ["A", "B"], "ほかの日の休業は残る");
});

/** 取り消すボタンの文。取り消した側と、キャンセル料を選ぶ */
const FEES = /<button[^>]* name="fee"[^>]*>([^<]*)</g;
test("取り消すときは、お客さんの連絡か施設の都合かのボタンを選ぶ。お客さんの連絡なら規定のキャンセル料か 0 円、施設の都合なら 0 円で記録し、枠はすぐ空く。アドレスがあれば、メールで知らせる", async (t) => {
  const { app, tab } = await opened(t);
  const first = await book(tab, { email: "taro@example.jp" });
  const other = { name: "佐藤 次郎", phone: "09000000003", known: "09000000003" };
  const second = await book(tab, { ...other, start: String(h(10)), end: String(h(12)) });
  await app.settle();
  const before = app.mails().length;
  const open = await tab.get(first);
  assert.match(
    plain(panelOf(open.text)),
    /規定のキャンセル料は、8,000円（50%）です。取り消すと、お客さんにメールで知らせます。 雨や設備の故障などで使えないときは、「施設の都合で」を選んでください。/,
  );
  assert.deepEqual(names(panelOf(open.text), FEES), [
    "お客さんの連絡で、規定どおり取り消す",
    "お客さんの連絡で、0円で取り消す",
    "施設の都合で、0円で取り消す",
  ]);
  assert.equal((await press(tab, first, "お客さんの連絡で、規定どおり取り消す")).location, `${first}#d-${FRIDAY}`);
  const done = await tab.get(first);
  assert.match(joined(panelOf(done.text)), /取り消した予約です。キャンセル料は、8,000円です。/);
  assert.doesNotMatch(panelOf(done.text), /<button|「今日」/, "取り消した予約は、もう変えられない");
  assert.deepEqual(
    cells(done.text).filter((cell) => cell),
    ["10時から12時まで、 佐藤 次郎"],
    "もう 1 件は残る",
  );
  assert.deepEqual(rows(app, "booking", "status", "cancelFee", "canceledBy"), [
    ["canceled", 8000, "customer"],
    ["booked", null, null],
  ]);
  await app.settle();
  const mails = app.mails().slice(before);
  assert.deepEqual(
    mails.map((mail) => [mail.to, mail.subject, /キャンセル料：(.*)/.exec(mail.text)?.[1]]),
    [["taro@example.jp", "【テスト会員】予約を取り消しました", "8,000円（施設でお支払いください）"]],
  );
  assert.match(mails[0]?.text ?? "", /うみが、次の予約を取り消しました。/, "操作したのは、どちらの側でも施設");
  // 空いた枠に、すぐ入れられる
  const third = await book(tab, { name: "鈴木 花子" });

  await press(tab, second, "施設の都合で、0円で取り消す");
  assert.match(joined(panelOf((await tab.get(second)).text)), /取り消した予約です。キャンセル料は、0円です。/);
  await app.settle();
  assert.equal(app.mails().length, before + 1, "アドレスの無い予約では送らない");
  await press(tab, third, "お客さんの連絡で、0円で取り消す");
  assert.deepEqual(rows(app, "booking", "status", "cancelFee", "canceledBy"), [
    ["canceled", 8000, "customer"],
    ["canceled", 0, "staff"],
    ["canceled", 0, "customer"],
  ]);
});

test("取り消した予約は、その日の表の下に、時刻の順に、時刻・コート・名前・キャンセル料が並び、押すと、その予約が開く。無い日には、何も出ない", async (t) => {
  const { app, tab } = await opened(t);
  const other = { name: "佐藤 次郎", phone: "09000000003", known: "09000000003" };
  const late = await book(tab);
  const early = await book(tab, { ...other, start: String(h(10)), end: String(h(12)) });
  const beside = await book(tab, { ...other, court: "B", price: "18000", quoted: "18000" });
  const kept = await book(tab, { start: String(h(13)), end: String(h(14)), price: "8000", quoted: "8000" });
  const schedule = async (query = "") => (await tab.get(`${TOP}/schedule?date=${FRIDAY}${query}`)).text;
  assert.equal(canceledOn(await schedule()), null, "取り消した予約が無い");
  await press(tab, late, "お客さんの連絡で、規定どおり取り消す");
  assert.deepEqual(canceledOn(await schedule()), ["19:00〜21:00 Aコート 山田 太郎 キャンセル料 8,000円"], "1 件だけ");
  await press(tab, early, "施設の都合で、0円で取り消す");
  await press(tab, beside, "お客さんの連絡で、規定どおり取り消す");
  const week = await schedule();
  assert.deepEqual(canceledOn(week), [
    "10:00〜12:00 Aコート 佐藤 次郎 キャンセル料 0円",
    "19:00〜21:00 Aコート 山田 太郎 キャンセル料 8,000円",
    "19:00〜21:00 Bコート 佐藤 次郎 キャンセル料 9,000円",
  ]);
  assert.deepEqual(
    cells(week).filter((cell) => cell),
    ["13時から14時まで、 山田 太郎"],
    "表には、残っている予約だけ",
  );
  const shut = ["2026-12-23", "2026-12-24", "2026-12-26"];
  for (const date of shut) assert.equal(canceledOn(week, date), null, date);
  assert.equal(week.match(/取り消した予約<\/h3>/g)?.length, 1);
  // 選ぶと、その予約の内容が開き、どれを選んでいるかが分かる。1 日の表なら、移った先も 1 日の表
  const links = (html: string) => names(html, /<li id="c-[^"]*"><a href="([^"]*)"/g);
  assert.deepEqual(
    links(week),
    [early, late, beside].map((path) => `${path}#d-${FRIDAY}`),
  );
  const day = await schedule("&view=day");
  assert.deepEqual([canceledOn(day), links(day)[1]], [canceledOn(week), `${late}?view=day#d-${FRIDAY}`]);
  const picked = (await tab.get(late)).text;
  assert.match(joined(panelOf(picked)), /取り消した予約です。キャンセル料は、8,000円です。/);
  const current = (html: string) => names(html, /<li id="c-[^"]*"><a href="([^"#]*)[^"]*" aria-current="true"/g);
  assert.deepEqual([current(picked), current(week), current((await tab.get(kept)).text)], [[late], [], []]);
  // 来なかった予約は、表に残る
  t.mock.timers.setTime(timeOf(FRIDAY, h(15)).getTime());
  app.db
    .prepare(`UPDATE "booking" SET "status" = 'noShow', "cancelFee" = 8000 WHERE "id" = ?`)
    .run(kept.split("/").at(-1) ?? "");
  assert.equal(canceledOn((await tab.get(kept)).text)?.length, 3);
});

test("見ている間にキャンセル料が変わったら、取り消さずに、新しい金額を見せる。かからないときは、側だけを選ぶボタンが 2 つ出る", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab);
  /** いまの画面を開いておき、金曜の 16 時（100% の段）になってから押す */
  const late = async (...labels: string[]) => {
    t.mock.timers.setTime(NOW.getTime());
    const { text } = await tab.get(path);
    t.mock.timers.setTime(timeOf(FRIDAY, h(16)).getTime());
    for (const label of labels) {
      const refused = await button(tab, text, label)();
      assert.equal(refused.status, 400, label);
      const panel = panelOf(refused.text);
      assert.match(panel, /予約の内容かキャンセル料が変わりました。確かめて、もう一度押してください。/);
      assert.match(panel, /規定のキャンセル料は、16,000円（100%）です。/);
      assert.match(panel, /<details open>/);
    }
  };
  await late("お客さんの連絡で、規定どおり取り消す", "お客さんの連絡で、0円で取り消す", "施設の都合で、0円で取り消す");
  // 側の無い値（ボタンを分ける前に開いた画面）と、画面に無い組み合わせ（施設の都合で、規定どおり）も断る
  for (const fee of ["16000", "0", "", "x", "1,booked,16000,0", "1,booked,16000,16000,staff"])
    assert.equal((await tab.post(`${path}/cancel`, { fee })).status, 400, fee);
  app.db.prepare(`UPDATE "booking" SET "fees" = '[{"unit":"hour","before":3,"percent":100}]'`).run();
  await late("お客さんの連絡で取り消す", "施設の都合で取り消す");
  assert.deepEqual(rows(app, "booking", "status"), [["booked"]]);

  app.db.prepare(`UPDATE "booking" SET "fees" = '[]'`).run();
  const free = panelOf((await tab.get(path)).text);
  assert.match(free, /キャンセル料は、かかりません。/);
  assert.deepEqual(names(free, FEES), ["お客さんの連絡で取り消す", "施設の都合で取り消す"]);
  assert.equal((await press(tab, path, "お客さんの連絡で取り消す")).location, `${path}#d-${FRIDAY}`);
  assert.deepEqual(rows(app, "booking", "status", "cancelFee", "canceledBy"), [["canceled", 0, "customer"]]);
});

test("確かめ直しの画面と同じ URL を開くと、取り消さずに、表のある予約の画面へ移る。1 日の表なら、1 日の表のまま", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab);
  for (const view of ["", "?view=day"]) {
    t.mock.timers.setTime(NOW.getTime());
    const { text } = await tab.get(path + view);
    // 見ている間に、100% の段になった
    t.mock.timers.setTime(timeOf(FRIDAY, h(16)).getTime());
    const refused = await button(tab, text, "施設の都合で、0円で取り消す")();
    assert.equal(refused.status, 400);
    assert.deepEqual(names(panelOf(refused.text), /action="([^"]*\/cancel[^"]*)"/g), [`${path}/cancel${view}`]);
    const { location } = await tab.get(`${path}/cancel${view}`);
    assert.equal(location, `${path}${view}#d-${FRIDAY}`);
    const { status, text: shown } = await tab.get(location ?? "");
    assert.equal(status, 200);
    assert.match(shown, / data-fresh/, "表を取り直すスクリプト（schedule.client.js）が読む所");
    assert.match(panelOf(shown), /規定のキャンセル料は、16,000円（100%）です。/);
  }
  assert.deepEqual(rows(app, "booking", "status", "cancelFee"), [["booked", null]]);
});

test("取り消しを押すまでに、ほかの人が予約を変えていたら、取り消さずに、いまの内容を出す。もう取り消していれば、その予約を見せる", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab, { email: "taro@example.jp" });
  await app.settle();
  const mails = app.mails().length;
  const edit = (date: string, version: string) => tab.post(`${path}/edit`, { ...SAME, date, version, notify: "" });
  const refused = (res: Awaited<ReturnType<typeof press>>, date: string) => {
    assert.equal(res.status, 400);
    assert.match(panelOf(res.text), /予約の内容かキャンセル料が変わりました。/);
    assert.match(plain(panelOf(res.text)), new RegExp(`日時 2026年${date}`), "いまの日時");
    assert.deepEqual(rows(app, "booking", "status", "cancelFee"), [["booked", null]]);
  };
  const { text } = await tab.get(path);
  await edit("2026-12-26", "1");
  const labels = names(panelOf(text), FEES);
  assert.equal(labels.length, 3);
  for (const label of labels) refused(await button(tab, text, label)(), "12月26日");
  // 確かめた後、書き込む直前に、ほかの人が直す
  beforeWrite(app, () => edit("2026-12-24", "2"));
  refused(await press(tab, path, "施設の都合で、0円で取り消す"), "12月24日");

  const late = button(tab, (await tab.get(path)).text, "施設の都合で、0円で取り消す");
  t.mock.timers.setTime(timeOf("2026-12-24", h(10)).getTime());
  await press(tab, TOP, "受付", path);
  assert.equal((await late()).status, 400, "受付済みになっている");
  await press(tab, path, "お客さんの連絡で、規定どおり取り消す");
  assert.equal((await late()).location, `${path}#d-2026-12-24`);
  assert.deepEqual(
    rows(app, "booking", "status", "cancelFee", "canceledBy"),
    [["canceled", 8000, "customer"]],
    "後から押した「施設の都合で」では、変わらない",
  );
  await app.settle();
  assert.equal(app.mails().length, mails + 1, "知らせるのは、取り消したときの 1 通だけ");
});

test("キャンセル料は、予約したときの段で計算する。後で設定を変えても、前の予約には効かない", async (t) => {
  const { app, tab } = await opened(t);
  const path = await book(tab);
  app.db.prepare(`UPDATE "facility" SET "courtFees" = '[{"unit":"day","before":90,"percent":100}]'`).run();
  assert.match(panelOf((await tab.get(path)).text), /8,000円（50%）/);
});

test("チーム名を表に出すかは、はじめは施設の設定で、1 件ごとに変えられる", async (t) => {
  const { app, tab } = await opened(t);
  const seen = async () =>
    /class="taken [^"]*"><span class="unseen">[^<]*<\/span>([^<]*)</.exec(
      (await app.browser().get("/f/umi")).text,
    )?.[1];
  const path = await book(tab, { teamName: "みなとFC" });
  assert.equal(await seen(), "みなとFC");
  assert.match(panelOf((await tab.get(path)).text), /お客さんのスケジュール表には「みなとFC」と出ます。/);
  assert.equal((await tab.post(`${path}/team-name`, { show: "" })).location, `${path}#d-${FRIDAY}`);
  assert.equal(await seen(), "予約済み");
  assert.match(panelOf((await tab.get(path)).text), /お客さんのスケジュール表には「予約済み」と出ます。/);
  await press(tab, path, "チーム名を出す");
  assert.equal(await seen(), "みなとFC");
  await press(tab, path, "施設の都合で、0円で取り消す");

  app.db.prepare('UPDATE "facility" SET "showTeam" = 0').run();
  const hidden = await book(tab, { teamName: "ひみつ" });
  assert.equal(await seen(), "予約済み");
  await press(tab, hidden, "施設の都合で、0円で取り消す");
  // チーム名の無い予約には、選ぶ所が出ない
  assert.doesNotMatch(panelOf((await tab.get(await book(tab, { hideTeam: "1" }))).text), /チーム名を/);
});

test("チーム名を出すボタンを押すまでに、ほかの人がチーム名を直していたら、出さずに、いまのチーム名を見せて確かめてもらう", async (t) => {
  const { app, tab } = await opened(t);
  const shown = () => rows(app, "booking", "teamName", "showName");
  const path = await book(tab, { teamName: "みなとFC" });
  await press(tab, path, "チーム名を出さない");
  const rename = (name: string) => app.db.prepare('UPDATE "booking" SET "teamName" = ?').run(name);
  const opening = async (label: string) => button(tab, (await tab.get(path)).text, label);
  const show = await opening("チーム名を出す");
  rename("ひみつFC");
  // 台帳は、いまの URL を 1 分ごとに取り直すので、開き直せる URL へ移す
  const refused = await tab.get((await show()).location ?? "");
  assert.equal(refused.status, 200);
  assert.match(
    panelOf(refused.text),
    /ほかの人が、チーム名を先に直しました。いまの内容を確かめて、もう一度押してください。/,
  );
  assert.match(panelOf(refused.text), /ひみつFC/);
  assert.deepEqual(shown(), [["ひみつFC", 0]]);
  await button(tab, refused.text, "チーム名を出す")();
  assert.deepEqual(shown(), [["ひみつFC", 1]]);

  // 出さないようにするのは、どの名前でも、すぐ行う。名前が無くなっていれば、選ぶ所は出ない
  const hide = await opening("チーム名を出さない");
  rename("べつのFC");
  await hide();
  assert.deepEqual(shown(), [["べつのFC", 0]]);
  const old = await opening("チーム名を出す");
  rename("");
  const gone = await tab.get((await old()).location ?? "");
  assert.match(panelOf(gone.text), /ほかの人が、チーム名を先に直しました。/);
  assert.doesNotMatch(panelOf(gone.text), /チーム名を出/);
});

test("コートと料金が無い施設では、足す所を案内する。隠したコートは、予約が残っているときだけ行に出る", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const { app, tab } = await signedInStaff(t);
  const empty = await tab.get(`${TOP}/schedule`);
  assert.doesNotMatch(empty.text, /class="board/);
  assert.match(empty.text, /コートと料金を足すと、ここに台帳が出ます。/);
  assert.match(empty.text, /href="\/staff\/t\/t1\/settings\/courts"/);
  addCourts(app);
  await book(tab, { court: "B", price: "18000", quoted: "18000" });
  app.db.prepare(`UPDATE "court" SET "hidden" = 1 WHERE "id" IN ('B', 'AB')`).run();
  const courts = async (date: string) =>
    names((await tab.get(`${TOP}/schedule?date=${date}&view=day`)).text, /<h3 class="court-name">([^<]*)</g);
  assert.deepEqual(await courts(FRIDAY), ["Aコート", "Bコート"]);
  assert.deepEqual(await courts("2026-12-26"), ["Aコート"]);
  assert.equal((await tab.get(`${TOP}/schedule/new?court=B&date=${FRIDAY}&start=600`)).status, 404, "隠したコート");
});

test("料金をすべて消した後も、選んだ予約の内容は出る。表に出すものが無ければ、表の代わりに、足す所を案内する", async (t) => {
  const { app, tab } = await opened(t);
  const [canceled, moved] = [await book(tab), await book(tab, { court: "B", price: "18000", quoted: "18000" })];
  app.db.exec('DELETE FROM "courtRate"');
  const guided = (html: string) => {
    assert.match(html, /<div class="table"[^>]*>.*コートと料金を足すと、ここに台帳が出ます。/s);
    assert.doesNotMatch(html, /class="board/);
    return panelOf(html);
  };
  // 直す日を、何も入っていない週に変えた
  const draft = await tab.post(`${moved}/edit`, { ...SAME, do: "draft", court: "B", date: "2027-01-08" });
  assert.match(guided(draft.text), /<h2>予約を直す<\/h2>/);
  await press(tab, moved, "施設の都合で、0円で取り消す");
  await press(tab, canceled, "施設の都合で、0円で取り消す");
  const left = (await tab.get(canceled)).text;
  assert.match(joined(panelOf(left)), /取り消した予約です。キャンセル料は、0円です。/);
  assert.equal(canceledOn(left)?.length, 2, "取り消した予約だけの週も、表の下に出す");
  const { text } = await tab.get(`${TOP}/schedule?date=2027-01-08`);
  assert.match(text, /コートと料金を足すと、ここに台帳が出ます。/);
  assert.doesNotMatch(text, /class="board/, "何も入っていない週");
});

/** 台帳のルートを、施設 t1 の実際のパスにする。ルートを足すと、ここにも自動で入る */
const paths = (id: string) =>
  ledger.routes.map(({ method, path }) => ({
    method,
    path: path.replace(":id", id).replace(":bookingId", "b1").replace(":useId", "u1"),
  }));

test("台帳は、代表者・管理者・担当者が使える。ほかの施設のスタッフには 404、ログインしていなければログインへ移す", async (t) => {
  const { app, tab } = await opened(t, "owner");
  addStaff(app, "s2", "admin@example.jp", "t1", "admin");
  addStaff(app, "s3", "member@example.jp", "t1", "member");
  addTenant(app, "t2", "やま");
  addStaff(app, "s4", "other@example.jp", "t2", "owner");
  const booked = await book(tab);
  for (const email of ["admin@example.jp", "member@example.jp"]) {
    const staff = await staffTab(app, email);
    const page = await staff.get(`${TOP}/schedule`);
    assert.equal(page.status, 200);
    assert.match(page.text, /<a href="\/staff\/t\/t1\/schedule" aria-current="page">台帳<\/a>/);
    assert.equal((await staff.get(booked)).status, 200);
  }
  const other = await staffTab(app, "other@example.jp");
  assert.equal(paths("t1").length, 16);
  for (const { method, path } of paths("t1")) {
    const visit = (who: Tab) => (method === "GET" ? who.get(path) : who.post(path, FORM));
    assert.equal((await visit(other)).status, 404, path);
    assert.equal((await visit(app.browser())).location, `/staff/login?next=${TOP}`, path);
  }
  // 自分の施設の URL に、ほかの施設の予約と休業の番号を入れても見えない
  const closed = await send(tab, { do: "close", start: String(h(10)), end: String(h(12)) });
  for (const own of [booked, closed.location?.split("?")[0] ?? ""])
    for (const path of [own, `${own}/edit`, `${own}/copy`]) {
      assert.equal((await tab.get(path)).status, 200, path);
      assert.equal((await other.get(path.replace("/t1/", "/t2/"))).status, 404, path);
    }
  const useId = closed.location?.split("?")[0]?.split("/").at(-1);
  const id = booked.split("/").at(-1);
  for (const path of [`bookings/${id}/cancel`, `closures/${useId}/remove`])
    assert.equal((await other.get(`/staff/t/t2/${path}`)).status, 404, path);
  assert.equal((await other.post(`/staff/t/t2/bookings/${id}/cancel`, { fee: "0" })).status, 404);
  assert.equal((await other.post(`/staff/t/t2/bookings/${id}/team-name`, { show: "1" })).status, 404);
  assert.deepEqual(rows(app, "booking", "status"), [["booked"]]);
});
