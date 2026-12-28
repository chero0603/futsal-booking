// 本人を確かめ終わった後に、コードを入れる画面を開き直したとき（src/features/login/email.ts）の動き（/assets/confirmed.js）。
// 「戻る」で来たら、もう 1 つ前の画面へ戻す（次の画面へ移すと、戻る前と同じ画面が、もう一度出る）。「進む」で来たら、1 つ先の画面へ
// 進める（また戻すと、「進む」が効かない）。ほかのタブで確かめた後に読み直したときなどは、次の画面へ移す。スクリプトが動かなければ、画面の
// リンクで進む
const PASSED = "passed";
function pass() {
  // どの画面から来たかを教えるブラウザ（Navigation API）では、履歴の中の位置を比べる。教えなければ、戻したことを、履歴のこの画面に付けた印
  // （passed）で見分ける。印だけでは、戻した後に、履歴の一覧からこの画面を飛ばして進むと、次の「戻る」を「進む」と取り違える
  const from = globalThis.navigation?.activation?.from?.index ?? -1;
  const isForward = from < 0 ? history.state === PASSED : from < navigation.currentEntry.index;
  history.replaceState(isForward ? null : PASSED, "");
  if (isForward) history.forward();
  else history.back();
}
if (performance.getEntriesByType("navigation")[0].type === "back_forward") pass();
else location.replace(document.querySelector("main .btn").href);
// ブラウザが、読み込まずに、前に開いた画面をそのまま出したとき（bfcache）は、上が動かない
addEventListener("pageshow", ({ persisted }) => {
  if (persisted) pass();
});
