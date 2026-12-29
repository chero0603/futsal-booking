// 画面からアプリへの知らせと、頼みの読み取り
import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { pushReply, readMessage } from "../src/bridge.ts";

const SERVER = "http://192.0.2.10:8787";
const read = (message: unknown, from = `${SERVER}/f/minato`) => readMessage(JSON.stringify(message), from, SERVER);

const open = (path: string) => read({ type: "opened", url: SERVER + path, startedAt: 1 });

test("つなぎ先の画面からの、開いた・打っている・送ったの知らせを読む", () => {
  for (const is of [true, false]) {
    assert.deepEqual(read({ type: "sent", isLeaving: is }), { type: "sent", isLeaving: is });
    const editing = { type: "editing", isEditing: is, startedAt: 1.5 };
    assert.deepEqual(read(editing), editing);
  }
  for (const isAnswer of [true, false]) {
    const who = { type: "who", isAnswer, startedAt: 1.5 };
    for (const push of [true, false])
      assert.deepEqual(read({ ...who, who: "a-1 b_2", push }), { ...who, who: ["a-1", "b_2"], push });
    // このスマホで通知を受け取る設定か、分からない画面（前のサーバーの画面も）
    for (const push of [undefined, null, "true"])
      assert.deepEqual(read({ ...who, who: "", push }), { ...who, who: [], push: null });
  }
  const opened = { type: "opened", url: `${SERVER}/reservations`, startedAt: 1.5 };
  const shown = { ...opened, address: opened.url, isLoggingIn: false };
  assert.deepEqual(read({ ...opened, who: "a-1 b_2" }), { ...shown, who: ["a-1", "b_2"] });
  assert.deepEqual(read({ ...opened, who: "" }), { ...shown, who: [] }, "だれも本人を確かめていない");
  // Android では、送ってきた画面のアドレスが、オリジンだけで届く
  assert.deepEqual(read({ type: "scan" }, SERVER), { type: "scan" });
});

test("デプロイの前から開いていた画面からの、時刻や使っている人の印などの無い、前の形の知らせも読む", () => {
  assert.deepEqual(read({ type: "sent" }), { type: "sent", isLeaving: false });
  const url = `${SERVER}/reservations`;
  assert.deepEqual(read({ type: "opened", url }), {
    type: "opened",
    address: url,
    url,
    isLoggingIn: false,
    startedAt: 0,
    who: null,
  });
});

test("開き直すアドレスから、前の操作の知らせ（?done=）を外す。開いたままのアドレスも分かる。会員登録の直後の地域の画面では、次に進む画面が決まるので、残す", () => {
  const joined = "/mypage/area?done=registered&next=%2Freservations";
  for (const [shown, reopened] of [
    ["/reservations?done=canceled", "/reservations"],
    ["/mypage?done=customer#customer", "/mypage#customer"],
    ["/?done=home-area&date=2026-12-26&show=event", "/?date=2026-12-26&show=event"],
    [joined, joined],
  ] as const)
    assert.deepEqual(
      open(shown),
      { type: "opened", address: SERVER + shown, url: SERVER + reopened, isLoggingIn: false, startedAt: 1, who: null },
      shown,
    );
});

test("通信が切れた後にログイン画面を開き直すと、ログイン画面が出る（「別のアドレスにする」の後に、前のアドレスの一覧へ進まない）", () => {
  for (const [shown, reopened] of [
    ["/login?next=%2Freservations", "/login?next=%2Freservations"],
    ["/login?done=deleted", "/login"],
  ] as const)
    assert.deepEqual(
      open(shown),
      { type: "opened", address: SERVER + shown, url: SERVER + reopened, isLoggingIn: true, startedAt: 1, who: null },
      shown,
    );
});

test("開いた画面が、ログインの途中の画面かを見分ける", () => {
  for (const [path, is] of [
    ["/login", true],
    ["/login?done=deleted", true],
    ["/login/email/code?next=%2Freservations", true],
    ["/", false],
    ["/logins", false],
    ["/reservations?next=/login", false],
    ["/f/login/book", false],
  ] as const) {
    const message = open(path);
    assert.equal(message?.type === "opened" && message.isLoggingIn, is, path);
  }
});

