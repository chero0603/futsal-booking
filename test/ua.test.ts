import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import { z } from "zod";
import { T0 } from "./helpers.ts";

// 日時は、動かす環境の時間帯（Workers は UTC）によらず日本時間で書く。手元が日本時間でも確かめられるよう、
// 日本と日付の変わり目が違う UTC にしてから読み込む（時間帯は書式を作るときに決まるため）。
// process は Workers の型で any になっているので、使う形を確かめて受け取る
const { env } = z
  .object({ env: z.custom<Record<string, string | undefined>>((v) => typeof v === "object" && v !== null) })
  .parse(globalThis.process);
env["TZ"] = "UTC";
const { deviceLabel, formatJst, resumeTime } = await import("../src/domain/ua.ts");

test("User-Agent を、会員が読める端末名にする", () => {
  const cases: [string, string][] = [
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      "iPhone・Safari",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
      "iPhone・Chrome",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.19.0",
      "iPhone・LINEアプリ",
    ],
    // このサービスのアプリ。中の画面は WebView なので、Android では Chrome とも名乗る
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 FutsalApp/1.0.0",
      "iPhone・アプリ",
    ],
    [
      "Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36 FutsalApp/1.0.0",
      "Android・アプリ",
    ],
    [
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
      "Android・Chrome",
    ],
    [
      "Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
      "Android・Samsung Internet",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
      "Windows・Edge",
    ],
    [
      "Mozilla/5.0 (iPad; CPU OS 12_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.1.2 Mobile/15E148 Safari/604.1",
      "iPad・Safari",
    ],
    [
      "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Chromebook・Chrome",
    ],
    ["Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0", "Linux・Firefox"],
    ["curl/8.5.0", "不明な端末・ブラウザ"],
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 14.7; rv:133.0) Gecko/20100101 Firefox/133.0", "Mac・Firefox"],
  ];
  for (const [ua, label] of cases) assert.equal(deviceLabel(ua), label, ua);
  assert.equal(deviceLabel(null), "不明な端末");
  assert.equal(deviceLabel(""), "不明な端末");
});

test("日時は日本時間で書く", (t) => {
  assert.equal(formatJst(new Date("2026-12-11T15:05:00Z")), "2026年12月12日 00:05");
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  assert.equal(resumeTime(3600), "10:00", "今（9:00）から 1 時間後");
});

test("再開できる時刻は、今日なら時刻だけ、明日なら「明日」を付ける（日本時間の日付で分ける）", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: T0 }); // 2026-12-11 09:00（日本時間）
  assert.equal(resumeTime(14 * 3600 + 59 * 60), "23:59", "同じ日の 23:59");
  assert.equal(resumeTime(15 * 3600), "明日 00:00", "次の日の 00:00");
  assert.equal(resumeTime(24 * 3600), "明日 09:00", "1 日の上限（24 時間後）");
  t.mock.timers.setTime(T0 + (14 * 3600 + 30 * 60) * 1000); // 23:30
  assert.equal(resumeTime(3600), "明日 00:30");
});
