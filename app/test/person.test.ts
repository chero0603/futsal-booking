// ログインが切れた後と、使う人が替わった後に、前の人の画面を残さないこと（#272）。同じ人がログインし直したら、打ちかけの画面に戻れること。
// 使う人は、画面が知らせる印（src/http/opened-by.ts の appMarks）で見分ける
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { appeared, type Change, type Hidden, keepFresh, loaded, sent, type Tab, watchChanges } from "../src/stale.ts";

const [A, B] = [
  ["会員 A", "a@"],
  ["会員 B", "b@"],
];
/** 登録なしで、アドレスだけを確かめた人 */
const GUEST = ["g@"];
const NOBODY: string[] = [];
const [LOGIN, OTHER] = [true, false];

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  mock.timers.reset();
});
/** 画面をサーバーに求めた時刻。呼ぶたびに進む */
let clock = Date.now() - 10_000_000;
const later = () => (clock += 1000);

/**
 * アプリのタブ。did は、したこと（reload は読み直し、discard と restart は、戻る履歴ごと捨てて開き直す。restart は、出ている画面と同じ
 * アドレスで）、hidden は、見せていないもの
 */
function openTab(at: { isSeen: boolean; isReachable?: boolean } = { isSeen: false }) {
  const tab: Tab = {
    startedAt: 0,
    changedAt: 0,
    leftAt: 0,
    isEditing: false,
    hasDraft: false,
    isWaiting: false,
    going: null,
    uses: 0,
    who: [],
    isLoggingIn: false,
    owner: [],
  };
  const did: string[] = [];
  let hidden: Hidden = null;
  let sending: Change | null = null;
  const fresh = keepFresh(tab, {
    isSeen: () => at.isSeen,
    isSending: () => sending !== null,
    isReachable: () => Promise.resolve(at.isReachable ?? true),
    reload: () => void did.push("reload"),
    discard: () => void did.push("discard"),
    restart: () => void did.push("restart"),
    hide: (what) => {
      hidden = what;
    },
  });
  closers.push(watchChanges(tab, () => void fresh.heard()));
  return {
    tab,
    did,
    hidden: () => hidden,
    /** who の画面が開いた */
    show: async (who: string[] | null, isLoggingIn = OTHER, startedAt = later()) => {
      appeared(tab, startedAt, false);
      const before = sending;
      sending = null;
      await fresh.arrived({ startedAt, who, isLoggingIn }, before);
      loaded(tab);
    },
    type: () => appeared(tab, tab.startedAt, true),
    send: (isLeaving = false) => {
      sending = sent(tab, isLeaving);
      later();
    },
    /** 入力の誤りの画面が出た。読み終わった知らせが、先に届くことがある（Android） */
    refuse: (isLoadedFirst: boolean) => {
      if (isLoadedFirst) loaded(tab);
      appeared(tab, later(), false);
      if (!isLoadedFirst) loaded(tab);
    },
    look: () => {
      at.isSeen = true;
      return fresh.opened();
    },
    leave: () => {
      at.isSeen = false;
      return fresh.heard();
    },
    returned: fresh.returned,
  };
}
type Phone = Record<"mypage" | "booked", ReturnType<typeof openTab>>;
const both = ({ mypage, booked }: Phone) => ({
  did: [mypage.did, booked.did],
  hidden: [mypage.hidden(), booked.hidden()],
});
/** 「マイページ」と「予約」のタブに、who の画面が出ている */
async function using(who: string[], at?: { isSeen: boolean; isReachable?: boolean }): Promise<Phone> {
  const phone = { mypage: openTab({ isSeen: true }), booked: openTab(at) };
  await phone.booked.show(who);
  await phone.mypage.show(who);
  return phone;
}
/** 「マイページ」で画面を開くと、ログインが切れていて、ログイン画面になった */
async function expired(who: string[], at?: { isSeen: boolean; isReachable?: boolean }) {
  const phone = await using(who, at);
  await phone.mypage.show(NOBODY, LOGIN);
  return phone;
}
/** ログイン画面から、who がログインした */
async function logIn({ mypage }: Phone, who: string[]) {
  mypage.type();
  mypage.send();
  await mypage.show(NOBODY, LOGIN);
  mypage.type();
  mypage.send();
  await mypage.show(who);
}

