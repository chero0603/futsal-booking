// 予約のメールの文（src/domain/booking-mail.ts）。リンクを入れない決まりは、ほかのメールと同じ（test/mail.test.ts）
import assert from "node:assert/strict";
import { z } from "zod";
import type { BookingContent } from "../src/domain/booking.ts";
import { bookedMail, canceledMail, changedMail, eventCanceledMail, openedMail } from "../src/domain/booking-mail.ts";
import { timeOf } from "../src/domain/jst.ts";
import { decision as test } from "./decision.ts";
import { appConfig, shaped } from "./helpers.ts";

const config = appConfig({ appName: "テスト会員", baseUrl: "https://member.example.jp" });
const FOOTER =
  "\n\n――\nテスト会員\nテスト会員からのメールにリンクは入っていません。リンク付きのメールは開かずに削除してください。";
const MAIL = z.object({ to: z.string(), subject: z.string(), text: z.string() });
const FRIDAY = {
  startAt: timeOf("2026-12-25", 19 * 60),
  endAt: timeOf("2026-12-25", 21 * 60),
  code: "12345678",
};
const FACILITY = { facility: "みなとフットサル", phone: "03-0000-0000" };
const booking = (over: Partial<typeof FACILITY & { court: string }> = {}) => ({
  to: "taro@example.jp",
  ...FACILITY,
  court: "Aコート",
  ...over,
});
/** イベントの申し込み */
const ENTRY = { to: "taro@example.jp", ...FACILITY, event: "エンジョイ個サル（2人）" };

test("予約の確認のメール: 施設・日時・コート・料金・受付番号・キャンセル料と、変えたいときの連絡先を書く", () => {
  const fees = [
    { unit: "day", before: 0, percent: 100 },
    { unit: "day", before: 3, percent: 50 },
  ] as const;
  const mail = shaped(MAIL, bookedMail(config, booking(), [{ ...FRIDAY, price: 16000 }], [...fees]));
  assert.equal(mail.to, "taro@example.jp");
  assert.equal(mail.subject, "【テスト会員】予約を受け付けました");
  assert.equal(
    mail.text,
    "みなとフットサルで、次の予約を受け付けました。\n\n" +
      "日時：2026年12月25日（金） 19:00〜21:00\nコート：Aコート\n受付番号：1234 5678\n料金：16,000円（当日、施設でお支払いください）\n\n" +
      "キャンセル料：3日前から 50%、当日から 100%\n\n" +
      "取り消すときは、テスト会員を開いて、「予約の一覧」を選んでください。開始の時刻まで取り消せます。\n" +
      "日時を変えたい場合と、心当たりがない場合は、施設（電話 03-0000-0000）へご連絡ください。" +
      FOOTER,
  );
  const free = bookedMail(config, booking({ phone: "" }), [{ ...FRIDAY, price: 0 }], []);
  assert.match(free.text, /\n料金：0円（当日、施設でお支払いください）\n\nキャンセル料：かかりません\n\n/);
  assert.match(free.text, /心当たりがない場合は、施設へご連絡ください。/);
});

test("取り消したときのメール: 施設と本人のどちらが取り消したかと、かかるキャンセル料を書く", () => {
  const mail = shaped(MAIL, canceledMail(config, booking(), FRIDAY, { fee: 8000, by: "facility" }));
  assert.equal(mail.subject, "【テスト会員】予約を取り消しました");
  assert.equal(
    mail.text,
    "みなとフットサルが、次の予約を取り消しました。\n\n" +
      "日時：2026年12月25日（金） 19:00〜21:00\nコート：Aコート\n受付番号：1234 5678\n" +
      "キャンセル料：8,000円（施設でお支払いください）\n\n" +
      "ご不明な点は、施設（電話 03-0000-0000）へご連絡ください。" +
      FOOTER,
  );
  const own = shaped(MAIL, canceledMail(config, booking(), FRIDAY, { fee: 0, by: "customer" }));
  assert.equal(own.subject, "【テスト会員】予約を取り消しました");
  assert.equal(
    own.text,
    "みなとフットサルの、次の予約を取り消しました。\n\n" +
      "日時：2026年12月25日（金） 19:00〜21:00\nコート：Aコート\n受付番号：1234 5678\n" +
      "キャンセル料：かかりません\n\n" +
      "心当たりがない場合は、施設（電話 03-0000-0000）へご連絡ください。" +
      FOOTER,
  );
});

