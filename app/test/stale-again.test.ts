// 読み直しの判定の、起きにくい場面: スマホの時計が戻ったときと、リンクの先を待っているとき。ほかの場面は stale.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { changed, shouldRefresh, type Tab, watchChanges } from "../src/stale.ts";

/** 時刻 startedAt に求めた画面が出ているタブ */
function openTab(startedAt: number) {
  const tab: Tab = {
    startedAt,
    changedAt: 0,
    leftAt: 0,
    isEditing: false,
    hasDraft: false,
    isWaiting: false,
    going: null,
    uses: 0,
    who: [],
    isLoggingIn: false,
    sentBy: [],
    owner: [],
    coveredAt: 0,
  };
  watchChanges(tab, () => {});
  return tab;
}
const seen = { isOpening: false, isSending: false };
const opened = { isOpening: true, isSending: false };

test("スマホの時計が戻って、画面を求めた時刻がいまより先になっても、ほかのタブで終わったら読み直す。ログアウトなら、打ちかけでも読み直す。送ったタブは、読み直さない", () => {
  const later = Date.now() + 300_000;
  const [own, booking, leaving] = [openTab(later), openTab(later), openTab(later)];
  leaving.isEditing = true;
  changed(own, { at: Date.now(), isLeaving: false });
  assert.equal(shouldRefresh(booking, opened), true);
  changed(own, { at: Date.now(), isLeaving: true });
  assert.equal(shouldRefresh(leaving, seen), true);
  assert.equal(shouldRefresh(own, opened), false, "送ったタブ");
});

test("リンクを押して、次の画面を待っているタブは、ほかのタブで終わっても、読み直さない。ログアウトなら読み直す", () => {
  const now = Date.now();
  const [own, tab] = [openTab(now), openTab(now - 60_000)];
  tab.going = { at: now, from: tab.startedAt };
  changed(own, { at: now, isLeaving: false });
  assert.equal(shouldRefresh(tab, seen), false);
  changed(own, { at: now, isLeaving: true });
  assert.equal(shouldRefresh(tab, seen), true);
});
