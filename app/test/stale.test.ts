// ほかのタブで予約やログインなどを終えた後と、日付が変わってからアプリに戻ったときの、画面の読み直し
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { changed, isReadyToRefresh, resumed, shouldRefresh, watchChanges } from "../src/stale.ts";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});
/** 開いてあるタブ。画面は時刻 0 に求めた */
function openTab() {
  const tab = { startedAt: 0, changedAt: 0, leftAt: 0, isEditing: false, isWaiting: false, uses: 0 };
  const heard: number[] = [];
  const close = watchChanges(tab, () => heard.push(tab.changedAt));
  closers.push(close);
  return { tab, heard, close };
}
/** 見ている間に、ほかのタブで終わったときと、ほかのタブから移ってきたとき */
const seen = { isOpening: false, isSending: false };
const opened = { isOpening: true, isSending: false };
const booked = (at: number) => ({ at, isLeaving: false });
const loggedOut = (at: number) => ({ at, isLeaving: true });

test("送った後、次の画面が出る前にほかのタブへ移っても、終わったときに、移った先のタブを読み直す。残りは、次に開いたときに読み直す", () => {
  const [search, reservations, mypage] = [openTab(), openTab(), openTab()];
  // 「参加する」で送り、「予約」に移った。まだ終わっていない
  assert.equal(shouldRefresh(reservations.tab, opened), false);
  changed(search.tab, booked(5));
  assert.deepEqual([search.heard, reservations.heard], [[], [5]]);
  assert.equal(shouldRefresh(reservations.tab, seen), true);
  assert.equal(shouldRefresh(mypage.tab, opened), true);
  // 送ったタブには、済んだ後の画面が出ている
  assert.equal(shouldRefresh(search.tab, opened), false);
});

test("ほかのタブで送った結果を待つ間に打ち始めたら、終わっても読み直さず、打った内容を残す。次に開いたときに読み直す", () => {
  const { tab } = openTab();
  tab.isEditing = true;
  changed(openTab().tab, booked(5));
  assert.equal(shouldRefresh(tab, seen), false);
  assert.equal(shouldRefresh(tab, opened), true);
});

test("ほかのタブで終わった後に求めた画面は、ほかのタブへ移って戻っても、読み直さない", () => {
  const { tab } = openTab();
  changed(openTab().tab, booked(5));
  tab.startedAt = 5;
  assert.equal(shouldRefresh(tab, opened), false);
  // 終わる前に求めた画面は、終わった後に届いても、前の内容かもしれない
  tab.startedAt = 4;
  assert.equal(shouldRefresh(tab, opened), true);
});

test("続けて終わったものの知らせが、後先になっても、新しい方より前に求めた画面は、読み直す", () => {
  for (const [change, when] of [
    [booked, opened],
    [loggedOut, { ...seen, isSending: true }],
  ] as const) {
    const { tab } = openTab();
    tab.startedAt = 6;
    changed(openTab().tab, change(9));
    changed(openTab().tab, change(5));
    assert.equal(shouldRefresh(tab, when), true);
  }
});

test("送った結果を待っているタブは、開いたときも読み直さない。結果の画面が出た後に開いたら、読み直す", () => {
  const { tab } = openTab();
  tab.isWaiting = true;
  changed(openTab().tab, booked(5));
  for (const when of [seen, opened]) assert.equal(shouldRefresh(tab, { ...when, isSending: true }), false);
  tab.isWaiting = false;
  assert.equal(shouldRefresh(tab, opened), true);
});

test("入力の誤りの画面を見ている間に、ほかのタブで終わっても、打った内容の入った画面を残す。次に開いたときに読み直す", () => {
  const { tab } = openTab();
  changed(openTab().tab, booked(5));
  assert.equal(shouldRefresh(tab, { ...seen, isSending: true }), false);
  assert.equal(shouldRefresh(tab, { ...opened, isSending: true }), true);
});

test("ほかのタブで本人でなくなったら、打ちかけていても、送っている間も、すぐに読み直す。その後に求めた画面は、そのままにする", () => {
  const { tab } = openTab();
  Object.assign(tab, { isEditing: true, isWaiting: true });
  changed(openTab().tab, loggedOut(5));
  // その後に、ほかのタブで何かを終えても、忘れない
  changed(openTab().tab, booked(7));
  for (const isSending of [false, true]) assert.equal(shouldRefresh(tab, { ...seen, isSending }), true);
  tab.startedAt = 6;
  assert.equal(shouldRefresh(tab, seen), false);
});

test("無くなったタブには、知らせない", () => {
  const { heard, close } = openTab();
  close();
  changed(openTab().tab, booked(5));
  assert.deepEqual(heard, []);
});

/** 日本時間の、12 月 day 日の time */
const inJapan = (day: number, time: string) => Date.parse(`2026-12-${day}T${time}+09:00`);

