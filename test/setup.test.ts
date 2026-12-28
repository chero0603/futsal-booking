// 公開するまでの一覧の、状態と、次の作業の決め方（src/domain/setup.ts）。画面は test/today-screens.test.ts。決まりは
// docs/booking-staff.md「公開するまでの一覧」
import assert from "node:assert/strict";
import { isOptional, setupOf, type SetupStep } from "../src/domain/setup.ts";
import { decision as test } from "./decision.ts";

/** 済んだ作業（done）と、「使わない」と決めた作業（unused）から、行ごとの状態（1 行の文）と、次の作業と、残りの数 */
const seen = (done: SetupStep[], unused: string[] = []) => {
  const { steps, next, left } = setupOf({ done: new Set(done), unused });
  return { steps: steps.map(({ id, state }) => `${id} ${state}`).join("、"), next, left };
};
const ALL: SetupStep[] = ["guide", "courts", "customers", "closures", "bookings", "events", "poster"];

test("はじめの順は、施設の案内・コートと料金・お客さん・休業・先の予約・イベント・受付の QR で、次は施設の案内、残りは公開を入れて 8 つ", () => {
  assert.deepEqual(seen([]), {
    steps: "guide left、courts left、customers left、closures left、bookings left、events left、poster left",
    next: "guide",
    left: 8,
  });
});

test("済みは「使わない」より先に見る。次は、上から最初の残り。先の行が済んでも、手前の残りが次", () => {
  assert.deepEqual(seen(["guide", "customers", "events"], ["customers", "closures"]), {
    steps: "guide done、courts left、customers done、closures unused、bookings left、events done、poster left",
    next: "courts",
    left: 4,
  });
  assert.equal(seen(["guide", "courts", "customers"], ["closures"]).next, "bookings");
});

test("7 つがすべて済みか「使わない」なら、次は公開だけで、残りは 1 つ", () => {
  assert.deepEqual(seen(["guide", "courts"], ["customers", "closures", "bookings", "events", "poster"]), {
    steps: "guide done、courts done、customers unused、closures unused、bookings unused、events unused、poster unused",
    next: null,
    left: 1,
  });
  assert.equal(seen(ALL).left, 1);
});

test("「使わない」を選べるのは、4 つの取り込みと、受付の QR だけ。施設の案内とコートと料金は、そう覚えていても、残りのまま", () => {
  assert.deepEqual(
    ALL.filter((step) => isOptional(step)),
    ["customers", "closures", "bookings", "events", "poster"],
  );
  assert.equal(isOptional("publish"), false);
  assert.equal(seen([], ["guide", "courts", "publish"]).left, 8);
});
