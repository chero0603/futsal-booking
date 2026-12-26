// イベントに申し込む画面と、待つ画面の、人数の「−」「＋」と料金の種類の動き（/assets/entry.js）。押すと、リンクの先の画面を取り、変わる所
// （data-live）だけを入れ替える。画面を開き直さないので、打っている途中の名前と電話番号が残り、「戻る」を 1 回押せば前の画面に戻れる。
// 画面の中身は、どれもサーバーが作る。スクリプトが動かないときや、取れないときは、リンクのとおりに、同じ画面が開く
{
  /** 返事を、これより長くは待たない */
  const PATIENCE = 10_000;
  const form = document.getElementById("entry");
  const parts = [...document.querySelectorAll("[data-live]")];

  let isWaiting = false;

  /** 受け取るまでは、変わる所を押せなくし、欄で Enter を押しても送らない（前の人数のまま申し込まないように） */
  function wait(on) {
    isWaiting = on;
    for (const part of parts) part.inert = on;
  }
  form?.addEventListener("submit", (event) => {
    if (isWaiting) event.preventDefault();
  });

  /** link の人数の画面を取って、出す。申し込めなくなったときなど、別の画面が返ったら、そのアドレスを返す */
  async function change(link) {
    const response = await fetch(link.href, { signal: AbortSignal.timeout(PATIENCE) });
    const page = new DOMParser().parseFromString(await response.text(), "text/html");
    const next = page.getElementById("entry");
    if (!next) return response.url;
    for (const part of parts) part.replaceChildren(...page.getElementById(part.id).childNodes);
    form.action = next.action;
    history.replaceState(history.state, "", link.href);
    return null;
  }

  /**
   * 押せるように戻して、押したものにフォーカスを戻す。もう押せなければ、となりの、押せるものにする。待つ間に、ほかの欄に移っていれば、
   * 打っている途中なので動かさない
   */
  function settle({ id }) {
    wait(false);
    if (document.activeElement !== document.body) return;
    const at = id ? document.getElementById(id) : document.querySelector("#facts [aria-current]");
    (at?.matches("a") ? at : at?.parentElement.querySelector("a"))?.focus({ preventScroll: true });
  }

  document.addEventListener("click", (event) => {
    const link = event.target.closest("#facts a");
    // 新しいタブで開くときなどは、そのまま開く
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    wait(true);
    change(link)
      .catch(() => link.href)
      .then((url) => {
        // 画面を開き直すまでは、押せないままにする（前の人数のまま申し込まないように）
        if (url) location.assign(url);
        else settle(link);
      });
  });
  // 開き直した後に「戻る」で、この画面がそのまま出たら、押せるように戻す
  addEventListener("pageshow", ({ persisted }) => {
    if (persisted) wait(false);
  });
}
