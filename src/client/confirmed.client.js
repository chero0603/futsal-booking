// 本人を確かめ終わった後に、コードを入れる画面を開き直したとき（src/features/login/email.ts）の動き（/assets/confirmed.js）。
// 「戻る」で来たら、もう 1 つ前の画面へ戻す（次の画面へ移すと、戻る前と同じ画面が、もう一度出る）。ほかのタブで確かめた後に
// 読み直したときなどは、次の画面へ移す。スクリプトが動かなければ、画面のリンクで進む
if (performance.getEntriesByType("navigation")[0].type === "back_forward") history.back();
else location.replace(document.querySelector("main .btn").href);
