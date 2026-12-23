import { createLogger, type Logger } from "./log.ts";
import type { Mail } from "../domain/mail.ts";
import { mailOutboxStore } from "./db/mail-outbox.ts";
import { MaybeSent } from "./maybe-sent.ts";

const LEASE_MS = 10 * 60_000;

/** 1 回の処理で送る数と、前の日のお知らせも送るか */
type Run = { limit: number; reminders: boolean };
/** 画面の操作の後に送るとき。応答の後は 30 秒で打ち切られることがあるので、急がないお知らせは送らない */
const AFTER_REQUEST: Run = { limit: 10, reminders: false };
/**
 * 5 分ごとの処理。1 通につき D1 を 2 回呼ぶ（取る・消す）ので、20 通なら、無料のプランの上限（1 回の実行で 50 回）に収まる。
 * 18 時から 24 時までの 72 回で 1,440 通、1 時間に 240 通になる（SMTP の目安の 1 時間 1,050 通にも収まる。docs/production.md）
 */
export const EVERY_FIVE_MINUTES: Run = { limit: 20, reminders: true };

/** メールを送信待ちとして永続化する */
export const enqueueMail = (db: D1Database, mail: Mail, now = new Date()) => mailOutboxStore(db).enqueue(mail, now);

/** 操作の前に通知を準備する。操作が成功して activateMail を呼ぶまで送信しない */
export const prepareMail = (db: D1Database, mail: Mail, now = new Date()) =>
  mailOutboxStore(db).enqueue(mail, now, "prepared");

/** 操作が成功した通知だけを送信対象にする */
export const activateMail = (db: D1Database, id: string, now = new Date()) => mailOutboxStore(db).activate(id, now);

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
      child.finish();
      return;
    }
    waitUntil(dispatch(db, send, child));
  };
}

/** 送信待ちのメールを、バックグラウンドで送る（操作と同じトランザクションで送信待ちに入れたメール用） */
export const pendingMailSender =
  (db: D1Database, send: (mail: Mail) => Promise<void>, waitUntil: BackgroundTask, log: Logger) => () =>
    waitUntil(dispatch(db, send, log.background()));

/** 送信待ちのメールを送る。失敗は記録するだけで、呼んだ側には伝えない */
export async function dispatch(db: D1Database, send: (mail: Mail) => Promise<void>, log: Logger, run?: Run) {
  try {
    await sendPendingMails(db, send, () => new Date(), log, run);
  } catch {
    log.emit({ event: "notification.dispatch_failed" });
  } finally {
    log.finish();
  }
}

/**
 * 送れなかったものを、送り直すまでの分。1 分から 2 倍ずつ、1 時間まで延ばす（30 回で、丸 1 日ほど）。もう届いているかもしれないもの
 * は、10 分から延ばす
 */
const waitMinutes = ({ attempts, unsure }: { attempts: number; unsure: number }, isUnsure: boolean) =>
  Math.min(isUnsure ? 10 * 2 ** (unsure - 1) : 2 ** (attempts - 1), 60);

/**
 * 送信待ちのメールを、run の数まで 1 通ずつ送る。失敗したものは、間隔を延ばして、決めた回数まで送り直す。
 * 送る直前に 1 通ずつ確保（リース）するので、Cron とリクエストが重なっても二重に送らず、途中で入った急ぎのメールが、
 * たまっているお知らせより先に出て、取り消された予約のお知らせは出ない。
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
      const nextAttemptAt = new Date(now.getTime() + waitMinutes(message, isUnsure) * 60_000);
      const willRetry = await store.retry(message.id, lockedUntil, { nextAttemptAt, isUnsure });
      log.emit({ event: willRetry ? "notification.retry" : "notification.send_failed" });
      continue;
    }
    // ここで失敗しても、送り直しには回さない（もう届いているため）。確保したまま残り、お知らせなら二度と送らない
    await store.markSent(message.id, lockedUntil);
  }
}
