// 送信待ちのメールの送り直し（src/infra/notification-outbox.ts）。ほかのメールとの順番は test/mail-outbox.test.ts、前の日の
// お知らせは test/reminder-db.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanup } from "../src/infra/db/cleanup.ts";
import { createLogger } from "../src/infra/log.ts";
import { MaybeSent } from "../src/infra/maybe-sent.ts";
import { enqueueMail, sendPendingMails } from "../src/infra/notification-outbox.ts";
import { memoryD1 } from "./d1.ts";

const MINUTE = 60_000;
const START = Date.parse("2026-12-17T00:00:00.000Z");
const mail = { to: "taro@example.jp", subject: "会員情報を変更しました", text: "電話番号を変更しました。" };

/** メールが 1 通、送信待ちに入ったところ。at は、そこからの分 */
async function queued() {
  const { db, binding } = memoryD1();
  await enqueueMail(binding, mail, new Date(START));
  const sent: string[] = [];
  const events: string[] = [];
  const write = (line: string) => events.push(/"event":"([^"]*)"/.exec(line)?.[1] ?? line);
  const deliver = async ({ subject }: { subject: string }) => {
    sent.push(subject);
  };
  return {
    db,
    binding,
    sent,
    /** 残した診断ログ */
    events,
    run: (at: number, send: () => Promise<void> = async () => deliver(mail)) =>
      sendPendingMails(binding, send, () => new Date(START + at * MINUTE), createLogger("cron", write)),
    rows: () => db.prepare('SELECT * FROM "mailOutbox"').all().length,
  };
}
type Queued = Awaited<ReturnType<typeof queued>>;

/** 1 分ごとに処理を動かし続けたとき（days 日）の、送ろうとした時刻の間隔（分） */
async function gaps(o: Queued, error: Error, days: number) {
  const tried: number[] = [];
  for (let at = 0; at < days * 24 * 60; at++)
    await o.run(at, async () => {
      tried.push(at);
      throw error;
    });
  return tried.slice(1).map((at, i) => at - (tried[i] ?? 0));
}

test("送れなければ、送信待ちに残して、次の処理で送り直す", async () => {
  const o = await queued();
  await o.run(0, async () => {
    throw new Error("つながらない");
  });
  assert.deepEqual([o.sent, o.rows(), o.events], [[], 1, ["notification.retry"]]);
  await o.run(1);
  assert.deepEqual([o.sent, o.rows()], [[mail.subject], 0]);
});

test("送れない間は、間隔を 1 分から 1 時間まで延ばして送り直し、30 回（丸 1 日ほど）であきらめて、送信待ちから消す", async () => {
  const o = await queued();
  assert.deepEqual(await gaps(o, new Error("宛先が無い"), 2), [
    1,
    2,
    4,
    8,
    16,
    32,
    ...Array.from({ length: 23 }, () => 60),
  ]);
  assert.equal(o.rows(), 0);
  assert.deepEqual(
    [o.events.length, o.events.indexOf("notification.send_failed")],
    [30, 29],
    "もう送らないことは、最後の 1 回だけに残す",
  );
});

test("届いたか分からないメールは、2 通届くことがあるので、10 分と 20 分おいて、3 回までにする", async () => {
  const o = await queued();
  assert.deepEqual(await gaps(o, new MaybeSent("返事が来ない"), 1), [10, 20]);
  assert.equal(o.rows(), 0);
  assert.deepEqual(o.events, ["notification.retry", "notification.retry", "notification.send_failed"]);
});

test("送れない間が続いた後に、届いたか分からなくなったものも、10 分と 20 分おいて送り直す。送れない間の回数は、数に入れない", async () => {
  const o = await queued();
  const tried: string[] = [];
  /** はじめの 4 回と、6 回めは、つながらない */
  const errors = [1, 1, 1, 1, 0, 1, 0, 0].map((down) =>
    down ? new Error("つながらない") : new MaybeSent("返事が来ない"),
  );
  for (let at = 0; at < 300; at++)
    await o.run(at, async () => {
      const error = errors[tried.length] ?? assert.fail("送りすぎ");
      tried.push(`${at} ${error.message}`);
      throw error;
    });
  assert.deepEqual(tried, [
    "0 つながらない",
    "1 つながらない",
    "3 つながらない",
    "7 つながらない",
    "15 返事が来ない",
    "25 つながらない",
    "57 返事が来ない",
    "77 返事が来ない",
  ]);
  assert.deepEqual([o.rows(), o.events.at(-2), o.events.at(-1)], [0, "notification.retry", "notification.send_failed"]);
});

test("送る途中で処理が落ちたら、確保の期限（10 分）が過ぎてから送り直す。もう届いているかもしれないので 3 回までで、毎日の掃除で消す", async (t) => {
  const o = await queued();
  /** 返事の無いまま、処理が落ちる */
  const die = async (at: number) => {
    let tried = false;
    void o.run(at, async () => {
      tried = true;
      await new Promise(() => {});
    });
    await new Promise((resolve) => setImmediate(resolve));
    return tried;
  };
  const clean = async (at: number) => {
    t.mock.timers.enable({ apis: ["Date"], now: START + at * MINUTE });
    await cleanup(o.binding);
    t.mock.timers.reset();
    return o.rows();
  };
  assert.equal(await die(0), true);
  assert.equal(await die(10), false, "期限までは、ほかの処理が送っているかもしれない");
  assert.deepEqual([await clean(11), await die(11), await die(22)], [1, true, true]);
  assert.equal(await clean(32), 1, "期限までは、送っている途中かもしれない");
  assert.deepEqual([await die(24 * 60), await clean(33)], [false, 0]);
});

test("送信待ち通知は同時に処理しても同じ行を二重に取得しない", async () => {
  const o = await queued();
  await Promise.all([o.run(1), o.run(1)]);
  assert.deepEqual(o.sent, [mail.subject]);
});
