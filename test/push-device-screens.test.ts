// アプリの画面で、予約のお知らせを、このスマホの通知でも受け取るかを選ぶ（src/features/push・src/http/push.ts）。決まりは docs/booking.md
// 「スマホの通知」。スマホが送る相手として残る間は test/push-device-db.test.ts、アプリが番号を渡すところは e2e/30-app.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { runInNewContext } from "node:vm";
import { pushReply } from "../app/src/bridge.ts";
import { fill, span } from "./booking.ts";
import { add, enter, entryOf, NAMES, opened, waitOf } from "./entries.ts";
import { addOther, MINUTE, rows, screen, sentBy, signedIn, signIn, type Tab, withoutRandom } from "./flows.ts";
import { h, plain } from "./ledger.ts";
import { book } from "./reserve.ts";

const TOKEN = `ExponentPushToken[${"a".repeat(22)}]`;
const CHROME =
  "Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36";
const ANDROID = `${CHROME} FutsalApp/1.0.0`;
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 FutsalApp/1.0.0";
const WAITING = "/reservations?done=waiting";
const ON = "このスマホの通知でも、お知らせします。";
type Res = Awaited<ReturnType<Tab["get"]>>;

const APPS = [ANDROID, IPHONE];
const inApp = (tab: Tab, app = ANDROID) => {
  tab.headers.set("user-agent", app);
  return tab;
};
/** 受け取る設定にするボタン（送り先・アプリへの頼み・文）。無ければ null */
function askOf({ text }: Res) {
  const [, action = "", ask = "", label] =
    /<form method="post" action="(\/push[^"]*)">\s*<input type="hidden" id="push-token" name="token">\s*<button type="button" [^>]*data-app="([^"]*)">(.*?)<\/button>/.exec(
      text,
    ) ?? [];
  return label === undefined ? null : [action, ask.replaceAll("&quot;", '"'), label];
}
const LABEL = "変更や前の日のお知らせを、通知でも受け取る";
const asks = (next?: string) => [`/push${next ? `?${new URLSearchParams({ next })}` : ""}`, '{"type":"push"}', LABEL];

/** 予約・イベントの申し込み・キャンセル待ちを終えた画面 */
async function finished(t: TestContext) {
  const found = await opened(t);
  const { app, tab, id } = found;
  const full = await add(app, { capacity: 1, minimum: null, times: [{ ...span(h(15), h(17)), detail: "" }] });
  fill(app.db, full, 1);
  const wait = async (who: Tab) => {
    const url = waitOf(full);
    const { location } = await who.post(url, { ...NAMES, ...sentBy((await who.get(url)).text) });
    assert.equal(location, WAITING);
    return WAITING;
  };
  return { ...found, wait, screens: [await book(tab), await enter(tab, entryOf(id)), await wait(tab)] };
}

test("アプリで、予約・イベントの申し込み・キャンセル待ちを終えた会員に、通知でも受け取るボタンが出る。受け取る設定にすると、同じ画面に戻り、ボタンは消える", async (t) => {
  const { tab, screens } = await finished(t);
  for (const app of APPS)
    for (const path of screens) {
      const page = await inApp(tab, app).get(path);
      assert.deepEqual(askOf(page), asks(path), path);
      assert.ok(!page.text.includes(ON), path);
      assert.equal((await tab.post(asks(path)[0] ?? "", { token: TOKEN })).location, path);
      // 受け取る設定は、このスマホで 1 つ。どの画面でも、ボタンの代わりに、届くことが出る
      for (const each of screens) {
        const after = await tab.get(each);
        assert.equal(askOf(after), null, each);
        assert.match(plain(after.text), new RegExp(ON), each);
      }
      await tab.post("/push/off");
    }
  // キャンセル待ちを終えたときのほかは、予約の一覧には出さない
  for (const path of ["/reservations", "/reservations?done=canceled"])
    assert.doesNotMatch((await tab.get(path)).text, /通知/, path);
});

test("ブラウザと、登録なしのお客さんには、通知のことが何も出ない", async (t) => {
  const { app, tab, screens, wait } = await finished(t);
  tab.headers.set("user-agent", CHROME);
  // 受け取る設定のスマホでも同じ
  for (const change of [() => tab.post("/push/off"), () => tab.post("/push", { token: TOKEN })]) {
    await change();
    for (const path of [...screens, "/mypage"]) assert.doesNotMatch((await tab.get(path)).text, /通知/, path);
  }
  const guest = inApp(app.browser());
  await signIn(app, guest, "jiro@example.jp");
  const booked = await book(guest, {}, "/f/umi/book?court=A&date=2026-12-26&start=1140&end=1260&kind=general");
  for (const path of [booked, await wait(guest)])
    for (const ua of APPS) assert.doesNotMatch((await inApp(guest, ua).get(path)).text, /通知/, path);
});

/** 画面がアプリに渡す、このスマホで受け取る設定か（on か off。分からなければ null） */
const pushMark = ({ status, text }: Res) =>
  status === 200
    ? (/<body[^>]* data-push="([^"]*)"/.exec(text)?.[1] ?? null)
    : assert.fail(`画面が出ない（${status}）`);

