# 開発環境

ローカルで動かす手順と、変更の確かめ方です（索引は `README.md`）。

## ローカルで動かす

Node.js 26（リポジトリの `.nvmrc`。CI も同じ版）と Docker Desktop（メール受信用の Mailpit を動かすため）が必要です。Docker を使わない方法は「Docker を使わない場合」を見てください。Mac と WSL2（Windows の Ubuntu）で開発できます。

#### 最初の準備（PC ごとに 1 回）

git に入らないものを、PC ごとに用意します。

| 用意するもの | Mac | WSL2（Ubuntu） |
| --- | --- | --- |
| Node.js 26 | nvm などで、リポジトリの直下で `nvm install`（`.nvmrc` の版を入れる）。別の版を使うプロジェクトと行き来するときは、ここで `nvm use` | Mac と同じ |
| パッケージとフック | `npm install` と `npm install --prefix app`（スマホのアプリの分。検査が使う）。`prepare` が `core.hooksPath` を `.githooks` にする（`node kit/npm-install.mjs` でも同じ。抜けると、コミット前の検査と `main` への直接の push の拒否が効かない）。止まったときは、下の「インストール時のスクリプトで止まったとき」 | Mac と同じ |
| gh CLI | `brew install gh` で入れ（2.103.0 以上。人向けの解説を Issue の artifact に出すため。古ければ `brew upgrade gh`）、`gh auth login` のあと `gh auth refresh -s project`（`repo`・`project` のスコープ。Issue と Project を AI エージェントが扱うため） | 公式の手順（https://cli.github.com ）で apt から入れ（古ければ `sudo apt update && sudo apt install --only-upgrade gh`）、あとは Mac と同じ |
| Claude Code（使うとき） | v2.1.277 以上（`claude --version`）。それより前の版は指示の `AGENTS.md` を読まない | Mac と同じ |
| Copilot CLI（使うとき） | 最初の起動で出るフォルダの信頼の確認で「Yes, and remember this folder」を選ぶ。信頼するまで、`.claude/settings.json` のフック（直接マージ・秘密の値の拒否、終えるときの検査）が動かない。読み込んだフックは `/env` で見られる | Mac と同じ |
| Codex CLI（作業に使うとき） | プロジェクトを信頼し（最初の起動の確認か `codex exec --trust`）、`/hooks` で `.codex/hooks.json` のフックの中身を見て信頼する。信頼はフックの中身に紐づき、`.codex/hooks.json` が変わったフックは信頼し直すまで動かない（`codex exec` では知らせずに飛ばす）。worktree で動かしても、元のリポジトリの `.codex/hooks.json` を読む | Mac と同じ |
| Claude Code の手元の設定 | `.claude/settings.local.example.json` を `.claude/settings.local.json` に写し、`env.GH_CONFIG_DIR` を、このリポジトリを読める gh のアカウントの設定フォルダの絶対パスに直す（作るときは `GH_CONFIG_DIR=<フォルダ> gh auth login` と `GH_CONFIG_DIR=<フォルダ> gh auth refresh -s project`）。Claude Code は値の `~`・`$HOME` を展開しないので、`/Users/` から書く。既定のアカウントで読めるなら `env` ごと消す。worktree には `node kit/worktree-setup.mjs` が写す | Mac と同じ（`/home/` から書く） |
| Docker Desktop | Docker Desktop for Mac（`npm run dev` の Mailpit。無ければ `npm run dev:nodocker`） | Windows 側に Docker Desktop を入れ、設定の WSL integration で使う Ubuntu を有効にする |
| 実際の秘密の値 | `~/.config/futsal-booking/dev.vars`（下の「秘密の値の置き場所」）。git やチャットを通さず、安全な経路で移す | Mac と同じ（WSL2 のホームの下に置く） |
| Playwright の Chromium | `npm test` が最初に自動で入れる | Mac と同じ。起動しないときは、OS のライブラリを入れる（下の「確認」） |
| Codex（無くてもよい） | 使わない（`/pr-merge` の正しさの審査は、`docs/dev-process.md` の「審査の動かし方」の代わりで行う） | `/pr-merge` の正しさの審査を Codex（既定モデル）で行うときだけ。bwrap（apt の `bubblewrap`）と、実体が `~/.codex` の下に入る形で Codex を入れ、`CODEX_HOME` を付けずに `codex login` で ChatGPT のアカウントにログインする（API キーは使わない）。Codex は bwrap の中で動かし、作業ツリー（読み取りだけ）など決めた場所だけを見せる（`kit/codex-review.mjs`。#125・#156）。`~/.codex` から見せるのは Codex の実体とログインだけで、Codex 自身の sandbox は、読み取りだけで `~/.codex/auth.json` を読めなくした permission profile（Codex の beta の機能）にする（Codex の本体だけがログインを読める。profile はコマンドの引数で決め、作業ツリーの `.codex` などほかの設定は読ませない）。二重の守りとして、外の人が書いた文を読む審査（Dependabot の PR と、owner・member・collaborator 以外が書いた文のある Issue）は Codex で行わない。どれかが無いか、上限に当たったときは、同じ表の代わりで行う。Codex で作業するときは、審査役もこのスクリプトで動かす（`--agent`。#293） |

