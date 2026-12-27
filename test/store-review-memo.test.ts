// ストアの審査メモのひな形（docs/app.md「ストアの審査に出すとき」）のとおりに、アプリの画面を進めること。引用した言葉は、画面に出る言葉と
// 同じでなければ落ちる。画面の言葉を変えたら、日本語と英語のひな形も直す。施設は、docs/store-review.md「審査用の施設を作る」のとおりに作る
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { span } from "./booking.ts";
import { add } from "./entries.ts";
import type { Tab } from "./flows.ts";
import { h, plain } from "./ledger.ts";
import { checkinKey, umi } from "./reserve.ts";
import { forReview, REVIEW, REVIEW_ON, skipWaits } from "./review.ts";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
type Res = Awaited<ReturnType<Tab["get"]>>;

// ---------- 審査メモ ----------

/** 英字でさがせる語と、それを入れた施設の名前 */
const WORD = "App Review";
const NAME = `見本コート ${WORD}`;
/** ひな形の <…> に入れるもの */
const BLANKS = {
  "<審査用のアドレス>": REVIEW.email,
  "<review address>": REVIEW.email,
  "<審査用のコード>": REVIEW.code,
  "<review code>": REVIEW.code,
  "<施設の名前>": NAME,
  "<facility name>": NAME,
  "<English word in the facility name>": WORD,
};
/** App Store の、審査メモの欄に入る大きさ（バイト） */
const MAX_BYTES = 4000;

/** 埋めた審査メモと、章（「1. ログイン」など）ごとに引用した言葉 */
function memoOf(language: string) {
  const [, blank = assert.fail(`${language}のひな形が無い`)] =
    new RegExp(`\\*\\*${language}\\*\\*\n\n\`\`\`text\n(.*?)\`\`\``, "s").exec(read("../docs/app.md")) ?? [];
  const text = Object.entries(BLANKS).reduce((filled, [name, value]) => filled.replaceAll(name, value), blank);
  assert.doesNotMatch(text, /[<>]/, "埋め方の分からない所");
  const quoted = text
    .split(/^\d\. /m)
    .map((part) => new Set([...part.matchAll(/「(.*?)」|"(.*?)"/g)].map(([, ja, en]) => ja ?? en ?? "")));
  return { language, text, quoted };
}
const MEMOS = [memoOf("日本語"), memoOf("英語")];

// ---------- アプリの画面 ----------

/** アプリのタブの名前 */
const TABS = [...read("../app/src/app/_layout.tsx").matchAll(/options=\{tab\("(.*?)"/g)].map(([, name = ""]) => name);
const APP =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 FutsalApp/1.0.0";

/** 見える文字。タグで区切った 1 つずつと、欄に入っている文字（絵と、読み上げだけの文は除く） */
const wordsOf = (html: string) => {
  const seen = html.replace(/<svg.*?<\/svg>|<span class="unseen">.*?<\/span>/gs, "");
  const values = [...seen.matchAll(/<input (?![^>]*type="hidden")[^>]* value="([^"]*)"/g)].map(
    ([, value = ""]) => value,
  );
  return [...seen.split(/<[^>]*>/).map((text) => text.trim()), ...values].filter(Boolean);
};
const attribute = (tag: string, name: string) =>
  new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1]?.replaceAll("&amp;", "&");
const hiddenOf = (form: string): Record<string, string> =>
  Object.fromEntries(
    [...form.matchAll(/<input type="hidden"[^>]*>/g)].map(([tag]) => [
      attribute(tag, "name") ?? "",
      attribute(tag, "value") ?? "",
    ]),
  );

