// アプリ（app/）の中で開いた画面のアドレスを、アプリに知らせる（/assets/opened.js。受け取るのは app/src/bridge.ts）。アプリは、そのアドレス
// だけで開き直すことがあるので、フォームを送った後の画面（送り直さないと開けない）では使わない（src/http/render.ts）
{
  const startedAt = performance.timing.requestStart;
  const opened = () =>
    globalThis.ReactNativeWebView?.postMessage(JSON.stringify({ type: "opened", url: location.href, startedAt }));
  // 「戻る」で、前の画面が残っていて、そのまま出たときも知らせる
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
}