Node のコマンドは `src` の `.ts` を直接読みます（単体テスト、`npm run dev`、マイグレーションの生成）。`.nvmrc` の版を使ってください。22.18 未満（23 系は 23.6 未満）の Node では `.ts` を読めず、動きません。マージの前の確かめは、CI が `.nvmrc` の版で行います。

```bash
npm install
npm install --prefix app
```

```bash
npm run dev
```

`npm run dev`（`scripts/dev.mjs`）は、次の順に行います。

1. 実際の秘密の値のファイル（`~/.config/futsal-booking/dev.vars`。下の「秘密の値の置き場所」）がなければ `dev.vars.example` から作る（`BETTER_AUTH_SECRET` も自動で生成）。リポジトリの直下に秘密の値のファイル（`.dev.vars`・`.dev.vars.<env>`・`.env`・`.env.<env>`）があれば、起動せずに止まる
2. Mailpit のコンテナを起動する（`compose.yaml`。`MAIL_TRANSPORT=mailpit` のとき）
3. ローカル D1 にマイグレーションを適用する（適用済みなら何もしない）
4. 開く URL を表示し、秘密の値のファイルを `wrangler dev --env-file` で渡してアプリを起動する

秘密の値のファイルに、あとから増えた設定がないときや、メールが Mailpit に届かない設定（`console`）のときは、起動時に「⚠」で知らせます。`console` で `BASE_URL` が localhost でないときは、送信方法が off になり、メールでのログインの機能が出ないことを知らせます。表示に従って `~/.config/futsal-booking/dev.vars` を直し、起動し直してください。

- アプリ：http://localhost:8787
- 届いたメール（認証コード・新しい端末の通知など）：http://localhost:8025

#### 依存を変えるとき

人の承認は要りません（2026-12-25 に決定、#71）。変えたことと理由を、PR の説明に書きます。

1. `npm install --package-lock-only <パッケージ>`（消すときは `npm uninstall --package-lock-only <パッケージ>`）で、`package.json` と `package-lock.json` だけを変える。公開から 7 日たっていない版は選ばれない（`.npmrc` の `min-release-age`）。脆弱性を直すときは待たない（`npm audit fix --package-lock-only --min-release-age=0`）。どちらも Dependabot の PR と同じ
2. `node kit/npm-install.mjs` で入れる（直下とアプリの両方）。レジストリの URL・integrity・署名を確かめてから、許したスクリプトだけを動かす

アプリ（`app/`）の依存は、`app/` で `npx expo install <パッケージ>` を使って足す（Expo の SDK に合う版が選ばれる）。

直下と `app/` の `package.json` の `overrides` は、`minimatch` を、脆弱性を直した 11 に上げるもの（2026-12-28、#243）。使うのは、変異の計測（Stryker）と、Expo のコマンド（`@expo/fingerprint`）だけで、どちらもまだ 10 を求めている。11 以上を求める版に上げたら、その側の `overrides` を消す。Stryker が使う `typed-rest-client` は、2.3.1 が脆弱性のある `qs` 6.15.1 に固定しているので、直下の `package-lock.json` で 2.3.0 に下げてある。

#### インストール時のスクリプトで止まったとき

