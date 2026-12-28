// 送信待ちのメールの送り直しと、通知を送れなかったときの、残りの人の通知（src/infra/notification-outbox.ts）。ほかのメールとの順番は
// test/mail-outbox.test.ts、前の日のお知らせは test/reminder-db.test.ts
import assert from "node:assert/strict";
import { mock, test, type TestContext } from "node:test";
import { z } from "zod";
import { cleanup } from "../src/infra/db/cleanup.ts";
import { enqueueIfChanged, mailOutboxStore } from "../src/infra/db/mail-outbox.ts";
import { createLogger } from "../src/infra/log.ts";
import { MaybeSent } from "../src/infra/maybe-sent.ts";
import { dispatch } from "../src/infra/notification-outbox.ts";
import { sendPush } from "../src/infra/push.ts";
import { memoryD1 } from "./d1.ts";
import { mailOnly } from "./helpers.ts";

const MINUTE = 60_000;
const START = Date.parse("2026-12-17T00:00:00.000Z");
const mail = { to: "taro@example.jp", subject: "会員情報を変更しました", text: "電話番号を変更しました。" };

mock.timers.enable({ apis: ["Date"], now: START });
/** メールが 1 通、送信待ちに入ったところ。at は、そこからの分 */
async function queued() {
  const { db, binding } = memoryD1();
  await mailOutboxStore(binding).enqueue(mail, new Date(START));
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
    run: (at: number, send: () => Promise<void> = async () => deliver(mail)) => {
      mock.timers.setTime(START + at * MINUTE);
      return dispatch(binding, mailOnly(send), createLogger("cron", write));
    },
    rows: () => db.prepare('SELECT * FROM "mailOutbox"').all().length,
    /** 毎日の掃除を、入れてから hour 時間の後に動かす */
    clean: (hour: number) => {
      mock.timers.setTime(START + hour * 60 * MINUTE);
      return cleanup(binding);
    },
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

test("送れない間は、間隔を 1 分から 1 時間まで延ばして送り直し、入れてから 24 時間でやめる。届いたか分からないときも同じ（2 通届くことはある）", async () => {
  for (const error of [new Error("宛先が無い"), new MaybeSent("返事が来ない")]) {
    const o = await queued();
    assert.deepEqual(
      await gaps(o, error, 2),
      [1, 2, 4, 8, 16, 32, ...Array.from({ length: 22 }, () => 60)],
      error.message,
    );
    assert.deepEqual(new Set(o.events), new Set(["notification.retry"]));
    await o.run(2 * 24 * 60);
    assert.deepEqual(o.sent, [], "送れるようになっても、もう送らない");
    await o.clean(2 * 24);
    assert.equal(o.rows(), 0);
  }
});

test("操作が終わらずに残った通知は、送らずに、24 時間たったら、毎日の掃除で消す", async () => {
  const o = await queued();
  await mailOutboxStore(o.binding).enqueue({ ...mail, subject: "退会しました" }, new Date(START), "prepared");
  await o.run(1);
  assert.deepEqual([o.sent, o.rows()], [[mail.subject], 1]);
  await o.clean(23);
  assert.equal(o.rows(), 1, "まだ、操作が終わるかもしれない");
  await o.clean(25);
  assert.equal(o.rows(), 0);
});

test("送る途中で処理が落ちたら、確保の期限（2 分）が過ぎてから送り直す。何度落ちても、24 時間のうちは、毎日の掃除では消さない", async () => {
  const o = await queued();
  /** 返事の無いまま、処理が落ちる。送ろうとしたか（送らずに処理が終われば false） */
  const die = (at: number) =>
    new Promise<boolean>((resolve) => {
      const send = () => {
        resolve(true);
        return new Promise<void>(() => {});
      };
      void o.run(at, send).then(() => resolve(false));
    });
  assert.equal(await die(0), true);
  assert.equal(await die(2), false, "期限までは、ほかの処理が送っているかもしれない");
  for (let at = 3; at < 22 * 60; at += 3) assert.equal(await die(at), true);
  await o.clean(23);
  await o.run(23 * 60);
  assert.deepEqual([o.sent, o.rows()], [[mail.subject], 0]);
});

/**
 * 通知でも知らせる会員が 3 人いて（スマホは 1 台ずつ）、メールを 1 通ずつ待っているところ。reply は、Expo の返事（はじめの 1 回だけ）。
 * asked は、Expo に頼んだスマホの番号
 */
async function pushing(
  t: TestContext,
  reply: (signal: AbortSignal | null | undefined) => Response | Promise<Response>,
) {
  const { db, binding } = memoryD1();
  mock.timers.setTime(START);
  for (const id of ["a", "b", "c"]) {
    const email = `${id}@example.jp`;
    db.prepare(
      `INSERT INTO "user" ("id", "name", "username", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?1, '', ?1, ?2, 1, '', '')`,
    ).run(id, email);
    db.prepare(
      `INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId") VALUES (?1, '2027-01-31', ?1, '', '', ?1)`,
    ).run(id);
    const push = { title: "予約を取り消しました", body: "うみ", path: "/reservations" };
    await binding.batch([
      binding.prepare('INSERT INTO "pushDevice" ("sessionId", "token") VALUES (?1, ?1)').bind(id),
      enqueueIfChanged(binding, { ...mail, to: email, push }, new Date(START)),
    ]);
  }
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (_: string, { body, signal }: RequestInit) => {
    const [message] = z.array(z.object({ to: z.string() })).parse(JSON.parse(z.string().parse(body)));
    return asked.push(message?.to ?? "") === 1 ? reply(signal) : Response.json({ data: [{ status: "ok" }] });
  });
  const mailed: string[] = [];
  const events: string[] = [];
  await dispatch(
    binding,
    {
      mail: async ({ to }) => void mailed.push(to),
      push: (message, tokens, ttl) => sendPush({ transport: "expo", accessToken: undefined }, message, tokens, ttl),
    },
    createLogger("cron", (line) => void events.push(/"event":"([^"]*)"/.exec(line)?.[1] ?? line)),
  );
  return { asked: asked.length, mailed: mailed.length, events };
}

