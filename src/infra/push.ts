// スマホの通知（内容は src/domain/push.ts、だれに何回送るかは notification-outbox.ts）。送り方は src/config.ts の push で決まる。
// expo は、Expo に頼む（https://docs.expo.dev/push-notifications/sending-notifications/）
import { z } from "zod";
import type { AppConfig, Secrets } from "../config.ts";
import type { PushMessage } from "../domain/push.ts";

/** 返事の本文。JSON でなければ null（途中のサーバーが返す、HTML の案内など） */
function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Expo の返事。送った順に並ぶ。全体を断ったとき（ほかのアプリの番号が混じっている、アクセストークンが要るのに無いか誤っているなど）は、
 * data が無い。message には、スマホの番号が入りうるので、読まない
 */
const replySchema = z.object({
  data: z.array(z.object({ status: z.string(), details: z.object({ error: z.string().optional() }).optional() })),
});

/** gone は、もう届かない番号（アプリを消したなど）。isRefused は、ほかの理由（Expo に預けた鍵の誤りなど）で断られたものがあるか */
export type PushResult = { gone: string[]; isRefused: boolean };

/**
 * 送り方と、Expo に頼むときに付けるアクセストークン。Expo の画面で必須にすると、トークンの無い要求と誤ったトークンの要求を、Expo が
 * UNAUTHORIZED で断る（https://docs.expo.dev/push-notifications/sending-notifications/#additional-security 。2026-12-28 に確かめた。そのときの
 * HTTP の番号は書かれていないので、番号では見分けない）
 */
type Via = { transport: AppConfig["push"]; accessToken: Secrets["expoAccessToken"] };

/**
 * tokens（1 人の会員のスマホの番号）に送る。ttl 秒の間に届かなければ、届けない。応答しない Expo で止まり続けないよう、5 秒で
 * 打ち切る。例外になるのは、Expo が答えないとき（返事の途中で止まったときも）だけ。転送は追わない。追うと、スマホの番号・アクセス
 * トークン・通知の内容が、Expo のほかへ渡りうる
 */
export async function sendPush(
  { transport, accessToken }: Via,
  message: PushMessage,
  tokens: string[],
  ttl: number,
): Promise<PushResult> {
  if (transport === "console") console.log(`[push] ${JSON.stringify(message)}`);
  if (transport !== "expo") return { gone: [], isRefused: false };
  const { title, body, path } = message;
  // priority が無いと、使っていない Android に遅れて届く。sound が無いと、iPhone で音が鳴らない
  const shared = { title, body, data: { url: path }, sound: "default", priority: "high", channelId: "default", ttl };
  const res = await fetch("https://exp.host/--/api/v2/push/send", {
    method: "POST",
    headers: { "content-type": "application/json", ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
    body: JSON.stringify(tokens.map((to) => ({ to, ...shared }))),
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });
  // 送れたときの HTTP の番号は、いつも 200（スマホごとに断られたときも）
  const reply = replySchema.safeParse(parsed(await res.text()));
  if (!res.ok || !reply.success) return { gone: [], isRefused: true };
  const { data } = reply.data;
  const gone = tokens.filter((_, i) => data[i]?.details?.error === "DeviceNotRegistered");
  return { gone, isRefused: data.filter(({ status }) => status === "error").length > gone.length };
}
