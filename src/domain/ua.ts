// User-Agent の読み取り（アプリか、端末名）と、日時の表示

/** このサービスのアプリ（iPhone・Android）が、User-Agent の最後に付ける「FutsalApp/<版>」 */
export const APP_UA = /\bFutsalApp\//;

/** User-Agent に出る語と、利用者が読める名前。先に書いたものから当てる（Android は Linux とも、アプリや Edge は Chrome とも名乗る） */
type Names = [RegExp, string][];
const SYSTEMS: Names = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/CrOS/, "Chromebook"],
  [/Macintosh|Mac OS X/, "Mac"],
  [/Linux/, "Linux"],
];
const BROWSERS: Names = [
  [APP_UA, "アプリ"],
  [/\bLine\//, "LINEアプリ"],
  [/\bEdg(A|iOS)?\//, "Edge"],
  [/FxiOS|Firefox\//, "Firefox"],
  [/SamsungBrowser/, "Samsung Internet"],
  [/CriOS|Chrome\//, "Chrome"],
  [/Safari\//, "Safari"],
];
const nameIn = (names: Names, ua: string) => names.find(([word]) => word.test(ua))?.[1];

/** User-Agent を「iPhone・Safari」のような、利用者が読める端末名にする */
export const deviceLabel = (ua: string | null | undefined) =>
  ua ? `${nameIn(SYSTEMS, ua) ?? "不明な端末"}・${nameIn(BROWSERS, ua) ?? "ブラウザ"}` : "不明な端末";

export function formatJst(date: Date): string {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

const jstTime = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" });
const jstDate = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "short" });

/**
 * 今から sec 秒後に再開できる時刻（日本時間の HH:MM）。今日でなければ「明日 」を前に付ける。
 * 回数制限の期間は最長 1 日なので、再開は今日か明日のどちらか（docs/rules.md「確認コードの再送」）
 */
export function resumeTime(sec: number): string {
  const now = Date.now();
  const at = now + sec * 1000;
  const time = jstTime.format(at);
  return jstDate.format(at) === jstDate.format(now) ? time : `明日 ${time}`;
}
