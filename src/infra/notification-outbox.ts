import type { Logger } from "./log.ts";
import type { Mail } from "../domain/mail.ts";
import type { PushMessage } from "../domain/push.ts";
import { type ClaimedMail, mailOutboxStore } from "./db/mail-outbox.ts";
import { pushDeviceStore } from "./db/push-devices.ts";
import { MaybeSent } from "./maybe-sent.ts";
import type { PushResult } from "./push.ts";

/** 外への送り方（sender.ts）。push は、番号が tokens のスマホに、ttl 秒の間だけ届けるよう頼む */
export type Sender = {
  mail: (mail: Mail) => Promise<void>;
  push: (message: PushMessage, tokens: string[], ttl: number) => Promise<PushResult>;
};

/** 1 通を確保しておく時間。送るのは 30 秒で打ち切る（mail.ts の sendMail）ので、過ぎても残っていれば、送る途中で処理が止まっている */
const LEASE_MS = 2 * 60_000;

/** 1 回の処理で送る数と、前の日のお知らせと週のまとめも送るか */
type Run = { limit: number; reminders: boolean };
/** 画面の操作の後に送るとき。応答の後は 30 秒で打ち切られることがあるので、急がないお知らせは送らない */
const AFTER_REQUEST: Run = { limit: 10, reminders: false };
/**
 * 1 分ごとの処理。15 通なら 1 時間に 900 通で、SMTP の目安（1 時間 1,050 通。docs/release-check.md）に収まる。1 通につき、外に送るのは
 * 2 回まで（メールと通知）、D1 を呼ぶのは 3 回まで（取る・消す・スマホを読む。届かないスマホは、最後にまとめて外す）なので、無料のプランの上限（1 回の実行で、外へは
 * 50 回、D1 へは 1,000 回。https://developers.cloudflare.com/workers/platform/limits/#subrequests）にも収まる
 */
export const EVERY_MINUTE: Run = { limit: 15, reminders: true };

type BackgroundTask = (task: Promise<unknown>) => void;

/** メールを送信待ちに保存し、すぐ送れる分をバックグラウンドで処理する */
export function notificationQueue(db: D1Database, sender: Sender, waitUntil: BackgroundTask, log: Logger) {
  return async (mail: Mail) => {
    const child = log.background();
    try {
      await mailOutboxStore(db).enqueue(mail, new Date());
    } catch {
      child.emit({ event: "notification.enqueue_failed" });
      return;
    }
    waitUntil(dispatch(db, sender, child));
  };
}

/** 送信待ちのメールを、バックグラウンドで送る（操作と同じトランザクションで送信待ちに入れたメール用） */
export const pendingMailSender = (db: D1Database, sender: Sender, waitUntil: BackgroundTask, log: Logger) => () =>
  waitUntil(dispatch(db, sender, log.background()));

/**
 * 操作の前に残し（hold）、操作が済んだら送る（send）通知。残せなければ hold が例外になるので、操作も始まらない。1 回の要求ごとに
 * 作り、key は、その中での操作の名前。残していない操作の send は、何もしない
 */
export function preparedNotices(db: D1Database, sendQueuedMails: () => void) {
  const store = mailOutboxStore(db);
  const held = new Map<string, string>();
  return {
    hold: async (key: string, mail: Mail) => {
      held.set(key, await store.enqueue(mail, new Date(), "prepared"));
    },
    send: async (key: string) => {
      const id = held.get(key);
      if (!id) return;
      await store.activate(id, new Date());
      sendQueuedMails();
    },
  };
}
export type Notices = ReturnType<typeof preparedNotices>;

/**
 * 送信待ちのメールを送り、同じ回に、まだ送れる数を返す。失敗は記録するだけで、呼んだ側には伝えない（続けて送らないように、0 を返す）
 */
export async function dispatch(db: D1Database, sender: Sender, log: Logger, run = AFTER_REQUEST) {
  try {
    return await sendPendingMails(db, sender, log, run);
  } catch {
    log.emit({ event: "notification.dispatch_failed" });
    return 0;
  }
}

/** 確保した 1 通と、確保した時刻、確保の期限 */
type Claimed = { message: ClaimedMail; now: Date; lockedUntil: Date };

