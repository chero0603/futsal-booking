// ほかのタブで予約やログインなどを終えた後と、日付が変わってからアプリに戻ったときの、画面の読み直し
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import {
  appeared,
  changed,
  isReadyToRefresh,
  isResult,
  keepFresh,
  loaded,
  resumed,
  sent,
  shouldRefresh,
  watchChanges,
  went,
} from "../src/stale.ts";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  mock.timers.reset();
});
const newTab = () => ({
  startedAt: 0,
  changedAt: 0,
  leftAt: 0,
  isEditing: false,
  isWaiting: false,
  going: null,
  uses: 0,
});
/** 開いてあるタブ。画面は時刻 0 に求めた */
function openTab() {
  const tab = newTab();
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

/**
 * 画面を映しているタブ。画面は、時刻 startedAt に求めた。did は、したこと（reload は読み直し、discard は、戻る履歴ごと捨てて開き直す）、
 * asked は、サーバーに届くかを確かめた回数。at で、見ているかと、サーバーに届くか（決まるまで待たせるなら Promise）を変える
 */
function show(startedAt: number, at: { isSeen: boolean; isReachable: boolean | Promise<boolean> }) {
  const tab = { ...newTab(), startedAt };
  const did: string[] = [];
  const isReachable = mock.fn(() => Promise.resolve(at.isReachable));
  const fresh = keepFresh(tab, {
    isSeen: () => at.isSeen,
    isSending: () => false,
    isReachable,
    reload: () => void did.push("reload"),
    discard: () => void did.push("discard"),
  });
  closers.push(watchChanges(tab, () => void fresh.heard()));
  return { tab, did, asked: () => isReachable.mock.callCount(), ...fresh };
}
const settle = () => new Promise(setImmediate);
/** ほかのタブで、送ったものが終わった */
async function finish(change: { at: number; isLeaving: boolean }) {
  changed(openTab().tab, change);
  await settle();
}

test("見ていないタブは、ほかのタブで終わっても、アプリに戻っても、読み直さない。次に開いたときに、1 回だけ読み直す。見ているタブは、すぐに読み直す", async () => {
  const at = { isSeen: false, isReachable: true };
  const hidden = show(1, at);
  const looking = show(1, { isSeen: true, isReachable: true });
  await finish(booked(5));
  await hidden.returned();
  assert.deepEqual([hidden.did, looking.did], [[], ["reload"]]);
  assert.equal(hidden.asked(), 0, "サーバーにも聞かない");
  at.isSeen = true;
  // 届くかを待つ間に、もう一度開いた
  await Promise.all([hidden.opened(), hidden.opened()]);
  assert.deepEqual(hidden.did, ["reload"]);
});

test("サーバーに届くかを待つ間に、ほかのタブへ移ったら、読み直さない。次に開いたときに読み直す", async () => {
  let reach: ((is: boolean) => void) | undefined;
  const reachable = new Promise<boolean>((resolve) => {
    reach = resolve;
  });
  const at = { isSeen: true, isReachable: reachable };
  const { did, opened: open } = show(1, at);
  await finish(booked(5));
  at.isSeen = false;
  reach?.(true);
  await settle();
  assert.deepEqual(did, []);
  at.isSeen = true;
  await open();
  assert.deepEqual(did, ["reload"]);
});

test("ほかのタブで本人でなくなったら、見ていないタブも、圏外でも、打ちかけでも、送った結果やリンクの先を待っていても、すぐに、戻る履歴ごと 1 回だけ捨てる", async () => {
  for (const isSeen of [true, false])
    for (const isReachable of [true, false])
      for (const doing of [{}, { isEditing: true }, { isWaiting: true }, { going: { at: Date.now(), from: 1 } }]) {
        const { tab, did, opened: open, returned } = show(1, { isSeen, isReachable });
        Object.assign(tab, doing);
        await finish(loggedOut(5));
        await Promise.all([open(), returned()]);
        assert.deepEqual(did, ["discard"], JSON.stringify({ isSeen, isReachable, ...doing }));
      }
});

test("本人でなくなった後に求めた画面が出ているタブも、その前の画面へ戻る履歴が残っているので、捨てる。開き直した後は、ほかのタブで終わっても、読み直すだけにする", async () => {
  const { tab, did } = show(6, { isSeen: true, isReachable: true });
  await finish(loggedOut(5));
  assert.deepEqual(did, ["discard"]);
  tab.startedAt = 7;
  await finish(booked(8));
  assert.deepEqual(did, ["discard", "reload"]);
});

const [LIST, EVENT] = ["https://example.com/?date=2026-12-26", "https://example.com/f/minato/events/1"];
/** 見ているタブで、時刻 now に求めた一覧からイベントの札を押して、1 秒たったところ */
function pressCard(now: number, to: string | null = EVENT) {
  mock.timers.reset();
  mock.timers.enable({ apis: ["Date"], now });
  const card = show(now, { isSeen: true, isReachable: true });
  went(card.tab, null, LIST, to);
  mock.timers.tick(1000);
  return card;
}

test("リンクを押した後に、ほかのタブで終わっても、読み直さない（押した画面が開く）。開いた画面を、終わる前に求めていたら、読み直す", async () => {
  // 押した先と、「戻る」（先が分からない）
  for (const to of [EVENT, null])
    for (const [asked, did] of [
      [1500, ["reload"]],
      [2500, []],
    ] as const) {
      const card = pressCard(1000, to);
      await finish(booked(2000));
      assert.deepEqual(card.did, []);
      // 前の画面からの知らせ（スクリプトがアドレスを変えたとき）。デプロイの前から開いていた画面なら、時刻が無い（0）
      for (const before of [1000, 0]) await card.arrived(before);
      assert.deepEqual(card.did, []);
      await card.arrived(asked);
      assert.deepEqual(card.did, did);
      // 決め直すのは 1 回だけ
      await card.arrived(asked);
      assert.deepEqual(card.did, did);
    }
});

test("前の画面で打ちかけたまま、リンクを押していても、開いた画面で打っていなければ、読み直す", async () => {
  const card = pressCard(1000);
  card.tab.isEditing = true;
  await finish(booked(2000));
  await card.arrived(1500);
  assert.deepEqual(card.did, ["reload"]);
});

test("押した画面が届かなくても、10 秒たつか、スマホの時計が戻ったら、読み直せる。画面の中の # のリンクと、同じ画面の読み直しの後は、待たない", async () => {
  const late = pressCard(1000);
  await finish(booked(2000));
  mock.timers.tick(8999);
  await late.opened();
  assert.deepEqual(late.did, []);
  mock.timers.tick(1);
  await late.opened();
  assert.deepEqual(late.did, ["reload"]);

  const back = pressCard(100_000);
  mock.timers.setTime(50_000);
  await finish(booked(50_000));
  assert.deepEqual(back.did, ["reload"]);

  for (const to of [`${LIST}#past`, LIST]) {
    const staying = pressCard(1000, to);
    await finish(booked(2000));
    assert.deepEqual(staying.did, ["reload"], to);
  }
});

test("アプリを開いたまま日付が変わった後に、ほかのタブから移ると、前の日に求めた画面を読み直す。同じ日の画面と、まだ何も出ていないタブは、読み直さない", async () => {
  for (const [shown, did] of [
    [inJapan(24, "23:50:00"), ["reload"]],
    [inJapan(25, "00:00:00"), []],
    [0, []],
  ] as const) {
    mock.timers.reset();
    mock.timers.enable({ apis: ["Date"], now: inJapan(25, "00:10:00") });
    const { tab, did: done, opened: open } = show(shown, { isSeen: true, isReachable: true });
    // 打ちかけの画面も、次に開いたときには読み直す
    tab.isEditing = true;
    await open();
    assert.deepEqual(done, did, String(shown));
  }
});

test("見ていないタブは、日付が変わってアプリに戻っても、読み直さない。見ているタブは、読み直す", async () => {
  mock.timers.enable({ apis: ["Date"], now: inJapan(25, "00:10:00") });
  for (const [isSeen, did] of [
    [true, ["reload"]],
    [false, []],
  ] as const) {
    const tab = show(inJapan(24, "23:50:00"), { isSeen, isReachable: true });
    await tab.returned();
    assert.deepEqual(tab.did, did);
  }
});

/** 時刻 3 に求めた画面から送り、steps の順に知らせが届いた後の、送ったもの */
function after(steps: (number | "読み終わる" | "進む")[], startedAt = 3) {
  const { tab } = openTab();
  tab.startedAt = startedAt;
  const sending = sent(tab, LIST, false);
  for (const step of steps) {
    if (step === "読み終わる") loaded(tab, sending);
    else if (step === "進む") went(tab, sending, LIST, null);
    else appeared(tab, sending, step, false);
  }
  return sending;
}

test("入力の誤りの画面が読み終わった後に、直して送らずに、リンクか「戻る」で進んだら、着いた画面は、送った結果とみなさない", () => {
  const sending = after([7, "読み終わる", "進む", 9, "読み終わる"]);
  assert.equal(isResult(sending, 9), false);
  // 読み終わった画面の、開いた知らせが、進んだ後に届いた。入力の誤りの画面ではなく、済んだ後の画面だった
  assert.equal(isResult(sending, 7), true);
});

test("送った結果の画面が読み終わる前に、「戻る」などで進んだら、次に着いた画面も、送った結果とみなす（退会を見落とさないように）", () => {
  for (const [steps, last] of [
    // 転送されて、結果の画面が出た
    [["進む", 7, "読み終わる"], 7],
    // 送る前の画面の知らせが、送った後に届いた
    [[3, "読み終わる", "進む", 7, "進む", 9], 9],
    // Android は、中断した画面の、読み終わった知らせも届く。取り直した画面から、転送される
    [["進む", 7, "進む", "読み終わる", "進む", 9, "読み終わる"], 9],
  ] as const)
    assert.equal(isResult(after([...steps]), last), true, steps.join(" → "));
  assert.equal(isResult(after([7, "読み終わる", "進む", 9], 0), 9), true, "送った画面を求めた時刻が、分からない");
});

test("送った結果が出たら、待つのをやめ、それまでにほかのタブで終わったものでは読み直さない。その後に終わったものでは、読み直す。送っていなければ、前のものでも読み直す", () => {
  for (const isSent of [true, false]) {
    const { tab } = openTab();
    tab.startedAt = 3;
    const sending = isSent ? sent(tab, LIST, false) : null;
    assert.equal(tab.isWaiting, isSent);
    if (isSent) went(tab, sending, LIST, EVENT);
    changed(openTab().tab, booked(5));
    loaded(tab, sending);
    assert.equal(tab.isWaiting, false);
    assert.equal(shouldRefresh(tab, opened), !isSent);
    changed(openTab().tab, booked(9));
    assert.equal(shouldRefresh(tab, opened), true);
  }
});

test("画面の知らせで、出ている画面を求めた時刻と、打ちかけかを覚える", () => {
  const { tab } = openTab();
  appeared(tab, null, 4, true);
  assert.deepEqual([tab.startedAt, tab.isEditing, tab.uses], [4, true, 1]);
  appeared(tab, null, 6, false);
  assert.deepEqual([tab.startedAt, tab.isEditing, tab.uses], [6, false, 1]);
});
