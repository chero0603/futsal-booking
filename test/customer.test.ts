// お客さんとメンバーの規則（docs/booking-staff.md「お客さんとメンバー」）
import assert from "node:assert/strict";
import {
  contactChange,
  expiringDays,
  hidesTeam,
  isSameText,
  memberChange,
  memberLabel,
  memberText,
  mergeNote,
  noteChange,
  type PastTeam,
  searchKeys,
} from "../src/domain/customer.ts";
import { decision as test } from "./decision.ts";

test("メンバーかどうかは、期限の日までなら「メンバー」、過ぎたら「期限切れ」、期限が無ければ「ビジター」と出す", () => {
  assert.equal(memberLabel(null, "2026-12-23"), "ビジター");
  assert.equal(memberLabel("2027-03-31", "2027-03-31"), "メンバー（2027年3月31日まで）");
  assert.equal(memberLabel("2027-03-31", "2027-04-01"), "期限切れ（2027年3月31日まで）");
});

test("期限のある人には、使う日の料金が、メンバーとビジターのどちらかと、期限を出す", () => {
  assert.equal(memberText("2027-03-31", "2027-03-31"), "メンバーの料金です（期限は2027年3月31日）。");
  assert.equal(
    memberText("2027-03-31", "2027-04-01"),
    "メンバーの期限（2027年3月31日）より後の日なので、ビジターの料金です。",
  );
});

test("今月で期限が切れるのは、今日から、月の終わりの日までに切れる人", () => {
  assert.deepEqual(expiringDays("2026-12-23"), { from: "2026-12-23", to: "2026-12-31" });
  assert.deepEqual(expiringDays("2027-02-28"), { from: "2027-02-28", to: "2027-02-28" });
});

test("さがす文字は、空白と、全角と半角と、電話番号の区切りによらずに比べる。番号でない文字は、電話番号とは比べない", () => {
  assert.deepEqual(searchKeys("山田　太郎"), { name: "山田太郎", phone: null, email: "山田 太郎" });
  assert.deepEqual(searchKeys("０９０-1234"), { name: "０９０-1234", phone: "0901234", email: "090-1234" });
  assert.deepEqual(searchKeys(" Taro@Example "), { name: "Taro@Example", phone: null, email: "taro@example" });
  // 数字だけを取り出すと、ほかの人の番号に当たる
  assert.equal(searchKeys("山田9").phone, null);
  assert.equal(searchKeys("9山田").phone, null);
});

test("名前と連絡先を直した記録には、どれを変えたかだけを書く。前と後の値は書かない", () => {
  const before = { name: "山田 太郎", phone: "09000000001", email: null, memberUntil: null };
  const change = (over: Partial<Parameters<typeof contactChange>[0]>) => contactChange(before, { ...before, ...over });
  assert.equal(change({ memberUntil: "2027-03-31" }), "");
  assert.equal(change({ name: "山田 花子" }), "名前");
  assert.equal(change({ phone: "09000000002" }), "電話番号");
  assert.equal(change({ email: "taro@example.jp" }), "メールアドレス");
  assert.equal(
    change({ name: "山田 花子", phone: "09000000002", email: "taro@example.jp" }),
    "名前、電話番号、メールアドレス",
  );
});

test("メンバーの期限を変えた記録には、前と後の期限を書く", () => {
  assert.equal(memberChange(null, "2027-03-31"), "なし → 2027年3月31日");
  assert.equal(memberChange("2027-03-31", "2028-03-31"), "2027年3月31日 → 2028年3月31日");
  assert.equal(memberChange("2027-03-31", null), "2027年3月31日 → なし");
  assert.equal(memberChange("2027-03-31", "2027-03-31"), "");
  assert.equal(memberChange(null, null), "");
});

test("メモと注意を変えた記録には、どちらを変えたかだけを書く", () => {
  const before = { note: "5 番コートを好む", caution: "" };
  const change = (over: Partial<typeof before>) => noteChange(before, { ...before, ...over });
  assert.equal(change({}), "");
  assert.equal(change({ note: "" }), "メモ");
  assert.equal(change({ caution: "大声の苦情あり" }), "注意");
  assert.equal(change({ note: "x", caution: "大声の苦情あり" }), "メモ、注意");
});

