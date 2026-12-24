// 台帳の、予約を入れる欄と直す欄（/assets/ledger.js）。お客さん・日時・コート・種類・回数・料金を変えたら、同じフォームを
// do=draft で送り、お客さんの名前と料金と空きの入った画面を受け取って、欄と表を差し替える（保存するのは、ボタンを押したときだけ）。
// 受け取れなければ何もしない。ボタンを押したときに、サーバーが同じことをして、確かめてもらう
// （src/features/ledger/new.ts・edit.ts）
{
  const SOURCES = ["phone", "name", "email", "date", "start", "end", "court", "kind", "weeks", "price"];
  const form = document.querySelector("form[data-draft]");
  /** 欄（.field）か、隠した値（input）の、入力そのもの */
  const controlOf = (el) => (el.matches("input") ? el : el.querySelector("input, select, textarea"));
  const PARTS = "form[data-draft] :is(.field, input[type=hidden])";
  let latest = 0;

  /**
   * はじまりを動かしたら、長さを変えずに、おわりも動かす。返事を待つ間にほかの欄を変えても長さが縮まないように、すぐ欄に
   * 入れる。選択肢に無い時刻は足しておく（返事が来たら、選べるものに替わる）
   */
  function moveEnd(start) {
    const end = document.getElementById("end");
    const before = start.dataset.before ?? [...start.options].find((option) => option.defaultSelected)?.value;
    const at = Number(end.value) + Number(start.value) - Number(before);
    start.dataset.before = start.value;
    if (![...end.options].some(({ value }) => Number(value) === at))
      end.add(new Option(`${Math.floor(at / 60)}:${String(at % 60).padStart(2, "0")}`, at));
    end.value = at;
  }

  /** 受け取った画面の欄に差し替える。送った後に人が変えた欄（shown と違う値の欄）は、そのままにする */
  function apply(page, shown) {
    for (const next of page.querySelectorAll(PARTS)) {
      const { id } = controlOf(next);
      const control = document.getElementById(id);
      const part = control.closest(".field") ?? control;
      // いまの値を HTML にも写して比べる。同じなら作り直さず、打っている途中の欄（日付やメモ）の、カーソルの位置を保つ
      if (!control.matches("select")) control.defaultValue = control.value;
      if (control.value !== shown.get(id) || part.isEqualNode(next)) continue;
      const focused = document.activeElement === control;
      part.replaceWith(next);
      if (focused) document.getElementById(id).focus();
    }
    for (const next of page.querySelectorAll("[data-live]"))
      document.getElementById(next.id).replaceChildren(...next.childNodes);
    // 表をつかんで動かしている間（ledger-drag.client.js）は、置く先が分からなくならないように、そのままにする
    if (!document.querySelector(".dragging"))
      document.querySelector(".table").replaceWith(page.querySelector(".table"));
  }

  async function refresh(changed) {
    // 日付は、年を 1 桁打つたびに変わる。選べる日になるまで待つ
    if (!changed.validity.valid) return;
    const turn = ++latest;
    if (changed.id === "start") moveEnd(changed);
    const shown = new FormData(form);
    const body = new URLSearchParams(shown);
    body.set("do", "draft");
    const response = await fetch(form.action, { method: "POST", body });
    const text = await response.text();
    // いちばん新しく送ったものだけを使う。ログインが切れていれば、ログインの画面が返る
    if (turn !== latest || !response.ok || response.redirected) return;
    // 待つ間に名前を打っていたら、引いた人とは別の人かもしれない。いまの名前で引き直す
    const name = document.getElementById("name");
    if (name && name.value !== shown.get("name")) return refresh(changed);
    apply(new DOMParser().parseFromString(text, "text/html"), shown);
  }

  form?.addEventListener("change", ({ target }) => {
    if (SOURCES.includes(target.id)) refresh(target).catch(() => {});
  });

  // 休業の理由で Enter を押したら、休業のボタンを押したことにする。ブラウザは、フォームの最初のボタン（予約を入れる）を押したことに
  // して、click を送ってくる（detail が 0 なら、マウスや指で押したものではない）
  form?.addEventListener("click", (event) => {
    if (event.target.value !== "book" || event.detail || document.activeElement.id !== "note") return;
    event.preventDefault();
    form.querySelector("button[value=close]").click();
  });
}
