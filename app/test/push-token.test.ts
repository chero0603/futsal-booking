// スマホの番号（通知の送り先）を取る順番と、取れないときに出す知らせ、番号を Expo に送り直すか（app/src/push-token.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { keepResending, takeToken } from "../src/push-token.ts";

const TOKEN = "ExponentPushToken[a]";
/** iPhone のストア用のアプリ */
const STORE = { os: "ios", iosPush: true };
/** 頼んだことを、asked に順に残すスマホ */
function phone({ isAllowed = true, take = () => Promise.resolve(TOKEN) } = {}) {
  const asked: string[] = [];
  const allow = async () => {
    asked.push("許可");
    return isAllowed;
  };
  return { asked, allow, take: () => (asked.push("番号"), take()) };
}
/** 出した知らせ */
const noticeOf = (answer: Awaited<ReturnType<typeof takeToken>>) =>
  typeof answer === "string" ? assert.fail("番号が取れた") : answer;

test("Android のアプリと、iPhone のストア用のアプリは、許可されたら、番号を渡す。断られたら、番号は取らず、スマホの設定で許可できることを知らせる", async () => {
  for (const app of [STORE, { os: "android", iosPush: true }, { os: "android", iosPush: false }]) {
    const allowed = phone();
    assert.equal(await takeToken(app, allowed), TOKEN);
    assert.deepEqual(allowed.asked, ["許可", "番号"]);
  }
  const refused = phone({ isAllowed: false });
  const notice = noticeOf(await takeToken(STORE, refused));
  assert.deepEqual(refused.asked, ["許可"]);
  assert.match(notice.text, /スマホの設定/);
  assert.equal(notice.canAllow, true);
});

test("iPhone の開発用のアプリ（通知を入れずに作ったもの）では、許可を求めずに、受け取れないことと、メールで届くことを知らせる", async () => {
  for (const iosPush of [false, undefined]) {
    const unable = phone();
    const { title, text, canAllow } = noticeOf(await takeToken({ os: "ios", iosPush }, unable));
    assert.deepEqual(unable.asked, []);
    assert.match(`${title} ${text}`, /このアプリでは、通知を受け取れません.*メール/);
    assert.equal(canAllow, false);
  }
});

test("番号を断られるか、15 秒返事が来なければ、待つのをやめて、もう一度押すことと、だめなら開き直すこと、メールでも届くことを知らせる", {
  timeout: 10_000,
}, async (t) => {
  const failed = noticeOf(await takeToken(STORE, phone({ take: () => Promise.reject(new Error("断られた")) })));
  assert.match(failed.text, /もう一度.*開き直して.*メール/);
  assert.equal(failed.canAllow, false);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let isDone = false;
  const asking = takeToken(STORE, phone({ take: () => new Promise(() => {}) })).finally(() => {
    isDone = true;
  });
  await new Promise(setImmediate);
  t.mock.timers.tick(14_999);
  await new Promise(setImmediate);
  assert.equal(isDone, false, "まだ待つ");
  t.mock.timers.tick(1);
  assert.deepEqual(noticeOf(await asking), failed);
});

/**
 * 番号の送り直しを切り替えられるスマホ。asked に、切り替えたことを順に残す。画面は、開いた順に 1, 2, … に求めたもの。at.set に入れると、
 * 切り替えに時間がかかったり、できなかったりする
 */
function resending() {
  const asked: boolean[] = [];
  const at = { set: async () => {} };
  const keep = keepResending((isOn) => {
    asked.push(isOn);
    return at.set();
  });
  return { ...keep, at, asked: () => asked.splice(0) };
}

const fails = async () => {
  throw new Error("切り替えられない");
};

test("受け取っていない画面（やめた後・ログアウトや退会の後）が出たら、番号の送り直しを止め、また受け取っている画面が出たら、始める。同じ知らせが続いても、1 回だけ", async () => {
  const { told, taken, asked } = resending();
  await told(null, 1);
  await taken();
  assert.deepEqual(asked(), [], "受け取っているか分からない画面（設定の無い画面と、前のサーバーの画面）");
  await told(false, 2);
  await told(false, 3);
  await told(null, 4);
  assert.deepEqual(asked(), [false]);
  await told(true, 5);
  await told(true, 6);
  assert.deepEqual(asked(), [true], "受け取ったままなら、送っている途中のものを止めないように、何もしない");
  await told(false, 7);
  assert.deepEqual(asked(), [false]);
});

test("アプリを開いて、はじめに分かった設定に合わせる。前に使ったときのままで、止まっているか分からないため（止まったままなら、番号が変わると、届かなくなる）", async () => {
  for (const isOn of [true, false]) {
    const { told, asked } = resending();
    await told(isOn, 1);
    assert.deepEqual(asked(), [isOn]);
  }
});

test("番号を取っても、受け取る設定になったと画面で分かるまでは、止めておく。番号を画面に渡せなかったときと、設定が済まなかったときも、送り直さない", async () => {
  const { told, taken, asked } = resending();
  await told(false, 1);
  assert.deepEqual(asked(), [false]);
  await told(null, 1);
  // 番号を取ると、expo-notifications が、送り直しを始める
  await taken();
  assert.deepEqual(asked(), [false]);
  await told(true, 2);
  assert.deepEqual(asked(), [true]);
  // 受け取っている間に取り直したとき（もう始まっている）
  await taken();
  assert.deepEqual(asked(), []);
});

test("前に求めた画面の知らせが、後から届いても、いまの設定を変えない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100 });
  const { told, asked } = resending();
  await told(false, 20);
  await told(true, 10);
  assert.deepEqual(asked(), [false]);
  await told(true, 101);
  assert.deepEqual(asked(), [true]);
  // スマホの時計が戻ると、どちらが先か比べられないので、後から届いた方にする
  await told(false, 50);
  assert.deepEqual(asked(), [false]);
});

test("止められなかったら、次に出た画面で、もう一度止める。止めている間に、ほかのタブの知らせが届いても同じ", async () => {
  const { told, asked, at } = resending();
  at.set = fails;
  await told(false, 1);
  await Promise.all([told(false, 2), told(false, 3)]);
  assert.deepEqual(asked(), [false, false, false]);
  at.set = async () => {};
  await told(null, 4);
  await told(false, 5);
  assert.deepEqual(asked(), [false], "設定の分からない画面でも、前に分かった設定に合わせる");
});

test("切り替えている途中で、設定が変わったら、終わるのを待ってから、新しい設定に合わせる", async () => {
  const { told, taken, asked, at } = resending();
  let end = () => {};
  at.set = () => new Promise<void>((resolve) => (end = resolve));
  const stopping = told(false, 1);
  await new Promise(setImmediate);
  const starting = told(true, 2);
  const taking = taken();
  await new Promise(setImmediate);
  assert.deepEqual(asked(), [false], "重ねて切り替えない");
  at.set = async () => {};
  end();
  await Promise.all([stopping, starting, taking]);
  assert.deepEqual(asked(), [true]);
});
