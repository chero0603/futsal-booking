// ほかのタブで予約やログインなどを終えた後の読み直し
import assert from "node:assert/strict";
import { test } from "node:test";
import { changed, shouldRefresh, watchChanges } from "../src/stale.ts";

/** 開いてあるタブ。印が付いたかを覚えておく */
function openTab() {
  const tab = {
    isStale: false,
    mark: (isStale: boolean) => {
      tab.isStale = isStale;
    },
  };
  return { tab, close: watchChanges(tab.mark) };
}

test("送った後、次の画面が出る前にほかのタブへ移っても、終わったときに、移った先のタブを読み直す。残りは、次に開いたときに読み直す", () => {
  const [search, reservations, mypage] = [openTab().tab, openTab().tab, openTab().tab];
  const idle = { isWaiting: false, isEditing: false };
  // 「さがす」で送り、「予約」に移った。まだ終わっていない
  assert.equal(shouldRefresh({ isFocused: true, isStale: reservations.isStale, ...idle }), false);
  changed(search.mark);
  assert.equal(shouldRefresh({ isFocused: true, isStale: reservations.isStale, ...idle }), true);
  assert.equal(shouldRefresh({ isFocused: false, isStale: mypage.isStale, ...idle }), false);
  assert.equal(shouldRefresh({ isFocused: true, isStale: mypage.isStale, ...idle }), true);
  // 送ったタブには、済んだ後の画面が出ている
  assert.equal(shouldRefresh({ isFocused: true, isStale: search.isStale, ...idle }), false);
});

test("送った結果を待っているタブは、読み直さない。結果の画面が出た後に開いたら、読み直す", () => {
  const [search, reservations] = [openTab().tab, openTab().tab];
  changed(search.mark);
  const tab = { isFocused: true, isStale: reservations.isStale, isEditing: false };
  assert.equal(shouldRefresh({ ...tab, isWaiting: true }), false);
  assert.equal(shouldRefresh({ ...tab, isWaiting: false }), true);
});

test("ほかのタブで送った結果を待つ間に打ち始めたら、終わっても読み直さず、打った内容を残す。次に開いたときに読み直す", () => {
  const [search, mypage] = [openTab().tab, openTab().tab];
  changed(search.mark);
  const tab = { isFocused: true, isStale: mypage.isStale, isWaiting: false };
  assert.equal(shouldRefresh({ ...tab, isEditing: true }), false);
  assert.equal(shouldRefresh({ ...tab, isEditing: false }), true);
});

test("無くなったタブには、印を付けない", () => {
  const { tab, close } = openTab();
  close();
  changed(openTab().tab.mark);
  assert.equal(tab.isStale, false);
});
