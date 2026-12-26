// アプリ（app/）の中で開いた画面から、アプリへの知らせ（/assets/app.js。受け取るのは app/src/bridge.ts）
{
  const tell = (message) => globalThis.ReactNativeWebView?.postMessage(JSON.stringify(message));
  const startedAt = performance.timing.requestStart;
  const opened = () => tell({ type: "opened", url: location.href, startedAt });
  // 開いた画面。「戻る」で、前の画面が残っていて、そのまま出たときも知らせる
  addEventListener("pageshow", opened);
  // 画面を読み直さずに変わったアドレス（選んだ枠など）。アプリが開き直すとき、同じ所を開くため
  addEventListener("popstate", opened);
  for (const name of ["pushState", "replaceState"]) {
    const change = history[name];
    history[name] = (...to) => {
      change.apply(history, to);
      opened();
    };
  }
  // 予約・取り消し・ログインなど。アプリは、ほかのタブを、次に開いたときに読み直す。押しても送られないこと（断られた画像のまま、続けて
  // 2 回）と、スクリプトが後から送ること（icon.client.js の form.submit()）があるので、押したフォームの、送る中身が作られたときに知らせる。
  // 押さずに送る「現在地からさがす」（location.client.js）は、ほかのタブの内容を変えないので、知らせない
  // ログアウト（isLeaving）の後は、打ちかけのあるタブも、すぐに読み直す
  let pressed = null;
  document.addEventListener("submit", ({ target }) => {
    pressed = target;
  });
  document.addEventListener("formdata", ({ target }) => {
    if (target !== pressed) return;
    pressed = null; // 1 回送る間に、2 回起きることがある（Chromium）
    if (target.method === "post") tell({ type: "sent", isLeaving: new URL(target.action).pathname === "/logout" });
  });
  // スマホの共有の画面は、アプリが開く（Android のアプリの中には、Web の共有の機能が無い）。/assets/share.js が、そのまま使う
  navigator.share = async ({ text, url }) => tell({ type: "share", text: `${text}\n${url}` });
  // アプリへの頼み（スマホのカレンダーに入れる・店頭の QR を読む・通知を受け取る）を持つボタン
  document.addEventListener("click", ({ target }) => {
    const button = target.closest("[data-app]");
    if (button) tell(JSON.parse(button.dataset.app));
  });
  // 通知を受け取る頼みに、アプリが返してくる、このスマホの番号（src/http/views/push.ts）。待つ間に、ほかの画面へ移っていれば、使わない
  globalThis.sendPushToken = (token) => {
    const input = document.getElementById("push-token");
    if (!input) return;
    input.value = token;
    input.form.requestSubmit();
  };
}
