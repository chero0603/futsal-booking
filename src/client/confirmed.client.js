// 本人を確かめ終わった後に、コードを入れる画面を開き直したとき（src/features/login/email.ts）の動き（/assets/confirmed.js）。
// 「戻る」で来たら、もう 1 つ前の画面へ戻す（次の画面へ移すと、戻る前と同じ画面が、もう一度出る）。戻したことを、履歴のこの画面に
// 印（passed）で覚えておき、次に「進む」で来たら、印を消して、1 つ先の画面へ進める（また戻すと、「進む」が効かない）。ほかのタブで
// 確かめた後に読み直したときなどは、次の画面へ移す。スクリプトが動かなければ、画面のリンクで進む
const PASSED = "passed";
function pass() {
  const isPassed = history.state === PASSED;
  history.replaceState(isPassed ? null : PASSED, "");
  if (isPassed) history.forward();
  else history.back();
}
if (performance.getEntriesByType("navigation")[0].type === "back_forward") pass();
else location.replace(document.querySelector("main .btn").href);
// ブラウザが、読み込まずに、前に開いた画面をそのまま出したとき（bfcache）は、上が動かない
addEventListener("pageshow", ({ persisted }) => {
  if (persisted) pass();
});
