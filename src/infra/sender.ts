// 送信待ちのメールと、いっしょに知らせるスマホの通知の送り方。connect（cloudflare:sockets）は Node では読めないので、送信待ちの処理
// （notification-outbox.ts）と分けておく
import { connect } from "cloudflare:sockets";
import type { AppConfig, Secrets } from "../config.ts";
import { sendMail } from "./mail.ts";
import type { Sender } from "./notification-outbox.ts";
import { sendPush } from "./push.ts";

export const senderOf = (config: AppConfig, secrets: Secrets): Sender => ({
  mail: (mail) => sendMail(config, secrets, mail, connect),
  push: (message, tokens, ttl) =>
    sendPush({ transport: config.push, accessToken: secrets.expoAccessToken }, message, tokens, ttl),
});