test("Expo が 1 回だけ、JSON でない返事をしても、残りの人には通知を送る。メールは、どの人にも届く", async (t) => {
  for (const reply of [
    () => new Response("<html><h1>502 Bad Gateway</h1></html>", { status: 502 }),
    () => new Response("<html>", { status: 200 }),
    () => new Response(null, { status: 503 }),
  ])
    await t.test(String(reply), async (s) => {
      assert.deepEqual(await pushing(s, reply), { asked: 3, mailed: 3, events: ["notification.push_failed"] });
    });
});

test("Expo が応答しないか、返事の途中で止まったら、その回の残りの通知は送らない。メールは、どの人にも届く", async (t) => {
  /** 途中まで返して、打ち切られるまで止まる返事 */
  const stalled = (signal: AbortSignal | null | undefined) =>
    new Response(
      new ReadableStream({
        start(body) {
          body.enqueue(new TextEncoder().encode('{"data":'));
          signal?.addEventListener("abort", () => body.error(signal.reason));
        },
      }),
    );
  const unreachable = () => Promise.reject(new TypeError("Network connection lost."));
  for (const reply of [unreachable, stalled])
    await t.test(reply.name, async (s) => {
      s.mock.method(AbortSignal, "timeout", () => {
        const limit = new AbortController();
        setImmediate(() => limit.abort(new DOMException("", "TimeoutError")));
        return limit.signal;
      });
      assert.deepEqual(await pushing(s, reply), { asked: 1, mailed: 3, events: ["notification.push_failed"] });
    });
});

test("送信待ち通知は同時に処理しても同じ行を二重に取得しない", async () => {
  const o = await queued();
  await Promise.all([o.run(1), o.run(1)]);
  assert.deepEqual(o.sent, [mail.subject]);
});
