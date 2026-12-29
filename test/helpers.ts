// 単体テストで使う設定と会員。上書きしたい項目だけ渡す
import assert from "node:assert/strict";
import type { z } from "zod";
import type { AppConfig, Secrets } from "../src/config.ts";
import { judge, judgeAll, type Limit, type Verdict } from "../src/domain/throttle.ts";
import type { Member } from "../src/domain/member.ts";
import type { Sender } from "../src/infra/notification-outbox.ts";
import type { Connect } from "../src/infra/smtp.ts";
import { env } from "./env.ts";

/** 本番に近い設定（メールは SES、LINE・Google あり） */
export const appConfig = (over: Partial<AppConfig> = {}): AppConfig => ({
  appName: "テスト会員",
  baseUrl: "https://member.example.jp",
  secure: true,
  termsUrl: undefined,
  privacyUrl: undefined,
  supportUrl: undefined,
  mail: { transport: "ses", region: "ap-northeast-1", from: "no-reply@example.jp" },
  push: "off",
  autoErase: "off",
  turnstileSiteKey: undefined,
  providers: { line: true, google: true },
  reviewLogin: false,
  ...over,
});

/** メールの送信に渡す秘密（既定は SES の鍵だけ） */
export const appSecrets = (over: Partial<Secrets> = {}): Secrets => ({
  authSecret: "x".repeat(32),
  line: undefined,
  google: undefined,
  ses: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
  smtp: undefined,
  turnstileSecretKey: undefined,
  expoAccessToken: undefined,
  review: undefined,
  ...over,
});

/** 任意の項目（お名前・電話番号）も登録した、確認済みのメールアドレスの会員 */
export const member = (over: Partial<Member> = {}): Member => ({
  id: "u1",
  email: "taro@example.jp",
  emailVerified: true,
  phoneNumber: "09011112222",
  familyName: "山田",
  givenName: "太郎",
  familyNameKana: "ヤマダ",
  givenNameKana: "タロウ",
  ...over,
});

/** SMTP 以外の送信方法のテストで、メール送信に渡すソケットの関数（使われたら失敗させる） */
export const unusedConnect: Connect = () => assert.fail("SMTP 以外の送信方法ではソケットを開かない");

/** 送信待ちのメールを mail で送り、スマホの通知は送らない（通知は test/push-db.test.ts） */
export const mailOnly = (mail: Sender["mail"]): Sender => ({
  mail,
  push: async () => ({ gone: [], isRefused: false }),
});

/**
 * isReady になるまで待つ。そこまでの長さは機械の速さによるので、回数では数えない。10 秒たってもならなければ戻るので、続きの確かめで落ちる
 */
export async function until(isReady: () => boolean) {
  const limit = performance.now() + 10_000;
  while (!isReady() && performance.now() < limit) await new Promise((resolve) => setImmediate(resolve));
}

/** 2026-12-11 09:00（日本時間） */
export const T0 = Date.parse("2026-12-11T00:00:00Z");

/**
 * value の形を先に確かめて、そのまま返す。変異の計測は、欠けた値を読んだときの TypeError を、テストの失敗とは数えないので、
 * 読む前に気づけるようにする。比べるのは、はじめの食い違いだけ（長い一覧のすべてを文にすると、計測が時間切れになる）
 */
export function shaped<T>(shape: z.ZodType, value: T): T {
  assert.equal(shape.safeParse(value).error?.issues[0], undefined);
  return value;
}

/** サーバーの時刻帯を変えながら run を動かし、[時刻帯, 結果] の並びを返す */
export function inEachTimeZone<T>(run: () => T): [string, T][] {
  const before = env["TZ"];
  try {
    return ["UTC", "Asia/Tokyo", "America/Los_Angeles", "Pacific/Kiritimati"].map((zone) => {
      env["TZ"] = zone;
      return [zone, run()];
    });
  } finally {
    if (before === undefined) delete env["TZ"];
    else env["TZ"] = before;
  }
}

/**
 * 回数の記録（src/infra/db/throttle.ts）の代わり。D1 の代わりに Map に持ち、時刻は Date.now（テストで進める）。
 * 制限をまとめて確かめ、どれも制限内なら、どの記録にも 1 回分を足す（最初に送ってから窓の長さがたっていれば数え直す）。unusedAt は、その
 * 宛先の、まだ使っていないコードを送った時刻
 */
export function memoryThrottle(unusedAt: (email: string) => number = () => 0) {
  const rows = new Map<string, Parameters<typeof judge>[0]>();
  const check = (key: string, limit: Limit) => judge(rows.get(key) ?? null, limit, Date.now());
  return {
    async take(checks: readonly { key: string; limit: Limit }[]): Promise<Verdict> {
      const v = judgeAll(checks.map(({ key, limit }) => check(key, limit)));
      if (!v.ok) return v;
      const now = Date.now();
      for (const { key, limit } of checks) {
        const row = rows.get(key);
        rows.set(
          key,
          !row || now - row.windowStart >= limit.windowSec * 1000
            ? { count: 1, windowStart: now, lastAt: now }
            : { count: row.count + 1, windowStart: row.windowStart, lastAt: now },
        );
      }
      return { ok: true };
    },
    async waitSec(key: string, limit: Limit) {
      const v = check(key, limit);
      return v.ok ? 0 : v.retryAfterSec;
    },
    async endGap(key: string, limit: Limit, at: number, email: string) {
      const row = rows.get(key);
      const ended = Math.max(at - Math.max(0, ...(limit.minGapSec ?? [])) * 1000, unusedAt(email));
      if (row && row.lastAt <= at) rows.set(key, { ...row, lastAt: Math.min(row.lastAt, ended) });
    },
  };
}