`package.json` の `allowScripts` に、許すとも断るとも書いていないパッケージがインストール時のスクリプト（`postinstall` など）を持つと、どのスクリプトも動かさずに止まります。`npm install`・`npm ci`（CI も）は `.npmrc` の `strict-allow-scripts=true`（npm の既定では、一覧を出すだけで動かすため。#160）で、`node kit/npm-install.mjs`（作業ツリーの準備と CI の check ジョブ）は、それ自身の確かめで止まります。`npm install <パッケージ>` は何も入れず、`package.json` も変えません。止まったら、次を行います（2026-12-14 に決定、#160）。

1. 出力の一覧（`<名前>@<版> (postinstall: …)`）を見て、そのスクリプトの中身を読み、動かしてよいかを判断する
2. `package.json` の `allowScripts` に手で書く。AI エージェントが書くときは、読んで分かったことを PR の Decisions に書く
   - 許す: `"<名前>@<版>": true`（版ごとに許す。版が変わればまた止まる）
   - 断る: `"<名前>": false`（スクリプトを動かさずに入れる）
   - どの版でも許す: `"<名前>": true`。版が頻繁に変わり、版の変更をほかで確かめるパッケージ（今は `workerd`。`wrangler` の更新のたびに版が上がる）だけに使う。その版の変更は、PR の審査で確かめる（Dependabot の PR では、マージ前の人の承認も。#369）
3. 止まったコマンドを、もう一度実行する

次のコマンドは、この確かめを通りません。最後のほかは、止めずにここで案内するだけです（依存を変えるコマンドは、確認も拒否もしないと人が決めたため。2026-12-25、#71）。

- `npm audit fix`・`npm uninstall`・`npm dedupe`・`npm prune`（npm 11.21.3）: 新しく入れるパッケージ（`node_modules` に足りないものを含む）のスクリプトを、載っていなくても動かします。`--package-lock-only` を付け、上の「依存を変えるとき」の 2 で入れます
- `npm install -g`: 使いません（プロジェクトの `.npmrc` を読まず、PR にも残らないため）
- `npm install-scripts approve`（`npm approve-scripts`。npm の出力が案内する）: 使いません。`node_modules` に入っているパッケージとしか照らさないので、止まって何も入らなかったパッケージには使えないためです
- `--dangerously-allow-all-scripts`: 使いません（止める仕組みを外すため。`permissions.deny` で拒否している）

#### 秘密の値の置き場所

実際の秘密の値（LINE・Google・SES などの鍵と `BETTER_AUTH_SECRET`）は、リポジトリの外の `~/.config/futsal-booking/dev.vars` に置きます。リポジトリの中（AI エージェントの作業ディレクトリ）に置くと、作業ディレクトリを走査する道具（検索、整形、secretlint など）がうっかり読んでしまうためです。同じユーザーで動くコードからは今も読めます（守りの限界は、下と `docs/dev-process.md` の「秘密の値とガードの設定を守っているものと、その限界」）。`npm run dev` はこのファイルを `--env-file` で渡すので、wrangler はリポジトリの直下の `.dev.vars` を読みません。

ほかの PC で使うときも、git やチャットを通さず、安全な経路で同じ場所に置きます。

