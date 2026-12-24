// メールの送信の時間の上限（docs/production.md「運用メモ」）。送り先（fetch）と時刻（AbortSignal.timeout）を差し替える
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import type { AppConfig, Secrets } from "../src/config.ts";
import { sendCodeMail, sendMail } from "../src/infra/mail.ts";
import { MaybeSent } from "../src/infra/maybe-sent.ts";
import { appConfig, unusedConnect } from "./helpers.ts";

/** 送信にかける時間の上限（docs/production.md「運用メモ」）。確認コードは 5 秒、通知は 30 秒 */
const CODE_LIMIT_MS = 5000;
const NOTICE_LIMIT_MS = 30_000;

const secrets: Secrets = {
  authSecret: "x".repeat(32),
  line: undefined,
  google: undefined,
  ses: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
  smtp: undefined,
  turnstileSecretKey: undefined,
};
const mail = { to: "taro@example.jp", subject: "件名", text: "本文" };
const mailpit = appConfig({ mail: { transport: "mailpit", url: "http://localhost:8025", from: "no-reply@localhost" } });

afterEach(() => {
  mock.timers.reset();
  mock.restoreAll();
});

/** SES が status を返し続けるとき、1 通で外に送る回数と、送り直しの前の待ち（aws4fetch の setTimeout）の合計（ミリ秒） */
async function attempts(send: typeof sendMail, status: number) {
  // 待ちは、本物の時間を待たずに進め、進めた時間を Date.now() で読む
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  let calls = 0;
  let sending = true;
  mock.method(globalThis, "fetch", async () => {
    calls++;
    // 応答を受けた aws4fetch が待ちを始めてから、その待ちを終わらせる（送り終えた後は進めない）
    setImmediate(() => sending && mock.timers.runAll());
    return new Response("{}", { status });
  });
  await assert.rejects(
    send(appConfig(), secrets, mail, unusedConnect),
    new RegExp(`SES の送信に失敗しました（${status} `),
  );
  sending = false;
  return { calls, waited: Date.now() };
}

for (const status of [429, 503]) {
  test(`確認コードは、SES が ${status} を返し続けても、送り直しは 2 回までにして、待ちの合計が時間の上限より短いうちに、送れなかったことにする`, async () => {
    const { calls, waited } = await attempts(sendCodeMail, status);
    assert.equal(calls, 3);
    assert.ok(waited < CODE_LIMIT_MS, `待ちの合計が ${waited} ミリ秒`);
  });

  test(`通知は、SES が ${status} を返したら、その場では送り直さない（送り直すのは、送信待ちの次の処理）`, async () => {
    assert.deepEqual(await attempts(sendMail, status), { calls: 1, waited: 0 });
  });
}

/** 接続を受けたまま応答しない送り先。fetch に渡した signal が止まったときだけ、fetch と同じく止まった理由で失敗する */
function hangingFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const signal = input instanceof Request ? input.signal : init?.signal;
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason), { once: true }));
}

/** 時間の上限（AbortSignal.timeout）が切れるのを待たないよう、10 ミリ秒で切れるようにする。求められた時間を控える */
function shortenTimeouts(): number[] {
  const requested: number[] = [];
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  mock.method(AbortSignal, "timeout", (ms: number) => {
    requested.push(ms);
    return timeout(10);
  });
  return requested;
}

/** SES の、届いたか分からない失敗の cause */
const inMaybeSent = (e: unknown) =>
  e instanceof MaybeSent && e.message === "SES の送信に失敗しました（応答を受け取れない）" && e.cause;

/** 送り方と、かける時間の上限と、時間切れの誤りの入る所（SES は、届いたか分からない失敗の cause に入れる） */
const sends: [string, typeof sendMail, AppConfig, number, (e: unknown) => unknown][] = [
  ["SES への確認コード", sendCodeMail, appConfig(), CODE_LIMIT_MS, inMaybeSent],
  ["Mailpit への確認コード", sendCodeMail, mailpit, CODE_LIMIT_MS, (e) => e],
  ["SES への通知", sendMail, appConfig(), NOTICE_LIMIT_MS, inMaybeSent],
  ["Mailpit への通知", sendMail, mailpit, NOTICE_LIMIT_MS, (e) => e],
];

for (const [name, send, config, limit, reasonOf] of sends) {
  test(`${name}: 送り先が応答しなければ、時間の上限で打ち切って、送れなかったことにする`, {
    timeout: 2000,
  }, async () => {
    const requested = shortenTimeouts();
    mock.method(globalThis, "fetch", hangingFetch);
    await assert.rejects(send(config, secrets, mail, unusedConnect), (e) => {
      const reason = reasonOf(e);
      return reason instanceof Error && reason.name === "TimeoutError";
    });
    assert.deepEqual(requested, [limit]);
  });
}
