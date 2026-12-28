// 会員登録の操作の途中に、同じブラウザの別のタブの操作か、D1 の失敗が重なっても、後の人の登録を止めず、だれにも渡していないログイン・画像を
// 残さず、別の人の画面を開かないこと。登録の完了の途中で離れたときは test/signup-drafts.test.ts、「登録をやめる」と重なったときは
// test/signup-race.test.ts
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { addMember, answerAs, comeBack, lastCode, rows, screen, signIn, type Tab } from "./flows.ts";

const NEW = "new@example.jp";
const OTHER = "other@example.jp";
const DONE = "/mypage/area?done=registered";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const CREATE_USER = /^insert into "user"/i;
/** 登録したい人と同じアドレスの会員が、ほかの端末でできる */
const registerElsewhere = (app: App) => addMember(app, { id: "u9", email: NEW, phoneNumber: null });

/** 応答の後に送るメールの問い合わせか */
const isMailing = (sql: string, batch: string[]) => batch.concat(sql).some((text) => text.includes('"mailOutbox"'));
/** run の、place 番めの問い合わせの直前に、work を 1 回だけ行う。行えたか（isHit）と、run の結果を返す */
async function at<T>(app: App, place: number, work: () => unknown, run: () => Promise<T>) {
  let [count, isHit] = [0, false];
  const before = async (sql: string, batch: string[] = []) => {
    if (isMailing(sql, batch) || count++ !== place) return;
    isHit = true;
    app.hook.before = () => {};
    await work();
    app.hook.before = before;
  };
  app.hook.before = before;
  const result = await run();
  app.hook.before = () => {};
  await app.settle();
  return { isHit, result };
}
/** place を 0 から順に増やして、割り込めなくなるまで試す */
async function everywhere(name: string, least: number, once: (place: number) => Promise<boolean>) {
  let place = 0;
  while (await once(place)) place++;
  assert.ok(place >= least, `${name}: ${place} か所`);
}

/** 新しい人が、メールアドレスを確かめたところ。会員 u1 がいる */
async function entering(t: TestContext) {
  const app = startApp(t);
  addMember(app);
  const tab = app.browser();
  await signIn(app, tab, NEW);
  return { app, tab };
}

/** 途中の情報が無くなる、前の人の操作 */
const ENDS: [string, number, (app: App, tab: Tab) => Promise<() => ReturnType<Tab["get"]>>][] = [
  ["画面を開く", 1, async (_, tab) => () => tab.get("/signup")],
  ["登録をやめる", 2, async (_, tab) => () => tab.post("/signup/cancel")],
  [
    "登録を押すが、同じアドレスの会員が先にできていた",
    5,
    async (app, tab) => {
      registerElsewhere(app);
      return () => tab.post("/signup", { username: "はなこ" });
    },
  ],
];
test("前の人の、会員登録の画面の操作の途中の、どの問い合わせの直前に始め直しても、始め直した人は、登録を続けられる", async (t) => {
  for (const [name, least, prepare] of ENDS)
    await everywhere(name, least, async (place) => {
      const { app, tab } = await entering(t);
      const act = await prepare(app, tab);
      const { isHit } = await at(app, place, () => signIn(app, tab, OTHER), act);
      if (isHit) {
        const page = await tab.get("/signup");
        assert.deepEqual([page.status, screen(page).title], [200, "会員情報の登録"], `${name}（${place} 番め）`);
        assert.equal((await tab.post("/signup", { username: "じろう" })).location, DONE, `${name}（${place} 番め）`);
      }
      return isHit;
    });
});

/** 応答の Cookie を、ブラウザの今の Cookie に重ねる（応答が遅れて届いたとき） */
function land(tab: Tab, { headers }: { headers: Headers }) {
  for (const line of headers.getSetCookie()) {
    const [name = "", value = ""] = (line.split(";")[0] ?? "").split("=");
    if (/max-age=0/i.test(line)) tab.cookies.delete(name);
    else tab.cookies.set(name, value);
  }
}
test("前の人の、会員登録の画面の操作への応答が、始め直した後に届いても、始め直した人は、登録を続けられる", async (t) => {
  for (const [name, , prepare] of ENDS) {
    const { app, tab } = await entering(t);
    const late = app.browser();
    for (const [key, value] of tab.cookies) late.cookies.set(key, value);
    if (name === "画面を開く") app.db.exec(`UPDATE "verification" SET "expiresAt" = '2000-01-01T00:00:00.000Z'`);
    const answer = await (await prepare(app, late))();
    await signIn(app, tab, OTHER);
    land(tab, answer);
    assert.equal((await tab.post("/signup", { username: "じろう" })).location, DONE, name);
  }
});

