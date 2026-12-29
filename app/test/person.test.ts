// ログインが切れた後と、使う人が替わった後に、前の人の画面を残さないこと（#272）。同じ人がログインし直したら、打ちかけの画面に戻れること。
// 使う人は、画面が知らせる印（src/http/opened-by.ts の appMarks）で見分ける
import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import {
  appeared,
  type Change,
  emptied,
  type Hidden,
  keepFresh,
  loaded,
  newTab,
  sent,
  watchChanges,
} from "../src/stale.ts";

/** 会員の印は、会員の番号のものと、アドレスのもの */
const [A, B] = [
  ["会員 A", "a@"],
  ["会員 B", "b@"],
];
/** 登録なしで、アドレスだけを確かめた人 */
const GUEST = ["g@"];
const NOBODY: string[] = [];
const [LOGIN, OTHER] = [true, false];

/**
 * どのテストも、スマホの時計が、日本時間の昼の 12 時から始める。いつ流しても、下の clock が同じ日になるように（前の日だと、日付が変わったときの
 * 読み直しが、ここで確かめるものに混ざる。日付の読み直しは stale.test.ts）
 */
const NOON = Date.parse("2026-12-25T12:00:00+09:00");
beforeEach(() => mock.timers.enable({ apis: ["Date"], now: NOON }));
const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
  mock.timers.reset();
});
/** 画面をサーバーに求めた時刻。呼ぶたびに進む */
let clock = NOON - 10_000_000;
const later = () => (clock += 1000);

/**
 * アプリのタブ。did は、したこと（reload は読み直し、discard と restart は、戻る履歴ごと捨てて開き直す。restart は、出ている画面と同じ
 * アドレスで）、hidden は、見せていないもの
 */
