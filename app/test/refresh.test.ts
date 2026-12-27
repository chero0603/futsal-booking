// ほかのタブで何かを終えた後に読み直すアドレスと、通知を受け取る頼みへの答え方
import assert from "node:assert/strict";
import { test } from "node:test";
import { addressToRefresh, answerPush, hasLeft } from "../src/bridge.ts";

const SERVER = "http://192.0.2.10:8787";

test("ほかのタブで本人を確かめた後は、ログイン画面の代わりに、その次に進む画面を読み直す。ほかの画面は、そのまま読み直す", () => {
  const code = "/login/email/code?next=%2Freservations";
  for (const [shown, refreshed] of [
    ["/login?next=%2Freservations", "/reservations"],
    ["/login?next=%2Ff%2Fminato%2Fbook%3Fcourt%3DA%26start%3D600", "/f/minato/book?court=A&start=600"],
    ["/login", "/mypage"],
    [code, code],
    ["/reservations#past", "/reservations#past"],
    // つなぎ先の、お客さんの画面のほかへは進まない
    ...["https%3A%2F%2Fexample.com%2F", "%40example.com%2F", "%2Fstaff"].map((next) => {
      const login = `/login?next=${next}`;
      return [login, login];
    }),
  ])
    assert.equal(addressToRefresh(SERVER + shown, SERVER), SERVER + refreshed, shown);
});

test("送った後にログイン画面に着いたら、本人でなくなったとみなす。ログインの途中の画面から着いただけなら、みなさない", () => {
  for (const [from, to, is] of [
    ["/account/delete", "/login?done=deleted", true],
    ["/signup", "/login?done=signup_cancelled&next=%2Freservations", true],
    // ログインが切れていた
    ["/reservations", "/login?next=%2Freservations", true],
    // コードを間違えた後の「戻る」と、使えなくなったコード
    ["/login/email/code?next=%2Freservations", "/login?next=%2Freservations", false],
    ["/login?next=%2Freservations", "/login?error=suspended", false],
    ["/login", "/login/email/code?next=%2Freservations", false],
    // 退会を断られたとき
    ["/account/delete", "/account/delete", false],
    ["/mypage", "/reauth", false],
    // 入力の誤りの画面から、「別のアドレスにする」のリンクで進んだ
    [null, "/login?next=%2Freservations", false],
  ] as const)
    assert.equal(hasLeft(from && SERVER + from, SERVER + to), is, `${from} → ${to}`);
});

/**
 * 通知のボタンのある画面 shown を出したスマホ。asked は、番号を頼んだところ、done は、画面に渡した番号と、出した知らせ。send で、別の
 * フォームを送り、その返事を待つ
 */
function phone(shown: string) {
  const asked: { take: (token: string | null) => void; fail: (reason: Error) => void }[] = [];
  const done: string[] = [];
  let page = shown;
  let isWaiting = false;
  const { press, opened } = answerPush({
    page: () => page,
    isWaiting: () => isWaiting,
    ask: () => new Promise((take, fail) => void asked.push({ take, fail })),
    reply: (token) => void done.push(token),
    moved: () => void done.push("まだです"),
  });
  const open = (path: string) => {
    page = path;
    isWaiting = false;
    opened();
  };
  const send = () => {
    isWaiting = true;
  };
  return { asked, done, press, open, send };
}
const settle = () => new Promise(setImmediate);

test("スマホの番号を待つ間に、通知のボタンをもう一度押しても、頼むのは 1 回。番号が取れないか、失敗した後は、また頼める", async () => {
  const { asked, done, press } = phone("/mypage");
  const first = press();
  await press();
  assert.equal(asked.length, 1);
  asked[0]?.take(null);
  await first;
  const second = press();
  assert.equal(asked.length, 2);
  asked[1]?.fail(new Error("つながらない"));
  await assert.rejects(second);
  void press();
  assert.equal(asked.length, 3);
  assert.deepEqual(done, []);
});

test("番号を渡した後、設定した後の画面が開くまでに、もう一度押しても、頼まない（設定は済むのに、「まだです」と出さないため）。開いた後は、また頼める", async () => {
  for (const [shown, next] of [
    ["/mypage", "/mypage#push"],
    ["/mypage?edit=customer#customer", "/mypage#push"],
    ["/f/minato/booked/1", "/f/minato/booked/1"],
  ] as const) {
    const { asked, done, press, open } = phone(shown);
    void press();
    asked[0]?.take("番号");
    await settle();
    assert.deepEqual(done, ["番号"], shown);
    // 電波の遅い所で、次の画面を待っている
    void press();
    open(next);
    asked[1]?.take("番号");
    await settle();
    assert.deepEqual([asked.length, done], [1, ["番号"]], shown);
    // 受け取るのをやめて、もう一度押した
    open("/mypage#push");
    void press();
    asked[1]?.take("番号");
    await settle();
    assert.deepEqual(done, ["番号", "番号"], shown);
  }
});

test("番号を待つ間に、ほかの画面へ移ったら、番号は渡さず、設定はまだだと知らせる。移った先で押せば、また頼める", async () => {
  const { asked, done, press, open } = phone("/mypage");
  void press();
  open("/reservations?done=waiting");
  void press();
  assert.equal(asked.length, 1, "待つ間は、移った先で押しても、重ねて頼まない");
  asked[0]?.take("番号");
  await settle();
  assert.deepEqual(done, ["まだです"]);
  void press();
  asked[1]?.take("番号");
  await settle();
  assert.deepEqual(done, ["まだです", "番号"]);
});

test("別のフォームを送って、返事を待つ間に番号が届いたら、渡さずに（渡すと、その返事の画面が開かない）、設定はまだだと知らせる。返事の後に押せば、また頼める", async () => {
  const { asked, done, press, open, send } = phone("/mypage");
  void press();
  send();
  asked[0]?.take("番号");
  await settle();
  assert.deepEqual(done, ["まだです"]);
  open("/mypage");
  void press();
  asked[1]?.take("番号");
  await settle();
  assert.deepEqual(done, ["まだです", "番号"]);
});
