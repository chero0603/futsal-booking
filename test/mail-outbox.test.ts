// 送信待ちのメールを送る順番（src/infra/notification-outbox.ts・db/mail-outbox.ts）。前の日のお知らせがたまっていても、ほかの
// メールが先に出る。お知らせが 2 通にならないことは test/reminder-db.test.ts、送り直しは test/notification-outbox.test.ts。
// 確認コードのメールは、送信待ちを通さず、その場で送る（src/infra/auth.ts の sendCode）
import assert from "node:assert/strict";
import { test } from "node:test";
import { timeOf } from "../src/domain/jst.ts";
import { enqueueIfChanged } from "../src/infra/db/mail-outbox.ts";
import { createLogger } from "../src/infra/log.ts";
import { MaybeSent } from "../src/infra/maybe-sent.ts";
import { enqueueMail, EVERY_FIVE_MINUTES, sendPendingMails } from "../src/infra/notification-outbox.ts";
import { booked, booking, event, facilityDb, h, log, STAFF } from "./booking.ts";

const SIX = timeOf("2026-12-24", h(18));
const quiet = createLogger("cron", () => {});
const mail = (subject: string) => ({ to: "taro@example.jp", subject, text: "" });

/** 予約が 1 つあり、その後の 18 時に、お知らせが count 通たまったところ */
async function piled(count: number) {
  const { binding, bookings, entries, events } = facilityDb();
  const id =
    (await bookings.add("t1", booking(), log(), () => null, timeOf("2026-12-18", 0))) ?? assert.fail("予約が入らない");
  const touch = binding.prepare('UPDATE "booking" SET "remindedAt" = "remindedAt"');
  const expiresAt = timeOf("2026-12-25", 0);
  for (let i = 1; i <= count; i++)
    await binding.batch([touch, enqueueIfChanged(binding, mail(`お知らせ ${i}`), SIX, { id: `b${i}`, expiresAt })]);
  const sent: string[] = [];
  /** 1 通を送った直後に呼ぶ */
  const mailer: { after: () => Promise<void> } = { after: async () => {} };
  const send = async ({ subject }: { subject: string }) => {
    sent.push(subject.replace(/^お知らせ \d+$/, "お知らせ"));
    await mailer.after();
  };
  const clock = () => new Date(SIX.getTime() + 60_000);
  return {
    id,
    binding,
    bookings,
    entries,
    events,
    sent,
    mailer,
    /** 5 分ごとの処理（true）か、画面の操作の後の処理 */
    deliver: (cron: boolean) =>
      sendPendingMails(binding, send, clock, undefined, cron ? EVERY_FIVE_MINUTES : undefined),
    later: new Date(SIX.getTime() + 30_000),
  };
}
const times = (count: number) => Array.from({ length: count }, () => "お知らせ");

test("お知らせがたまっていても、後から入った予約の確認・取り消し・会員情報の変更のメールが、先に出る", async () => {
  const o = await piled(40);
  await o.bookings.add("t1", booking({ courtId: "B" }), log(), () => mail("予約の確認"), o.later);
  await o.bookings.cancel("t1", booked(o.id), 0, log(), mail("取り消し"), o.later);
  await enqueueMail(o.binding, mail("会員情報の変更"), o.later);
  await o.deliver(true);
  assert.deepEqual(o.sent.slice(0, 3).sort(), ["会員情報の変更", "取り消し", "予約の確認"].sort());
  assert.deepEqual(o.sent.slice(3), times(17), "1 回に送るのは、合わせて 20 通まで");
});

test("イベントの中止の知らせは、ほかの予約のお知らせがたまっていても、先に出る", async () => {
  const o = await piled(40);
  const { entries, events } = o;
  const id = (await events.add("t1", event(), STAFF, timeOf("2026-12-18", 0))) ?? assert.fail("イベントができない");
  const customer = { name: "山田 太郎", phone: "09000000001", email: "taro@example.jp", userId: null };
  await entries.add("t1", { eventId: id, customer, counts: { general: 1 }, price: 0, fees: [] }, log(), () => null);
  await events.cancel("t1", id, log(), { entered: { subject: "中止", text: "" }, waiting: null }, o.later);
  await o.deliver(true);
  assert.deepEqual(o.sent, ["中止", ...times(19)]);
});

test("お知らせを送っている途中で入ったメールは、残りのお知らせより先に出る", async () => {
  const o = await piled(5);
  o.mailer.after = async () => {
    if (o.sent.length === 2) await enqueueMail(o.binding, mail("予約の確認"), o.later);
  };
  await o.deliver(true);
  assert.deepEqual(o.sent, [...times(2), "予約の確認", ...times(3)]);
});

test("画面の操作の後の処理は、お知らせを送らない（応答の後は、途中で打ち切られることがあるため）", async () => {
  const o = await piled(5);
  for (let i = 0; i < 12; i++) await enqueueMail(o.binding, mail("予約の確認"), o.later);
  await o.deliver(false);
  assert.equal(o.sent.length, 10, "1 回に 10 通まで");
  await o.deliver(false);
  assert.deepEqual(
    o.sent,
    Array.from({ length: 12 }, () => "予約の確認"),
  );
  await o.deliver(true);
  assert.deepEqual(o.sent.slice(12), times(5));
});

test("お知らせでないメールは、送る途中で処理が落ちても、届いたか分からなくても、確保の期限（10 分）が過ぎたら送り直す", async () => {
  const at = (minute: number) => () => new Date(SIX.getTime() + minute * 60_000);
  const died = () => new Promise<never>(() => {});
  const lost = () => Promise.reject(new MaybeSent("返事が来ない"));
  for (const interrupted of [died, lost]) {
    const { binding } = facilityDb();
    await enqueueMail(binding, mail("予約の確認"), SIX);
    const sent: string[] = [];
    const send = async ({ subject }: { subject: string }) => {
      sent.push(subject);
    };
    void sendPendingMails(binding, interrupted, at(0), quiet);
    await new Promise((resolve) => setImmediate(resolve));
    await sendPendingMails(binding, send, at(10));
    assert.deepEqual(sent, [], "期限までは、ほかの処理が送っているかもしれない");
    await sendPendingMails(binding, send, at(11));
    assert.deepEqual(sent, ["予約の確認"]);
  }
});
