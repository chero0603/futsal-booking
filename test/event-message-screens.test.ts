// 施設が、イベントに申し込んだ人に、まとめて連絡する画面（src/features/events/message.ts）の、細かい場合分け。流れは
// test/roster-screens.test.ts、決まりは test/event-message.test.ts、DB は test/event-db.test.ts・test/mail-outbox.test.ts。決まりは
// docs/booking.md「イベントの申し込み」・docs/booking-staff.md「イベント」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import type { App } from "./app.ts";
import { MAILING, runCron } from "./cron.ts";
import { beforeBatch } from "./d1.ts";
import { filled, make } from "./events.ts";
import { button, press, rows, screen, sentBy } from "./flows.ts";
import { FRIDAY, h, names, NOW, opened, plain, TOP } from "./ledger.ts";
import { ask, callsOf, MESSAGE, messaged, messagesTo, put, SENT, sendMessage } from "./messages.ts";

/** 金曜 19〜21 時のイベントに、申し込みが 2 件（a と b。3 人分と 1 人分）あるところ */
async function withPeople(t: TestContext) {
  const { app, tab } = await opened(t);
  const path = await make(tab);
  put(app, path, "a", { people: 3 });
  put(app, path, "b");
  return { app, tab, path, message: `${path}/message` };
}
const CHANGED =
  "error: 見ている間に、申し込みかイベントの内容が変わったか、ほかの人が連絡を送りました。確かめて、もう一度押してください。";
const NO_LINK = "リンク（URL）は入れられません。行き方などは、言葉で書いてください。";
/** 確かめる画面に出ている件名と本文（エスケープしたまま） */
const shown = (html: string) => names(html, /<dd[^>]*>(.*?)<\/dd>/gs);
const count = (app: App) => rows(app, "eventMessage").length;

test("件名と本文は必ず入れ、絵文字も 1 文字と数えて、50 文字と 500 文字まで。誤りは欄のそばに出し、書いた文を残す", async (t) => {
  const { app, tab, path, message } = await withPeople(t);
  const empty = await tab.post(message, { subject: " ", body: "\r\n" });
  assert.deepEqual([empty.status, screen(empty).heading], [400, "申し込んだ人に連絡する"]);
  assert.deepEqual(screen(empty).errors, {
    subject: "件名を入力してください。",
    body: "本文を入力してください。",
  });
  const long = { subject: "😀".repeat(51), body: "😀".repeat(501) };
  const refused = await tab.post(message, long);
  assert.equal(refused.status, 400);
  assert.deepEqual(screen(refused).errors, {
    subject: "件名は50文字以内で入力してください。",
    body: "本文は500文字以内で入力してください。",
  });
  assert.deepEqual(filled(refused.text, message), long);
  const strange = await tab.post(message, { subject: "\u202e連絡", body: "鐘\u0007" });
  assert.deepEqual(screen(strange).errors, {
    subject: "件名に使えない文字が入っています。",
    body: "本文に使えない文字が入っています。",
  });
  // 上限ちょうど。改行（送るときは CRLF になる）も 1 文字
  const most = { subject: "😀".repeat(50), body: `${"😀".repeat(249)}\r\n${"あ".repeat(250)}` };
  await sendMessage(tab, path, 2, most);
  const [mail] = await messagesTo(app);
  assert.equal(mail?.subject, `【テスト会員】${most.subject}`);
  assert.ok(mail?.text.includes(`\n\n${most.body.replace("\r\n", "\n")}\n\n`));
});

test("リンク（://）は、件名でも本文でも、欄のそばで断る。点の後ろに空白が入ったら、確かめる画面で知らせる", async (t) => {
  const { app, tab, path } = await withPeople(t);
  const linked = await ask(tab, path, {
    subject: "地図 http://a.jp",
    body: "https://maps.example.jp/x を見てください",
  });
  assert.equal(linked.status, 400);
  assert.deepEqual(screen(linked).errors, { subject: NO_LINK, body: NO_LINK });
  const NOTE = /リンクにならないように、「.」の後ろに空白を入れた所があります。/;
  assert.doesNotMatch(plain((await ask(tab, path)).text), NOTE);
  for (const [over, part] of [
    [{ subject: "minato.jp の件" }, "minato. jp の件"],
    [{ body: "1.持ち物\n2.集合" }, "1. 持ち物\n2. 集合"],
  ] as const) {
    const page = await ask(tab, path, over);
    assert.equal(page.status, 200);
    assert.match(plain(page.text), NOTE);
    assert.ok(shown(page.text).join("\n").includes(part), part);
  }
  assert.equal(count(app), 0);
});