test("イベントの申し込みの確認と取り消しのメール: コートの代わりに、イベントの名前と人数を書く", () => {
  const mail = shaped(MAIL, bookedMail(config, ENTRY, [{ ...FRIDAY, price: 3000 }], []));
  assert.equal(mail.subject, "【テスト会員】予約を受け付けました");
  const summary = "日時：2026年12月25日（金） 19:00〜21:00\nイベント：エンジョイ個サル（2人）\n受付番号：1234 5678\n";
  assert.equal(
    mail.text,
    `みなとフットサルで、次の予約を受け付けました。\n\n${summary}` +
      "料金：3,000円（当日、施設でお支払いください）\n\nキャンセル料：かかりません\n\n" +
      "取り消すときは、テスト会員を開いて、「予約の一覧」を選んでください。開始の時刻まで取り消せます。\n" +
      "人数を変えたい場合と、心当たりがない場合は、施設（電話 03-0000-0000）へご連絡ください。" +
      FOOTER,
  );
  const canceled = shaped(MAIL, canceledMail(config, ENTRY, FRIDAY, { fee: 0, by: "facility" }));
  assert.ok(
    canceled.text.includes(`次の予約を取り消しました。\n\n${summary}キャンセル料：かかりません`),
    canceled.text,
  );
});

/** 全員に同じ文で送るメール */
const NOTICE = MAIL.omit({ to: true });
const EVENT = { ...FACILITY, event: "エンジョイ個サル" };

test("イベントを中止したときのメール: 中止したイベントと、申し込みかキャンセル待ちが、費用なしで終わったことを書く", () => {
  const mail = (to: "entered" | "waiting") => shaped(NOTICE, eventCanceledMail(config, EVENT, FRIDAY, to));
  const text = (ended: string) =>
    "みなとフットサルが、次のイベントを中止しました。\n\n" +
    `日時：2026年12月25日（金） 19:00〜21:00\nイベント：エンジョイ個サル\n\n${ended}\n` +
    `ご不明な点は、施設（電話 03-0000-0000）へご連絡ください。${FOOTER}`;
  const subject = "【テスト会員】イベントが中止になりました";
  assert.deepEqual(mail("entered"), {
    subject,
    text: text("申し込みは、取り消しになりました。キャンセル料は、かかりません。"),
  });
  assert.deepEqual(mail("waiting"), {
    subject,
    text: text("キャンセル待ちは、終わりました。料金も、キャンセル料もかかりません。"),
  });
});

test("空きが出たときのメール: イベントと、空いた人数、先着順であることを書く。大会は、チームの数を書く", () => {
  const mail = (over: Partial<Parameters<typeof openedMail>[2]>) =>
    shaped(NOTICE, openedMail(config, EVENT, { ...FRIDAY, type: "pickup", capacity: 15, entered: 13, ...over }));
  const text = (left: string) =>
    "みなとフットサルの、次のイベントに空きが出ました。キャンセル待ちに登録している全員に、送っています。\n\n" +
    `日時：2026年12月25日（金） 19:00〜21:00\nイベント：エンジョイ個サル\n空いた人数：${left}\n\n` +
    "申し込みは、先着順です。申し込むときと、待つのをやめるときは、テスト会員を開いて、「予約の一覧」を選んでください。\n" +
    `ご不明な点は、施設（電話 03-0000-0000）へご連絡ください。${FOOTER}`;
  assert.deepEqual(mail({}), { subject: "【テスト会員】イベントに空きが出ました", text: text("2人") });
  assert.equal(mail({ type: "tournament", capacity: 8, entered: 7 }).text, text("1チーム"));
});

test("毎週の予約の確認は、1 通にまとめて、1 回ごとの日時・料金・受付番号を書く", () => {
  const next = {
    startAt: timeOf("2027-01-01", 19 * 60),
    endAt: timeOf("2027-01-01", 21 * 60),
    code: "00000009",
    price: 20000,
  };
  const { text } = shaped(MAIL, bookedMail(config, booking(), [{ ...FRIDAY, price: 16000 }, next], []));
  assert.ok(
    text.startsWith(
      "みなとフットサルで、次の予約を受け付けました。\n\n" +
        "日時：2026年12月25日（金） 19:00〜21:00\nコート：Aコート\n受付番号：1234 5678\n料金：16,000円（当日、施設でお支払いください）\n\n" +
        "日時：2027年1月1日（金・祝） 19:00〜21:00\nコート：Aコート\n受付番号：0000 0009\n料金：20,000円（当日、施設でお支払いください）\n\n" +
        "キャンセル料：かかりません\n\n",
    ),
    text,
  );
});