test("アプリの画面は、このスマホで受け取る設定かを、アプリに渡す。設定を見せる画面で分かり、ほかの画面では、分からないとして何も渡さない", async (t) => {
  const { app, tab, screens } = await finished(t);
  inApp(tab);
  const marks = async () => Promise.all([...screens, "/mypage"].map(async (path) => pushMark(await tab.get(path))));
  assert.deepEqual(await marks(), ["off", "off", "off", "off"]);
  await tab.post("/push", { token: TOKEN });
  assert.deepEqual(await marks(), ["on", "on", "on", "on"]);
  // 送らない設定でも、受け取る設定は残る。やめると、何も見せない画面でも、受け取っていないと分かる
  app.bindings.config.push = "off";
  assert.deepEqual(await marks(), ["on", "on", "on", "on"]);
  await tab.post("/push/off");
  assert.deepEqual(await marks(), ["off", "off", "off", "off"]);
  for (const path of ["/place", "/reservations"]) assert.equal(pushMark(await tab.get(path)), null, path);
  tab.headers.set("user-agent", CHROME);
  assert.deepEqual(await marks(), [null, null, null, null], "ブラウザ");
});

test("ログアウト・退会の後と、ログインが切れた後は、だれでも開ける画面でもログイン画面でも、受け取っていないと、アプリに分かる", async (t) => {
  const ends: Record<string, (tab: Tab) => Promise<unknown>> = {
    ログアウト: (tab) => tab.post("/logout"),
    退会: async (tab) => tab.post("/account/delete", sentBy((await tab.get("/account/delete")).text)),
    期限切れ: async (tab) => tab.cookies.delete(LOGIN),
  };
  for (const [name, end] of Object.entries(ends))
    await t.test(name, async (s) => {
      const { app, tab } = await signedIn(s);
      await signIn(app, inApp(tab));
      await tab.post("/push", { token: TOKEN });
      assert.equal(pushMark(await tab.get("/mypage")), "on");
      await end(tab);
      for (const path of ["/login", "/place"]) assert.equal(pushMark(await tab.get(path)), "off", path);
    });
});

/** マイページの「このスマホの通知」 */
const sectionOf = ({ text }: Res) =>
  plain(/<section id="push">(.*?)<\/section>/s.exec(text)?.[1] ?? assert.fail("このスマホの通知が無い"));