test("書いた文の HTML は、画面でもメールでも、そのままの文字で出る", async (t) => {
  const { app, tab, path } = await withPeople(t);
  const written = { subject: '<b>雨</b> & "風"', body: "<script>alert('x')</script>\n<a href=\"x\">ここ</a>" };
  const page = await ask(tab, path, written);
  assert.doesNotMatch(page.text, /<b>雨|<script>alert|<a href="x"/);
  const back = await button(tab, page.text, "書き直す")();
  assert.ok(back.text.includes("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;\n&lt;a href="));
  await button(tab, page.text, "2人に送る")();
  const [mail] = await messagesTo(app);
  assert.equal(mail?.subject, `【テスト会員】${written.subject}`);
  assert.ok(mail?.text.includes(`\n\n${written.body}\n\n`), mail?.text);
});

test("2 件を持つ人にも 1 通だけ届き、1 人と数える。アドレスが無ければ、電話の一覧でも 1 行にまとめる", async (t) => {
  const { app, tab, path } = await withPeople(t);
  put(app, path, "a", { people: 2 });
  for (const people of [1, 4]) put(app, path, "c", { email: null, people });
  const sent = await sendMessage(tab, path, 2);
  assert.match(plain(sent.text), /2人に、メールで送りました/);
  assert.deepEqual(await messaged(app), ["a@example.jp", "b@example.jp"]);
  assert.deepEqual(callsOf(sent.text), ["c さん 09000000009 1人、4人"]);
  assert.deepEqual(rows(app, "eventMessage", "people"), [[2]]);
  assert.deepEqual(rows(app, "auditLog", "detail").at(-1), ["2人にメール（届かない人 1人）"]);
});

test("確かめている間に、申し込みが増えるか、同じ人数で入れ替わるか、アドレスの有無が変わったら、送らずに見せ直す", async (t) => {
  const { app, tab, path } = await withPeople(t);
  const exec = (sql: string) => () => app.db.exec(sql);
  for (const [name, change, people] of [
    ["増えた", () => put(app, path, "c"), 3],
    ["取り消された", exec(`UPDATE "eventEntry" SET "status" = 'canceled' WHERE "customerId" = 'c'`), 2],
    [
      "入れ替わった",
      () => {
        exec(`UPDATE "eventEntry" SET "status" = 'canceled' WHERE "customerId" = 'b'`)();
        put(app, path, "d");
      },
      2,
    ],
    ["アドレスが無くなった", exec(`UPDATE "customer" SET "email" = NULL WHERE "id" = 'd'`), 1],
    ["アドレスが付いた", exec(`UPDATE "customer" SET "email" = 'new@example.jp' WHERE "id" = 'd'`), 2],
  ] as const) {
    const now = screen(await ask(tab, path)).actions.length;
    assert.equal(now, 1, name);
    const page = (await ask(tab, path)).text;
    const label = names(page, /<button [^>]*name="seen"[^>]*>([^<]*)</g)[0] ?? assert.fail(name);
    change();
    const again = await button(tab, page, label)();
    assert.deepEqual([again.status, screen(again).notices], [400, [CHANGED]], name);
    assert.match(plain(again.text), new RegExp(`まだ送っていません。${people}人に届きます。`), name);
    assert.notEqual(sentBy(again.text)["key"], sentBy(page)["key"], "新しい番号で送る");
    assert.equal(count(app), 0, name);
  }
  // 見せ直した画面からは、そのまま送れる
  await sendMessage(tab, path, 2);
  assert.deepEqual(await messaged(app), ["a@example.jp", "new@example.jp"]);
});

