// コードの再送ボタン: 次に送れるまでボタンを押せなくし、ボタンの下に残り時間を出す。
// 時間になったら自動で押せるようにする（サーバーが data-wait に残り秒数を入れる）。
for (const button of document.querySelectorAll("button[data-wait]")) {
  const until = Date.now() + Number(button.dataset.wait) * 1000;
  const at = new Date(until);
  const time = at.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
  const note = document.createElement("p");
  note.className = "hint resend-wait";
  note.setAttribute("aria-live", "polite");
  button.closest("form").after(note);
  const tick = () => {
    const left = Math.ceil((until - Date.now()) / 1000);
    if (left <= 0) {
      button.disabled = false;
      note.remove();
      return;
    }
    button.disabled = true;
    // 長く待つとき（送信回数の上限）は時刻で、短いときは残り秒数で出す。時刻が今日でなければ「明日」を付ける
    // （上限の期間は最長 1 日なので、今日か明日のどちらか。サーバーの案内 src/domain/ua.ts の resumeTime と同じ）
    const day = at.toDateString() === new Date().toDateString() ? "" : "明日 ";
    note.textContent = left > 120 ? `${day}${time}から再送できます` : `あと${left}秒で再送できます`;
    setTimeout(tick, 1000);
  };
  tick();
}
// 送り直した後に「戻る」で戻っても、送らずに進んだときの案内（src/http/pages.ts の NOT_SENT）を、もう一度出さない。戻ると、アドレスから開き直す
// ブラウザと、離れたときの画面をそのまま出すブラウザがあるので、アドレスの印（?sent=recent。会員登録の画面には無く、サーバーが覚えている）と、
// 画面の両方から外す。本人確認の画面は、送り先が違い、この案内も無い
document.querySelector('form[action*="/resend"]')?.addEventListener("submit", () => {
  const url = new URL(location.href);
  if (url.searchParams.has("sent")) {
    url.searchParams.delete("sent");
    history.replaceState(history.state, "", url);
  }
  addEventListener("pagehide", () => document.querySelector(".alert.info")?.remove());
});