wrangler は、このファイルの値の `$NAME`・`${NAME}` を展開し、`\$` を `$` にします。値に `$` が入っているときは `$` の前に `\` を付け（`\$`）、`\$` が入っているときは `\\$` と書きます。`npm run dev` は、wrangler が値を変える形の設定の名前を、値は出さずに起動時に「⚠」で知らせます。環境変数 `CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false` があると wrangler はこのファイルを渡さないので、`npm run dev` は起動しません。

見本の `dev.vars.example`（リポジトリの直下）には、秘密の値は入れません。Claude Code の permissions は `.dev.vars`・`.dev.vars.<env>` を読ませないよう `.dev.vars` で始まる名前を広く拒否しているので、見本はその外の名前にして、環境変数を足すときは AI エージェントが見本も直します（直し忘れは `test/dev-vars-example.test.ts` が `npm run check` で止める）。

Claude Code の permissions は、このファイル（`~/.config/futsal-booking/` の下）と、直下の `.dev.vars`・`.env` の類を読むことと、それを使う起動（`npm run dev`・`wrangler dev`）を拒否しています（`.claude/settings.json` の `deny`）。パスの文字列で判定するので、`~/.config` の全体を検索するコマンドなどには当たりません。また、`npm run dev` は秘密の値を `wrangler dev --env-file` で渡します。wrangler はこのファイルを dotenv として読み（`$NAME` を展開する）、wrangler 自身の環境変数にも読み込みます。そのため実行中は、wrangler と、wrangler が起動する workerd のプロセスの環境変数にも秘密の値が入り、同じユーザーなら `/proc/<pid>/environ` などから読めます（`dev:isolated`・e2e のダミーの設定も同じ読み方）。

#### iPhone など、同じネットワークの端末から開く

`npm run dev` はアプリを同じネットワーク（Wi-Fi・有線）の端末からも開けるように起動し、起動時に URL を表示します。

```text
  Mac      : http://localhost:8787
  iPhone 等: http://<Mac の名前>.local:8787
           : http://192.168.x.x:8787
```

iPhone の Safari で `.local` か IP アドレスの URL を開きます（`localhost` はその端末自身を指すため、iPhone では使えません）。`BASE_URL` は `http://localhost:8787` のままでかまいません。`BASE_URL` が localhost のとき（ローカル開発）に限り、LAN 内のアドレス（プライベート IP と `*.local`）で来たリクエストはそのアドレスを `BASE_URL` として扱います（`src/dev-origin.ts`。本番では働きません）。

WSL2 では、既定のネットワーク（NAT）のままだと、表示される IP アドレスは WSL の中のもので、`.local` の名前（Windows のコンピューター名）で開いても WSL まで転送されないので、iPhone からは届きません。WSL2 で iPhone から試すときは、Windows 側の `.wslconfig` で `networkingMode=mirrored` にする（Windows 11。Windows のファイアウォールの許可も要ることがあります）か、下の「パスキーを試す」の HTTPS のトンネルを使います。Mailpit（http://localhost:8025）とアプリの `localhost` は、Windows のブラウザからも開けます。

- メールのコードでのログイン・マイページなどは iPhone でもそのまま使えます。コードは Mac で http://localhost:8025 を開いて確認します（Mailpit はこの PC からだけ開けるようにしています）。
- **パスキー**は HTTPS か `localhost` でしか動かないため、iPhone の http では使えません。下の「パスキーを試す」のトンネルを使います。
- **LINE・Google** は、コールバック URL に LAN のアドレスを登録できないため、Mac の `localhost` で確かめます。
- 同じネットワークのほかの人からも開ける状態になります。公共の Wi-Fi などでは使わないでください。

メールは外部へは送られず、宛先が実在しないアドレスでも Mailpit の受信箱に届きます。料金はかかりません。Mailpit はアプリを止めても動き続けます。止めるときは次のコマンドを実行します（受信したメールは消えます）。

```bash
npm run mail:stop
```

LINE・Google は、`~/.config/futsal-booking/dev.vars` に実際のチャネル・クライアントを入れ、コールバック URL に `http://localhost:8787/api/auth/callback/line`（google）を登録すると試せます。

#### LINE の許可の取り消しを試す

LINE の解除と退会の前に、LINE の画面を通って、会員が LINE に出した許可を取り消します（`docs/data-retention.md`「退会」）。自動のテストは、LINE の代わりの応答で動かすので、公開の前に 1 回、人が本物の LINE で確かめます。LINE Developers に足す設定はありません（コールバック URL はログインと同じで、取り消しに要るチャネルアクセストークンは、チャネル ID とチャネルシークレットで、そのつど取ります）。

1. LINE で会員登録し、LINE アプリの「設定」→「アカウント」→「連動アプリ」に、このサービスが並ぶことを見ます。
2. マイページの LINE の「解除」から「LINEの画面へ進む」を押します。戻った画面に「LINEへの許可を取り消しました」と出て、「連動アプリ」から消えていることを確かめます。
3. 「解除する」を押し、マイページの LINE が「未登録」になることを確かめます。
4. LINE を登録し直し、退会でも 2 と同じに確かめてから、退会を終えます。