test("会員ができた後の、どの問い合わせが失敗しても、選んだ画像が付いて一時画像は残らず、登録の完了をメールで知らせる", async (t) => {
  t.mock.method(console, "error", () => {});
  let failed = 0;
  await everywhere("登録", 12, async (place) => {
    const { app, tab } = await entering(t);
    assert.equal((await tab.upload("/signup", { username: "", icon: new File([PNG], "a.png") })).status, 400);
    const form = (await tab.get("/signup")).text;
    const iconVersion = /name="iconVersion" value="([a-f0-9]{64})"/.exec(form)?.[1] ?? assert.fail("画像が無い");
    const fail = () => {
      throw new Error("D1 の失敗");
    };
    const { isHit, result } = await at(app, place, fail, () =>
      tab.post("/signup", { username: "はなこ", iconVersion }),
    );
    const [made] = rows(app, "user", "email", "iconKey").filter(([email]) => email === NEW);
    // 画像を付ける文そのものの失敗は、付けられなかったと知らせる
    if (made && result.location !== `${DONE}-icon-failed`) {
      failed += result.location === "/login?error=signup_registered" ? 1 : 0;
      assert.deepEqual([...app.icons.keys()], [`icons/${String(made[1])}.webp`], `${place} 番め`);
      const told = app.mails().filter(({ to, subject }) => to === NEW && subject.includes("会員登録が完了しました"));
      assert.equal(told.length, 1, `${place} 番め`);
    }
    return isHit;
  });
  assert.ok(failed > 3, String(failed));
});

test("予約の一覧から始めた登録の途中で、別の会員がログインしても、その会員の予約の一覧は開かない。ログアウトして、登録した人がログインすると、予約の一覧へ進める", async (t) => {
  t.mock.method(console, "error", () => {});
  const FINISH = 'UPDATE "verification" SET "value" = ? WHERE "identifier" = ?';
  for (const how of ["離れたと分かる", "離れたかを確かめる文が失敗する", "同じアドレスの会員が先にできた"]) {
    const isTaken = how === "同じアドレスの会員が先にできた";
    const app = startApp(t);
    addMember(app);
    const tab = app.browser();
    const answer = answerAs(t, { sub: "U-1", name: "はなこ" });
    const back = await comeBack(tab, "line", (await tab.post("/login/line?next=%2Freservations")).location);
    await tab.get(back.location ?? "");
    answer.mock.restore();
    await tab.post("/signup", { username: "はなこ", email: NEW });
    const otp = lastCode(app);
    app.hook.before = async (sql) => {
      if (!CREATE_USER.test(sql)) return;
      app.hook.before = () => {};
      await signIn(app, tab);
      if (isTaken) registerElsewhere(app);
      if (how !== "離れたかを確かめる文が失敗する") return;
      app.hook.before = (_, batch = []) => {
        if (batch.includes(FINISH)) throw new Error("D1 の失敗");
      };
    };
    const result = await tab.post("/signup/verify", { otp });
    app.hook.before = () => {};
    const link = "/login?error=signup_registered&next=%2Freservations";
    if (isTaken) assert.equal(result.location, link);
    else assert.deepEqual(screen(result).links, [`${link.replace("&", "&amp;")} ログイン画面へ`], how);
    assert.equal((await tab.get(link)).location, "/mypage", `${how}: ログアウトできる画面`);
    await tab.post("/logout");
    // 同じリンクから開いたログイン画面のフォームで、登録した人がログインする
    const action = /action="\/login\/email(\?[^"]*)"/.exec((await tab.get(link)).text)?.[1] ?? assert.fail(how);
    assert.equal((await signIn(app, tab, NEW, action.replaceAll("&amp;", "&"))).location, "/reservations", how);
  }
});

test("予約の一覧から始めた登録をやめる途中で、別の会員がログインしても、その会員の予約の一覧は開かない", async (t) => {
  await everywhere("登録をやめる", 2, async (place) => {
    const app = startApp(t);
    addMember(app);
    const tab = app.browser();
    const answer = answerAs(t, { sub: "U-1", name: "はなこ" });
    const back = await comeBack(tab, "line", (await tab.post("/login/line?next=%2Freservations")).location);
    await tab.get(back.location ?? "");
    answer.mock.restore();
    const { isHit, result } = await at(
      app,
      place,
      () => signIn(app, tab),
      () => tab.post("/signup/cancel"),
    );
    if (isHit) assert.equal((await tab.get(result.location ?? "")).location, "/mypage", `${place} 番め`);
    return isHit;
  });
});