test("前の日（日本時間）に求めた画面は、アプリに戻ったときに読み直す。同じ日に求めた画面は、そのままにする", () => {
  for (const [shown, now, is] of [
    [inJapan(24, "23:59:59"), inJapan(25, "00:00:00"), true],
    [inJapan(22, "12:00:00"), inJapan(25, "09:00:00"), true],
    [inJapan(25, "00:00:00"), inJapan(25, "23:59:59"), false],
    // UTC では、日付が変わっている
    [inJapan(25, "08:59:59"), inJapan(25, "09:00:00"), false],
  ] as const) {
    const { tab } = openTab();
    tab.startedAt = shown;
    assert.equal(shouldRefresh(tab, seen), false, "戻る前");
    resumed(tab, now);
    for (const when of [seen, opened])
      assert.equal(shouldRefresh(tab, when), is, `${new Date(shown).toISOString()} → ${new Date(now).toISOString()}`);
  }
});

test("日付が変わってアプリに戻っても、打ちかけの画面と、送った結果を待つ画面と、入力の誤りの画面は、読み直さない。次に開いたときに読み直す", () => {
  const { tab } = openTab();
  const back = () => {
    tab.startedAt = inJapan(24, "20:00:00");
    resumed(tab, inJapan(25, "09:00:00"));
  };
  tab.isWaiting = true;
  back();
  assert.equal(shouldRefresh(tab, opened), false);
  tab.isWaiting = false;
  assert.equal(shouldRefresh(tab, { ...seen, isSending: true }), false);
  tab.isEditing = true;
  assert.equal(shouldRefresh(tab, seen), false);
  assert.equal(shouldRefresh(tab, opened), true);
});

test("同じ日のうちにアプリに戻っても、ほかのタブで終わったことは忘れない。まだ何も出ていないタブは、読み直さない", () => {
  const { tab } = openTab();
  tab.startedAt = inJapan(25, "10:00:00");
  changed(openTab().tab, booked(inJapan(25, "11:00:00")));
  resumed(tab, inJapan(25, "12:00:00"));
  assert.equal(shouldRefresh(tab, opened), true);
  const starting = openTab().tab;
  resumed(starting, inJapan(25, "12:00:00"));
  assert.equal(shouldRefresh(starting, seen), false);
});

/** 読み直すかを決めている途中。answer で、サーバーに届いたかを渡すと決まる。asked は、確かめた回数 */
function asking(tab: ReturnType<typeof openTab>["tab"], isOpening = true) {
  let reached: ((is: boolean) => void) | undefined;
  const reachable = new Promise<boolean>((resolve) => {
    reached = resolve;
  });
  const isReachable = mock.fn(() => reachable);
  const isReady = isReadyToRefresh(tab, isOpening, { isSending: () => false, isReachable });
  const answer = (is: boolean) => {
    reached?.(is);
    return isReady;
  };
  return { answer, asked: () => isReachable.mock.callCount() };
}

test("古い画面は、サーバーに届くときだけ読み直す。届かなければ残し、次に開いたときに、また確かめる", async () => {
  const { tab } = openTab();
  const fresh = asking(tab);
  assert.deepEqual([await fresh.answer(true), fresh.asked()], [false, 0], "古くなければ、確かめない");
  changed(openTab().tab, booked(5));
  assert.equal(await asking(tab).answer(false), false);
  assert.equal(await asking(tab).answer(true), true);
  assert.equal(await asking(tab, false).answer(true), true, "見ている間に終わったとき");
});

test("届くかを待つ間に、打ち始めたか、ほかの画面へ進んだら、読み直さない。次に開いたときに読み直す", async () => {
  for (const isOpening of [true, false])
    for (const isEditing of [true, false]) {
      const { tab } = openTab();
      changed(openTab().tab, booked(5));
      const waiting = asking(tab, isOpening);
      tab.isEditing = isEditing;
      tab.uses++;
      assert.equal(await waiting.answer(true), false, `開いたとき ${isOpening}、打った ${isEditing}`);
      assert.equal(await asking(tab).answer(true), true);
    }
});

test("届くかを待つ間に、送ったか、新しい画面が出たら、読み直さない", async () => {
  for (const change of [{ isWaiting: true }, { startedAt: 6 }]) {
    const { tab } = openTab();
    changed(openTab().tab, booked(5));
    const waiting = asking(tab);
    Object.assign(tab, change);
    assert.equal(await waiting.answer(true), false, JSON.stringify(change));
  }
});

test("本人でなくなったら、サーバーに届くかを確かめずに読み直す", async () => {
  const { tab } = openTab();
  changed(openTab().tab, loggedOut(5));
  const leaving = asking(tab, false);
  assert.deepEqual([await leaving.answer(false), leaving.asked()], [true, 0]);
});