test("アプリのマイページで、このスマホの通知を、受け取る設定にし、やめられる", async (t) => {
  const { app, tab } = await signedIn(t);
  for (const ua of APPS) {
    const off = await inApp(tab, ua).get("/mypage");
    assert.deepEqual(askOf(off), asks());
    assert.match(sectionOf(off), /^このスマホの通知 .*メールに加えて、通知でも受け取れます。/);
    assert.equal((await tab.post("/push", { token: TOKEN })).location, "/mypage#push");
    const on = await tab.get("/mypage");
    assert.equal(askOf(on), null);
    assert.match(sectionOf(on), /^このスマホの通知 .*通知でも受け取っています。.* 通知を受け取るのをやめる$/);
    assert.ok(screen(on).actions.includes("/push/off 通知を受け取るのをやめる"));
    assert.equal((await tab.post("/push/off")).location, "/mypage#push");
    assert.deepEqual(askOf(await tab.get("/mypage")), asks());
    assert.deepEqual(rows(app, "pushDevice", "token"), []);
  }
});

test("通知を送らない設定では、受け取るボタンが、どの画面にも出ない。前から開いていた画面で押して、番号が送られても、登録しない", async (t) => {
  const { app, tab, screens } = await finished(t);
  for (const ua of APPS) {
    app.bindings.config.push = "off";
    for (const path of screens) {
      assert.doesNotMatch((await inApp(tab, ua).get(path)).text, /通知/, path);
      assert.equal((await tab.post(asks(path)[0] ?? "", { token: TOKEN })).location, path);
    }
    assert.doesNotMatch((await tab.get("/mypage")).text, /通知/);
    assert.equal((await tab.post("/push", { token: TOKEN })).location, "/mypage#push");
    assert.deepEqual(rows(app, "pushDevice", "token"), []);
    // 送る設定にすると、どの画面にも出る（送り方は問わない）
    for (const transport of ["console", "expo"] as const) {
      app.bindings.config.push = transport;
      for (const path of screens) assert.deepEqual(askOf(await tab.get(path)), asks(path), path);
      assert.deepEqual(askOf(await tab.get("/mypage")), asks());
    }
  }
});

test("通知を送らない設定になっても、受け取る設定にしてあるスマホは、マイページでやめられる。届くとは、どの画面にも書かない", async (t) => {
  const { app, tab, screens } = await finished(t);
  await inApp(tab).post("/push", { token: TOKEN });
  app.bindings.config.push = "off";
  for (const path of screens) assert.doesNotMatch((await tab.get(path)).text, /通知/, path);
  const on = await tab.get("/mypage");
  assert.equal(
    sectionOf(on),
    "このスマホの通知 このスマホは、通知を受け取る設定です。いまは通知を送っていないので、お知らせはメールだけで届きます。 通知を受け取るのをやめる",
  );
  assert.ok(screen(on).actions.includes("/push/off 通知を受け取るのをやめる"));
  // やめなければ、設定は残り、また送るようになったら届く
  app.bindings.config.push = "expo";
  assert.match(plain((await tab.get(screens[0] ?? "")).text), new RegExp(ON));
  app.bindings.config.push = "off";
  assert.equal((await tab.post("/push/off")).location, "/mypage#push");
  assert.deepEqual(rows(app, "pushDevice", "token"), []);
  assert.doesNotMatch((await tab.get("/mypage")).text, /通知/);
});

test("ログインの Cookie だけが消えて、同じ会員がログインし直しても、受け取っていることが分かり、やめられる", async (t) => {
  const { app, tab } = await signedIn(t);
  await signIn(app, inApp(tab));
  await tab.post("/push", { token: TOKEN });
  tab.cookies.delete(LOGIN);
  await signIn(app, tab);
  assert.match(sectionOf(await tab.get("/mypage")), /通知でも受け取っています。.* 通知を受け取るのをやめる$/);
  assert.equal((await tab.post("/push/off")).location, "/mypage#push");
  assert.deepEqual(askOf(await tab.get("/mypage")), asks());
  assert.deepEqual(rows(app, "pushDevice", "token"), []);
});