test("アドレスが別のアドレスに変わっただけなら、そのまま送り、新しいアドレスに届く", async (t) => {
  const { app, tab, path } = await withPeople(t);
  const page = (await ask(tab, path)).text;
  app.db.exec(`UPDATE "customer" SET "email" = 'new@example.jp' WHERE "id" = 'b'`);
  assert.match((await button(tab, page, "2人に送る")()).location ?? "", SENT);
  assert.deepEqual(await messaged(app), ["a@example.jp", "new@example.jp"]);
});

test("確かめている間に、イベントの名前か日時か説明か、施設の電話番号が変わったら、送らずに見せ直す", async (t) => {
  const { app, tab, path } = await withPeople(t);
  for (const [sql, part] of [
    [`UPDATE "event" SET "name" = '夜サル', "version" = "version" + 1`, "イベント：夜サル"],
    [`UPDATE "event" SET "endAt" = '2026-12-25T13:00:00.000Z', "version" = "version" + 1`, "19:00〜22:00"],
    // メールには出ないが、書いた文と食い違うことがある
    [`UPDATE "event" SET "about" = '持ち物は水', "version" = "version" + 1`, "19:00〜22:00"],
    [`UPDATE "facility" SET "phone" = '03-9999-9999'`, "施設（電話 03-9999-9999）"],
    [`UPDATE "tenant" SET "name" = 'やま'`, "やまから、"],
  ] as const) {
    const page = (await ask(tab, path)).text;
    app.db.exec(sql);
    const again = await button(tab, page, "2人に送る")();
    assert.deepEqual([again.status, screen(again).notices], [400, [CHANGED]], part);
    assert.ok(shown(again.text)[1]?.includes(part), part);
  }
  assert.equal(count(app), 0);
});

test("確かめてから書き込むまでの間に、申し込みが入るか、イベントが直されるか、ほかの人が送っても、送らずに見せ直す。中止されたら、イベントの画面で知らせる", async (t) => {
  const { app, tab, path } = await withPeople(t);
  const between = async (run: () => unknown, label = "2人に送る") => {
    const page = (await ask(tab, path)).text;
    beforeBatch(app, '"eventMessage"', run);
    return button(tab, page, label)();
  };
  const entered = await between(() => put(app, path, "c"));
  assert.deepEqual([entered.status, screen(entered).notices], [400, [CHANGED]]);
  assert.match(plain(entered.text), /3人に届きます。/);
  const fixed = await between(
    () => app.db.exec(`UPDATE "event" SET "about" = '持ち物は水', "version" = "version" + 1`),
    "3人に送る",
  );
  assert.deepEqual([fixed.status, screen(fixed).notices], [400, [CHANGED]]);
  assert.equal(count(app), 0);
  const other = await between(() => sendMessage(tab, path, 3, { subject: "ほかの人の連絡" }), "3人に送る");
  assert.deepEqual([other.status, screen(other).notices, count(app)], [400, [CHANGED], 1]);
  assert.match(plain(other.text), /今日は 1 回送りました（最後は 14:30）。/);
  const stopped = await between(
    () => app.db.exec(`UPDATE "event" SET "canceledAt" = '2026-12-23T05:30:00.000Z'`),
    "3人に送る",
  );
  assert.equal(stopped.location, `${path}?done=message-stopped`);
  assert.equal(count(app), 1);
});

test("3 回めを 2 人が同時に送ったら、先の 1 人だけが送れる。後の人には、もう 3 回送ったことを出す", async (t) => {
  const { app, tab, path } = await withPeople(t);
  for (let i = 0; i < 2; i++) await sendMessage(tab, path, 2);
  const mine = (await ask(tab, path)).text;
  beforeBatch(app, '"eventMessage"', () => sendMessage(tab, path, 2));
  const late = await button(tab, mine, "2人に送る")();
  assert.equal(late.status, 400);
  assert.match(plain(late.text), /今日は、もう 3 回送りました。/);
  assert.deepEqual([count(app), (await messaged(app)).length], [3, 6]);
});

