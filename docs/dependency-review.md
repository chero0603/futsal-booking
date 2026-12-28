# 依存を変えた PR の観点（このリポジトリに固有のもの）

依存のファイルを変えた PR を審査するとき、`.agents/skills/pr-merge/dependency-review.md` の観点に加えて、次を確かめます（`kit.config.json` の `docs.dependencyReview`。`kit/review-input.mjs` が審査役に渡す）。

- **更新の範囲**: `package-lock.json` の形（すべてのパッケージがレジストリの決まった URL と sha512 の integrity を持つこと）は、CI の check ジョブが依存を入れるとき（`kit/npm-install.mjs`）に確かめる
- **破壊的変更**: 版を固定しているもの（`better-auth` など）と、日付で版を付けるもの（`workerd`・`@cloudflare/workers-types`）
- **`better-auth` の email-otp**: 確認コードは、Better Auth の送る API を使わずに作って置く（`src/infra/db/codes.ts` の `issue`）。行の形の違いは `test/schema.test.ts` が見つけるが、送る API に足された確かめは見つけられないので、変更履歴と差分で見る
- **インストール時のスクリプト**（許すか断るかを決めて `package.json` の `allowScripts` に書く手順は、`docs/setup.md` の「インストール時のスクリプトで止まったとき」。書いていないものがあると、CI は止まる）
  - 版で載ったパッケージ（`"<名前>@<版>"`。`esbuild` など）の版が変わるなら、`allowScripts` の版も合っているか（合わなければ止める指摘）
  - 名前で載ったパッケージ（`"workerd": true`）は、版が変わっても `allowScripts` を直さない（Dependabot の PR では、`/pr-merge` の手順で人の承認を求める）
  - `package-lock.json` で `hasInstallScript` を持つパッケージが新しく入っていないか
- **アプリ（`app/`）**: Dependabot の対象ではない。Expo の SDK が決める版の組み合わせがあるので、`app/` で `npx expo install --fix` を使って、まとめて上げる
- **実行環境**: `@types/node` のメジャー版が `.nvmrc` と同じか（違えば止める指摘）。`wrangler`・`workerd` と `wrangler.jsonc` の `compatibility_date`・`compatibility_flags` が合うか
