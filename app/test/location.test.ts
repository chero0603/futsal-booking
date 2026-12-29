// Android の現在地: 画面のブラウザの代わりに、アプリが調べて渡す（app/src/bridge.ts の askLocation・locationReply と、place.ts）。
// 画面のボタンから、近くの施設が出るまでは e2e/30-app.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";
import { askLocation, locationReply, readMessage } from "../src/bridge.ts";
import { takePlace } from "../src/place.ts";

const SERVER = "http://192.0.2.10:8787";
const PLACE = { latitude: 35.66, longitude: 139.81 };
/** 「いまいる場所」のボタン（src/http/views/layout.ts の locateButton）の中を押したこと */
const PRESS = {
  type: "click",
  isTrusted: true,
  target: { closest: (at: string) => (at === "[data-locate][data-send] button" ? {} : null) },
};

/** アプリが askLocation を入れた、origin の画面 */
function openPage(origin = SERVER) {
  const told: string[] = [];
  const got: unknown[] = [];
  const page: Record<string, unknown> = {
    location: { origin },
    navigator: {
      geolocation: { getCurrentPosition: (_: unknown, failed: (error: unknown) => void) => failed("ブラウザの返事") },
    },
    ReactNativeWebView: { postMessage: (data: string) => told.push(data) },
    done: ({ coords }: { coords: unknown }) => got.push(coords),
    failed: (error: unknown) => got.push(error),
  };
  createContext(page);
  const run = (script: string) => void runInContext(script, page);
  run(askLocation(SERVER));
  return {
    run,
    /** 画面のスクリプト（src/client/location.client.js）が、event の間に、現在地を聞く */
    ask: (event?: object) => {
      page["event"] = event;
      run("navigator.geolocation.getCurrentPosition(done, failed, { timeout: 10_000 })");
      page["event"] = undefined;
    },
    /** アプリに届いた頼み */
    asked: () => told.splice(0).map((data) => readMessage(data, origin, SERVER)),
    /** 画面のスクリプトが受け取ったもの。スクリプトの中で作られたものなので、写して比べる */
    got: () => got.splice(0).map((value) => structuredClone(value)),
  };
}
const DENIED = { code: 1, PERMISSION_DENIED: 1 };
const UNKNOWN = { code: 2, PERMISSION_DENIED: 1 };

test("つなぎ先の画面で「いまいる場所」を押すと、アプリに頼みが届き、アプリの答えが、ブラウザの現在地と同じ形で、1 回だけ画面に渡る", () => {
  for (const [answer, given] of [
    [PLACE, PLACE],
    ["denied", DENIED],
    ["unknown", UNKNOWN],
  ] as const) {
    const page = openPage();
    page.ask(PRESS);
    assert.deepEqual(page.asked(), [{ type: "locate" }]);
    assert.deepEqual(page.got(), [], "答えを待つ");
    for (let i = 0; i < 2; i++) page.run(locationReply(SERVER, answer));
    assert.deepEqual(page.got(), [given]);
    // 分からなかった後も、もう一度押せる
    page.ask(PRESS);
    page.run(locationReply(SERVER, PLACE));
    assert.deepEqual([page.asked().length, page.got()], [1, [PLACE]]);
  }
});

test("押していないとき・ほかのボタンを押したとき・人が押したのではないときは、アプリに頼まず、許可されていないと答える", () => {
  for (const event of [
    undefined,
    { ...PRESS, type: "pageshow" },
    { ...PRESS, isTrusted: false },
    { ...PRESS, target: { closest: () => null } },
  ]) {
    const page = openPage();
    page.ask(event);
    assert.deepEqual([page.asked(), page.got()], [[], [DENIED]]);
    // 頼んでいない画面に、前の画面で押した分の答えが届いても、渡さない
    page.run(locationReply(SERVER, PLACE));
    assert.deepEqual(page.got(), []);
  }
});

test("ほかのサイトの画面では、アプリに頼まず、答えが届いても渡さない。その画面から頼みが届いても、読まない", () => {
  const page = openPage("https://example.com");
  page.ask(PRESS);
  assert.deepEqual([page.asked(), page.got()], [[], ["ブラウザの返事"]]);
  page.run(
    'globalThis.giveLocation = (place) => done({ coords: place }); ReactNativeWebView.postMessage(\'{"type":"locate"}\')',
  );
  page.run(locationReply(SERVER, PLACE));
  assert.deepEqual([page.asked(), page.got()], [[null], []]);
});

test("待つ間に、アプリが同じ画面に入れ直しても（Android は、# のリンクでも入れ直す）、答えは渡る", () => {
  const page = openPage();
  page.ask(PRESS);
  page.run(askLocation(SERVER));
  page.run(locationReply(SERVER, PLACE));
  assert.deepEqual(page.got(), [PLACE]);
});

const NOW = Date.parse("2026-12-29T03:00:00Z");
const minutesAgo = (minutes: number) => NOW - minutes * 60_000;
type Find = Parameters<typeof takePlace>[0]["find"];
/** スマホ。asked に、頼んだことを順に残す */
function phone({ isAllowed = true, find = async () => ({ ...PLACE, at: NOW }) }: { isAllowed?: boolean; find?: Find }) {
  const asked: string[] = [];
  return {
    asked,
    allow: async () => (asked.push("許可"), isAllowed),
    find: () => (asked.push("位置"), find()),
  };
}

test("スマホの許可を聞いてから調べ、約 1km の粗さ（小数第 2 位）に丸めた位置だけを返す。許可されなければ、調べない", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const found = { latitude: 35.664999, longitude: 139.805123, at: NOW, altitude: 12.3 };
  const allowed = phone({ find: async () => found });
  assert.deepEqual(await takePlace(allowed), PLACE);
  assert.deepEqual(allowed.asked, ["許可", "位置"]);
  const refused = phone({ isAllowed: false });
  assert.equal(await takePlace(refused), "denied");
  assert.deepEqual(refused.asked, ["許可"]);
});

test("スマホの位置情報が切ってあるか、調べられないか、10 分より前の位置しか無ければ、分からないと返す", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW });
  const answerOf = (find: Find) => takePlace(phone({ find }));
  assert.equal(await answerOf(async () => null), "unknown");
  assert.equal(await answerOf(() => Promise.reject(new Error("使えない"))), "unknown");
  assert.equal(await answerOf(async () => ({ ...PLACE, at: minutesAgo(10) - 1 })), "unknown");
  assert.deepEqual(await answerOf(async () => ({ ...PLACE, at: minutesAgo(10) })), PLACE);
});

test("10 秒たっても分からなければ、待つのをやめる。許可を聞いている間は、数えない", { timeout: 10_000 }, async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const settle = () => new Promise(setImmediate);
  let allow = (_isAllowed: boolean) => {};
  let answer: unknown = "まだ";
  void takePlace({
    allow: () => new Promise((resolve) => (allow = resolve)),
    find: () => new Promise(() => {}),
  }).then((value) => (answer = value));
  t.mock.timers.tick(60_000);
  await settle();
  allow(true);
  await settle();
  t.mock.timers.tick(9999);
  await settle();
  assert.equal(answer, "まだ");
  t.mock.timers.tick(1);
  await settle();
  assert.equal(answer, "unknown");
});
