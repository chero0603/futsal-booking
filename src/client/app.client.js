// アプリ（app/）の中で開いた画面から、アプリへの知らせと頼み（/assets/app.js。受け取るのは app/src/bridge.ts）。フォームを送った後の画面
// （入力の誤りなど）でも使う。開いた画面の知らせは opened.client.js
{
  const tell = (message) => globalThis.ReactNativeWebView?.postMessage(JSON.stringify(message));
  // 使っている人の印（src/http/opened-by.ts の appMarks）と、フォームを送った結果の画面か（isAnswer）。開いた画面の知らせは、画面を読み終わって
  // から送るので、その前にほかの画面へ進んでも分かるように、先に知らせる。push は、このスマホで通知を受け取る設定か（分からない画面では付けない）
  const { who, answer, push } = document.body.dataset;
  const { requestStart: startedAt } = performance.timing;
  tell({ type: "who", who, isAnswer: answer !== undefined, startedAt, push: push && push === "on" });
  // 予約・取り消し・ログイン・場所を選んだときなど。アプリは、ほかのタブを、次に開いたときに読み直す。押しても送られないこと（断られた画像のまま、続けて
  // 2 回）と、スクリプトが後から送ること（icon.client.js の form.submit()）があるので、押したフォームの、送る中身が作られたときに知らせる。
  // 本人でなくなるもの（isLeaving。ログアウトと「この端末での確認を終える」・退会・登録をやめる）の後は、打ちかけのあるタブも、すぐに読み直す
  const LEAVING = ["/logout", "/account/delete", "/signup/cancel"];
  let pressed = null;
  document.addEventListener("submit", ({ target }) => {
    pressed = target;
  });
  document.addEventListener("formdata", ({ target }) => {
    if (target !== pressed) return;
    pressed = null; // 1 回送る間に、2 回起きることがある（Chromium）
    if (target.method === "post") tell({ type: "sent", isLeaving: LEAVING.includes(new URL(target.action).pathname) });
  });
  // スマホの共有の画面は、アプリが開く（Android のアプリの中には、Web の共有の機能が無い）。/assets/share.js が、そのまま使う
  navigator.share = async ({ text, url }) => tell({ type: "share", text: `${text}\n${url}` });
  // アプリへの頼み（スマホのカレンダーに入れる・店頭の QR を読む・通知を受け取る）を持つボタン
  document.addEventListener("click", ({ target }) => {
    const button = target.closest("[data-app]");
    if (button) tell(JSON.parse(button.dataset.app));
  });
  // 通知を受け取る頼みに、アプリが返してくる、このスマホの番号（src/http/views/push.ts）。待つ間に、ほかの画面へ移っていれば、使わない。
  // 移ったことをアプリが知らないとき（フォームを送った後の画面は、アプリに知らせない）は、ここで、アプリと同じ文（app/src/web.tsx）で知らせる
  globalThis.sendPushToken = (token) => {
    const input = document.getElementById("push-token");
    if (!input)
      return alert("通知を受け取る設定は、まだです。マイページの「このスマホの通知」で、もう一度押してください。");
    input.value = token;
    input.form.requestSubmit();
  };
}