「許可を取り消せたかを確かめられませんでした」と出たら、ログに `line.revoke_failed` が残ります。チャネル ID とチャネルシークレットを確かめます。

#### Docker を使わない場合

```bash
npm run dev:nodocker
```

Mailpit を起動せず、認証コード・通知メールの本文をターミナルに出します（`BASE_URL` が localhost のときだけ有効。iPhone から開いた場合も同じくターミナルに出ます）。

#### 実際の秘密の値を使わずに動かす

```bash
npm run dev:isolated
```

実際の秘密の値（`~/.config/futsal-booking/dev.vars`）を読まず、ダミーの設定でアプリを起動します（OS が選ぶ空いているポートで、出力に URL を出します。保存先は `.wrangler/isolated`）。メールは送らず、認証コードはターミナルに出ます。LINE・Google はダミー値なので、ボタンは出ますがログインはできません。AI エージェントに動作を確かめさせるときは、こちらを使います。止めるときは `npm run dev:isolated -- --stop` です。

#### パスキーを試す

1. メールアドレスなどでログインし、マイページの「顔・指紋でログインできるようにする」で登録します。PC の Windows Hello（顔・指紋・PIN）や Mac の Touch ID がそのまま使えます。
2. ログアウトし、ログイン画面の「顔・指紋でログイン」を押します。

ログイン画面で QR コードが出るのは、その PC にこのサイトのパスキーがないときです。この QR はスマートフォンの標準カメラで読むもので、Google Authenticator などの認証アプリでは読めません（読むと失敗します）。また、`localhost` で作ったパスキーは `localhost` でしか使えません。スマートフォンで試すときは、HTTPS のトンネル（例：`cloudflared tunnel --url http://localhost:8787`）を使い、`~/.config/futsal-booking/dev.vars` の `BASE_URL` を発行された `https://…` の URL にしてアプリを起動し直します。トンネルの URL は起動のたびに変わり、変わると登録済みのパスキーは使えなくなります。

### 確認

```bash
npm test
```

最初に `npm run check`（下の表）を行い、そのあと別ポート（OS が選ぶ空いているポート）と別の保存先（`.wrangler/e2e`）で `wrangler dev` を起動し、`e2e/` の項目を順に確かめます。ふだんの `npm run dev` のデータには触れないので、起動したままでも実行できます。実際の秘密の値（`~/.config/futsal-booking/dev.vars`）は使わず、ダミーの設定で動かします。

項目のファイルを名指しすると、それだけを流します（`node scripts/e2e.mjs 24-booking.mjs`）。PR では、CI が全部を 4 台に分けて同時に流し（`.github/workflows/ci.yml` の `e2e-shard`）、合否を `e2e` ジョブにまとめます。

`npm run check` は次の順に確かめ、1 つでも失敗したら止まります。CI でも同じものが、1〜7 と 8 の 2 台に分かれて同時に動きます。コミット前と Stop フックでは `npm run check:fast` で 1〜3 と秘密情報の検査を行います。

| 順 | 確かめること | ツール・設定 |
| --- | --- | --- |
| 1 | 整形 | Biome（`biome.json`）。直すときは `npm run format` |
| 2 | lint（型情報を使うものを含む）と、お客さんの行を上書きで置き換える SQL（予約が消えるため） | oxlint（`.oxlintrc.json`）、`scripts/check-sql.mjs` |
| 3 | 型 | `tsc`（`tsconfig.json`、単体テストは `test/tsconfig.json`） |
| 4 | チェックの迂回（lint・型検査の抑止コメント） | `kit/check-bypass.mjs` |
| 5 | AI エージェント向けの文書（文字数の上限、実在しないパス、スキルとエージェントの frontmatter） | `kit/check-docs.mjs` |
| 6 | 使われていないファイル・export・依存 | knip（`knip.json`） |
| 7 | 開発の仕組みの単体テスト。飛ばした（skip・todo）テストがあっても失敗 | `npm run test:kit`（`test/kit/`）、`kit/node/no-skip.mjs` |
| 8 | アプリの単体テストと、`src/domain`・`src/usecases` のカバレッジ（行・分岐・関数のどれかが下限を下回ると失敗。テストが読み込まないファイルも数える）。飛ばしたテストがあっても失敗 | `npm run test:app`（`test/` の直下と `app/test/`。下限は `package.json`）、`kit/node/no-skip.mjs` |