test("ほかのサイトの画面と、画面の中のほかのサイトの枠からの知らせは、読まない", () => {
  for (const from of ["https://example.com/", "https://challenges.cloudflare.com", "about:blank", ""])
    for (const type of ["sent", "scan", "locate"])
      assert.equal(read({ type, isLeaving: false }, from), null, `${type} ${from}`);
});

test("開いた画面として受け取るのは、つなぎ先の、お客さんの画面だけ", () => {
  for (const url of ["https://example.com/", `${SERVER}/staff`, "/reservations", 1, undefined])
    assert.equal(read({ type: "opened", url, startedAt: 1 }), null, String(url));
});

test("決まった形でないものは、読まない", () => {
  for (const data of ["", "sent", "null", "1", "[]", "{", '{"type":"other"}'])
    assert.equal(readMessage(data, SERVER, SERVER), null, data);
  for (const part of [
    { type: "editing", isEditing: true },
    { type: "editing", startedAt: 1 },
    { type: "editing", isEditing: true, startedAt: "1" },
    { type: "who", isAnswer: true, startedAt: 1 },
    { type: "who", who: "a-1", isAnswer: true },
  ])
    assert.equal(read(part), null, JSON.stringify(part));
});

test("店頭の QR を読む頼みを読む。ほかの値は、受け取らない", () => {
  assert.deepEqual(read({ type: "scan", url: `${SERVER}/f/minato` }), { type: "scan" });
});

test("共有の頼みは、送る文を読む", () => {
  assert.deepEqual(read({ type: "share", text: "12月25日 みなと\nhttps://example.com/r/1" }), {
    type: "share",
    text: "12月25日 みなと\nhttps://example.com/r/1",
  });
  for (const text of [undefined, null, 1, ["a"]]) assert.equal(read({ type: "share", text }), null);
});

test("通知を受け取る頼みには、このスマホの番号を画面に渡す。渡す先の無い画面では、何もしない", () => {
  assert.deepEqual(read({ type: "push" }), { type: "push" });
  const got: unknown[] = [];
  const token = 'ExponentPushToken[a"b]';
  const document = { readyState: "complete" };
  runInNewContext(pushReply(token), { document, sendPushToken: (value: unknown) => got.push(value) });
  runInNewContext(pushReply(token), { document });
  assert.deepEqual(got, [token]);
});

test("画面が開く途中なら、番号は、画面が開いたとアプリに知らせた後に、1 回だけ渡す。「戻る」でもう一度出ても、渡さない", async () => {
  for (const readyState of ["loading", "interactive"]) {
    const got: unknown[] = [];
    const page = new EventTarget();
    const addEventListener = page.addEventListener.bind(page);
    const opening: Record<string, unknown> = { document: { readyState }, setTimeout, addEventListener };
    runInNewContext(pushReply("番号"), opening);
    opening["sendPushToken"] = (value: unknown) => got.push(value);
    // 画面が開いた知らせ（src/client/opened.client.js）
    addEventListener("pageshow", () => got.push("開いた"));
    for (let i = 0; i < 2; i++) {
      page.dispatchEvent(new Event("pageshow"));
      await new Promise((resolve) => setTimeout(resolve));
    }
    assert.deepEqual(got, ["開いた", "番号", "開いた"], readyState);
  }
});

const EVENT = {
  type: "calendar",
  title: "フットサル みなと・Aコート",
  place: "みなと 港町1-2-3",
  note: "コート：Aコート",
  startAt: "2026-12-25T10:00:00.000Z",
  endAt: "2026-12-25T12:00:00.000Z",
};

test("カレンダーの頼みは、題名・場所・説明・日時を読む。ほかの値は、受け取らない", () => {
  assert.deepEqual(read({ ...EVENT, name: "山田 太郎" }), {
    type: "calendar",
    event: {
      title: EVENT.title,
      place: EVENT.place,
      note: EVENT.note,
      startAt: new Date(EVENT.startAt),
      endAt: new Date(EVENT.endAt),
    },
  });
});

test("カレンダーの頼みは、値が足りないか、日時として読めないか、終わりが始まりより後でなければ、読まない", () => {
  for (const over of [
    { title: undefined },
    { place: 1 },
    { note: null },
    { startAt: "あした" },
    { endAt: undefined },
    { endAt: EVENT.startAt },
  ])
    assert.equal(read({ ...EVENT, ...over }), null, JSON.stringify(over));
});