test("イベントの当日に 3 回送ったら、明日また送れるとは出さない", async (t) => {
  const { tab, path, message } = await withPeople(t);
  t.mock.timers.setTime(timeOf(FRIDAY, h(9)).getTime());
  for (let i = 0; i < 3; i++) await sendMessage(tab, path, 2);
  const { text } = await tab.get(message);
  assert.match(
    plain(text),
    /今日は、もう 3 回送りました。急ぐときは、イベントの画面の名簿にある電話番号へ、かけてください。/,
  );
  assert.doesNotMatch(plain(text), /明日/);
});

test("書き直すと、書いた文が残る。書き直した後は、新しい番号で送れる。送った後に、前の確かめる画面から「書き直す」を押しても、書く画面が出る", async (t) => {
  const { app, tab, path, message } = await withPeople(t);
  const page = (await ask(tab, path)).text;
  const back = await button(tab, page, "書き直す")();
  assert.deepEqual([back.status, screen(back).heading], [200, "申し込んだ人に連絡する"]);
  assert.deepEqual(filled(back.text, message), MESSAGE, "送信の番号は、書く画面に渡さない");
  await button(tab, page, "2人に送る")();
  const again = await button(tab, page, "書き直す")();
  assert.equal(screen(again).heading, "申し込んだ人に連絡する");
  assert.match(plain(again.text), /今日は 1 回送りました（最後は 14:30）。あと 2 回送れます。/);
  await sendMessage(tab, path, 2, { body: "書き直した文" });
  assert.deepEqual([count(app), (await messaged(app)).length], [2, 4]);
  // 中止した後に押したら、書く画面は出ない
  await press(tab, `${path}/cancel`, "中止する");
  assert.equal((await tab.post(message, { ...MESSAGE, do: "back" })).location, `${path}?done=message-stopped`);
});

test("もう送った日は、確かめる画面にも、送った回数と最後の時刻を出す", async (t) => {
  const { tab, path, message } = await withPeople(t);
  await sendMessage(tab, path, 2);
  t.mock.timers.setTime(timeOf("2026-12-23", h(18, 5) + 0.9).getTime());
  assert.match(plain((await ask(tab, path)).text), /今日は 1 回送りました（最後は 14:30）。/);
  await sendMessage(tab, path, 2);
  assert.match(plain((await ask(tab, path)).text), /今日は 2 回送りました（最後は 18:05）。/);
  t.mock.timers.setTime(timeOf("2026-12-24", 0).getTime());
  assert.doesNotMatch(plain((await ask(tab, path)).text), /今日は|最後に/);
  assert.match(plain((await tab.get(message)).text), /自動で入ります。 1 日に 3 回まで送れます。/);
});

test("確かめている間に、ほかの人が送ったら、日付が変わって今日の回数が 0 に戻っても、送らずに、最後に送った時刻を見せ直す。だれも送っていなければ、日付が変わっても、そのまま送れる", async (t) => {
  const { app, tab, path } = await withPeople(t);
  const at = (day: string, minute: number) => t.mock.timers.setTime(timeOf(day, minute).getTime());
  at("2026-12-23", h(23, 50));
  const mine = (await ask(tab, path)).text;
  await sendMessage(tab, path, 2, { subject: "ほかの人の連絡" });
  at("2026-12-24", 1);
  const late = await button(tab, mine, "2人に送る")();
  assert.deepEqual([late.status, screen(late).notices, count(app)], [400, [CHANGED], 1]);
  assert.match(plain(late.text), /最後に送ったのは、2026年12月23日 23:50 です。/);
  assert.match((await button(tab, late.text, "2人に送る")()).location ?? "", SENT);
  // 1 回送った日に開き、だれも送らないまま、次の日になった
  const next = (await ask(tab, path)).text;
  assert.match(plain(next), /今日は 1 回送りました（最後は 0:01）。/);
  at("2026-12-25", 1);
  assert.match((await button(tab, next, "2人に送る")()).location ?? "", SENT);
  assert.equal(count(app), 3);
});