/** メールを送り、送れたか、いつ送り直すかを記録する。送り先から返事が来なければ false */
async function deliver(db: D1Database, send: Sender["mail"], { message, now, lockedUntil }: Claimed, log: Logger) {
  const store = mailOutboxStore(db);
  try {
    await send({ to: message.to, subject: message.subject, text: message.text });
  } catch (e) {
    const isUnsure = e instanceof MaybeSent;
    const nextAttemptAt = new Date(now.getTime() + Math.min(2 ** (message.attempts - 1), 60) * 60_000);
    const willRetry = await store.retry(message.id, lockedUntil, { nextAttemptAt, isUnsure });
    log.emit({ event: willRetry ? "notification.retry" : "notification.send_failed" });
    return !isUnsure;
  }
  // ここで失敗しても、送り直しには回さない（もう届いているため）。確保したまま残り、お知らせなら二度と送らない
  await store.markSent(message.id, lockedUntil);
  return true;
}

/**
 * 通知でも知らせるメールなら、初めて送るときに 1 回だけ、宛先の会員のスマホに送り、もう届かないスマホを返す。失敗しても、送り直さない。
 * 期限とスマホは、順番が来てから見る。待つ間に日付が変わったお知らせと、ログアウトして別の会員が使い始めたスマホには送らない
 */
async function notify(db: D1Database, send: Sender["push"], { message }: Claimed, log: Logger) {
  const { push, to, attempts, expiresAt } = message;
  const ttl = Math.floor((expiresAt.getTime() - Date.now()) / 1000);
  if (!push || attempts > 1 || ttl <= 0) return [];
  // 1 人のスマホを DB から読めないだけなら、Expo は答えているので、ほかの会員の通知を続ける。直し方が違うので、Expo の失敗とは分けて残す
  const devices = await pushDeviceStore(db)
    .of(to)
    .catch(() => null);
  if (!devices) log.emit({ event: "push.read_failed" });
  if (!devices?.length) return [];
  const { gone, isRefused } = await send(push, devices, ttl);
  if (isRefused) log.emit({ event: "notification.push_failed" });
  return gone;
}

/**
 * 送信待ちのメールを、run の数まで 1 通ずつ送る。失敗したものは、送るのをやめる時まで、間隔を 1 時間まで延ばして送り直す。
 * 送る直前に 1 通ずつ確保（リース）するので、Cron とリクエストが重なっても二重に送らず、途中で入った予約の確認などが、
 * たまっている一斉のメールやお知らせより先に出て、取り消された予約のお知らせは出ない。
 * スマホの通知は、メールとは別の列で、前の返事を待ってから 1 通ずつ送る。答えなければ、この回の残りの通知は送らない（メールは届く）。Expo が答えなくても、後の人へのメールは待たせず、メールを送れた
 * こともすぐに記録する（記録の前に処理が落ちると、メールが 2 通になるため）。通知をためずに並べて送ると、返事を待つ接続は 6 本までなので、
 * メールも待たされる（https://developers.cloudflare.com/workers/platform/limits/#simultaneous-open-connections）。
 * 送り先から返事が来なければ、残りは次の処理に回す。つながらないだけのときに、続けて送ろうとして、送り直さないお知らせをまとめて失わない
 * ようにするため。返すのは、同じ回に、まだ送れる数
 */
async function sendPendingMails(db: D1Database, sender: Sender, log: Logger, { limit, reminders }: Run) {
  const gone: string[] = [];
  /** Expo が答えているか。断られただけなら true のまま。1 人の会員の番号のせいで、ほかの会員の通知を止めないため */
  let isAnswering = true;
  const tell = async (claimed: Claimed) => {
    if (!isAnswering) return;
    try {
      gone.push(...(await notify(db, sender.push, claimed, log)));
    } catch {
      isAnswering = false;
      log.emit({ event: "notification.push_failed" });
    }
  };
  let notices = Promise.resolve();
  try {
    for (let count = 0; count < limit; count++) {
      const now = new Date();
      const lockedUntil = new Date(now.getTime() + LEASE_MS);
      const message = await mailOutboxStore(db).claimNext(now, lockedUntil, reminders);
      if (!message) return limit - count;
      const claimed = { message, now, lockedUntil };
      notices = notices.then(() => tell(claimed));
      if (!(await deliver(db, sender.mail, claimed, log))) return 0;
    }
    return 0;
  } finally {
    await notices;
    if (gone.length) await pushDeviceStore(db).forget(gone);
  }
}
