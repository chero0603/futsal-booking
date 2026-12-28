// イベントに申し込んだ人に、施設がまとめて送る連絡の決まり（src/domain/event-message.ts。docs/booking.md「イベントの申し込み」・
// docs/booking-staff.md「イベント」）。メールの文は test/booking-mail.test.ts、DB は test/event-db.test.ts・test/mail-outbox.test.ts、画面は
// test/roster-screens.test.ts・test/event-message-screens.test.ts
import assert from "node:assert/strict";
import {
  audienceOf,
  isOpenTomorrow,
  MAX_BODY,
  MAX_DAILY,
  MAX_SUBJECT,
  messageSeenOf,
  sentText,
  sinceOf,
} from "../src/domain/event-message.ts";
import { decision as test } from "./decision.ts";

test("件名は 50 文字まで、本文は 500 文字まで、1 日に 3 回まで", () => {
  assert.deepEqual([MAX_SUBJECT, MAX_BODY, MAX_DAILY], [50, 500, 3]);
});

test("今日の回数は、日本時間の 0 時から数える", () => {
  const midnight = "2026-12-23T15:00:00.000Z";
  assert.equal(sinceOf(new Date("2026-12-23T14:59:59.999Z")).toISOString(), "2026-12-22T15:00:00.000Z");
  assert.equal(sinceOf(new Date(midnight)).toISOString(), midnight);
  assert.equal(sinceOf(new Date("2026-12-24T14:59:00.000Z")).toISOString(), midnight);
});

test("明日また送れるのは、日本時間の明日の 0 時より後に終わるイベントだけ", () => {
  const now = new Date("2026-12-23T05:30:00.000Z");
  const isOpen = (endAt: string) => isOpenTomorrow({ endAt: new Date(endAt) }, now);
  assert.equal(isOpen("2026-12-23T12:00:00.000Z"), false, "今日の 21 時");
  assert.equal(isOpen("2026-12-23T15:00:00.000Z"), false, "今日の 24 時");
  assert.equal(isOpen("2026-12-23T15:01:00.000Z"), true, "0 時をまたぐ");
  assert.equal(isOpen("2026-12-25T12:00:00.000Z"), true);
});

type Entry = Parameters<typeof audienceOf>[0][number];
const entry = (id: string, over: Partial<Entry> = {}): Entry => ({
  customerId: id,
  status: "booked",
  name: `${id} さん`,
  phone: `0900000000${id}`,
  email: `${id}@example.jp`,
  counts: { general: 1 },
  ...over,
});

test("届くのは、取り消していない人（来なかった人も）。取り消した人と、退会した人は、届かない人にも数えない", () => {
  const entries = [
    entry("1"),
    entry("2", { status: "arrived", counts: { general: 3 } }),
    entry("3", { status: "noShow" }),
    entry("4", { status: "canceled" }),
    entry("5", { status: "canceled", email: null }),
    entry("6", { name: "", phone: "", email: null }),
  ];
  assert.deepEqual(audienceOf(entries), { mailed: 3, unmailed: [] });
  assert.deepEqual(audienceOf([]), { mailed: 0, unmailed: [] });
});

test("メールアドレスの無い人は、名前と電話番号と人数を、申し込んだ順に出す", () => {
  const entries = [
    entry("2", { email: null, counts: { general: 2 } }),
    entry("1"),
    entry("3", { email: null, status: "noShow", phone: "" }),
  ];
  assert.deepEqual(audienceOf(entries), {
    mailed: 1,
    unmailed: [
      { name: "2 さん", phone: "09000000002", counts: [{ general: 2 }] },
      { name: "3 さん", phone: "", counts: [{ general: 1 }] },
    ],
  });
});

test("2 件を持つ人は、1 人と数える。取り消した方の人数は、並べない", () => {
  const twice = (email: string | null) => [
    entry("1", { email }),
    entry("2"),
    entry("1", { email, counts: { general: 2 } }),
    entry("1", { email, counts: { general: 5 }, status: "canceled" }),
  ];
  assert.deepEqual(audienceOf(twice("1@example.jp")), { mailed: 2, unmailed: [] });
  assert.deepEqual(audienceOf(twice(null)), {
    mailed: 1,
    unmailed: [{ name: "1 さん", phone: "09000000001", counts: [{ general: 1 }, { general: 2 }] }],
  });
});

test("確かめる画面で見せたものの印は、申し込んでいる人・イベントの版・送った数・件名・本文のどれが変わっても変わり、中身は読み取れない", async () => {
  const mail = { subject: "件名", text: "本文" };
  const shown = { entrants: "c1 {} 0", version: 1, total: 0 };
  const seen = await messageSeenOf(shown, mail);
  assert.equal(await messageSeenOf({ ...shown }, { ...mail }), seen);
  assert.match(seen, /^[0-9a-f]{64}$/);
  const others = await Promise.all([
    messageSeenOf({ ...shown, entrants: "c2 {} 0" }, mail),
    messageSeenOf({ ...shown, version: 2 }, mail),
    messageSeenOf({ ...shown, total: 1 }, mail),
    messageSeenOf(shown, { ...mail, subject: "件名 2" }),
    messageSeenOf(shown, { ...mail, text: "本文 2" }),
  ]);
  assert.equal(new Set([seen, ...others]).size, 6);
});

test("操作の記録には、届いた人数と、届かない人がいればその人数を残す", () => {
  assert.equal(sentText(12, 0), "12人にメール");
  assert.equal(sentText(12, 1), "12人にメール（届かない人 1人）");
});
