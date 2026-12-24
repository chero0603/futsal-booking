// メール送信（文面は src/domain/mail.ts）。送信方法は src/config.ts の MailSettings（ses・smtp・mailpit・console・off）で決まる。
// connect（cloudflare:sockets）は smtp のときだけ使う。Node の単体テストで差し替えられるよう、合成の側から受け取る
import { AwsClient } from "aws4fetch";
import { z } from "zod";
import type { AppConfig, Secrets } from "../config.ts";
import type { Mail } from "../domain/mail.ts";
import { MaybeSent } from "./maybe-sent.ts";
import { type Connect, sendSmtp } from "./smtp.ts";

/** 送信の上限。signal で送信を打ち切り、SES の 429・5xx の送り直しは retries 回までにする */
type Limit = { signal: AbortSignal; retries: number };

/**
 * 送信待ちのメール（src/infra/notification-outbox.ts）。画面は送信を待たないが、応答しない送り先で止まり続けないよう、30 秒で打ち切る。
 * 送り直すのは、送信待ちの次の処理に任せる（ここでも送り直すと、1 回の実行で外に送れる回数の上限を超えうる）
 */
export const sendMail = (config: AppConfig, secrets: Secrets, mail: Mail, connect: Connect): Promise<void> =>
  deliver(config, secrets, mail, connect, { signal: AbortSignal.timeout(30_000), retries: 0 });

/**
 * 確認コードのメールと、コードの代わりのお知らせ（src/http/send-code.ts の sendSignUpTakenNotice）。画面が送信の終わりを待つので、
 * 送り先が応答しないときや、送り直しが続くときも、5 秒で打ち切る。aws4fetch の送り直しの前の待ち（既定の 10 回なら、最後は
 * 最大 25 秒ほど）は signal で止まらないので、送り直しを 2 回まで（待ちは合わせて 0.15 秒まで）にする
 */
export const sendCodeMail = (config: AppConfig, secrets: Secrets, mail: Mail, connect: Connect): Promise<void> =>
  deliver(config, secrets, mail, connect, { signal: AbortSignal.timeout(5000), retries: 2 });

async function deliver(config: AppConfig, secrets: Secrets, mail: Mail, connect: Connect, limit: Limit): Promise<void> {
  const settings = config.mail;
  switch (settings.transport) {
    case "off":
      throw new Error("メール送信が設定されていません");
    case "console":
      console.log(`[mail] to=${mail.to}\n[mail] subject=${mail.subject}\n${mail.text}`);
      return;
    case "mailpit": {
      // Mailpit の送信 API（POST /api/v1/send）。compose.yaml で起動する
      const res = await fetch(`${settings.url}/api/v1/send`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          From: { Name: config.appName, Email: settings.from },
          To: [{ Email: mail.to }],
          Subject: mail.subject,
          Text: mail.text,
        }),
        signal: limit.signal,
      });
      if (!res.ok) throw new Error(`Mailpit への送信に失敗しました（${res.status}）: ${await res.text()}`);
      return;
    }
    case "ses":
      return sendSes(settings, secrets, mail, limit);
    case "smtp": {
      // ユーザーとパスワードがそろわなければ smtp にならない（src/config.ts）。型の上では別の値なのでここでも確かめる
      if (!secrets.smtp) throw new Error("メール送信が設定されていません");
      return sendSmtp(config, settings, secrets.smtp, mail, connect, limit.signal);
    }
  }
}

/**
 * Amazon SES（API v2）で送る。応答を受け取れなければ、受け付けられたかもしれないので、MaybeSent にする（つながらなかっただけでも、
 * 例外からは見分けられない）
 */
async function sendSes(
  settings: Extract<AppConfig["mail"], { transport: "ses" }>,
  secrets: Secrets,
  mail: Mail,
  { signal, retries }: Limit,
): Promise<void> {
  // 鍵がそろわなければ ses にならない（src/config.ts）。型の上では別の値なのでここでも確かめる
  if (!secrets.ses) throw new Error("メール送信が設定されていません");
  const aws = new AwsClient({
    ...secrets.ses,
    region: settings.region,
    service: "ses",
    retries,
  });
  const res = await aws
    .fetch(`https://email.${settings.region}.amazonaws.com/v2/email/outbound-emails`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        FromEmailAddress: settings.from,
        Destination: { ToAddresses: [mail.to] },
        Content: {
          Simple: {
            Subject: { Data: mail.subject, Charset: "UTF-8" },
            Body: { Text: { Data: mail.text, Charset: "UTF-8" } },
          },
        },
      }),
      // 送り直しのどの回にも同じ signal を渡すので、送り直しを含めた全体の上限になる
      signal,
    })
    .catch((e: unknown) => {
      throw new MaybeSent("SES の送信に失敗しました（応答を受け取れない）", { cause: e });
    });
  if (!res.ok) throw new Error(`SES の送信に失敗しました（${res.status} ${await sesErrorType(res)}）`);
}

// SES の誤りの応答の本文。エラーの種類は code か __type に入ることがある（文字列でなければ、無いものとして扱う）
const sesErrorBody = z.object({
  code: z.string().optional().catch(undefined),
  __type: z.string().optional().catch(undefined),
});

/**
 * SES の誤りの応答から、エラーの種類（MessageRejected など）だけを取り出す。本文の message には宛先のメールアドレスが
 * 入りうるので（サンドボックスで未確認の宛先に送ったときなど）、ログに出る誤りの文には使わない。
 * 種類は X-Amzn-Errortype ヘッダー（空なら無いものとして扱う）、本文の code、__type の順に探す。ヘッダーが複数あれば
 * （カンマでつながる）先頭を使う。
 * 「名前空間#種類:URL」の形のこともあるので、: より前の、# より後ろを取る
 * （AWS の restJson1: https://smithy.io/2.0/aws/protocols/aws-restjson1-protocol.html）
 */
async function sesErrorType(res: Response): Promise<string> {
  const body = sesErrorBody.safeParse(await res.json().catch(() => null));
  const raw =
    res.headers.get("x-amzn-errortype")?.split(",", 1)[0]?.trim() ||
    (body.success ? (body.data.code ?? body.data.__type) : undefined);
  const beforeColon = raw?.split(":", 1)[0] ?? "";
  const name = beforeColon.slice(beforeColon.indexOf("#") + 1);
  return /^[A-Za-z0-9]+$/.test(name) ? name : "種類は不明";
}