test("ログインが切れた後は、開いたログイン画面から戻れず、ほかのタブの画面も隠す。別の人がログインしたら、どのタブの画面も、戻る履歴ごと捨てる", async () => {
  for (const [who, next] of [
    [A, B],
    [GUEST, B],
    [A, GUEST],
  ] as const)
    for (const isReachable of [true, false]) {
      const phone = await expired([...who], { isSeen: false, isReachable });
      assert.deepEqual(both(phone), { did: [[], []], hidden: ["back", "page"] });
      await logIn(phone, [...next]);
      assert.deepEqual(both(phone).did, [["restart"], ["discard"]], `${who.join()} → ${next.join()}`);
      // 捨てた後は、いまの人の画面
      await phone.mypage.show([...next]);
      await phone.booked.look();
      assert.deepEqual(both(phone), { did: [["restart"], ["discard"]], hidden: [null, null] });
    }
});

test("同じ人がログインし直したら、どのタブも、戻る履歴も打ちかけも残し、ほかのタブは、次に開いたときに読み直す。登録なしで使っていた人が、会員になったときも同じ", async () => {
  for (const [who, next] of [
    [A, A],
    [GUEST, GUEST],
    [GUEST, ["会員 G", ...GUEST]],
    [A, ["会員 A", "new@"]],
  ] as const) {
    const phone = await expired([...who]);
    await logIn(phone, [...next]);
    assert.deepEqual(both(phone), { did: [[], []], hidden: [null, null] }, `${who.join()} → ${next.join()}`);
    await phone.booked.look();
    assert.deepEqual(phone.booked.did, ["reload"]);
  }
});

test("ログインが切れた後に、隠したタブを開くと、サーバーに届かなくても、捨てて開き直す。打ちかけの画面に戻れるタブは、履歴を残して読み直し、出るまで隠す", async () => {
  const phone = await expired(A, { isSeen: false, isReachable: false });
  await phone.booked.look();
  assert.deepEqual(phone.booked.did, ["discard"]);

  for (const isReachable of [true, false]) {
    const { mypage, booked } = await using(A, { isSeen: false, isReachable });
    booked.type();
    await booked.show(A);
    // ほかのタブで何かを終えた後でも、読み直すのは 1 回
    mypage.send();
    await mypage.show(A);
    await mypage.show(NOBODY, LOGIN);
    await booked.look();
    assert.deepEqual([booked.did, booked.hidden()], [["reload"], "page"]);
    // だれでも開ける画面でも、同じ人が戻るまで、「戻る」は使えない
    for (const isLogin of [LOGIN, OTHER]) {
      await booked.show(NOBODY, isLogin);
      assert.deepEqual([booked.did, booked.hidden()], [["reload"], "back"]);
    }
    await logIn({ mypage, booked }, A);
    assert.equal(booked.hidden(), null);
    assert.ok(!booked.did.includes("discard"));
  }
});

test("ログインが切れた後に、だれでも開ける画面が開いたら、戻る履歴を捨てて、同じ画面を開き直す。その後は、「戻る」を使える", async () => {
  const phone = await using(GUEST);
  await phone.mypage.show(NOBODY);
  assert.deepEqual(both(phone), { did: [["restart"], []], hidden: [null, "page"] });
  for (let i = 0; i < 2; i++) await phone.mypage.show(NOBODY);
  assert.deepEqual([phone.mypage.did, phone.mypage.hidden()], [["restart"], null]);
  // 打ったものを送った後の画面からも同じ。もう打ちかけではない
  const done = await using(GUEST);
  done.mypage.type();
  done.mypage.send();
  await done.mypage.show(GUEST);
  await done.mypage.show(NOBODY);
  assert.deepEqual(done.mypage.did, ["restart"]);
  // ログイン画面からも、だれでも開ける画面へ進める
  const left = await expired(A);
  await left.mypage.show(NOBODY);
  assert.deepEqual(left.mypage.did, ["restart"]);
});

