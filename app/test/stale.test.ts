// ほかのタブで予約やログインなどを終えた後の読み直し
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { changed, shouldRefresh, watchChanges } from "../src/stale.ts";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});
/** 開いてあるタブ。画面は時刻 0 に求めた */
function openTab() {
  const tab = { startedAt: 0, changedAt: 0, leftAt: 0, isEditing: false, isWaiting: false };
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