/** 移り先まで進む */
async function follow(tab: Tab, res: Res): Promise<Res> {
  return res.location === null ? res : follow(tab, await tab.get(res.location));
}
/** 画面 res の、label と書いてあるリンクかボタンを押して、開いた画面。fields は、押す前に入れた欄 */
async function press(tab: Tab, { text }: Res, label: string, fields: Record<string, string> = {}) {
  const labeled = ([html]: RegExpExecArray) => wordsOf(html).includes(label);
  // 同じ画面の中へ移るだけのリンク（#…）は除く
  const link = [...text.matchAll(/<a [^>]*href="(?!#)[^>]*>.*?<\/a>/gs)].find(labeled);
  if (link) return follow(tab, await tab.get(attribute(link[0], "href") ?? ""));
  for (const [form] of text.matchAll(/<form [^>]*>.*?<\/form>/gs)) {
    // 下の帯のボタンは、フォームの外から送る（form="<フォームの id>"）
    const outside = new RegExp(`<button [^>]* form="${attribute(form, "id")}".*?</button>`, "gs");
    const buttons = [...form.matchAll(/<button [^>]*>.*?<\/button>/gs), ...text.matchAll(outside)];
    const [button] = buttons.find(labeled) ?? [];
    if (!button) continue;
    const name = attribute(button, "name");
    const sent = { ...hiddenOf(form), ...fields, ...(name ? { [name]: attribute(button, "value") ?? "" } : {}) };
    const action = attribute(form, "action") ?? "";
    const isPost = form.startsWith('<form method="post"');
    return follow(tab, await (isPost ? tab.post(action, sent) : tab.get(`${action}?${new URLSearchParams(sent)}`)));
  }
  return assert.fail(`「${label}」を押せない: ${plain(text)}`);
}

/** 審査用の施設のあるアプリを、あすの start 分に動かす（会員登録の期限は、DB の時計でも比べるので、今より後にする） */
function reviewing(t: TestContext, start: number) {
  skipWaits(t);
  const today = addDays(dateOf(new Date()), 1);
  const app = umi(t, timeOf(today, start), REVIEW_ON);
  app.db.prepare('UPDATE "tenant" SET "name" = ?').run(NAME);
  app.db.exec(
    `UPDATE "facility" SET "city" = '13108', "address" = '見本町1-2-3', "step" = 15, "minMinutes" = 15, "closeHours" = 0;
     DELETE FROM "courtRate" WHERE "start" = ${h(17)};
     UPDATE "courtRate" SET "start" = 0, "end" = ${h(24)}`,
  );
  forReview(app);
  const tab = app.browser();
  tab.headers.set("user-agent", APP);
  const chapters = {
    signIn: chapterOf(tab, 1),
    book: chapterOf(tab, 2),
    checkIn: chapterOf(tab, 3),
    device: chapterOf(tab, 4),
    leave: chapterOf(tab, 5),
  };
  return { app, today, chapters };
}

/** 審査メモの 1 つの章のとおりに進む。画面に出た言葉（seen）と、使ったボタンと見出し（used）を控える */
function chapterOf(tab: Tab, number: number) {
  const seen = new Set(TABS);
  const used = new Set<string>();
  const show = (res: Res) => {
    for (const word of wordsOf(res.text)) seen.add(word);
    return res;
  };
  return {
    number,
    seen,
    used,
    open: async (path: string) => show(await follow(tab, await tab.get(path))),
    press: async (res: Res, label: string, fields?: Record<string, string>) => {
      used.add(label);
      return show(await press(tab, res, label, fields));
    },
    /** 審査メモに名前を書かないボタンを押す */
    pressUnnamed: async (res: Res, label: string, fields?: Record<string, string>) =>
      show(await press(tab, res, label, fields)),
    /** 見出しか、アプリに頼むボタン（押した先は、画面ではない） */
    find: (res: Res, label: string) => {
      used.add(label);
      assert.ok(wordsOf(show(res).text).includes(label), `「${label}」が無い: ${plain(res.text)}`);
    },
  };
}
type Chapter = ReturnType<typeof chapterOf>;

/** ログインして、会員登録を終える */
async function register(signIn: Chapter, login: Res) {
  const code = await signIn.press(login, "コードを送る", { email: REVIEW.email });
  const profile = await signIn.press(code, "確認する", { otp: REVIEW.code });
  await signIn.press(await signIn.press(profile, "登録する", { username: "Reviewer" }), "あとで決める");
}
/** 英字の語で施設をさがし、今日の、昼か夜の表から、はじめの「○」を予約する。予約した後の画面 */
async function reserve(book: Chapter, part: "昼" | "夜") {
  const search = await book.press(await book.open("/court"), "名前を入れる");
  const dates = await book.press(await book.pressUnnamed(search, "さがす", { q: WORD }), NAME);
  const table = await book.press(await book.press(dates, "今日"), part);
  const confirm = await book.press(await book.press(table, "○"), "この内容で進む");
  return { table, booked: await book.press(confirm, "予約を確定する", CONTACT) };
}
const CONTACT = { name: "Reviewer", phone: "09000000000" };

test("審査メモのとおりに、ログイン・予約・イベントの申し込み・スマホの機能・受付・退会・登録し直しまで進める。日本語でも英語でも、引用した言葉は画面に出る言葉と同じで、押すボタンはすべて書いてある", async (t) => {
  const { app, today, chapters } = reviewing(t, h(11));
  const { signIn, book, checkIn, device, leave } = chapters;
  const EVENT = "見本の個人参加";
  await add(app, { name: EVENT, closeHours: 0, times: [{ ...span(h(19), h(21), today), detail: "" }] });

  await register(signIn, await signIn.open("/mypage"));
  const { table, booked } = await reserve(book, "昼");
  const event = await book.pressUnnamed(await book.press(table, "イベント"), EVENT);
  const entered = await book.press(await book.press(event, "参加する"), "申し込む", CONTACT);

  for (const done of [booked, entered])
    for (const label of ["カレンダー", "このスマホのカレンダー"]) device.find(done, label);
  device.find(await device.press(booked, "チームに共有"), "共有する");
  device.find(await device.press(entered, "友だちに教える"), "共有する");
  device.find(await device.open("/reservations"), "共有");
  device.find(await device.open("/mypage"), "このスマホの通知");
  device.find(await device.open("/place"), "いまいる場所");

  checkIn.find(await checkIn.open("/reservations"), "受付");
  const arrived = await checkIn.press(await checkIn.open(`/f/umi/in/${checkinKey(app)}`), "受付する");
  assert.match(plain(arrived.text), /受付が済みました。/);

  // ログインから 10 分を過ぎて、退会する。すぐに登録し直せる
  t.mock.timers.setTime(timeOf(today, h(11, 11)).getTime());
  const reauth = await leave.press(await leave.open("/mypage"), "退会する");
  leave.find(reauth, "本人確認");
  const code = await leave.press(reauth, `メール（${REVIEW.email}）にコードを送る`);
  const canceling = await leave.press(code, "確認する", { otp: REVIEW.code });
  const left = await leave.press(canceling, "すべて取り消して退会する");
  assert.match(plain(left.text), /退会しました。/);
  await register(signIn, left);
  const empty = await leave.press(await leave.open("/mypage"), "退会する");
  assert.match(plain((await leave.press(empty, "退会する")).text), /退会しました。/);

  for (const { language, quoted } of MEMOS)
    for (const { number, seen, used } of Object.values(chapters)) {
      const words = quoted[number] ?? assert.fail(`${language}の ${number} が無い`);
      assert.deepEqual(
        [...words].filter((word) => !seen.has(word)),
        [],
        `${language}の ${number} に引用した、画面に無い言葉`,
      );
      assert.deepEqual(
        [...used].filter((word) => !words.has(word)),
        [],
        `${language}の ${number} に書いていない、使うボタン`,
      );
    }
});

test("日本時間の 23 時台でも、今日の枠を予約して受付できる", async (t) => {
  const { app, chapters } = reviewing(t, h(23, 5));
  const { signIn, book, checkIn } = chapters;
  await register(signIn, await signIn.open("/mypage"));
  await reserve(book, "夜");
  checkIn.find(await checkIn.open("/reservations"), "受付");
  const arrived = await checkIn.press(await checkIn.open(`/f/umi/in/${checkinKey(app)}`), "受付する");
  assert.match(plain(arrived.text), /受付が済みました。/);
});

test("審査メモは、どちらの言葉でも、App Store の「メモ」の欄に入る", () => {
  for (const { language, text } of MEMOS) {
    const { length } = new TextEncoder().encode(text);
    assert.ok(length <= MAX_BYTES, `${language}: ${length} バイト`);
  }
});
