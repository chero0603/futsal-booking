// 台帳の、新しい予約の欄（/assets/ledger.js）。電話番号・時間・コート・種類を変えたら、同じフォームを do=draft で送り、
// お客さんの名前と料金の入った画面を受け取って、欄と表を差し替える（入れるのは、ボタンを押したときだけ）。
// 受け取れなければ何もしない。「予約を入れる」を押したときに、サーバーが同じことをして、確かめてもらう
// （src/features/ledger/new.ts）
{
  const SOURCES = ["phone", "start", "end", "court", "kind"];
  const form = document.querySelector("form[data-draft]");
  /** 欄（.field）か、隠した値（input）の、入力そのもの */
  const controlOf = (el) => (el.matches("input") ? el : el.querySelector("input, select"));
  const PARTS = "form[data-draft] :is(.field, input[type=hidden])";
  let latest = 0;

  /** 受け取った画面の欄に差し替える。送った後に人が変えた欄（shown と違う値の欄）は、そのままにする */
  function apply(page, shown) {
    for (const next of page.querySelectorAll(PARTS)) {
      const { id } = controlOf(next);
      const control = document.getElementById(id);
      const part = control.closest(".field") ?? control;
      if (control.value !== shown.get(id) || part.isEqualNode(next)) continue;
      const focused = document.activeElement === control;
      part.replaceWith(next);
      if (focused) document.getElementById(id).focus();
    }
    document.getElementById("found").textContent = page.getElementById("found").textContent;
    document.querySelector(".board").replaceWith(page.querySelector(".board"));
  }

  async function refresh(changed) {
    const turn = ++latest;
    const shown = new FormData(form);
    const body = new URLSearchParams(shown);
    body.set("do", "draft");
    // はじまりを動かしたら、長さを変えずに、おわりも動かす
    if (changed.id === "start") {
      const before = [...changed.options].find((option) => option.defaultSelected)?.value;
      body.set("end", Number(body.get("end")) + Number(changed.value) - Number(before));
    }
    const response = await fetch(form.action, { method: "POST", body });
    const text = await response.text();
    // いちばん新しく送ったものだけを使う。ログインが切れていれば、ログインの画面が返る
    if (turn !== latest || !response.ok || response.redirected) return;
    apply(new DOMParser().parseFromString(text, "text/html"), shown);
  }

  form?.addEventListener("change", ({ target }) => {
    if (SOURCES.includes(target.id)) refresh(target).catch(() => {});
  });
}
