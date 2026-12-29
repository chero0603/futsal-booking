// 予約のメールの文（src/domain/booking-mail.ts）。リンクを入れない決まりは、ほかのメールと同じ（test/mail.test.ts）。いっしょに送る通知の
// 内容は test/push-text.test.ts
import assert from "node:assert/strict";
import { z } from "zod";
import type { BookingContent } from "../src/domain/booking.ts";
import {
  BEFORE_CANCEL,
  bookedMail,
  canceledMail,
  changedMail,
  eventCanceledMail,
  eventCanceledMails,
  eventMessageMail,
  type Notice,
  openedMail,
  remindMail,
  WEEKS,
} from "../src/domain/booking-mail.ts";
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
const ENTRY = {
  to: "taro@example.jp",
  ...FACILITY,
  event: "エンジョイ個サル",
  entered: "エンジョイ個サル（2人）",
};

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
      "取り消すときは、テスト会員を開いて、「予約」を選んでください。開始の時刻まで取り消せます。\n" +
      "日時を変えたい場合と、心当たりがない場合は、施設（電話 03-0000-0000）へご連絡ください。" +
      FOOTER,
  );
  const free = bookedMail(config, booking({ phone: "" }), [{ ...FRIDAY, price: 0 }], []);
  assert.match(free.text, /\n料金：0円（当日、施設でお支払いください）\n\nキャンセル料：かかりません\n\n/);
  assert.match(free.text, /心当たりがない場合は、施設へご連絡ください。/);
});

test("登録なしで予約した人への確認のメールにだけ、情報を消す時期を書く", () => {
  const sent = (isGuest?: boolean) =>
    bookedMail(config, { ...booking(), ...(isGuest === undefined ? {} : { isGuest }) }, [{ ...FRIDAY, price: 0 }], []);
  const note = "\n\nお名前と連絡先は、最後の利用から 6 か月で消します。";
  assert.ok(sent(true).text.endsWith(`施設（電話 03-0000-0000）へご連絡ください。${note}${FOOTER}`));
  assert.equal(sent(true).text.replace(note, ""), sent(false).text);
  assert.deepEqual(sent(), sent(false));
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
      "取り消すときは、テスト会員を開いて、「予約」を選んでください。開始の時刻まで取り消せます。\n" +
      "人数を変えたい場合と、心当たりがない場合は、施設（電話 03-0000-0000）へご連絡ください。" +
      FOOTER,
  );
  const canceled = shaped(MAIL, canceledMail(config, ENTRY, FRIDAY, { fee: 0, by: "facility" }));
  assert.ok(
    canceled.text.includes(`次の予約を取り消しました。\n\n${summary}キャンセル料：かかりません`),
    canceled.text,
  );
});

/** 全員に同じ文で送るメールの、件名と本文 */
function written(notice: Notice) {
  const { subject, text } = shaped(MAIL.omit({ to: true }), notice);
  return { subject, text };
}
const EVENT = { ...FACILITY, event: "エンジョイ個サル", path: "/f/minato/events/e1" };