const LOGIN = "better-auth.session_token";
const OLD = `ExponentPushToken[${"b".repeat(22)}]`;
/**
 * 受け取る設定にしたスマホで、ログインしたまま、開いたままだったログインの画面で、もう一度ログインする。old は、前のログインの Cookie。
 * left は、もっと前のログインに残っている番号（ログインし直したときに設定を移すようになる前からのもの）
 */
async function signedInTwice(t: TestContext, left?: string) {
  const { app, tab } = await signedIn(t);
  const first = rows(app, "session", "id")[0]?.[0] ?? assert.fail();
  await signIn(app, inApp(tab));
  await tab.post("/push", { token: TOKEN });
  if (left)
    app.db
      .prepare(
        `INSERT INTO "pushDevice" ("rowid", "sessionId", "token", "deviceIdHash")
         SELECT "rowid" - 1, ?, ?, "deviceIdHash" FROM "pushDevice"`,
      )
      .run(first, left);
  const old = tab.cookies.get(LOGIN) ?? assert.fail();
  t.mock.timers.tick(2 * MINUTE);
  assert.equal((await signIn(app, tab)).location, "/mypage");
  return { app, tab, old };
}
type Again = Awaited<ReturnType<typeof signedInTwice>>;
/** 二度目のログインの後に起きること */
const AFTER_AGAIN: Record<string, (at: Again, t: TestContext) => Promise<void>> = {
  新しいログインで使う: async () => {},
  "応答が届かず、前のログインのまま使う": async ({ tab, old }) => void tab.cookies.set(LOGIN, old),
  "新しいログインの画面を開いた後に、前のログインの Cookie に戻る": async ({ tab, old }) => {
    await tab.get("/mypage");
    tab.cookies.set(LOGIN, old);
  },
  "本人確認を途中でやめて、さらに 2 回ログインする": async ({ app, tab }, t) => {
    t.mock.timers.tick(10 * MINUTE);
    assert.equal((await tab.get("/email/change")).location, "/reauth");
    for (let i = 0; i < 2; i++) {
      t.mock.timers.tick(2 * MINUTE);
      await signIn(app, tab);
      await tab.get("/court");
    }
  },
};
test("ログインしたまま、もう一度ログインしても、受け取っていることが分かり、やめられる", async (t) => {
  for (const [name, after] of Object.entries(AFTER_AGAIN))
    await t.test(name, async (s) => {
      const at = await signedInTwice(s);
      const { app, tab } = at;
      await after(at, s);
      assert.equal(askOf(await tab.get("/mypage")), null, "受け取っていると出る");
      await tab.post("/sessions/revoke-others", { member: "u1" });
      assert.deepEqual(rows(app, "pushDevice", "token"), [[TOKEN]], "ほかの端末をログアウトしても、このスマホには届く");
      await tab.post("/push/off");
      assert.deepEqual(rows(app, "pushDevice", "token"), []);
    });
  await t.test("もっと前のログインに古い番号が残っていても、いまの番号で受け取り続ける", async (s) => {
    const { app, tab } = await signedInTwice(s, OLD);
    assert.equal(askOf(await tab.get("/mypage")), null);
    await tab.post("/sessions/revoke-others", { member: "u1" });
    assert.deepEqual(rows(app, "pushDevice", "token"), [[TOKEN]]);
  });
  await t.test(
    "その間に番号が変わり、前のログインで開いたマイページから、受け取る設定にすると、いまの番号だけになる",
    async (s) => {
      const { app, tab } = await signedInTwice(s);
      await tab.post("/push", { token: OLD });
      assert.deepEqual(rows(app, "pushDevice", "token"), [[OLD]]);
    },
  );
  await t.test("前のログインで開いたマイページから、やめる", async (s) => {
    const { app, tab } = await signedInTwice(s);
    await tab.post("/push/off");
    assert.deepEqual(rows(app, "pushDevice", "token"), []);
  });
});

