import { createLogger, type Logger } from "./log.ts";
import type { Mail } from "../domain/mail.ts";
import { mailOutboxStore } from "./db/mail-outbox.ts";
import { MaybeSent } from "./maybe-sent.ts";

/** 1 通を確保しておく時間。送るのは 30 秒で打ち切る（mail.ts の sendMail）ので、過ぎても残っていれば、送る途中で処理が止まっている */
const LEASE_MS = 2 * 60_000;

/** 1 回の処理で送る数と、前の日のお知らせも送るか */
type Run = { limit: number; reminders: boolean };
/** 画面の操作の後に送るとき。応答の後は 30 秒で打ち切られることがあるので、急がないお知らせは送らない */
const AFTER_REQUEST: Run = { limit: 10, reminders: false };
/**
 * 1 分ごとの処理。15 通なら 1 時間に 900 通で、SMTP の目安（1 時間 1,050 通。docs/production.md）に収まる。1 通につき、外に送るのは
 * 1 回、D1 を呼ぶのは 2 回（取る・消す）なので、無料のプランの上限（1 回の実行で、外へは 50 回、D1 へは 1,000 回。
 * https://developers.cloudflare.com/workers/platform/limits/#subrequests）にも収まる
 */
export const EVERY_MINUTE: Run = { limit: 15, reminders: true };

/** メールを送信待ちとして永続化する */
export const enqueueMail = (db: D1Database, mail: Mail, now = new Date()) => mailOutboxStore(db).enqueue(mail, now);

type BackgroundTask = (task: Promise<unknown>) => void;

/** メールを送信待ちに保存し、すぐ送れる分をバックグラウンドで処理する */
export function notificationQueue(
  db: D1Database,
  send: (mail: Mail) => Promise<void>,
  waitUntil: BackgroundTask,
  log: Logger,
) {
  return async (mail: Mail) => {
    const child = log.background();
    try {
      await enqueueMail(db, mail);
    } catch {
      child.emit({ event: "notification.enqueue_failed" });
      return;
    }
    waitUntil(dispatch(db, send, child));
  };
}

/** 送信待ちのメールを、バックグラウンドで送る（操作と同じトランザクションで送信待ちに入れたメール用） */
export const pendingMailSender =
  (db: D1Database, send: (mail: Mail) => Promise<void>, waitUntil: BackgroundTask, log: Logger) => () =>
    waitUntil(dispatch(db, send, log.background()));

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

/** 送信待ちのメールを送る。失敗は記録するだけで、呼んだ側には伝えない */
export async function dispatch(db: D1Database, send: (mail: Mail) => Promise<void>, log: Logger, run?: Run) {
  try {
    await sendPendingMails(db, send, () => new Date(), log, run);
  } catch {
    log.emit({ event: "notification.dispatch_failed" });
  }
}

/**
 * 送信待ちのメールを、run の数まで 1 通ずつ送る。失敗したものは、送るのをやめる時まで、間隔を 1 時間まで延ばして送り直す。
 * 送る直前に 1 通ずつ確保（リース）するので、Cron とリクエストが重なっても二重に送らず、途中で入った予約の確認などが、
 * たまっている一斉のメールやお知らせより先に出て、取り消された予約のお知らせは出ない。
 * 送り先から返事が来なければ、残りは次の処理に回す。つながらないだけのときに、続けて送ろうとして、送り直さないお知らせをまとめて失わない
 * ようにするため
 */
export async function sendPendingMails(
  db: D1Database,
  send: (mail: Mail) => Promise<void>,
  clock = () => new Date(),
  log = createLogger("cron"),
  { limit, reminders }: Run = AFTER_REQUEST,
) {
  const store = mailOutboxStore(db);
  for (let count = 0; count < limit; count++) {
    const now = clock();
    const lockedUntil = new Date(now.getTime() + LEASE_MS);
    const message = await store.claimNext(now, lockedUntil, reminders);
    if (!message) return;
    try {
      await send({ to: message.to, subject: message.subject, text: message.text });
    } catch (e) {
      const isUnsure = e instanceof MaybeSent;
      const nextAttemptAt = new Date(now.getTime() + Math.min(2 ** (message.attempts - 1), 60) * 60_000);
      const willRetry = await store.retry(message.id, lockedUntil, { nextAttemptAt, isUnsure });
      log.emit({ event: willRetry ? "notification.retry" : "notification.send_failed" });
      if (isUnsure) return;
      continue;
    }
    // ここで失敗しても、送り直しには回さない（もう届いているため）。確保したまま残り、お知らせなら二度と送らない
    await store.markSent(message.id, lockedUntil);
  }
}