test("イベントを中止したときのメール: 中止したイベントと、申し込みかキャンセル待ちが、費用なしで終わったことを書く", () => {
  const mail = (to: "entered" | "waiting") => written(eventCanceledMail(config, EVENT, FRIDAY, to));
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

test("イベントに申し込んだ人への連絡のメール: 書いた件名と本文に、施設・日時・イベントと連絡先を付ける。{回} と {残り} は、そのまま届く", () => {
  const written = { subject: "開始が 30 分遅れます", body: "駐車場の工事のためです。\n\n1.受付は {回} 番です。{残り}" };
  assert.deepEqual(shaped(MAIL.omit({ to: true }), eventMessageMail(config, EVENT, FRIDAY, written)), {
    subject: "【テスト会員】開始が 30 分遅れます",
    text:
      "みなとフットサルから、次のイベントに申し込んだ方への連絡です。\n\n" +
      "日時：2026年12月25日（金） 19:00〜21:00\nイベント：エンジョイ個サル\n\n" +
      "駐車場の工事のためです。\n\n1. 受付は {回} 番です。{残り}\n\n" +
      `ご不明な点は、施設（電話 03-0000-0000）へご連絡ください。${FOOTER}`,
  });
});

test("送り終える前に中止したイベントの連絡には、件名にも本文にも、中止になる前のものだと書き足す", () => {
  assert.deepEqual(BEFORE_CANCEL, {
    subject: "（中止になる前の連絡）",
    text: "このイベントは、中止になりました。次の文は、中止になる前に、施設が書いた連絡です。\n\n",
  });
});

/** まとめて中止した回（金曜から毎週）の、送信待ちに入れるときに、その人の回（回の番号と、待っていたか）を並べた後のメール */
const canceledFor = (
  to: "entered" | "waiting" | "both",
  at: (readonly [number, "line" | "waitLine"])[],
  name = "エンジョイ個サル",
) => {
  const dates = ["2026-12-25", "2027-01-01", "2027-01-08"];
  const events = dates.map((date) => ({ name, startAt: timeOf(date, 19 * 60), endAt: timeOf(date, 21 * 60) }));
  const { notices, weeks } = eventCanceledMails(config, FACILITY, events);
  const { subject, text } = written(notices[to]);
  assert.equal(text.split(WEEKS).length, 2, "回を書く所は、1 つ");
  return { subject, text: text.replace(WEEKS, at.map(([i, line]) => weeks[i]?.[line]).join("\n")) };
};
test("まとめて中止したときのメール: その人の回を並べて、1 通にする。回が 1 つなら、1 回だけを中止したときと同じ", () => {
  for (const to of ["entered", "waiting"] as const)
    assert.deepEqual(canceledFor(to, [[0, "line"]]), written(eventCanceledMail(config, EVENT, FRIDAY, to)), to);
  const text = (lines: string, ended: string) =>
    `みなとフットサルが、次のイベントを中止しました。\n\n${lines}\n\n${ended}\n` +
    `ご不明な点は、施設（電話 03-0000-0000）へご連絡ください。${FOOTER}`;
  const first = "日時：2026年12月25日（金） 19:00〜21:00\nイベント：エンジョイ個サル";
  const third = "日時：2027年1月8日（金） 19:00〜21:00\nイベント：エンジョイ個サル";
  assert.deepEqual(
    canceledFor("entered", [
      [0, "line"],
      [2, "line"],
    ]),
    {
      subject: "【テスト会員】イベントが中止になりました",
      text: text(`${first}\n\n${third}`, "申し込みは、取り消しになりました。キャンセル料は、かかりません。"),
    },
  );
  assert.equal(
    canceledFor("both", [
      [0, "waitLine"],
      [2, "line"],
    ]).text,
    text(
      `${first}（キャンセル待ち）\n\n${third}`,
      "申し込みは、取り消しになりました。キャンセル料は、かかりません。\nキャンセル待ちは、終わりました。",
    ),
  );
});

test("空きが出たときのメール: イベントと、空いた人数を書く所（数は、送信待ちに入れるときに決まる）、先着順であることを書く", () => {
  const mail = (type: Parameters<typeof openedMail>[2]["type"]) =>
    written(openedMail(config, EVENT, { ...FRIDAY, type }));
  const text = (left: string) =>
    "みなとフットサルの、次のイベントに空きが出ました。キャンセル待ちに登録している全員に、送っています。\n\n" +
    `日時：2026年12月25日（金） 19:00〜21:00\nイベント：エンジョイ個サル\n空いた人数：${left}\n\n` +
    "申し込みは、先着順です。申し込むときと、待つのをやめるときは、テスト会員を開いて、「予約」を選んでください。\n" +
    `ご不明な点は、施設（電話 03-0000-0000）へご連絡ください。${FOOTER}`;
  assert.deepEqual(mail("pickup"), { subject: "【テスト会員】イベントに空きが出ました", text: text("{残り}人") });
  assert.equal(mail("tournament").text, text("{残り}チーム"), "大会は、チームの数を書く");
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

/** 木曜の 18 時 5 分 40 秒に送る、金曜の 19 時からの予約のお知らせ */
const reminder = (over: { access?: string; phone?: string; fees?: Parameters<typeof bookedMail>[3] } = {}) =>
  shaped(
    MAIL,
    remindMail(
      config,
      { ...booking({ phone: over.phone ?? "03-0000-0000" }), access: over.access ?? "みなと駅 A2 出口から徒歩5分" },
      { ...FRIDAY, price: 16000, fees: over.fees ?? [{ unit: "day", before: 3, percent: 50 }] },
      new Date(timeOf("2026-12-24", 18 * 60 + 5).getTime() + 40_000),
    ),
  );

test("前の日のお知らせのメール: 施設・日時・コート・受付番号・行き方と、いま取り消した場合のキャンセル料、取り消し方を書く", () => {
  const mail = reminder();
  assert.equal(mail.to, "taro@example.jp");
  assert.equal(mail.subject, "【テスト会員】明日の予約のお知らせ（12月25日 19:00から）");
  assert.equal(
    mail.text,
    "明日、みなとフットサルの予約があります。\n\n" +
      "日時：2026年12月25日（金） 19:00〜21:00\nコート：Aコート\n受付番号：1234 5678\n行き方：みなと駅 A2 出口から徒歩5分\n\n" +
      "いま（12月24日 18:05）取り消した場合のキャンセル料：8,000円（50%）\n\n" +
      "取り消すときは、テスト会員を開いて、「予約」を選んでください。開始の時刻まで取り消せます。\n" +
      "日時を変えたい場合と、心当たりがない場合は、施設（電話 03-0000-0000）へご連絡ください。" +
      FOOTER,
  );
});

test("前の日のお知らせのメール: イベントの申し込みなら、コートの代わりに、イベントの名前と人数を書く", () => {
  const cup = { ...ENTRY, event: "冬のカップ", entered: "冬のカップ（1チーム）", access: "" };
  const booked = { ...FRIDAY, price: 24000, fees: [] };
  const { subject, text } = shaped(MAIL, remindMail(config, cup, booked, timeOf("2026-12-24", 18 * 60)));
  assert.equal(subject, "【テスト会員】明日の予約のお知らせ（12月25日 19:00から）");
  assert.match(
    text,
    /\n日時：2026年12月25日（金） 19:00〜21:00\nイベント：冬のカップ（1チーム）\n受付番号：1234 5678\n\n/,
  );
  assert.match(text, /\n人数を変えたい場合と、心当たりがない場合は、/);
});

test("前の日のお知らせのメール: 行き方が無ければ書かない。まだかからないキャンセル料は「かかりません」と書く", () => {
  const { text } = reminder({ access: "", phone: "", fees: [{ unit: "day", before: 0, percent: 100 }] });
  assert.match(text, /\n受付番号：1234 5678\n\nいま（12月24日 18:05）取り消した場合のキャンセル料：かかりません\n\n/);
  assert.match(text, /心当たりがない場合は、施設へご連絡ください。/);
});

const textOf = (mail: { text: string }) => shaped(MAIL.pick({ text: true }), mail).text;
/** コートの名前などに、リンクを書いたもの */
const LINKED = "A面 https://a.example.jp/b?c=1#d と www.example.jp";
test("施設やお客さんがリンクを書いていても、どのメールでも、開けない形にする", () => {
  const plain: BookingContent = { ...FRIDAY, court: "", kind: "", price: 0, teamName: "", memo: "" };
  const changed = (over: Partial<BookingContent>) =>
    changedMail(config, booking(), "12345678", plain, { ...plain, ...over }) ?? { text: "送らない" };
  const event = { ...EVENT, event: LINKED };
  const mails = [
    bookedMail(config, booking({ court: LINKED }), [{ ...FRIDAY, price: 0 }], []),
    bookedMail(config, { ...ENTRY, entered: LINKED }, [{ ...FRIDAY, price: 0 }], []),
    changed({ court: LINKED }),
    changed({ kind: LINKED }),
    changed({ teamName: LINKED }),
    canceledMail(config, booking({ court: LINKED }), FRIDAY, { fee: 0, by: "facility" }),
    eventCanceledMail(config, event, FRIDAY, "entered"),
    eventCanceledMail(config, event, FRIDAY, "waiting"),
    eventMessageMail(config, event, FRIDAY, { subject: "", body: "" }),
    eventMessageMail(config, EVENT, FRIDAY, { subject: "", body: LINKED }),
    canceledFor("entered", [[0, "line"]], LINKED),
    canceledFor("both", [[1, "waitLine"]], LINKED),
    openedMail(config, event, { ...FRIDAY, type: "pickup" }),
    reminder({ access: LINKED }),
    remindMail(config, { ...ENTRY, entered: LINKED, access: "" }, { ...FRIDAY, price: 0, fees: [] }, FRIDAY.startAt),
  ];
  for (const mail of mails) {
    const text = textOf(mail);
    assert.ok(text.includes("A面 （リンクは省略） と www. example. jp"), text);
    assert.doesNotMatch(text, /:\/\/|\.[a-z]/);
  }
  // 件名を施設が書くのは、申し込んだ人への連絡だけ
  assert.equal(
    eventMessageMail(config, EVENT, FRIDAY, { subject: LINKED, body: "" }).subject,
    "【テスト会員】A面 （リンクは省略） と www. example. jp",
  );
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
