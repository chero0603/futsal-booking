// 予約のメールの文（src/domain/booking-mail.ts）。リンクを入れない決まりは、ほかのメールと同じ（test/mail.test.ts）
import assert from "node:assert/strict";
import { z } from "zod";
import { bookedMail, type BookingMail, canceledMail } from "../src/domain/booking-mail.ts";
import { timeOf } from "../src/domain/jst.ts";
import { decision as test } from "./decision.ts";
import { appConfig, shaped } from "./helpers.ts";

const config = appConfig({ appName: "テスト会員", baseUrl: "https://member.example.jp" });
const FOOTER =
  "\n\n――\nテスト会員\nテスト会員からのメールにリンクは入っていません。リンク付きのメールは開かずに削除してください。";
const MAIL = z.object({ to: z.string(), subject: z.string(), text: z.string() });
const booking = (over: Partial<BookingMail> = {}): BookingMail => ({
  to: "taro@example.jp",
  facility: "みなとフットサル",
  phone: "03-0000-0000",
  court: "Aコート",
  startAt: timeOf("2026-12-25", 19 * 60),
  endAt: timeOf("2026-12-25", 21 * 60),
  code: "12345678",
  ...over,
});

test("予約の確認のメール: 施設・日時・コート・料金・受付番号・キャンセル料と、変えたいときの連絡先を書く", () => {
  const fees = [
    { unit: "day", before: 0, percent: 100 },
    { unit: "day", before: 3, percent: 50 },
  ] as const;
  const mail = shaped(MAIL, bookedMail(config, booking(), { price: 16000, fees: [...fees] }));
  assert.equal(mail.to, "taro@example.jp");
  assert.equal(mail.subject, "【テスト会員】予約を受け付けました");
  assert.equal(
    mail.text,
    "みなとフットサルで、次の予約を受け付けました。\n\n" +
      "日時：2026年12月25日（金） 19:00〜21:00\nコート：Aコート\n受付番号：1234 5678\n料金：16,000円（当日、施設でお支払いください）\n" +
      "キャンセル料：3日前から 50%、当日から 100%\n\n" +
      "変更や取り消しと、心当たりがない場合は、施設（電話 03-0000-0000）へご連絡ください。" +
      FOOTER,
  );
  const free = bookedMail(config, booking({ phone: "" }), { price: 0, fees: [] });
  assert.match(free.text, /\n料金：0円（当日、施設でお支払いください）\nキャンセル料：かかりません\n\n/);
  assert.match(free.text, /心当たりがない場合は、施設へご連絡ください。/);
});

test("施設が取り消したときのメール: 施設が取り消したことと、かかるキャンセル料を書く", () => {
  const mail = shaped(MAIL, canceledMail(config, booking(), 8000));
  assert.equal(mail.subject, "【テスト会員】予約を取り消しました");
  assert.equal(
    mail.text,
    "みなとフットサルが、次の予約を取り消しました。\n\n" +
      "日時：2026年12月25日（金） 19:00〜21:00\nコート：Aコート\n受付番号：1234 5678\n" +
      "キャンセル料：8,000円（施設でお支払いください）\n\n" +
      "ご不明な点は、施設（電話 03-0000-0000）へご連絡ください。" +
      FOOTER,
  );
  assert.match(canceledMail(config, booking(), 0).text, /\nキャンセル料：かかりません\n/);
});

const textOf = (mail: { text: string }) => shaped(MAIL.pick({ text: true }), mail).text;
/** コートの名前などに、リンクを書いたもの */
const LINKED = "A面 https://a.example.jp/b?c=1#d と www.example.jp";
test("施設やお客さんがリンクを書いていても、どのメールでも、開けない形にする", () => {
  const mails = [
    bookedMail(config, booking({ court: LINKED }), { price: 0, fees: [] }),
    canceledMail(config, booking({ court: LINKED }), 0),
  ];
  for (const mail of mails) {
    const text = textOf(mail);
    assert.ok(text.includes("A面 （リンクは省略） と www. example. jp"), text);
    assert.doesNotMatch(text, /:\/\/|\.[a-z]/);
  }
});

test("メールの中の名前は、URL を除き、点の後ろに空白を入れて、読めるまま残す", () => {
  const nameOf = (court: string) =>
    /^コート：(.*)$/m.exec(textOf(bookedMail(config, booking({ court }), { price: 0, fees: [] })))?.[1];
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
