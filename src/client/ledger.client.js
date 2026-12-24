// 台帳の、予約か休業を入れる・直す欄の、ブラウザの中だけで決まる動き（/assets/ledger.js）。欄を変えたときに、お客さんの名前と
// 料金と空きを受け取るのは /assets/schedule.js（後から読み込むので、おわりを動かした後の内容を送る）
{
  const form = document.querySelector("form[data-draft]");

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

  form?.addEventListener("change", ({ target }) => {
    if (target.id === "start") moveEnd(target);
  });

  // 休業の理由で Enter を押したら、休業のボタンを押したことにする。ブラウザは、フォームの最初のボタン（予約を入れる）を押したことに
  // して、click を送ってくる（detail が 0 なら、マウスや指で押したものではない）
  form?.addEventListener("click", (event) => {
    if (event.target.value !== "book" || event.detail || document.activeElement.id !== "note") return;
    event.preventDefault();
    form.querySelector("button[value=close]").click();
  });
}