function openTab(at: { isSeen: boolean; isReachable?: boolean } = { isSeen: false }) {
  const tab = newTab();
  const did: string[] = [];
  let hidden: Hidden = null;
  let sending: Change | null = null;
  /** WebView を作り直した（web.tsx の reopen）。隠すのもやめる */
  const reopen = (how: string) => {
    did.push(how);
    hidden = null;
    if (how === "discard") sending = null;
  };
  const fresh = keepFresh(tab, {
    isSeen: () => at.isSeen,
    isSending: () => sending !== null,
    isReachable: () => Promise.resolve(at.isReachable ?? true),
    reload: () => void did.push("reload"),
    discard: () => reopen("discard"),
    restart: () => reopen("restart"),
    hide: (what) => {
      hidden = what;
    },
  });
  closers.push(watchChanges(tab, () => void fresh.heard()));
  /** 画面のスクリプトが動いた。前の版のアプリは、この知らせを読まずに捨てる（直す前のコードでも、下の確かめまで進むように） */
  const tell = (who: string[], startedAt: number, isAnswer: boolean) => {
    appeared(tab, startedAt, false);
    if ("told" in fresh) sending = fresh.told({ startedAt, who, isAnswer }, sending);
  };
  /** 出ている画面が読み終わった */
  const finish = async (who: string[] | null, isLoggingIn: boolean, startedAt: number) => {
    const before = sending;
    sending = null;
    await fresh.arrived({ startedAt, who, isLoggingIn }, before);
    loaded(tab);
  };
  return {
    tab,
    did,
    hidden: () => hidden,
    /** who の画面が出たが、読み終わらないうちに、ほかの画面へ進んだ */
    pass: (who: string[], startedAt = later()) => tell(who, startedAt, false),
    /** who の画面が開いた。読み終わる前に、だれのものかを知らせてくる。「戻る」で、前の画面がそのまま出たとき（iPhone）は、知らせてこない */
    show: async (who: string[] | null, isLoggingIn = OTHER, startedAt = later()) => {
      const { length } = did;
      if (who && startedAt > tab.startedAt) tell(who, startedAt, false);
      // 作り直したら、前の画面が読み終わった知らせは届かない
      if (did.length > length) return;
      appeared(tab, startedAt, false);
      await finish(who, isLoggingIn, startedAt);
    },
    finish,
    type: () => appeared(tab, tab.startedAt, true),
    send: (isLeaving = false) => {
      sending = { ...sent(tab, isLeaving), at: later() };
    },
    /** 入力の誤りなどの画面が、転送されずに出た（who のもの）。読み終わった知らせが、先に届くことがある（Android） */
    refuse: (isLoadedFirst: boolean, who: string[], startedAt = later()) => {
      if (isLoadedFirst) loaded(tab);
      tell(who, startedAt, true);
      if (!isLoadedFirst) loaded(tab);
    },
    /** 選んでいるタブをもう一度押した。はじめの画面を、戻る履歴ごと新しくする（web.tsx の reopen） */
    press: () => void emptied(tab),
    look: () => {
      at.isSeen = true;
      return fresh.opened();
    },
    leave: () => {
      at.isSeen = false;
      return fresh.heard();
    },
    returned: fresh.returned,
    edited: fresh.edited,
  };
}
type Phone = Record<"mypage" | "booked", ReturnType<typeof openTab>>;
const both = ({ mypage, booked }: Phone) => ({
  did: [mypage.did, booked.did],
  hidden: [mypage.hidden(), booked.hidden()],
});
/** 「マイページ」と「予約」のタブに、who の画面が出ている */
async function using(who: string[] | null, at?: { isSeen: boolean; isReachable?: boolean }): Promise<Phone> {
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
    // A がアドレスを変えた後に、前のアドレスを使う人
    [A, ["会員 B", "a@"]],
    [A, ["a@"]],
  ] as const)
    for (const isReachable of [true, false]) {
      const phone = await expired([...who], { isSeen: false, isReachable });
      assert.deepEqual(both(phone), { did: [[], []], hidden: ["back", "page"] });
      await logIn(phone, [...next]);
      assert.deepEqual(both(phone).did, [["restart"], ["discard"]], `${who.join()} → ${next.join()}`);
      // 捨てた後は、いまの人の画面
      await phone.mypage.show([...next]);
      await phone.booked.show([...next]);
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

test("登録なしで使っていた人が会員になった後に、「戻る」で、前に求めた画面がそのまま出ても（iPhone）、同じ人なので捨てない。前の人の画面なら捨てる", async () => {
  const member = ["会員 G", ...GUEST];
  for (const [who, did] of [
    [GUEST, []],
    [B, ["discard"]],
  ] as const) {
    const { mypage } = await using(GUEST);
    const { startedAt } = mypage.tab;
    await mypage.show(member);
    await mypage.show([...who], OTHER, startedAt);
    assert.deepEqual([mypage.did, mypage.hidden()], [did, null]);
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
  // 読み終わった知らせが、画面が出た知らせより先に届くことがある（Android）
  loaded(done.mypage.tab);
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
      booked.refuse(false, A);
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

test("ログアウト・退会・登録をやめるを送って、本人でなくなったら、どのタブも、打ちかけでも、すぐに戻る履歴ごと捨てる。断られて、本人のままなら、そのまま", async () => {
  for (const who of [NOBODY, B, null]) {
    const phone = await using(A);
    phone.booked.type();
    phone.mypage.send(true);
    await phone.mypage.show(who, LOGIN);
    // 別の人の画面なら、読み終わる前にも捨てる
    const dropped = who === B ? ["discard", "discard"] : ["discard"];
    assert.deepEqual(both(phone).did, [["restart"], dropped], String(who));
    // 捨てたタブに、打ちかけの画面へ戻る履歴は無い
    await phone.booked.show(B);
    await phone.booked.show(NOBODY);
    assert.deepEqual(phone.booked.did, [...dropped, "restart"]);
  }
  // 結果の画面が開く前に「戻る」で、送る前に求めた画面がそのまま出たら（iPhone）、まだ本人かは分からない
  const back = await using(A);
  const { startedAt } = back.mypage.tab;
  back.booked.type();
  back.mypage.send(true);
  await back.mypage.show(A, OTHER, startedAt);
  assert.deepEqual(both(back).did, [["restart"], ["discard"]]);

  const phone = await using(A);
  phone.booked.type();
  phone.mypage.send(true);
  phone.mypage.refuse(false, A);
  await phone.mypage.show(A);
  assert.deepEqual(both(phone), { did: [[], []], hidden: [null, null] });
});

test("退会を断られた画面から、「戻る」で前の画面がそのまま出ても（iPhone）、選んでいるタブをもう一度押しても、本人のままなので、ほかのタブの打ちかけも戻る先も残る。もう一度押して退会したら、捨てる", async () => {
  for (const isLoadedFirst of [true, false])
    for (const next of ["戻る", "タブ", "退会"]) {
      const phone = await using(A);
      const { mypage, booked } = phone;
      const { startedAt } = mypage.tab;
      booked.type();
      // 退会の画面。読み終わる前に押すこともある
      if (isLoadedFirst) await mypage.show(A);
      else mypage.pass(A);
      mypage.send(true);
      mypage.refuse(isLoadedFirst, A);
      if (next === "退会") {
        mypage.send(true);
        await mypage.show(NOBODY, LOGIN);
        assert.deepEqual(both(phone).did, [["restart"], ["discard"]]);
        continue;
      }
      if (next === "タブ") mypage.press();
      await mypage.show(A, OTHER, next === "戻る" ? startedAt : later());
      assert.deepEqual(both(phone), { did: [[], []], hidden: [null, null] }, next);
      // 打ちかけのタブに移っても、読み直さない
      await booked.look();
      assert.deepEqual([booked.did, booked.tab.isEditing], [[], true], next);
    }
});

test("退会などを断った画面が、別の人のものか、だれのものでもなければ、本人でなくなったとして、ほかのタブも捨てる。送る前に求めた画面が後から出ただけなら、断られたことにしない", async () => {
  for (const [who, isAnswer] of [
    [B, true],
    [NOBODY, true],
    [A, false],
  ] as const) {
    const phone = await using(A);
    const { startedAt } = phone.mypage.tab;
    phone.booked.type();
    phone.mypage.send(true);
    if (isAnswer) phone.mypage.refuse(false, [...who]);
    else phone.mypage.pass([...who]);
    // 別の人の画面が出たら、次の画面を待たずに捨てる
    assert.deepEqual(phone.booked.did, who === B ? ["discard"] : [], who.join());
    await phone.mypage.show(A, OTHER, startedAt);
    assert.deepEqual(
      [phone.mypage.did, phone.booked.did.at(-1)],
      [["restart"], "discard"],
      `${who.join()} ${isAnswer}`,
    );
  }
});

test("画面が読み終わる前にほかの画面へ進み、その間にログインが切れても、読み終わらなかった画面が、だれのものかが分かる。その人が戻るまで「戻る」を使えず、別の人なら捨てる", async () => {
  // だれも確かめていなかったタブで、A の画面が読み終わらなかった
  for (const [next, did, hidden] of [
    [A, [], null],
    [B, ["restart"], null],
  ] as const) {
    const { mypage } = await using(NOBODY);
    mypage.pass(A);
    await mypage.show(NOBODY, LOGIN);
    assert.deepEqual([mypage.did, mypage.hidden()], [[], "back"]);
    await mypage.show([...next]);
    assert.deepEqual([mypage.did, mypage.hidden()], [did, hidden], next.join());
  }
  // A の画面を開いた後に、B の画面が読み終わらなかった。2 人の画面が残っているので、どちらが戻っても捨てる
  for (const next of [A, B]) {
    const { mypage } = await using(A);
    mypage.pass(B);
    assert.deepEqual([mypage.did, mypage.hidden()], [[], "back"]);
    await mypage.show(NOBODY, LOGIN);
    assert.deepEqual([mypage.did, mypage.hidden()], [[], "back"]);
    await mypage.show(next);
    assert.deepEqual(mypage.did, ["restart"], next.join());
  }
  // 読み終わらない画面か、送った結果の画面が出たままのタブも、ログインが切れたと分かったら隠し、開いたら捨てる
  for (const isAnswer of [true, false]) {
    const { mypage: other, booked: left } = await using(NOBODY);
    if (isAnswer) left.refuse(false, A);
    else left.pass(A);
    await other.show(A);
    await other.show(NOBODY, LOGIN);
    assert.deepEqual([left.did, left.hidden()], [[], "page"]);
    await left.look();
    assert.deepEqual(left.did, ["discard"]);
  }
  // ほかのタブも、いまの人が替わったと分かる
  const { mypage, booked } = await using(A);
  mypage.pass(B);
  await booked.look();
  assert.deepEqual(booked.did, ["discard"]);
});

test("別の人がログインした後に、2 つのタブの画面が、同時に読み込まれて、求めた順と違う順に読み終わっても、前の人の画面へ戻る履歴は残らない", async () => {
  // A のログインが切れた。B は「マイページ」でログインを送り、結果が出る前に「予約」へ移る
  const { mypage, booked } = await expired(A);
  mypage.send();
  await mypage.leave();
  await booked.look();
  assert.deepEqual(booked.did, ["discard"]);
  mypage.pass(B);
  const { startedAt } = mypage.tab;
  booked.pass(B);
  // もう捨てていれば、画面の知らせは届かない
  if (!mypage.did.length) await mypage.show(B, OTHER, startedAt);
  await booked.show(B);
  assert.equal(mypage.did.length, 1);
  assert.deepEqual([booked.did, mypage.hidden(), booked.hidden()], [["discard"], null, null]);
});

test("送ったときと、入力の誤りの画面からリンクで進んだときに、ログインが切れていても、隠すだけで、捨てない。同じ人がログインし直したら、打ちかけも戻る履歴も残っている", async () => {
  for (const isRefused of [false, true])
    for (const isLoadedFirst of [false, true]) {
      const phone = await using(A);
      phone.booked.type();
      await phone.booked.show(A);
      phone.mypage.type();
      phone.mypage.send();
      if (isRefused) phone.mypage.refuse(isLoadedFirst, A);
      await phone.mypage.show(NOBODY, LOGIN);
      assert.deepEqual(both(phone), { did: [[], []], hidden: ["back", "page"] }, JSON.stringify({ isRefused }));
      await logIn(phone, A);
      assert.deepEqual(both(phone), { did: [[], []], hidden: [null, null] });
    }
});

test("入力の誤りの画面から、「別のアドレスにする」でログイン画面に進んでも、ほかのタブはそのまま。読み終わった知らせが、画面が出た知らせより先に届いても（Android）同じ。別の人が確かめたら捨てる", async () => {
  for (const isLoadedFirst of [true, false]) {
    const phone = await using(GUEST);
    phone.mypage.type();
    phone.mypage.send();
    phone.mypage.refuse(isLoadedFirst, GUEST);
    // 登録なしの確認は続いているので、ログイン画面も、その人の画面
    await phone.mypage.show(GUEST, LOGIN);
    assert.deepEqual(both(phone), { did: [[], []], hidden: [null, null] }, `読み終わりが先 ${isLoadedFirst}`);
    phone.mypage.send();
    await phone.mypage.show(B);
    assert.deepEqual(both(phone).did, [["restart"], ["discard"]]);
  }
});

test("隠したタブを読み直して、サーバーの誤りの画面が出たら（開いたとは知らせてこない）、それを見せる。読み直す前に求めた画面なら、隠したまま。もう一度開いたら、また読み直す", async () => {
  // 見ているタブでも、打っていなければ、すぐに読み直す
  for (const isSeen of [false, true]) {
    const phone = await using(A, { isSeen });
    const { mypage, booked } = phone;
    booked.edited(later(), true);
    await booked.show(A);
    assert.equal(booked.hidden(), null);
    await mypage.show(NOBODY, LOGIN);
    if (!isSeen) await booked.look();
    assert.deepEqual([booked.did, booked.hidden()], [["reload"], "page"]);
    booked.edited(later(), false);
    assert.equal(booked.hidden(), "page");
    booked.edited(Date.now(), false);
    assert.equal(booked.hidden(), "back");
    await booked.leave();
    assert.equal(booked.hidden(), "page");
    await booked.look();
    assert.deepEqual([booked.did, booked.hidden()], [["reload", "reload"], "page"]);
    // 同じ人が戻った後は、打っても隠さない
    booked.edited(Date.now(), false);
    await logIn(phone, A);
    await booked.show(A);
    booked.edited(Date.now(), true);
    assert.equal(booked.hidden(), null);
  }
});

test("印の無い画面（デプロイの前から開いていた）は、だれのものか分からないので、印のある画面が開いたら、隠すか捨てる。サーバーが印を渡さない間は、何もしない", async () => {
  const phone = await using(null);
  for (const isLogin of [OTHER, LOGIN]) {
    phone.mypage.send();
    await phone.mypage.show(null, isLogin);
  }
  assert.deepEqual(both(phone), { did: [[], []], hidden: [null, null] });
  await phone.mypage.show(NOBODY, LOGIN);
  assert.deepEqual(both(phone), { did: [[], []], hidden: ["back", "page"] });
  await phone.mypage.show(A);
  assert.deepEqual(both(phone).did, [["restart"], ["discard"]]);
  // ログアウトだけは、印が無くても、いつでも分かる
  const left = await using(null);
  left.mypage.send(true);
  await left.mypage.show(null, LOGIN);
  assert.deepEqual(both(left).did, [["restart"], ["discard"]]);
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
    [true, ["discard"], null],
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
  mock.timers.setTime(clock + 1_000_000);
  const phone = await using(A);
  mock.timers.setTime(clock - 300_000);
  await phone.mypage.show(NOBODY, LOGIN, clock - 300_000);
  assert.deepEqual(both(phone), { did: [[], []], hidden: ["back", "page"] });
});

test("スマホの時計が戻り、前の画面を求めた時刻の直前に求めた別の人の画面が、その時刻の後に届いても、使う人が替わったと分かる", async () => {
  mock.timers.setTime(clock + 1_000_000);
  const phone = await using(A);
  mock.timers.setTime(clock - 300_000);
  await phone.mypage.show(NOBODY, LOGIN, clock - 300_000);
  mock.timers.setTime(clock + 1);
  phone.mypage.pass(B, clock - 1);
  assert.deepEqual([phone.booked.did, phone.mypage.hidden()], [["discard"], "back"]);
});

test("別の人がログインした画面が読み終わる前に、ほかのタブで、そのログインも切れたと分かっても、前の人の画面へ戻る履歴は残らない。その人がログインし直したら、戻る履歴ごと捨てる", async () => {
  // A のログインが切れた。B は「マイページ」でログインを送り、結果が出る前に「予約」へ移る
  const { mypage, booked } = await expired(A);
  mypage.send();
  await mypage.leave();
  await booked.look();
  mypage.pass(B);
  const { startedAt } = mypage.tab;
  // B のログインも切れていて、「予約」のログイン画面が、先に開いた
  await booked.show(NOBODY, LOGIN);
  await mypage.show(B, OTHER, startedAt);
  assert.deepEqual([mypage.did, mypage.hidden()], [[], "page"]);
  booked.send();
  await booked.show(B);
  assert.deepEqual([mypage.did, mypage.hidden()], [["discard"], null]);
});

test("ログインが切れたことは、開いた画面が読み終わらなくても分かる。前の人の画面と、そこへ戻る履歴を隠し、同じ人がログインし直したら、打ちかけも戻る履歴も残っている", async () => {
  for (const isAnswer of [false, true]) {
    const phone = await using(A);
    phone.booked.type();
    await phone.booked.show(A);
    // ログイン画面か、だれのものでもない、送った結果の画面
    if (isAnswer) phone.mypage.refuse(false, NOBODY);
    else phone.mypage.pass(NOBODY);
    assert.deepEqual(both(phone), { did: [[], []], hidden: ["back", "page"] });
    // 読み終わる前に、ほかのタブへ移っても、捨てない（ログイン画面か、だれでも開ける画面か、まだ分からない）
    await phone.mypage.leave();
    assert.deepEqual(both(phone), { did: [[], []], hidden: ["back", "page"] });
    phone.mypage.pass(A);
    assert.deepEqual(both(phone), { did: [[], []], hidden: [null, null] });
  }
});

test("使う人が替わったか、ログインが切れたと分かった後に、前の人の画面が届いたら、読み終わるのを待たずに隠す。捨てるのは、読み終わってから（押した先を開き直せるように）。いま使っている人の画面は、読み終わる前でも見せる", async () => {
  for (const [next, isSeen, before, did, hidden] of [
    [B, true, "page", ["discard"], null],
    [B, false, "page", ["discard"], null],
    // A がアドレスを変えた後に、前のアドレスを使う人
    [["会員 B", "a@"], true, "page", ["discard"], null],
    [NOBODY, true, "page", ["discard"], null],
    [NOBODY, false, "page", [], "page"],
    [A, true, null, [], null],
  ] as const) {
    const [mypage, late] = [openTab({ isSeen: true }), openTab({ isSeen })];
    await mypage.show(A);
    const asked = later();
    await mypage.show([...next], next === NOBODY ? LOGIN : OTHER);
    late.pass(A, asked);
    assert.deepEqual([late.did, late.hidden()], [[], before], `${next.join()} ${isSeen}`);
    await late.show(A, OTHER, asked);
    assert.deepEqual([late.did, late.hidden()], [did, hidden], `${next.join()} ${isSeen}`);
  }
});

test("別の人が使った後に、その人のログインも切れてから、その前の人の画面が届いたら、送ったものの返事でも、すぐに隠して捨てる", async () => {
  for (const isAnswer of [false, true]) {
    const [mypage, late] = [openTab({ isSeen: false }), openTab({ isSeen: true })];
    await late.show(A);
    const asked = later();
    late.send();
    await mypage.show(B);
    assert.deepEqual(late.did, ["discard"]);
    late.send();
    await mypage.show(NOBODY, LOGIN);
    if (isAnswer) late.refuse(false, A, asked);
    else {
      late.pass(A, asked);
      assert.equal(late.hidden(), "page");
      await late.show(A, OTHER, asked);
    }
    assert.deepEqual(late.did, ["discard", "discard"]);
  }
});

test("退会を断られた画面が、ログインが切れたと分かった後に出たら、見せたままにしない", async () => {
  const { mypage, booked } = await using(A, { isSeen: false });
  mypage.send(true);
  const asked = later();
  await booked.show(NOBODY, LOGIN);
  assert.deepEqual(mypage.did, []);
  mypage.refuse(false, A, asked);
  assert.deepEqual(mypage.did, ["discard"]);
});

test("登録なしの人が「別のアドレスにする」で別の人を確かめた画面が、その確認も切れたと分かった後に出たら、読み終わるまで隠して捨てる。入力の誤りの画面なら残して、前の人の画面へは戻さない", async () => {
  for (const isAnswer of [false, true]) {
    const { mypage, booked } = await using(GUEST);
    await mypage.show(GUEST, LOGIN);
    mypage.send();
    const asked = later();
    await booked.show(NOBODY, LOGIN);
    if (isAnswer) {
      mypage.refuse(false, B, asked);
      assert.deepEqual([mypage.did, mypage.hidden()], [[], "back"]);
    } else {
      mypage.pass(B, asked);
      assert.deepEqual([mypage.did, mypage.hidden()], [[], "page"]);
      await mypage.show(B, OTHER, asked);
      assert.deepEqual([mypage.did, mypage.hidden()], [["discard"], null]);
    }
  }
});

test("前の人の画面が後から届いて捨てたら、その前に送ったものは、いまの人が終えたことにしない", async () => {
  for (const [next, isAnswer] of [
    [B, false],
    [B, true],
    [["会員 B", "a@"], true],
  ] as const) {
    const [mypage, late] = [openTab({ isSeen: true }), openTab({ isSeen: false })];
    await late.show(NOBODY, LOGIN);
    late.send();
    const asked = later();
    await mypage.show([...next]);
    // 送った結果の画面は、開いたと知らせてこない
    if (isAnswer) late.refuse(false, A, asked);
    else await late.show(A, OTHER, asked);
    assert.deepEqual(late.did, ["discard"]);
    await late.show([...next]);
    await mypage.look();
    assert.deepEqual(mypage.did, []);
  }
});

test("送った結果の画面が、ログインが切れたと分かった後に届いても、本人が送ったものなので、ログインし直したら、ほかのタブを読み直す", async () => {
  const { mypage, booked } = await using(A);
  const search = openTab();
  await search.show(A);
  mypage.send();
  const asked = later();
  await mypage.leave();
  await booked.show(NOBODY, LOGIN);
  mypage.pass(A, asked);
  await mypage.show(A, OTHER, asked);
  await booked.show(A);
  await search.look();
  assert.deepEqual([search.did, search.hidden()], [["reload"], null]);
});

test("だれも本人を確かめていないときに送り、だれのものでもない画面が出たら、ほかのタブは、次に開いたときに読み直す。誤りの画面で直している間は、ほかのタブで終わっても、読み直さない", async () => {
  const { mypage, booked } = await using(NOBODY);
  mypage.send();
  await mypage.show(NOBODY);
  await booked.look();
  assert.deepEqual(both({ mypage, booked }), { did: [[], ["reload"]], hidden: [null, null] });
  mypage.send();
  mypage.refuse(false, NOBODY);
  booked.send();
  await booked.show(NOBODY);
  await mypage.returned();
  assert.deepEqual(mypage.did, []);
});

test("退会を断られた画面を求めた時刻が、送った知らせがアプリに届いた時刻より少し早くても（Android）、本人のままなので、選んでいるタブをもう一度押した後も、ほかのタブの打ちかけは残る", async () => {
  const phone = await using(A);
  const { mypage, booked } = phone;
  booked.type();
  await mypage.show(A);
  const asked = later();
  mypage.send(true);
  mypage.refuse(false, A, asked);
  mypage.press();
  await mypage.show(A);
  assert.deepEqual(both(phone), { did: [[], []], hidden: [null, null] });
  await booked.look();
  assert.deepEqual([booked.did, booked.tab.isEditing], [[], true]);
});

test("登録なしで使い始めた人が会員になり、続けてメールアドレスを変えても、同じ人なので、どのタブも捨てない。別の人が、変える前のアドレスで使い始めたら捨てる", async () => {
  const [member, moved] = [
    ["会員 G", ...GUEST],
    ["会員 G", "new@"],
  ];
  // 「予約」には、登録なしのときの画面だけが残っているか、会員になった後の画面もある
  for (const isReopened of [false, true])
    for (const [next, did] of [
      [moved, []],
      [["会員 B", ...GUEST], ["discard"]],
    ] as const) {
      const { mypage, booked } = await using(GUEST);
      booked.type();
      mypage.send();
      await mypage.show(member);
      if (isReopened) {
        await booked.show(member);
        booked.type();
      }
      mypage.send();
      await mypage.show(moved);
      // その後でログインが切れても、同じ人がログインし直すまで、隠しておくだけ
      await mypage.show(NOBODY, LOGIN);
      assert.deepEqual([booked.did, booked.hidden()], [[], "page"], String(isReopened));
      mypage.send();
      await mypage.show([...next]);
      assert.deepEqual([booked.did, booked.hidden()], [did, null], `${next.join()} ${isReopened}`);
    }
});

test("登録なしのときに求めた画面が、会員になった後に届いてから、メールアドレスを変えても、同じ人なので、どのタブも捨てない", async () => {
  const phone = await using(GUEST);
  const asked = later();
  phone.mypage.send();
  await phone.mypage.show(["会員 G", ...GUEST]);
  phone.booked.pass(GUEST, asked);
  phone.mypage.send();
  await phone.mypage.show(["会員 G", "new@"]);
  assert.deepEqual(both(phone), { did: [[], []], hidden: [null, null] });
});

test("登録なしで使い始めた人が会員になり、ログインが切れた後に、同じアドレスの登録なしに戻っても、登録なしのときの画面だけのタブは捨てない。会員のときの画面があるタブは捨てる", async () => {
  for (const [isReopened, did] of [
    [false, []],
    [true, ["discard"]],
  ] as const) {
    const { mypage, booked } = await using(GUEST);
    booked.type();
    mypage.send();
    const member = ["会員 G", ...GUEST];
    await mypage.show(member);
    if (isReopened) await booked.show(member);
    await mypage.show(NOBODY, LOGIN);
    mypage.send();
    await mypage.show(GUEST);
    assert.deepEqual([booked.did, booked.hidden()], [did, null], String(isReopened));
  }
});

test("前の人の画面が戻る履歴に残っているタブを、ログインが切れたと分かって読み直している間は、もう一度知らされても、前の画面が読み終わっても、隠したままにする", async () => {
  const { mypage, booked } = await expired(A);
  // B の画面で打って、次の画面へ進んだ。どちらも読み終わっていない
  mypage.pass(B);
  mypage.type();
  mypage.pass(B);
  const asked = later();
  for (let n = 0; n < 2; n++) {
    await booked.show(NOBODY, LOGIN);
    assert.deepEqual([mypage.did, mypage.hidden()], [["reload"], "page"]);
  }
  // 読み直す前の画面が、いま読み終わっても同じ
  await mypage.finish(B, OTHER, mypage.tab.startedAt);
  assert.deepEqual([mypage.did, mypage.hidden()], [["reload"], "page"]);
  // 読み直す前に求めた画面が、後から届いて、そこに打っても同じ（見せると、打ったものが、読み直した画面が出たときに消える）
  mypage.pass(B, asked);
  mypage.type();
  await mypage.finish(B, OTHER, asked);
  assert.deepEqual([mypage.did, mypage.hidden()], [["reload"], "page"]);
});

test("ログインが切れたとほかのタブで分かった後に、本人の画面が届き、読み終わる前に欄に打ったら、読み終わったときに、打った画面を見せる。ほかの人の画面も残っていれば、そこへは戻さない", async () => {
  for (const [first, hidden] of [
    [A, null],
    [B, "back"],
  ] as const) {
    const [mypage, booked] = [openTab({ isSeen: true }), openTab()];
    await mypage.show(NOBODY);
    mypage.pass(first);
    mypage.pass(A);
    mypage.send();
    const asked = later();
    await booked.show(NOBODY, LOGIN);
    mypage.pass(A, asked);
    assert.deepEqual([mypage.did, mypage.hidden()], [[], "page"]);
    mypage.type();
    // 読み終わるまでは、隠したまま
    assert.equal(mypage.hidden(), "page");
    await mypage.finish(A, OTHER, asked);
    assert.deepEqual([mypage.did, mypage.hidden(), mypage.tab.isEditing], [[], hidden, true], first.join());
  }
});
