// 現在地を使うボタン（/assets/location.js。作りは src/http/views/layout.ts の locateButton）。
// 画面を開いただけでは何もせず、押したときだけ、ブラウザが位置の許可を聞く。
// 場所を選ぶ画面（data-send）では、約 1km の粗さ（小数第 2 位）に丸めてから送り、丸める前の位置はどこにも送らない。
// 施設の設定では、位置の欄に入れるだけで、送るのは「保存する」を押したとき
for (const box of document.querySelectorAll("[data-locate]")) {
  const field = document.getElementById(box.dataset.locate);
  const button = box.querySelector("button");
  const alert = box.querySelector("[role=alert]");
  // アイコンのあるボタンでは、名前の所だけを書き換える
  const name = button.querySelector("b") ?? button;
  const label = name.textContent;
  const send = "send" in box.dataset;
  const digits = send ? 2 : 5;
  /** ボタンを元に戻す。reason があれば、続けてできることと一緒に出す */
  const end = (reason) => {
    button.disabled = false;
    name.textContent = label;
    alert.textContent = reason ? reason + box.dataset.otherwise : "";
    alert.hidden = !reason;
  };
  box.hidden = false;
  button.addEventListener("click", () => {
    if (!navigator.geolocation) return end("この端末では、現在地を使えません。");
    alert.hidden = true;
    button.disabled = true;
    name.textContent = "調べています…";
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        field.value = `${coords.latitude.toFixed(digits)}, ${coords.longitude.toFixed(digits)}`;
        end("");
        if (!send) return;
        // submit では、アプリが送ったことに気づけない（app.client.js）。requestSubmit の無い古いブラウザでは、submit で送る
        if (field.form.requestSubmit) field.form.requestSubmit();
        else field.form.submit();
      },
      (error) =>
        end(
          error.code === error.PERMISSION_DENIED
            ? "位置情報の利用が、許可されていません。"
            : "現在地が分かりませんでした。",
        ),
      { enableHighAccuracy: !send, timeout: 10_000, maximumAge: send ? 60_000 : 0 },
    );
  });
}
