// 単体テストから、決まった時刻の処理（src/index.ts の scheduled）を、公開の入口から動かす
import { readFileSync } from "node:fs";
import { z } from "zod";
import { type App, worker } from "./app.ts";

/** 動かす時刻（wrangler.jsonc の triggers.crons）。送信待ちのメールを送るものと、1 日 1 回の掃除 */
export const [MAILING = "", DAILY = ""] = z
  .array(z.string())
  .parse(
    JSON.parse(
      /"crons": (\[.*?\])/.exec(readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8"))?.[1] ?? "[]",
    ),
  );

/** 決まった時刻の処理 cron を、アプリと同じ設定で、scheduledTime に動かし、終わるまで待つ */
export async function runCron({ bindings, context, settle }: App, cron: string, scheduledTime = 0) {
  const { DB, ICONS, IMAGES, METRICS, config, secrets } = bindings;
  const env = {
    DB,
    ICONS,
    IMAGES,
    METRICS,
    APP_NAME: config.appName,
    BASE_URL: config.baseUrl,
    BETTER_AUTH_SECRET: "x".repeat(32),
    MAIL_TRANSPORT: config.mail.transport,
    PUSH_TRANSPORT: config.push,
    AUTO_ERASE: config.autoErase,
    EXPO_ACCESS_TOKEN: secrets.expoAccessToken,
  };
  worker.scheduled({ scheduledTime, cron, noRetry: () => {} }, env, context);
  await settle();
}