test("メモと注意を 2 人が直したとき、自分が直していない欄は、いまの内容のままにする。同じ欄を別の文に直していれば、その欄を知らせる", () => {
  // 見ていた文・送った文・いまの文と、保存する文、ぶつかったか
  const cases = [
    ["前", "前", "前", "前", false],
    ["前", "自分", "前", "自分", false],
    ["前", "", "前", "", false],
    ["前", "前", "相手", "相手", false],
    ["前", "前", "", "", false],
    ["前", "同じ", "同じ", "同じ", false],
    ["前", "自分", "相手", "自分", true],
    ["前", "自分", "", "自分", true],
    ["前", "", "相手", "", true],
    // 見ていた文が届かなければ、いまの文と違えば、ぶつかったものとする
    [undefined, "同じ", "同じ", "同じ", false],
    [undefined, "自分", "相手", "自分", true],
    [undefined, "", "相手", "", true],
  ] as const;
  const still = { note: "そのまま", caution: "そのまま" };
  for (const field of ["note", "caution"] as const)
    for (const [seen, sent, now, note, isClash] of cases) {
      const merged = mergeNote({ ...still, [field]: seen }, { ...still, [field]: sent }, { ...still, [field]: now });
      const why = `${field}: ${[seen, sent, now].join("・")}`;
      assert.deepEqual(merged, { merged: { ...still, [field]: note }, clashes: isClash ? [field] : [] }, why);
    }
  // 1 欄ごとに決める。片方がぶつかっても、もう片方は、直したほうの文にする
  assert.deepEqual(
    mergeNote({ note: "前", caution: "前" }, { note: "前", caution: "自分" }, { note: "相手", caution: "前" }),
    { merged: { note: "相手", caution: "自分" }, clashes: [] },
  );
  assert.deepEqual(
    mergeNote({ note: "前", caution: "前" }, { note: "自分", caution: "前" }, { note: "相手", caution: "相手" }),
    { merged: { note: "自分", caution: "相手" }, clashes: ["note"] },
  );
  assert.deepEqual(
    mergeNote(
      { note: undefined, caution: undefined },
      { note: "自分", caution: "自分" },
      { note: "相手", caution: "相手" },
    ).clashes,
    ["note", "caution"],
  );
});

test("名前とチーム名は、空白と、全角と半角・大文字と小文字だけが違えば、同じとする", () => {
  for (const other of ["みなとFC", "みなと FC", "みなと　ＦＣ", "みなとfc"])
    assert.equal(isSameText("みなとFC", other), true, other);
  for (const other of ["みなと", "ミナトFC", ""]) assert.equal(isSameText("みなとFC", other), false, other);
  assert.equal(isSameText("Straße", "Strasse"), false, "つづりが違う");
});

test("チーム名を出さないかは、近い人の、同じチーム名（無ければ、いちばん新しい）の予約で決まる", () => {
  const taro = (teamName: string, showName: boolean): PastTeam => ({
    customerId: "1",
    name: "山田 太郎",
    teamName,
    showName,
  });
  const hanako = (teamName: string, showName: boolean): PastTeam => ({
    ...taro(teamName, showName),
    customerId: "2",
    name: "山田 花子",
  });
  const jiro = { name: "佐藤 次郎", teamName: "うみかぜ" };
  // 前の予約（新しい順）、入れる人の名前とチーム名、出さないか
  const rows: [PastTeam[], { name: string; teamName: string }, boolean][] = [
    [[], jiro, false],
    [[taro("みなと", false)], jiro, true],
    [[taro("みなと", true)], jiro, false],
    [[taro("はとば", true), taro("みなと", false)], jiro, false],
    [[taro("はとば", true), taro("みなと", false)], { ...jiro, teamName: "みなと" }, true],
    [[taro("はとば", false), taro("みなと", true)], { ...jiro, teamName: "みなと" }, false],
    [[taro("みなと", true), taro("みなと", false)], { ...jiro, teamName: "みなと" }, false],
    // 何人かいれば、名前かチーム名が同じ人だけを見る。どちらも違えば、1 人でも出していなければ、出さない
    [[taro("みなと", false), hanako("はとば", true)], { name: "山田花子", teamName: "うみかぜ" }, false],
    [[taro("みなと", false), hanako("はとば", true)], { ...jiro, teamName: "はとば" }, false],
    [[taro("みなと", false), hanako("はとば", true)], { name: "山田 花子", teamName: "みなと" }, true],
    [[hanako("はとば", true), taro("みなと", false)], jiro, true],
  ];
  for (const [past, v, expected] of rows) assert.equal(hidesTeam(past, v), expected, JSON.stringify([past, v]));
});
