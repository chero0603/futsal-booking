// 予約の共有の画面のボタン（/assets/share.js）。使える端末にだけボタンを出す。リンクは、画面に文字でも出ている。
// - 「共有する」: 端末の共有の画面（LINE などを選べる）を開く
// - 「リンクをコピー」: リンクを写す
{
  const box = document.querySelector("[data-share]");
  const [send, copy] = box.querySelectorAll("button");
  const result = box.querySelector("[role=status]");
  const { share: url, text } = box.dataset;
  const say = (message) => {
    result.textContent = message;
  };
  const failed = () => say("うまくいきませんでした。上のリンクを長押しするか選んで、コピーしてください。");

  if (navigator.share) {
    send.hidden = false;
    // 目立たせるボタンは 1 つにする
    copy.classList.add("btn-plain");
    send.addEventListener("click", () => {
      say("");
      navigator.share({ text, url }).catch((error) => {
        // 送らずに閉じただけなら、何も言わない
        if (error.name !== "AbortError") failed();
      });
    });
  }
  if (navigator.clipboard) {
    copy.hidden = false;
    copy.addEventListener("click", () => {
      say("");
      navigator.clipboard.writeText(url).then(() => say("リンクをコピーしました。"), failed);
    });
  }
}
