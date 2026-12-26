// スマホの番号（通知の送り先）を取る順番と、取れないときに出す知らせ（app/src/push-token.ts）
import assert from "node:assert/strict";
import { test } from "node:test";
import { takeToken } from "../src/push-token.ts";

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
