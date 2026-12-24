import type { C } from "./context.ts";
import { defaultFrame, type Frame } from "./frame.ts";
import { CSP_FETCH, CSP_PASSKEY_TURNSTILE, CSP_SCRIPT, CSP_TURNSTILE } from "./headers.ts";
import { pageHtml, type Page } from "./views/layout.ts";
import { CSS } from "./views/css.ts";
import { sha256 } from "../domain/hash.ts";

/** 以前の CSS がキャッシュに残っていても、HTML と同じ版を読み込む。 */
export const layout = async (page: Page) => pageHtml({ ...page, cssVersion: await sha256(CSS) });

/** 画面を返す。使うスクリプトに合わせて、CSP と、位置情報を使えるかを選ぶ */
export async function render(
  c: C,
  title: string,
  body: Page["body"],
  opts: {
    passkey?: boolean;
    turnstile?: boolean;
    resend?: boolean;
    /** 入力欄の検査（/assets/form.js） */
    form?: boolean;
    /** アイコンの切り抜き（/assets/icon.js） */
    icon?: boolean;
    /** 台帳の、予約を入れる・直す欄（/assets/ledger.js）と、表をマウスでさわる操作（/assets/ledger-drag.js） */
    ledger?: boolean;
    /** 現在地を使うボタン（/assets/location.js。views/layout.ts の locateButton）。ほかの画面では、位置情報を使えない */
    location?: boolean;
    /** スケジュール表と「今日」を 1 分ごとに新しくする動きと、枠を選ぶ窓（/assets/schedule.js） */
    schedule?: boolean;
    /** 予約の共有のボタン（/assets/share.js） */
    share?: boolean;
    /** 左上の名前と共通のメニュー（指定しなければ defaultFrame） */
    frame?: Frame;
    /** 表や一覧のように、幅を広く使う画面 */
    wide?: boolean;
    status?: 200 | 400 | 403 | 404 | 429 | 503 | undefined;
  } = {},
) {
  if (opts.resend || opts.form || opts.icon || opts.location || opts.share) c.set("csp", CSP_SCRIPT);
  if (opts.passkey || opts.ledger || opts.schedule) c.set("csp", CSP_FETCH);
  if (opts.location) c.set("location", true);
  if (opts.turnstile) c.set("csp", opts.passkey ? CSP_PASSKEY_TURNSTILE : CSP_TURNSTILE);
  return c.html(
    layout({
      title,
      app: c.env.config.appName,
      frame: opts.frame ?? (await defaultFrame(c)),
      wide: opts.wide,
      body,
      passkeyScript: opts.passkey,
      turnstile: opts.turnstile,
      resendScript: opts.resend,
      formScript: opts.form,
      iconScript: opts.icon,
      ledgerScript: opts.ledger,
      locationScript: opts.location,
      scheduleScript: opts.schedule,
      shareScript: opts.share,
    }),
    opts.status ?? 200,
  );
}
