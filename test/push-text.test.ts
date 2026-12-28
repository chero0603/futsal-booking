// スマホの通知に書く内容（src/domain/push.ts・booking-mail.ts）。どのメールを、だれのスマホに、何回送るかは test/push-db.test.ts。決まりは
// docs/booking.md「スマホの通知」
import assert from "node:assert/strict";
import { z } from "zod";
import {
  bookedMail,
  canceledMail,
  changedMail,
  eventCanceledMail,
  eventCanceledMails,
  openedMail,
  remindMail,
  WEEKS,
} from "../src/domain/booking-mail.ts";
import { timeOf } from "../src/domain/jst.ts";
import { decision as test } from "./decision.ts";
import { appConfig, shaped } from "./helpers.ts";

const config = appConfig({ appName: "テスト会員" });
const FRIDAY = { startAt: timeOf("2026-12-25", 19 * 60), endAt: timeOf("2026-12-25", 21 * 60) };
const WHEN = "2026年12月25日（金） 19:00〜21:00";
const BOOKED = { ...FRIDAY, code: "12345678", price: 16000, fees: [{ unit: "day", before: 3, percent: 50 } as const] };
const FACILITY = { to: "taro@example.jp", facility: "みなとフットサル", phone: "03-0000-0000", access: "駅から3分" };
const COURT = { ...FACILITY, court: "Aコート" };
const ENTRY = { ...FACILITY, event: "エンジョイ個サル", entered: "エンジョイ個サル（2人）" };
const EVENT_PATH = "/f/minato/events/e1";
const EVE = timeOf("2026-12-24", 18 * 60);

/** 通知も送るメール */
const NOTICES = {
  前の日のお知らせ: remindMail(config, COURT, BOOKED, EVE),
  "前の日のお知らせ（イベント）": remindMail(config, ENTRY, BOOKED, EVE),
  施設が直した: changedMail(
    config,
    COURT,
    BOOKED.code,
    { ...BOOKED, court: "Bコート", kind: "一般", teamName: "みなとFC", memo: "ビブスを貸す" },
    { ...BOOKED, court: "Aコート", kind: "学生", teamName: "はとばFC", memo: "" },
  ),
  施設が取り消した: canceledMail(config, COURT, BOOKED, { fee: 8000, by: "facility" }),
  "施設が取り消した（イベント）": canceledMail(config, ENTRY, BOOKED, { fee: 0, by: "facility" }),
  "中止（申し込んだ人）": eventCanceledMail(config, ENTRY, FRIDAY, "entered"),
  "中止（待っている人）": eventCanceledMail(config, ENTRY, FRIDAY, "waiting"),
  空き: openedMail(config, { ...ENTRY, path: EVENT_PATH }, { ...FRIDAY, type: "pickup" }),
};

test("通知に書くのは、何のお知らせかと、施設・日時・コートかイベントの名前だけ。押すと、予約の一覧か、空きの出たイベントを開く", () => {
  const court = { body: `みなとフットサル・Aコート\n${WHEN}`, path: "/reservations" };
  const event = { body: `みなとフットサル・エンジョイ個サル\n${WHEN}`, path: "/reservations" };
  const reminder = "明日の予約のお知らせ（12月25日 19:00から）";
  assert.deepEqual(Object.fromEntries(Object.entries(NOTICES).map(([name, mail]) => [name, mail?.push])), {
    前の日のお知らせ: { title: reminder, ...court },
    "前の日のお知らせ（イベント）": { title: reminder, ...event },
    施設が直した: { title: "予約の内容が変わりました", ...court },
    施設が取り消した: { title: "予約を取り消しました", ...court },
    "施設が取り消した（イベント）": { title: "予約を取り消しました", ...event },
    "中止（申し込んだ人）": { title: "イベントが中止になりました", ...event },
    "中止（待っている人）": { title: "イベントが中止になりました", ...event },
    空き: { title: "イベントに空きが出ました", ...event, path: EVENT_PATH },
  });
});

test("まとめて中止したときの通知には、いちばん早い回の、施設・名前・日時を書く。残りの回の数は、送信待ちに入れるときに足す", () => {
  const { notices, weeks } = eventCanceledMails(config, FACILITY, [{ ...FRIDAY, name: "エンジョイ個サル" }]);
  assert.deepEqual(
    weeks.map(({ head }) => head),
    [NOTICES["中止（申し込んだ人）"].push?.body],
  );
  for (const { subject, push } of Object.values(notices)) {
    assert.deepEqual(push, { title: "イベントが中止になりました", body: WEEKS, path: "/reservations" });
    assert.equal(subject, "【テスト会員】イベントが中止になりました");
  }
});

test("通知の題は、メールの件名から、サービス名を除いたもの", () => {
  for (const [name, mail] of Object.entries(NOTICES))
    assert.equal(mail?.subject, `【テスト会員】${mail?.push?.title}`, name);
});

test("予約の確認と、本人が取り消したときのメールには、通知を付けない", () => {
  const plain = z.strictObject({ to: z.string(), subject: z.string(), text: z.string() });
  const subjects = [
    bookedMail(config, COURT, [BOOKED], []),
    canceledMail(config, COURT, BOOKED, { fee: 0, by: "customer" }),
  ].map((mail) => shaped(plain, mail).subject);
  assert.deepEqual(subjects, ["【テスト会員】予約を受け付けました", "【テスト会員】予約を取り消しました"]);
});
