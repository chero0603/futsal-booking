---
name: pr-merge
description: PR を、書いた側とは別の審査役と、正しさ・セキュリティの審査にかけ、CI と審査に合格したら squash マージする。
disable-model-invocation: true
argument-hint: <PR 番号>
---

対象は PR #$ARGUMENTS（ほかのスキルから読んだときは、その PR）。以下 `<PR>`。

## 1. 準備

<既定> は `node kit/default-branch.mjs` の出力。失敗時は停止。

1. `gh pr view <PR> --json headRefOid,isDraft,author,body` を読む。下書きなら止まる。作成者が Dependabot なら、下の「Dependabot の PR」も読む
2. `gh pr checkout <PR>` で PR のブランチを最新にする。審査するのは今の `headRefOid`（以下 SHA）

## 2. 審査

手順 1 が出す CLI 別の指示で、各役を別文脈・読み取り専用で起動する。審査不能・根拠不足なら止まる。

1. `node kit/review-input.mjs <PR>` を裏で実行し、終わるまでほかを動かさない
2. `gh pr checks <PR> --watch` を裏で実行し、下の審査と並べる（検査と e2e は CI が行う）。1 が止まったら出た指示に従う
3. 1 で出たパスだけを `reviewer` に渡す。自分の説明や PR の本文は渡さない
4. `kit.config.json` の `codeReview` があれば、そのコマンドに 1 のパスを付けて裏で実行する。無いか終了コード 3 で終わったら（理由を 8 に書く）`docs/dev-process.md` の「審査の動かし方」の代わりで行う
5. 1 が `セキュリティの審査: 要る` と出したら、`pr-<PR>.diff` と作業ツリー（`git rev-parse --show-toplevel`）のパスだけを `security-reviewer` に渡す。返ったパスか数が 1 と違えば止まる
6. どの指摘を止めるかは、`docs/dev-process.md` の「審査で止めるもの」で決める。4 が見つけた、止めない不具合は、そこに書いたとおり Issue に残す
7. 以前からの問題とするときは、`git show origin/<既定>:<ファイル>` で同じ振る舞いを示す。示せなければ、この差分が持ち込んだものとして 6 で決める。以前からの問題は直さず、AGENTS.md の手順で扱う
8. 止める指摘と以前からの問題を、見出しが `## 審査の結果（1 回目）` の 1 つの PR コメントにまとめる（`gh pr comment <PR> --body-file <ファイル>`。次の回からは、回の数字だけを増やす）。不合格でも、合格した役の判定と根拠の行は、返ったまま書き、末尾に 1 が示した `審査したコミット` の行を付ける（次の回に引き継ぐため）。合格時は、全体を「審査の動かし方」の形式にし（ほかの文があると合格を記録できない）、環境・各役の判定と根拠行と 1 の判定行を末尾に付ける

止める指摘が無く、CI も通ったら 4 へ。

## 3. 修正と 2 回目以降

止める指摘か CI の失敗が残る間は、何回目でも、人に聞かずに次を繰り返す（「止まる」に当たるときと、Dependabot の PR を除く）。同じ所の指摘が続くときは、似た経路をすべて洗い出してから直す。

1. 止める指摘と CI の失敗を 1 回のコミットで直す（直さない指摘は根拠のコマンドと出力を PR コメントに書く）。push する
2. 前の回に止めた指摘を、審査が書いた本文のまま（直さなかったものは根拠も。無ければ「なし」と）、作業ツリーの外の `pr-<PR>-blocking.md` に書く
3. `node kit/review-input.mjs <PR> <前の SHA> <2 のファイル>` で入力を更新し、不合格だった役だけに 2 の 2〜8 を繰り返す（無ければ正しさに。セキュリティは、1 が「やり直す」と出したら、合格していても）。やり直さない役は、判定の行を `要件 合格（前の回）` の形にし、根拠の行を省く

## 4. マージ

1. `node kit/review-record.mjs <PR>`
2. CI が全部通ったら `node kit/merge.mjs <PR> <SHA>` でマージする。既定ブランチが進んでいたら、取り込んで push し、`node kit/review-record.mjs <PR> --carry <前の SHA>` を行って CI を待つ（引き継げなければ 3 へ）
3. `node kit/finish-branch.mjs <PR> && node kit/deploy-check.mjs --after-merge <PR> <SHA>` の終了を待つ。失敗時は指示に従う
4. `node kit/project-status.mjs <Issue 番号>` で Done を確かめ、3 の既定ブランチの ci・audit とデプロイ要否を報告する。失敗・未確認・枠切れは未完了

## Dependabot の PR

- コミットがすべて `dependabot[bot]` でなければ止まる（`gh pr view <PR> --json commits --jq '.commits[].authors[].login'`）
- チェックアウトは `gh pr checkout --force <PR>`。`git fetch origin <既定> && git merge-base --is-ancestor origin/<既定> HEAD` が失敗する（既定ブランチより古い）なら、`@dependabot rebase` とコメントして止まる（作り直されたらやり直す）
- Dependabot のブランチには push しない。止める指摘があれば、理由を PR コメントに書いて止まる
- 止める指摘が 0 件のとき、次のどれかに当たれば審査のまとめを添えて人の承認を求める: メジャー版（0.x はマイナー版）の更新、インストール時のスクリプトを許したパッケージの版の変更、インストール時のスクリプトを持つパッケージの追加（見分け方は依存の更新の観点）
- 新しい依存は手元に入れない（確かめるのは CI）。止める指摘が 0 件で、要る承認を得て、CI が通ったらマージする
- 最後は Issue の代わりに `gh pr view <PR> --json state` が `MERGED` か確かめる

## 止まる

Status は In review のまま、理由を PR コメントに書いて人に判断を求める。

- 審査役と意見が割れ、実行で決着がつかない
- 完了条件に無い差分や、Issue が求めていない業務ルールの変更がある
- CI が失敗したまま直せない