単体テストを 1 つだけ動かすときは `node --test test/phone.test.ts` のようにファイルを指定します。

パスキーの確認に使う Chromium（Playwright）は、最初の1回だけ自動でダウンロードします（約300MB。保存先は `~/.cache/ms-playwright` で、ほかのプロジェクトと共有されます）。Linux で Chromium が起動しないときは、OS のライブラリが足りていません。エラーに表示されるコマンド（`sudo npx playwright install-deps chromium`）を一度だけ実行してください。

確認する項目は、`e2e/` のファイルの `step` の見出しです（`grep -A1 "await step(" e2e/*.mjs` で一覧できます）。`scripts/e2e.mjs` は、準備と共通の部品（`e2e/harness.mjs`・`e2e/helpers.mjs`）を読み込んでから、項目のファイルを番号の順に読みます。前のファイルの続きを確かめるファイルと、最後に流すファイルは `scripts/e2e-files.ts` に書きます。

### GitHub で `main` を守る設定（リポジトリごとに 1 回）

`main` の ruleset の定義は `.github/rulesets/main.json` です。このファイルを変えても GitHub の設定は変わらないので、人が端末で次を実行します（AI エージェントの `gh api` のファイル入力は、マージの関門が止める）。何を守るかと限界は `docs/dev-process.md` の「`main` を守っているものと、その限界」にあります。

```bash
# 作る
gh api -X POST repos/chero0603/futsal-booking/rulesets --input .github/rulesets/main.json
# 定義を変えたとき（ID は gh api repos/chero0603/futsal-booking/rulesets で見る）
gh api -X PUT repos/chero0603/futsal-booking/rulesets/<ID> --input .github/rulesets/main.json
```

`integration_id` の 15368 は GitHub Actions です。`ci`・`decisions`・`e2e` は、Actions が出した結果だけを認めます。

公開しているあいだは、secret scanning と push protection も有効にします。

```bash
gh api -X PATCH repos/chero0603/futsal-booking \
  -f 'security_and_analysis[secret_scanning][status]=enabled' \
  -f 'security_and_analysis[secret_scanning_push_protection][status]=enabled'
```

### worktree で並べて作業するとき

Issue ごとに別の作業ツリー（git の worktree）を作ると、複数の作業を同時に進められます。e2e と `npm run dev:isolated` は空いているポートを使うので、同時に動かしても取り合いません。worktree の作り方は 3 通りあり、どれでも同じ準備になります。

| 作り方 | 準備 |
| --- | --- |
| git だけ | `git worktree add <場所> -b <ブランチ> origin/main` のあと、その中で `node kit/worktree-setup.mjs` |
| Claude Code（`claude -w <名前>`、サブエージェントの worktree） | Claude Code が `.worktreeinclude` のファイルを写す。依存は、その中で `node kit/worktree-setup.mjs` で入れる |
| Orca | Orca のリポジトリの設定で、準備（Setup）のコマンドを `node kit/worktree-setup.mjs` にしておく（CLI からは変えられないので、人が Orca の画面で設定する） |

`node kit/worktree-setup.mjs` は、`.worktreeinclude` に挙げた git に入らないファイル（手元の設定 `.claude/settings.local.json`。gh の接続先が入っている）を元の作業ツリーから写し、依存を入れます。秘密の値のファイル（`.env`・`.dev.vars` で始まる名前）は、挙げてあっても写しません。Issue のブランチは `node kit/start-branch.mjs <ブランチ>` で作ります（worktree の、まだコミットの無い作業用のブランチは、名前を変えて使います）。

Mac でも開発の仕組みが動くことは、`.github/workflows/cross-platform.yml` が週 1 回と手動のときに確かめます（GitHub Actions の時間を多く数えるので、main への push では動かしません）。

### マイグレーションを足すとき

Better Auth の版・プラグインか `src/infra/schema.ts` を変えて、表の形が変わったら（足し忘れると `test/schema.test.ts` が落ちます）、`npm run migration:generate` で新しいマイグレーションを作ります。ローカルには `npm run dev` を起動し直すと、本番には `npm run deploy` で適用されます。