test("受け取っていると出るのは、本人が、いま使っているスマホで受け取っているときだけ。やめても、ほかのスマホと、ほかの会員の設定は残る", async (t) => {
  const { app, tab } = await signedIn(t);
  addOther(app);
  await signIn(app, inApp(tab));
  await tab.post("/push", { token: TOKEN });
  const tablet = inApp(app.browser());
  t.mock.timers.tick(2 * MINUTE);
  await signIn(app, tablet);
  // ほかの会員が、同じ端末の Cookie を持っていても（スマホの記録は、会員ごとに見る）
  const other = inApp(app.browser());
  await signIn(app, other, "jiro@example.jp");
  other.cookies.set("mdev", tab.cookies.get("mdev") ?? "");
  // 端末の Cookie が無い
  const unknown = inApp(app.browser());
  unknown.cookies.set("better-auth.session_token", tablet.cookies.get("better-auth.session_token") ?? "");
  for (const each of [tablet, other, unknown]) {
    assert.deepEqual(askOf(await each.get("/mypage")), asks());
    await each.post("/push/off");
    assert.deepEqual(rows(app, "pushDevice", "token"), [[TOKEN]]);
  }
  assert.equal(askOf(await tab.get("/mypage")), null);
});

test("前のログインの期限が切れていれば、もう届かないので、受け取るボタンを出す", async (t) => {
  const { app, tab } = await signedIn(t);
  await signIn(app, inApp(tab));
  await tab.post("/push", { token: TOKEN });
  t.mock.timers.tick((60 * 24 * 60 + 1) * MINUTE);
  tab.cookies.delete("better-auth.session_token"); // Cookie も、同じ期限で消える
  await signIn(app, tab);
  assert.deepEqual(rows(app, "pushDevice", "token"), [[TOKEN]], "毎日の掃除の前");
  assert.deepEqual(askOf(await tab.get("/mypage")), asks());
});

test("入力の誤りを出したマイページには、通知の設定を出さない（押すと、打った内容が消えるため）", async (t) => {
  const { tab } = await signedIn(t);
  inApp(tab);
  const page = await tab.post("/mypage/public-profile", { member: "u1", username: "" });
  assert.equal(page.status, 400);
  assert.doesNotMatch(page.text, /id="push"/);
});

/** 画面（res）が、アプリからこのスマホの番号を渡されたときの動き（src/client/app.client.js） */
function received({ text }: Res) {
  const done: string[] = [];
  const input = { value: "", form: { requestSubmit: () => done.push(`送る: ${input.value}`) } };
  const page = {
    document: {
      body: { dataset: {} },
      addEventListener: () => {},
      getElementById: (id: string) => (text.includes(` id="${id}"`) ? input : null),
    },
    navigator: {},
    performance: { timing: {} },
    alert: (message: string) => done.push(`知らせる: ${message}`),
  };
  runInNewContext(
    readFileSync(new URL("../src/client/app.client.js", import.meta.url), "utf8") + pushReply(TOKEN),
    page,
  );
  return done;
}

test("アプリで、通知でも受け取るボタンを押して、番号を待つ間に、公開プロフィールを保存して断られたら、番号の届いた画面で、設定はまだだと知らせる", async (t) => {
  const { tab } = await signedIn(t);
  inApp(tab);
  const asked = await tab.get("/mypage");
  assert.deepEqual(received(asked), [`送る: ${TOKEN}`]);
  const refused = await tab.post("/mypage/public-profile", { ...sentBy(asked.text), username: "" });
  assert.equal(refused.status, 400);
  assert.deepEqual(received(refused), [
    "知らせる: 通知を受け取る設定は、まだです。マイページの「このスマホの通知」で、もう一度押してください。",
  ]);
});

