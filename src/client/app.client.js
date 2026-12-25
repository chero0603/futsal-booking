// アプリ（app/）の中で開いた画面から、アプリへの知らせ（/assets/app.js。受け取るのは app/src/bridge.ts）
{
  const tell = (message) => globalThis.ReactNativeWebView?.postMessage(JSON.stringify(message));
  // 開いた画面。「戻る」で、前の画面が残っていて、そのまま出たときも知らせる
  addEventListener("pageshow", () => tell({ type: "opened", url: location.href }));
  // 予約・取り消し・ログインなど。アプリは、ほかのタブを、次に開いたときに読み直す
  document.addEventListener("submit", ({ target }) => {
    if (target.method === "post") tell({ type: "sent" });
  });
}