test("施設が直したときのメール: 変わった所を前と後で書き、いまの予約を書く。メモのことは書かず、メモだけを直したら送らない", () => {
  const before: BookingContent = {
    court: "Aコート",
    startAt: FRIDAY.startAt,
    endAt: FRIDAY.endAt,
    kind: "一般",
    price: 16000,
    teamName: "",
    memo: "ビブスを貸す",
  };
  const mailOf = (over: Partial<BookingContent>) =>
    changedMail(config, booking(), "12345678", before, { ...before, ...over });
  const moved = {
    court: "Bコート",
    startAt: timeOf("2026-12-26", 10 * 60),
    endAt: timeOf("2026-12-26", 12 * 60),
    kind: "学生",
    price: 10000,
    teamName: "みなとFC",
    memo: "ゴールを足す",
  };
  const mail = shaped(MAIL, mailOf(moved));
  assert.deepEqual([mail?.to, mail?.subject], ["taro@example.jp", "【テスト会員】予約の内容が変わりました"]);
  assert.equal(
    mail?.text,
    "みなとフットサルが、次の予約の内容を変えました。\n\n" +
      "変わった所\n" +
      "・日時：2026年12月25日（金） 19:00〜21:00 → 2026年12月26日（土） 10:00〜12:00\n" +
      "・コート：Aコート → Bコート\n" +
      "・料金の種類：一般 → 学生\n" +
      "・料金：16,000円 → 10,000円\n" +
      "・チーム名：なし → みなとFC\n\n" +
      "いまの予約\n" +
      "日時：2026年12月26日（土） 10:00〜12:00\nコート：Bコート\n受付番号：1234 5678\n料金：10,000円（当日、施設でお支払いください）\n\n" +
      "ご不明な点は、施設（電話 03-0000-0000）へご連絡ください。" +
      FOOTER,
  );
  assert.match(mailOf({ price: 0 })?.text ?? "", /変わった所\n・料金：16,000円 → 0円\n\nいまの予約/);
  assert.equal(mailOf({ memo: "" }), null);
  assert.equal(mailOf({}), null);
});

const textOf = (mail: { text: string }) => shaped(MAIL.pick({ text: true }), mail).text;
/** コートの名前などに、リンクを書いたもの */
const LINKED = "A面 https://a.example.jp/b?c=1#d と www.example.jp";
test("施設やお客さんがリンクを書いていても、どのメールでも、開けない形にする", () => {
  const plain: BookingContent = { ...FRIDAY, court: "", kind: "", price: 0, teamName: "", memo: "" };
  const changed = (over: Partial<BookingContent>) =>
    changedMail(config, booking(), "12345678", plain, { ...plain, ...over }) ?? { text: "送らない" };
  const event = { ...FACILITY, event: LINKED };
  const mails = [
    bookedMail(config, booking({ court: LINKED }), [{ ...FRIDAY, price: 0 }], []),
    bookedMail(config, { ...ENTRY, event: LINKED }, [{ ...FRIDAY, price: 0 }], []),
    changed({ court: LINKED }),
    changed({ kind: LINKED }),
    changed({ teamName: LINKED }),
    canceledMail(config, booking({ court: LINKED }), FRIDAY, { fee: 0, by: "facility" }),
    eventCanceledMail(config, event, FRIDAY, "entered"),
    eventCanceledMail(config, event, FRIDAY, "waiting"),
    openedMail(config, event, { ...FRIDAY, type: "pickup", capacity: 15, entered: 13 }),
  ];
  for (const mail of mails) {
    const text = textOf(mail);
    assert.ok(text.includes("A面 （リンクは省略） と www. example. jp"), text);
    assert.doesNotMatch(text, /:\/\/|\.[a-z]/);
  }
});

test("メールの中の名前は、URL を除き、点の後ろに空白を入れて、読めるまま残す", () => {
  const nameOf = (court: string) =>
    /^コート：(.*)$/m.exec(textOf(bookedMail(config, booking({ court }), [{ ...FRIDAY, price: 0 }], [])))?.[1];
  assert.deepEqual(
    [
      "詳しくはHTTP://EXAMPLE.JP/へ",
      "https://みなと.jp",
      "goo.gl/maps/abc（みなと.テスト）",
      "F.C.Minato・Mr.サッカー",
      "A2 面・B1.A 面（No.7、3.5号）",
      "人工芝。屋根あり. 大",
    ].map(nameOf),
    [
      "詳しくは（リンクは省略）へ",
      "（リンクは省略）みなと. jp",
      "goo. gl/maps/abc（みなと. テスト）",
      "F. C. Minato・Mr. サッカー",
      "A2 面・B1. A 面（No.7、3.5号）",
      "人工芝。屋根あり. 大",
    ],
  );
});