test("受け取る設定にできるのは、ログインしている本人だけ。ログインしていなければ、ログインしてから、同じ画面に戻る", async (t) => {
  const { app, screens } = await finished(t);
  const guest = inApp(app.browser());
  await signIn(app, guest, "jiro@example.jp");
  for (const tab of [inApp(app.browser()), guest]) {
    for (const path of ["/push", "/push/off"])
      assert.equal((await tab.post(path, { token: TOKEN })).location, "/login");
    for (const next of screens) {
      const query = new URLSearchParams({ next });
      assert.equal((await tab.post(`/push?${query}`, { token: TOKEN })).location, `/login?${query}`);
    }
  }
  assert.deepEqual(rows(app, "pushDevice", "token"), []);
});

test("戻る先は、このサービスの画面だけ。ほかのサイトを渡しても、マイページに戻る", async (t) => {
  const { tab } = await signedIn(t);
  for (const next of ["https://evil.example/", "//evil.example/", "/reservations?done=waiting&x=1", "/staff"])
    assert.equal(
      (await tab.post(`/push?${new URLSearchParams({ next })}`, { token: TOKEN })).location,
      "/mypage#push",
      next,
    );
});

test("形の違う番号は断る。送られた値は、断った画面にも出さない", async (t) => {
  const { app, tab } = await signedIn(t);
  for (const token of [
    "",
    "a".repeat(22),
    "ExponentPushToken",
    "ExponentPushToken[]",
    "ExponentPushToken[aa aa]",
    "ExponentPushToken[aa][aa]",
    `ExponentPushToken[${"a".repeat(101)}]`,
    `x${TOKEN}`,
    `${TOKEN}\n`,
  ]) {
    const refused = await tab.post("/push", { token });
    assert.equal(refused.status, 400, token);
    assert.doesNotMatch(withoutRandom(refused.text), /PushToken|aaaa/, token);
  }
  assert.equal((await tab.post("/push")).status, 400);
  assert.deepEqual(rows(app, "pushDevice", "token"), []);
  // Expo が使う名前は 2 つ
  await tab.post("/push", { token: "ExpoPushToken[a-B_9]" });
  assert.deepEqual(rows(app, "pushDevice", "token"), [["ExpoPushToken[a-B_9]"]]);
});

test("ほかのサイトからの送信では、受け取る設定にも、やめることにもならない", async (t) => {
  const { app, tab } = await signedIn(t);
  const evil = async (path: string) => {
    tab.headers.set("origin", "https://evil.example");
    assert.equal((await tab.post(path, { token: TOKEN })).status, 403, path);
    tab.headers.delete("origin");
  };
  await evil("/push");
  assert.deepEqual(rows(app, "pushDevice", "token"), []);
  await tab.post("/push", { token: TOKEN });
  await evil("/push/off");
  assert.deepEqual(rows(app, "pushDevice", "token"), [[TOKEN]]);
});

test("スマホの番号を、画面・応答のヘッダー・ログ・操作の記録に出さない", async (t) => {
  const { app, tab, screens } = await finished(t);
  inApp(tab);
  const shown = async (res: Promise<Res>) => {
    const { text, headers } = await res;
    assert.ok(!`${text}${JSON.stringify([...headers])}`.includes("PushToken"));
  };
  await shown(tab.post("/push", { token: TOKEN }));
  await shown(tab.post("/push", { token: `${TOKEN}x` }));
  for (const path of [...screens, "/reservations", "/mypage", "/api/me"]) await shown(tab.get(path));
  await shown(tab.post("/push/off"));
  await shown(tab.post("/push", { token: TOKEN }));
  await app.settle();
  assert.ok(app.printed.length > 0);
  assert.ok(!app.printed.join("\n").includes("PushToken"));
  const tables = rows(app, "sqlite_master", "type", "name").flatMap(([type, name]) =>
    type === "table" ? [String(name)] : [],
  );
  const holders = tables.filter((name) =>
    JSON.stringify(app.db.prepare(`SELECT * FROM "${name}"`).all()).includes(TOKEN),
  );
  assert.deepEqual(holders, ["pushDevice"]);
});