test("hidden の件名か本文を書き換えて送っても、送らずに、その内容を見せ直す。番号か印が無ければ、確かめる画面を出す", async (t) => {
  const { app, tab, path, message } = await withPeople(t);
  const { text } = await ask(tab, path);
  const seen = names(text, /name="seen" value="([^"]*)"/g)[0] ?? assert.fail();
  const sent = { ...sentBy(text), seen };
  for (const over of [{ subject: "別の件名" }, { body: "別の本文" }, { seen: "x" }]) {
    const page = await tab.post(message, { ...sent, ...over });
    assert.deepEqual([page.status, screen(page).notices], [400, [CHANGED]]);
    for (const value of Object.values({ ...MESSAGE, ...over, seen: "" }))
      assert.ok(shown(page.text).join("\n").includes(value));
  }
  for (const over of [{ key: "" }, { key: "1" }, { seen: "" }]) {
    const page = await tab.post(message, { ...sent, ...over });
    assert.deepEqual([page.status, screen(page).heading, screen(page).notices], [200, "この内容を送りますか？", []]);
  }
  assert.equal(count(app), 0);
  assert.match((await tab.post(message, sent)).location ?? "", SENT);
});

test("中止したか、終わったイベントに送ろうとしたら、送らずに、イベントの画面でそのことを知らせる。書く画面は開かない", async (t) => {
  const { app, tab, path, message } = await withPeople(t);
  const page = (await ask(tab, path)).text;
  const refused = async (name: string) => {
    const { location } = await button(tab, page, "2人に送る")();
    assert.equal(location, `${path}?done=message-stopped`, name);
    assert.deepEqual(
      screen(await tab.get(location ?? "")).notices,
      ["info: 中止されたか、終わったので、連絡は送っていません。"],
      name,
    );
    assert.equal((await tab.get(message)).location, path, name);
  };
  t.mock.timers.setTime(timeOf(FRIDAY, h(21)).getTime());
  await refused("終わった");
  t.mock.timers.setTime(NOW.getTime());
  await press(tab, `${path}/cancel`, "中止する");
  await refused("中止した");
  assert.equal(count(app), 0);
});

test("送った直後に、イベントが中止されても終わっても、送った画面が出る。ほかのイベントの番号と、無い番号なら、書く画面を出す", async (t) => {
  const { app, tab, path, message } = await withPeople(t);
  const send = button(tab, (await ask(tab, path)).text, "2人に送る");
  const { location } = await send();
  const other = await make(tab, { "court-B": "", "court-A": "1", name: "朝の回" });
  put(app, other, "z");
  const key = location?.split("=")[1] ?? "";
  for (const at of [`${other}/message?sent=${key}`, `${message}?sent=x`, `${message}?sent=`])
    assert.equal(screen(await tab.get(at)).heading, "申し込んだ人に連絡する", at);
  await press(tab, `${path}/cancel`, "中止する");
  assert.equal(screen(await tab.get(location ?? "")).heading, "連絡を送りました");
  assert.equal((await send()).location, location, "中止した後に、もう一度押しても、送ったことが分かる");
  t.mock.timers.setTime(timeOf(FRIDAY, h(21)).getTime());
  const sent = await tab.get(location ?? "");
  assert.match(plain(sent.text), /2人に、メールで送りました（2026年12月23日 14:30）。/);
});

