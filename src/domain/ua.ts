// 端末名と日時の表示
// User-Agent を「iPhone・Safari」のような利用者が読める端末名に変換する
export function deviceLabel(ua: string | null | undefined): string {
  if (!ua) return "不明な端末";
  const os = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Windows/.test(ua)
          ? "Windows"
          : /CrOS/.test(ua)
            ? "Chromebook"
            : /Macintosh|Mac OS X/.test(ua)
              ? "Mac"
              : /Linux/.test(ua)
                ? "Linux"
                : "不明な端末";
  const browser = /\bLine\//.test(ua)
    ? "LINEアプリ"
    : /\bEdg(A|iOS)?\//.test(ua)
      ? "Edge"
      : /FxiOS|Firefox\//.test(ua)
        ? "Firefox"
        : /SamsungBrowser/.test(ua)
          ? "Samsung Internet"
          : /CriOS|Chrome\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua)
              ? "Safari"
              : "ブラウザ";
  return `${os}・${browser}`;
}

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
