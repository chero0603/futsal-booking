// 入力フォームの欄ごとの検査（/assets/form.js。先に読み込む /assets/field-rules.js の規則を使う）。
// 欄を離れたとき（何か入力されているときだけ）に整形してから確かめ、誤りをその欄のそばに出す。入力の途中では出さず、
// 直したらすぐ消す。誤りがあっても、送るボタンは止めない（送ったときは、サーバーが同じ規則で確かめる。src/domain/fields.ts）。
// 送ったあとにサーバーが出した誤り（ほかの会員の番号など、形では分からないものを含む）は、値を変えるまで残す。
// 欄の作りは src/http/views/fields.ts（data-rule・data-label と、<id>-error の誤りの文）
// ほかのスクリプトと名前がぶつからないよう、ブロックの中に置く
{
  const { fieldError, normalizeField } = globalThis.memberAuthFields;

  /** 欄のそばの誤りの文を出す・消す。message が null なら消す */
  function show(input, message) {
    const error = document.getElementById(`${input.id}-error`);
    if (!error) return;
    error.textContent = message ?? "";
    error.hidden = !message;
    if (message) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    input.closest(".field")?.classList.toggle("field-invalid", Boolean(message));
  }
  // アイコンの切り抜き（icon.client.js）でも使う
  globalThis.memberAuthForm = { show };

  /**
   * 押している間に欄を離れたときにためておく、誤りを出す・消す動き。押していなければ null。すぐに動かすと、画面がずれて、押したボタンが
   * マウスや指の下から逃げ、1 回目の押しが効かない。指では、離した（pointerup）後で欄を離れるので、押し終わる（click）まで待つ
   */
  let held = null;
  let timer;
  function release() {
    clearTimeout(timer);
    const checks = held ?? [];
    held = null;
    for (const check of checks) check();
  }
  /** ms 後に出す。その前にまた押したら、押し終わるまで待つ */
  function releaseAfter(ms) {
    clearTimeout(timer);
    timer = setTimeout(release, ms);
  }
  const on = (type, run) => document.addEventListener(type, run, true);
  on("pointerdown", () => {
    clearTimeout(timer);
    held ??= [];
  });
  on("click", () => releaseAfter(0));
  // 右のボタンや、押せないボタンでは、click が来ない。iPhone で画面を拡大していると、click は、離してから 0.35 秒遅れて来る
  on("pointerup", () => releaseAfter(500));
  // 押すのをやめて、画面を送った、メニューが出た、リンクを引っぱった、キーを打った
  for (const type of ["pointercancel", "contextmenu", "dragstart", "keydown"]) on(type, release);

  for (const input of document.querySelectorAll("input[data-rule]")) {
    const { rule, label } = input.dataset;
    const optional = !input.hasAttribute("aria-required");
    // サーバーが出した誤りと、そのときの値
    const served = input.getAttribute("aria-invalid") === "true" ? input.value : null;
    const servedMessage = document.getElementById(`${input.id}-error`)?.textContent ?? null;
    /** 今の値の誤り。任意の欄は、空なら誤りなし。サーバーが誤りとした値のままなら、その文 */
    const errorOf = (value) =>
      optional && value === ""
        ? null
        : value === served
          ? servedMessage
          : fieldError(rule, label, value, input.maxLength);
    input.addEventListener("blur", ({ relatedTarget }) => {
      if (input.value === "") return;
      const normalized = normalizeField(rule, input.value);
      if (normalized !== input.value) input.value = normalized;
      const check = () => show(input, errorOf(input.value));
      if (!held) return check();
      held.push(check);
      // 選ぶ欄を押すと、離すのを待たずに一覧が開く。Mac の Firefox では、一覧が欄に重なり、離した知らせも click も来ないことがある
      if (relatedTarget?.localName === "select") releaseAfter(500);
    });
    input.addEventListener("input", () => {
      // 誤りが出ている欄だけ、直ったらすぐ消す（新しい誤りは、欄を離れるまで出さない）
      if (input.getAttribute("aria-invalid") === "true" && !errorOf(input.value)) show(input, null);
    });
  }

  // 続けて 2 回押しても、1 回だけ送る。2 つめを送ると、入ったばかりのものと重なって、断られたように見える。
  // 通信が途中で止まったら押し直せるように、止めるのは 1 秒だけ
  let sentAt = -Infinity;
  document.addEventListener("submit", (event) => {
    if (event.timeStamp - sentAt < 1000) event.preventDefault();
    else sentAt = event.timeStamp;
  });

  // 送ったあとの誤りの一覧にフォーカスを移す（読み上げとキーボードで、すぐに直す欄へ進めるように）
  document.querySelector("[data-error-summary]")?.focus();
}