test("施設の電話番号が未登録なら、メールに連絡先が入らないので、登録するまで送れない。登録する画面へは、代表者と管理者だけが進める", async (t) => {
  const { app, tab, path, message } = await withPeople(t);
  put(app, path, "c", { email: null });
  const page = (await ask(tab, path)).text;
  app.db.exec(`UPDATE "facility" SET "phone" = ''`);
  const WHY =
    /施設の電話番号が、まだ登録されていないので、送れません。お客さんの問い合わせ先として、メールに入れるためです。急ぐときは、イベントの画面の名簿にある電話番号へ、かけてください。/;
  const settings = `${TOP}/settings 施設の電話番号を登録する`;
  for (const [role, isLinked] of [
    ["member", false],
    ["admin", true],
    ["owner", true],
  ] as const) {
    app.db.prepare(`UPDATE "tenantMember" SET "role" = ? WHERE "userId" = 's1'`).run(role);
    for (const [refused, status] of [
      [await tab.get(message), 200],
      [await ask(tab, path), 400],
      [await button(tab, page, "2人に送る")(), 400],
    ] as const) {
      assert.equal(refused.status, status, role);
      assert.match(plain(refused.text), WHY);
      assert.doesNotMatch(refused.text, /<form/);
      assert.equal(screen(refused).links.includes(settings), isLinked, role);
      assert.equal(plain(refused.text).includes("代表者か管理者に、登録を頼んでください。"), !isLinked, role);
      assert.deepEqual(callsOf(refused.text), ["c さん 09000000009 1人"]);
    }
  }
  assert.equal(count(app), 0);
  app.db.exec(`UPDATE "facility" SET "phone" = '03-1111-2222'`);
  await sendMessage(tab, path, 2);
  assert.match((await messagesTo(app))[0]?.text ?? "", /ご不明な点は、施設（電話 03-1111-2222）へご連絡ください。/);
});

test("申し込みが 1 件も無ければ、そのことを出す", async (t) => {
  const { app, tab, message } = await withPeople(t);
  app.db.exec(`UPDATE "eventEntry" SET "status" = 'canceled'`);
  const nobody = await tab.get(message);
  assert.match(plain(nobody.text), /申し込んでいる人が、いません。/);
  assert.doesNotMatch(nobody.text, /<form|電話で知らせ/);
});

test("全員に送り終える前に中止すると、中止の知らせが先に届き、残りの連絡は、中止になる前のものだと分かる形で届く", async (t) => {
  const { app, tab, path } = await withPeople(t);
  for (let i = 0; i < 10; i++) put(app, path, `more${i}`);
  const before = (await messagesTo(app)).length;
  await sendMessage(tab, path, 12);
  assert.equal((await messagesTo(app)).length - before, 10, "操作の後に送るのは、10 通まで");
  await press(tab, `${path}/cancel`, "中止する");
  await app.settle();
  for (const minute of [1, 2]) {
    t.mock.timers.setTime(NOW.getTime() + minute * 60_000);
    await runCron(app, MAILING, NOW.getTime() + minute * 60_000);
  }
  const mails = app.mails().map(({ subject }) => subject);
  const [canceled, message] = ["【テスト会員】イベントが中止になりました", `【テスト会員】${MESSAGE.subject}`];
  assert.deepEqual(mails.slice(-14), [
    ...Array.from({ length: 12 }, () => canceled),
    ...Array.from({ length: 2 }, () => `（中止になる前の連絡）${message}`),
  ]);
  assert.match(
    app.mails().at(-1)?.text ?? "",
    /^このイベントは、中止になりました。次の文は、中止になる前に、施設が書いた連絡です。\n\nうみから、次のイベントに申し込んだ方への連絡です。/,
  );
});

test("ほかの施設のイベントと、無いイベントは 404", async (t) => {
  const { app, tab, path } = await withPeople(t);
  app.db.exec(`INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES ('t2', '別', 'betsu', '')`);
  app.db.exec(
    `INSERT INTO "event" ("id", "tenantId", "type", "name", "about", "courtIds", "startAt", "endAt", "capacity", "prices", "closeHours", "showName")
     SELECT 'e2', 't2', "type", "name", "about", '[]', "startAt", "endAt", "capacity", "prices", "closeHours", "showName" FROM "event"`,
  );
  const { text } = await ask(tab, path);
  const seen = names(text, /name="seen" value="([^"]*)"/g)[0] ?? "";
  for (const id of ["e2", "none"]) {
    assert.equal((await tab.get(`${TOP}/events/${id}/message`)).status, 404);
    assert.equal((await tab.post(`${TOP}/events/${id}/message`, { ...sentBy(text), seen })).status, 404);
  }
  assert.equal(count(app), 0);
});