test("打っている間と、入力の誤りを直している間に、ほかのタブでログインが切れたと分かっても、そのまま続けられる。ほかのタブへ移ったら隠し、戻ったら捨てる", async () => {
  for (const isRefused of [false, true]) {
    const { mypage, booked } = await using(A, { isSeen: true });
    for (let i = 0; i < 2; i++) booked.type();
    if (isRefused) {
      booked.send();
      booked.refuse(false);
    }
    await mypage.show(NOBODY, LOGIN);
    await booked.returned();
    assert.deepEqual([booked.did, booked.hidden()], [[], null]);
    await booked.leave();
    assert.deepEqual([booked.did, booked.hidden()], [[], "page"]);
    await booked.look();
    assert.deepEqual(booked.did, ["discard"]);
  }
  // どちらでもなければ、見ている間でも、すぐに捨てる
  const looking = await expired(A, { isSeen: true });
  assert.deepEqual(looking.booked.did, ["discard"]);
});

test("だれも本人を確かめていなければ、ログイン画面が開いても、ログインしても、画面を隠さず、捨てない", async () => {
  const phone = await using(NOBODY);
  phone.booked.type();
  await phone.mypage.show(NOBODY, LOGIN);
  assert.deepEqual(both(phone), { did: [[], []], hidden: [null, null] });
  await logIn(phone, A);
  assert.deepEqual(both(phone), { did: [[], []], hidden: [null, null] });
});

test("本人の画面から送って、その人でなくなっていたら（退会・ログイン切れ）、どのタブも、すぐに戻る履歴ごと捨てる。ログアウトは、だれの画面か分からなくても捨てる", async () => {
  for (const [isLeaving, who] of [
    [false, NOBODY],
    [false, B],
    [true, NOBODY],
    [true, null],
  ] as const) {
    const phone = await using(A);
    phone.booked.type();
    phone.mypage.send(isLeaving);
    await phone.mypage.show(who && [...who], LOGIN);
    assert.deepEqual(both(phone).did, [["restart"], ["discard"]], JSON.stringify({ isLeaving, who }));
  }
  const phone = await using(A);
  for (const who of [A, null]) {
    phone.mypage.send();
    await phone.mypage.show(who);
  }
  assert.deepEqual(both(phone), { did: [[], []], hidden: [null, null] }, "本人のまま");
});

test("入力の誤りの画面から、「別のアドレスにする」でログイン画面に進んでも、ほかのタブはそのまま。読み終わった知らせが、画面が出た知らせより先に届いても（Android）同じ。別の人が確かめたら捨てる", async () => {
  for (const isLoadedFirst of [true, false]) {
    const phone = await using(GUEST);
    phone.mypage.type();
    phone.mypage.send();
    phone.mypage.refuse(isLoadedFirst);
    // 登録なしの確認は続いているので、ログイン画面も、その人の画面
    await phone.mypage.show(GUEST, LOGIN);
    assert.deepEqual(both(phone), { did: [[], []], hidden: [null, null] }, `読み終わりが先 ${isLoadedFirst}`);
    phone.mypage.send();
    await phone.mypage.show(B);
    assert.deepEqual(both(phone).did, [["restart"], ["discard"]]);
  }
});

test("使う人が替わる前に求めた画面が、後から届いても、替わったことは忘れない。届いた画面が前の人のものなら、隠すか捨てる", async () => {
  const before = later();
  const phone = await expired(A);
  await logIn(phone, A);
  // ログインし直す前に求めたログイン画面
  await phone.booked.show(NOBODY, LOGIN, before);
  assert.deepEqual(both(phone), { did: [[], []], hidden: [null, null] });

  for (const [isSeen, did, hidden] of [
    [false, [], "page"],
    [true, ["discard"], "page"],
  ] as const) {
    const [mypage, late] = [openTab({ isSeen: true }), openTab({ isSeen })];
    await mypage.show(A);
    const asked = later();
    await mypage.show(NOBODY, LOGIN);
    await late.show(A, OTHER, asked);
    assert.deepEqual([late.did, late.hidden()], [did, hidden]);
    assert.equal(mypage.hidden(), "back");
  }
});

test("スマホの時計が戻って、前の画面を求めた時刻がいまより先になっても、ログインが切れたと分かる", async () => {
  mock.timers.enable({ apis: ["Date"], now: clock + 1_000_000 });
  const phone = await using(A);
  mock.timers.setTime(clock - 300_000);
  await phone.mypage.show(NOBODY, LOGIN, clock - 300_000);
  assert.deepEqual(both(phone), { did: [[], []], hidden: ["back", "page"] });
});
