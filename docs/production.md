# 本番環境に出す手順

本番環境に出す手順です。本番に届く操作は人だけが行います（索引は `README.md`）。公開前の確かめと費用の試算は `docs/release-check.md`、運用のメモ（最初のサービス管理者の招待、お問い合わせを受けたときなど）は `docs/operations.md` にあります。

## 本番環境に出す

Cloudflare にログインが要る本番の操作（D1 の作成、秘密の登録、デプロイ、`--remote` の操作）は人だけが行います。AI エージェントには、本番に届くコマンド（`npm run deploy`、`wrangler` のログイン・デプロイ・秘密・ログ・削除と巻き戻し、`cf` CLI など）と Cloudflare のプラグインの道具を、permissions と共通フックが拒否します（一覧は `.claude/settings.json` の `deny`。考え方は `docs/dev-process.md` の「ガードの目的」）。

- Cloudflare の認証情報は、AI エージェントが動く端末にふだんは置きません。ログインしているあいだは、AI エージェントと同じユーザーの権限で読めるためです。本番の操作の前に `npx wrangler login` し、終わったら必ず `npx wrangler logout` して、`npx wrangler whoami` で消えたことを確かめます
- Cloudflare（wrangler と、ブラウザのダッシュボード）にログインする前に、AI エージェント（Claude Code・Codex・Copilot）のセッションと、常駐する AI の作業（Orca の作業者、PR を見張る作業、Claude Code の `/loop` など）を終了しておきます。AI エージェントの作業に戻るのは、「7. ログアウトする」が終わってからです

以前に `wrangler login` したままの PC では、一度だけ、下の「7. ログアウトする」を行います。

初回だけ 1〜7 を行います。ログインしているあいだを短くするため、ログインが要らない 2（`wrangler.jsonc` の編集）と 4（外部サービスの設定）は、ログアウトしているあいだに行います。2回目からは、AI エージェントを終了してから、次の 2 つを行い、最後に「7. ログアウトする」をすべて行います（`npm run deploy` は D1 のマイグレーションを適用してからデプロイします。`wrangler login` の同意でブラウザのダッシュボードにもログインするので、7 の 1 も毎回行う）。

```bash
npx wrangler login
```

```bash
npm run deploy
```

`npm run deploy` は、最初に `node kit/deploy-check.mjs` で、手元に未コミットの変更が無く、最新の `origin/main` と同じで、そのコミットの `main` の ci（検査と単体テストのジョブと、各マージの検査・審査の記録を照合する audit ジョブ）が成功していることを確かめます。どれかが欠ければ、D1 のマイグレーションもデプロイも行わずに「デプロイを止めました」と出して止まります（#225）。直し方は次のとおりです。

| 止まった理由 | 直し方 |
| --- | --- |
| 未コミットの変更がある（未追跡のファイルも含む） | 本番に出す変更は PR にしてマージする。要らない変更は `git stash -u` などで片付ける |
| 手元が最新の `origin/main` と違う | `git switch main && git pull --ff-only` で最新にする |
| `main` の ci がまだ終わっていない | マージの直後の 2 分ほどは止まる。終わってから打ち直す |
| `main` の ci（ci か audit）が失敗した・無い | 打ち直しでは直らない。出力の URL で原因を確かめ、AI エージェントに直してもらう（`main` を直す PR をマージし、その ci の成功を待つ）。検査や審査の記録が無い PR を GitHub の画面でマージしたときと、画面で `main` に直接コミットしたときは、audit が失敗する |
| GitHub・origin を読めない | ネットワークと `gh auth status` を確かめる |

`npm run deploy` は、成功すると git の `deployed` タグを今のコミットに動かして origin に送り、AI エージェントはこのタグから `origin/main` までの差分で、デプロイが要るかを伝えます（`node kit/deploy-pending.mjs`。本番に出るファイルは `kit.config.json` の `deployPaths`）。

### 1. Cloudflare にログインし、D1 を作る

```bash
npx wrangler login
```

```bash
npx wrangler d1 create futsal-booking
```

続けて、アイコンの画像の置き場所（R2）を用意します（下の「アイコンの画像の置き場所」）。

最初の本番デプロイのあとは、当て済みのマイグレーション（`migrations/`）を変えません（当て直されず、本番と構造がずれるため）。変更は新しいファイルに書き、変えたら `npm run check` が止まる検査を戻します（#386 で外したもの）。

出力された `database_id` を控え、ログアウトします（「7. ログアウトする」）。`database_id` は、2 で `wrangler.jsonc` の `d1_databases` に貼ります。

#### アイコンの画像の置き場所

会員のアイコン（`docs/rules.md`「ユーザーネームとアイコン」）は Cloudflare R2 に置き、Cloudflare Images で 512×512 の WebP に作り直します。バケットが無いとデプロイが失敗するので、アイコンの機能を含む版を初めてデプロイする前に、次を行います（2 回目からは要りません）。

1. ダッシュボードの R2 で、R2 の利用を始める（支払い方法の登録が要る。無料枠の範囲なら請求は無い）
2. バケットを作る（名前は `wrangler.jsonc` の `r2_buckets` と同じ）

   ```bash
   npx wrangler r2 bucket create futsal-booking-icons
   ```

バケットは公開しません（公開の URL も独自ドメインも設定しない）。画像は Worker が `/icons/<キー>.webp` で配信します。Images の変換は、Worker の `images` の設定（`wrangler.jsonc`）だけで使え、ダッシュボードでの設定は要りません。

費用と無料枠（料金は変わることがあるので、契約の前に Cloudflare の料金のページで確かめる。下は 2026-12 に開発の時点で把握していた値で、未確認）:

| サービス | 無料の範囲（月） | 超えたとき |
| --- | --- | --- |
| R2 | 保存 10GB、書き込みなど 100 万回、読み出し 1,000 万回。外への転送は無料 | 保存 1GB あたり約 0.015 ドルなど。アイコン 1 つは数十 KB なので、会員 10 万人でも数 GB |
| Images（変換） | 5,000 件 | 無料のプランでは変換できなくなる（会員には時間をおくよう案内し、前のアイコンを残す）。有料のプランにすると 1,000 件あたり約 0.5 ドル |

登録は同じ会員で 1 日 20 回までに抑えています。無料枠を使い切ると、その月のアイコンの登録・変更ができなくなります（表示は続きます）。

### 2. `wrangler.jsonc` の `vars` を本番の値にする

| 名前 | 内容 |
| --- | --- |
| `APP_NAME` | 画面とメールに出すサービス名 |
| `BASE_URL` | 公開する URL の Origin（例 `https://member.example.jp`）。大文字や末尾の `/` は直して使う。パス・クエリ・`#` を付けると設定の誤り（下のとおり 500 になる） |
| `MAIL_TRANSPORT` | `ses`（Amazon SES）か `smtp`（レンタルサーバーのメールアカウントなど）。空にするとメール機能（メールでのログイン・通知）を止める。必要な値（SES は `SES_REGION` と鍵、SMTP は `SMTP_HOST`・`SMTP_PORT`・`SMTP_USER`・`SMTP_PASSWORD`）が欠けたときも止める。SMTP では、`MAIL_FROM` がアドレスだけの形でない（表示名つきなど）ときや、`SMTP_HOST` がホスト名の形でない（`https://` やポートつきなど）ときも止める |
| `PUSH_TRANSPORT` | スマホの通知（`docs/booking.md`）の送り方。`expo` なら Expo に頼む（鍵の準備は `docs/app.md`）。空（はじめの値）なら送らず、通知を受け取る設定のボタンもアプリに出ないので、アプリを公開するときに `expo` にして、下の「スマホの通知を、このアプリからしか送れないようにする」を行う。どちらでも、メールは届く |
| `MAIL_FROM` | 送信元アドレス（SES は認証済みのドメインのアドレス、SMTP は送るメールアカウントのアドレス）。SMTP では、差出人の名前に `APP_NAME` を付ける |
| `SES_REGION` | SES のリージョン（既定 `ap-northeast-1`）。`ses` のときだけ使う |
| `SMTP_HOST` | SMTP サーバーのホスト名（`smtp` のときだけ使う）。サーバーの証明書に載っている名前にする（下の「4. 外部サービスの設定」） |
| `SMTP_PORT` | `465`（最初から TLS）か `587`（STARTTLS）。ほかのポートでは送らない（25 番は Cloudflare が止めている。暗号化しないで送るのは、送り先がこの PC（`localhost`・`127.0.0.1`）のときだけ） |
| `TURNSTILE_SITE_KEY` | Turnstile を使う場合のサイトキー。空なら使わない |
| `AUTO_ERASE` | 使われていない、会員でないお客さん（6 か月）と会員（1 年。予告してから）、外れたスタッフ・使えない招待・停止した管理者（1 年）の情報を、自動で消すか。`count`（はじめの値）は人数を数えるだけ、`on` は消す、空は何もしない。ほかの値は空と同じ（下の「お客さんの情報の自動の削除」） |
| `SUPPORT_URL` | お問い合わせ先（`https:` のページか `mailto:` のアドレス）。マイページ・ログイン画面・案内のページなどに出す。空や、ほかの形（`http:`・`javascript:` など）なら出さない |
| `TERMS_URL`、`PRIVACY_URL` | 利用規約・プライバシーポリシーの URL。マイページと、ログイン画面の「ログインすると…に同意したものとみなします」に出す。空なら出さない |

ストアに申請する前に、`TERMS_URL`・`PRIVACY_URL`・`SUPPORT_URL` の 3 つを設定してデプロイします（原稿は[公開案内](public-guide.md)）。Google Play の「データ セーフティ」に書くアカウント削除の URL は、退会の案内（`<BASE_URL>/help/delete-account`）です。

1 の `database_id` とここで直した `wrangler.jsonc` は、AI エージェントに PR にしてもらい、マージして `main` の ci が成功してから 5 のデプロイに進みます（未コミットのままや `main` に無い変更では、デプロイの前の確かめが止める）。

`APP_NAME`・`BASE_URL`・`BETTER_AUTH_SECRET`（手順 3。32 文字以上）が無いか誤っていると、すべての画面がエラー（500）になり、ログに `config.invalid` が出ます（`src/config.ts`）。ほかの項目は、空や文字列以外の値なら設定なしとして扱います。

独自ドメインで公開する場合は、`wrangler.jsonc` に `"routes": [{ "pattern": "member.example.jp", "custom_domain": true }]` を足します。パスキーは `BASE_URL` のホスト名に結び付くため、公開後にドメインを変えると登録済みのパスキーが使えなくなります。

### 3. 秘密の値を登録する

4（外部サービスの設定。`wrangler login` は要らない）を先に済ませておき、3・5・6 は、改めて `npx wrangler login` してから続けて行います。6 が終わったら「7. ログアウトする」を行います。

次のコマンドを1つずつ実行し、聞かれたら値を入力します。使わない機能の値は登録しなくてかまいません（LINE を登録しなければ LINE のボタンは出ません）。

```bash
npx wrangler secret put BETTER_AUTH_SECRET
```

```bash
npx wrangler secret put LINE_CHANNEL_ID
```

```bash
npx wrangler secret put LINE_CHANNEL_SECRET
```

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
```

```bash
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

```bash
npx wrangler secret put SES_ACCESS_KEY_ID
```

```bash
npx wrangler secret put SES_SECRET_ACCESS_KEY
```

メールを SMTP で送るときは、SES の 2 つの代わりに次の 2 つを登録します（メールアカウントのユーザー名とパスワード）。

```bash
npx wrangler secret put SMTP_USER
```

```bash
npx wrangler secret put SMTP_PASSWORD
```

```bash
npx wrangler secret put TURNSTILE_SECRET_KEY
```

アプリを公開するときは、次も登録します（作り方と、前後に行うことは、下の「スマホの通知を、このアプリからしか送れないようにする」）。

```bash
npx wrangler secret put EXPO_ACCESS_TOKEN
```

`BETTER_AUTH_SECRET` は `openssl rand -base64 32` で作った新しい値（44 文字）にし、ローカルの値を使い回さないでください。変えると全員がログアウトされます。32 文字に足りないと、短い鍵は当て推量で割り出せるので、起動しません（すべての画面が 500 になり、ログに `config.invalid`。値も長さも出ない）。

登録した値は、後から読み出せません。前に登録した値の長さは、次のように、値を画面やログに出さずに確かめます（AI エージェントには頼まず、人が行う）。

1. 値の控え（パスワード管理のアプリなど）から、値をコピーします。ターミナルには貼り付けません。
2. `pbpaste | tr -d '\n' | wc -c` を実行します。出るのは文字数だけです。32 以上なら、そのままで使えます。
3. `pbcopy < /dev/null` で、クリップボードを空にします。

控えが無いか、32 に足りなければ、デプロイの前に、新しい値を登録し直します。`openssl rand -base64 32 | pbcopy` で作ってコピーし、画面に出さずに、上のコマンドに貼り付けます。控えを取ったら、3 を行います。

### 4. 外部サービスの設定

`wrangler login` は要りません。3 の前に済ませておきます（SES のサンドボックスの解除のように、審査を待つものがあるため）。Turnstile のサイトキーはブラウザの Cloudflare ダッシュボードで作るので、そのあいだも AI エージェントは止めておき、終わったらダッシュボードからログアウトします。

- **LINE Developers**：「LINEログイン」チャネルを作り、コールバック URL に `{BASE_URL}/api/auth/callback/line` を登録します。メールアドレスの取得権限の申請は不要です（理由は `docs/rules.md` の「設計書からの変更点」）。一般の会員が使えるよう、チャネルを「公開済み」にします。
- **Google Cloud**：OAuth クライアント（ウェブアプリケーション）を作り、承認済みのリダイレクト URI に `{BASE_URL}/api/auth/callback/google` を登録します。OAuth 同意画面を「本番環境」にします。
- **Amazon SES**（`MAIL_TRANSPORT=ses`）：送信元ドメインを認証（DKIM）し、サンドボックスを解除します。アクセスキーは `ses:SendEmail` だけを許可した IAM ユーザーで発行します。
- **XServer の SMTP**（初期設定は `MAIL_TRANSPORT=smtp`、`SMTP_PORT=465`）を使う場合は以下を確認します。
  1. 専用メールアカウントを作り、`MAIL_FROM` と手順 3 の `SMTP_USER` にそのメールアドレスを指定します。`SMTP_PASSWORD` は専用アカウントのパスワードです。ユーザーとパスワードは Secrets にだけ登録します。
  2. [サーバー情報のホスト名](https://www.xserver.ne.jp/manual/man_mail_setting.php)を `SMTP_HOST` に指定します。証明書の名前と一致することを確認します。ホストや送信元が未設定ならメール機能は無効です。
  3. [SMTP 認証のアクセス制限](https://www.xserver.ne.jp/manual/man_mail_smtpsecurity.php)を維持して試します。Workers の接続元によっては拒否されます。対象ドメインの他のメール利用者にも影響するので、一律に解除せず、安全に分離できない場合は別の送信経路を検討します。
  4. 公開前に管理者が検証用 Worker で、自分の宛先に画面から確認コードを送り、送信待ちのテスト通知も 1 分ごとの処理から送ります。TLS 接続後の AUTH PLAIN の成功、実受信、受信ヘッダーの SPF・DKIM・DMARC の判定を確認します。認証文字列や本文を記録せず、送信開始から SMTP の受付までと受信までを分けて測ります。遅延試験はダミーの SMTP で行い、タイムアウト時に送信処理がその場で再送しないことを確かめます。
  5. [送信数の目安](https://www.xserver.ne.jp/support/faq/service_mail_transmission_limit.php)は 1 時間 1,500 通、1 日 15,000 通です。契約条件を確認し、他用途・再送も含む直近 1 時間と 1 日の通数が各目安の 70% に達したら原因を調べます。送信量の増加、確認コードの遅延・不達、認証拒否が続く場合は専用の送信サービスへの移行を検討します。
- **Cloudflare Turnstile**（任意）：会員のメールアドレスでのログイン画面と、施設のスタッフ・サービス管理者のログイン画面のボット対策です。使うとその画面だけ外部の JavaScript を読み込みます。

### 5. デプロイ

[認証から独立した公開案内](public-guide.md)のリンク確認と「[公開前に Cloudflare の防御を確かめる](release-check.md#公開前に-cloudflare-の防御を確かめる)」の検証を済ませます。

```bash
npm run deploy
```

### 6. 本番で確かめる

LINE・Google・メールアドレスでそれぞれ会員登録・ログインできること、マイページでパスキーを登録できること、[LINE の許可を取り消せること](setup.md#line-の許可の取り消しを試す)を確かめます。ログは Cloudflare のダッシュボード（Workers & Pages → futsal-booking → Observability）で見られます。残るのは、失敗したときなどにアプリが出すログと、捕まえていない例外だけで、成功した要求は残りません（`docs/release-check.md`「1. Workers Logs に残る情報を調べる」）。

### 7. ログアウトする

本番の操作（6 を含む）が終わったら、Cloudflare の認証情報を、ブラウザと端末から消します。コマンドはリポジトリの直下で実行します（wrangler はそこの `.env` なども読むため）。

1. ブラウザの Cloudflare ダッシュボード（`wrangler login` の同意、Turnstile、ログを見るときに使った）からログアウトする。ダッシュボードでは本番のすべての操作ができ、ブラウザによっては同じユーザーの権限で Cookie を読めるため
2. wrangler からログアウトする

```bash
npx wrangler logout
```

3. ログインしたままのプロファイルが無いことを確かめる（`wrangler logout` が消すのは既定のプロファイルだけで、`CLOUDFLARE_AUTH_PROFILE` やディレクトリとの対応で、別の名前のプロファイルを使っていることがあるため）。残っていれば `npx wrangler auth delete <名前>` で消し、ディレクトリと対応させていたなら `npx wrangler auth deactivate <ディレクトリ>` で対応も外す

```bash
npx wrangler auth list
```

4. 認証されていないことを確かめる

```bash
npx wrangler whoami
```

3 の `auth list` に何も残っておらず、4 の `whoami` が「認証されていない」（`You are not authenticated`）と出れば、wrangler の認証情報は残っていません（`whoami` が見るのは今使っているプロファイルだけなので、3 と 4 の両方で確かめる）。WSL2 で、Windows 側（PowerShell など）でも `wrangler login` したことがあれば、Windows 側でも同じように確かめます（WSL2 から `/mnt/c/...` を通して読めるため）。すべて確かめてから、AI エージェントの作業に戻ります。

`whoami` がまだアカウントを表示するときや、誤りで終わるときは、消えるまで AI エージェントの作業に戻らず、次を確かめます。

- 環境変数か `.env` の類（`.env`・`.env.local`・`.env.<env>`・`.env.<env>.local`）に API トークン（`CLOUDFLARE_API_TOKEN`・`CLOUDFLARE_API_KEY` と `CLOUDFLARE_EMAIL`・旧い名前の `CF_API_TOKEN`・`CF_API_KEY`・`CF_EMAIL`）がある。`logout` はこれを消さず、トークンがあるあいだは保存済みのログインも消さない。ファイルなら消し、シェルの設定なら消して端末を開き直してから、もう一度 `logout` と `whoami` を行う
- `logout` がネットワークの誤りなどで途中で失敗した（画面に誤りが出る）。もう一度 `npx wrangler logout` する。何度やっても失敗するときは、`whoami` が表示する認証情報の場所（`Credentials are stored in: …`。Mac・WSL2 や設定で場所が違う）のファイルを人が消す。OS のキーチェーンに置く設定（`npx wrangler auth keyring`）なら、キーチェーンの wrangler の項目も消す。そのあと 3 と 4 で確かめる

## スマホの通知を、このアプリからしか送れないようにする

スマホの通知は、Expo に頼んで送ります。はじめの設定では、送り先の番号を知った人なら、だれでも、そのスマホに通知を送れます。Expo のアクセストークン（`EXPO_ACCESS_TOKEN`）を必須にすると、正しいトークンの無い要求を、Expo が断ります。アプリを公開する前に、人が 1 回だけ行います。

**順番を守ります。** 本番のアプリがトークンを付けて送る前に、Expo の画面で必須にすると、アプリからの通知もすべて断られて、止まります。メールは今までどおり届きますが、断られた通知は、後から送り直しません。

1. **トークンを作る**: [Expo の Access tokens の画面](https://expo.dev/settings/access-tokens)で、この用途だけのトークンを作ります。チャットや Issue に貼りません
   - 通知を送るだけの権限は、[Expo の文書](https://docs.expo.dev/accounts/programmatic-access/)に書かれていません。ふつうに作った個人のトークンでは、それを持つ人が、自分に代わって、自分のアカウントを操作できます
   - 漏れたときの害を小さくするため、ロボットのユーザー（robot user）を作り、いちばん弱い役割（Viewer）を付けて、そのトークンを使います。個人のトークンにするなら、「Limit access」で、役割とアカウントを絞ります
   - 通知を送るのに要る役割は、文書に書かれていません（未確認）。6 で届かなければ、[役割](https://docs.expo.dev/accounts/account-types/#manage-access)を 1 つずつ強くします
2. **本番に登録する**: `npx wrangler login` して、上の「3. 秘密の値を登録する」のコマンドで、`EXPO_ACCESS_TOKEN` に入れます
3. **デプロイする**: `PUSH_TRANSPORT` が `expo` になっていることを確かめて、`npm run deploy` を行います
4. **通知が届くことを見る**: アプリのマイページで受け取る設定にしてから、ブラウザで施設のスタッフとしてログインし、その会員の予約を直します。届かなければ、[アプリの手順](app.md#うまくいかないとき)の「通知が届かない」を見て、直してから進みます。ここで届いても、トークンが正しいとは限りません（必須にする前に、Expo が誤ったトークンを断るかは、文書に書かれていない。未確認）
5. **Expo の画面で必須にする**: 1 と同じ画面で、通知を送るのにアクセストークンが要る設定（enhanced push security）を入れます。この設定が、同じアカウントのほかのアプリにも効くかは、文書に書かれていません（未確認）
6. **もう一度、届くことを見る**: 4 と同じに確かめます。届かず、ログに `notification.push_failed` が出ていれば、すぐに 5 の設定を外し（通知は、トークンが無くても届くようになる）、トークンを入れ直すか（2）、役割を強くして（1）から、5 をやり直します。`push.read_failed` なら、送り先のスマホを D1 から読めなかっただけで、トークンのせいではないので、5 の設定はそのままで、もう一度確かめます

終わったら、「7. ログアウトする」を行い、Expo の画面からもログアウトします。

以上の Expo の動きは、[通知の文書](https://docs.expo.dev/push-notifications/sending-notifications/#additional-security)と[トークンの文書](https://docs.expo.dev/accounts/programmatic-access/)で 2026-12-28 に確かめたものです。実際のトークンでは、まだ試していません。

### トークンが漏れたとき

漏れたトークンでは、通知のほかに、その役割でできることもできます。次の順で、すぐに取り替えます。1 から 3 が終わるまでの通知は、断られて止まります（メールは届く）。

1. Expo の Access tokens の画面で、漏れたトークンを消します。必須の設定は、外しません（外すと、番号を知った人が送れるようになる）
2. 上の 1 と同じに、新しいトークンを作ります
3. `npx wrangler login` して、`npx wrangler secret put EXPO_ACCESS_TOKEN` で入れ直します。[登録するとすぐに本番で使われる](https://developers.cloudflare.com/workers/configuration/secrets/)ので、デプロイは要りません
4. 上の 4 と同じに、通知が届くことを見て、「7. ログアウトする」を行います

## お客さんの情報の自動の削除

毎日 3:23（日本時間）に、6 か月使っていない、会員でないお客さんの情報と、1 年たった、外れたスタッフ・使えない招待・停止した管理者の情報を消します。335 日使っていない会員には、メールで予告し、30 日たっても使われなければ消します（決まりは `docs/data-retention.md`）。消した情報は、元に戻せません。

| `AUTO_ERASE` | 動き |
| --- | --- |
| 空 | 何もしない |
| `count` | 消える人を数え、診断ログの `customer.erase_counted`（お客さん）・`staff.erase_counted`（スタッフ）・`invitation.erase_counted`（招待）・`admin.erase_counted`（管理者）に数を出す。予告する会員の人数は、`member.notice_counted` に出す。だれにも予告せず、だれも消さない |
| `on` | お客さんを 1 晩に 200 人まで消し、`customer.erased` に人数を出す。会員は、1 日に 100 人まで予告し（`member.noticed`）、100 人まで消す（`member.erased`）。メールを送らない設定の間は、会員には何もしない。スタッフ・招待・管理者は、それぞれ 50 件まで消し、`staff.erased`・`invitation.erased`・`admin.erased` に数を出す |

どれも、ログには人数だけが出て、だれもいない日は何も出ません。失敗すると `customer.erase_failed`（会員は `member.sweep_failed`、スタッフ・招待・管理者は `staff.erase_failed`）が出て、次の日にやり直します。

### 消す設定にする

1. `count` のまま、ログの人数を見ます。はじめに消える人が出るのは、早くて公開の 6 か月後、会員に予告するのは 335 日後です。思ったより多ければ、`on` にせずに調べます。スタッフ・招待・管理者は、早くて公開の 1 年後です。管理者の数が、管理画面（`/admin/admins`）の「停止中」と「登録の期限切れ」の人数を超えていないことも見ます。会員への予告が届くように、自分のアドレスに、確認コードのメールが届くことも確かめます
2. 施設に、いつから消えるかと、残したい人はお客さんの一覧の「30 日以内に消える」から書き出せることを知らせます
3. **値を変える**: ログインの前に、AI エージェントに `AUTO_ERASE` を `on` にする PR を頼み、マージして `main` の ci の成功を待ちます
4. **デプロイする**: AI エージェントを終了してから、`npx wrangler login` します。`npx wrangler d1 time-travel info futsal-booking` で、いまの状態に戻すための印（bookmark）を控え、`npm run deploy` をして、「7. ログアウトする」を行います。戻せるのは、無料のプランで 7 日、有料のプランで 30 日の間です
5. 次の朝、ログの人数を見ます。おかしければ、次の 3:23 までに、3 と 4 と同じ順で、空にしてデプロイします。消えるのは 1 晩に、お客さんは 200 人、会員は 100 人、ほかはそれぞれ 50 件までです
6. **はじめて会員が消える日の前に**: 会員が消えるのは、`member.noticed` がはじめて出た日の 31 日後からです。その前の日に、4 と同じ順で、戻すための印を控えます（デプロイは要りません）

### データベースを控えから戻す

D1 を前の状態に戻すと（[Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)）、その後に消した人の情報も戻ります。次の順で、もう一度消します。5 が終わるまでは、戻った人にもお知らせのメールが届くことがあるので、続けて行います。

1. **自動の削除を止める**: 上の「消す設定にする」の 3 と 4 と同じ順で、`AUTO_ERASE` を空にしてデプロイします。ログアウトはせず、続けて 2 に進みます。AI エージェントを動かすのは、ログアウトしてからです
2. **いまの状態を控える**: ホームに `kept.sql` ができます。入るのは、番号・控えた時刻・役割や停止の状態と、この 31 日に登録したか、登録の内容が変わった会員の、いまのアドレス・電話番号・停止の理由と、スタッフがアドレスを直したお客さんの、いまのアドレスです。流す SQL は `scripts/restore/` にあり、することは各ファイルの先頭に書いてあります（確かめるのは `test/restore-db.test.ts`）

```bash
npx wrangler d1 execute futsal-booking --remote --file=scripts/restore/1-keep.sql
npx wrangler d1 export futsal-booking --remote --table=kept --output="$HOME/kept.sql"
```

3. **戻す**: 時刻は、戻したい時点です。出力に出る、戻す前の印（bookmark）を控えます。まちがえたら、その印に戻して、6 を行います。戻した時点より後にデプロイしていたら、`npm run deploy` で、マイグレーションを当て直します

```bash
npx wrangler d1 time-travel restore futsal-booking --timestamp=2027-01-01T03:00:00+09:00
```

4. **取り消したものを、もう一度取り消す**: 戻すと、無効にしたログインや招待、外したスタッフも生き返るので、控えを入れて、いまの状態に合わせます。全員がログアウトし、使われていない招待と、予約の共有のリンクは、すべて無効になります。1 年使っていない会員への予告（`leaveNotice`）も、すべて消します（古い予告で、会員を消さないため）。要るものは、送り直し・共有し直しです。`2-cut.sql` と `3-gone.sql` は、1 回だけ流します（2 回目は誤りになって、何も変わらない）

```bash
npx wrangler d1 execute futsal-booking --remote --file="$HOME/kept.sql"
npx wrangler d1 execute futsal-booking --remote --file=scripts/restore/2-cut.sql
npx wrangler d1 execute futsal-booking --remote --file=scripts/restore/3-gone.sql
npx wrangler d1 execute futsal-booking --remote --file=scripts/restore/4-sync.sql
```

5. **控えに無い人を消す**: 消す人の一覧（`goneList`）を見ます。控えた後に登録した人は入りません

```bash
npx wrangler d1 execute futsal-booking --remote --command "SELECT * FROM goneList"
```

   - `merged` が 1 の人は、1 人にまとまって消えた人なので、消えません。予約（`coming`）は取り消さず、施設に、もう一度まとめてもらいます
   - `merged` が 0 で、`coming`（これからの予約の数）が 1 以上の人は、退会などのときに、予約を取り消しています。施設に、台帳で取り消してもらいます。取り消すまでは、次の文でも消えません
   - まちがって消した人を戻すために戻したのなら、その人を外します（外さないと、もう一度消える）。会員なら、`userId` と `id` の両方です。外す文は、`DELETE FROM gone WHERE id = '<番号>'` です

   見終えたら、消します。戻した後にログインし直した会員と、予約や申し込みを入れた人は、消えません。最後の文（`leftOver`）が何も出さなくなるまで、残ったものを直して、3 つの文を流し直します（戻した後に本人やスタッフが変えたものは、流し直しても変わらない）。残すと決めたものは、そのままで構いません。待つあいだは、「7. ログアウトする」を行います

```bash
npx wrangler d1 execute futsal-booking --remote --file=scripts/restore/5-erase.sql
npx wrangler d1 execute futsal-booking --remote --file=scripts/restore/4-sync.sql
npx wrangler d1 execute futsal-booking --remote --command "SELECT * FROM leftOver"
```

   - 会員のアドレスか電話番号: いまのものを、消さずに残した会員が使っているので、外してあります。本人に確かめて、アドレスは管理画面で、電話番号は本人の画面で入れ直します
   - お客さんのアドレス: いまのものを、同じ施設の、消さずに残したお客さんが使っているので、外してあります。施設に、台帳で直してもらいます
   - まとめた先の人がいないお客さん（`merged` が 2）: まとめた先の人も、もういません。退会したのか、会員にまとまったのかが分からないので、施設に聞きます。消すなら `UPDATE gone SET merged = 0 WHERE id = '<番号>'`、残すなら上の外す文です
   - 入れない管理者: 招待の途中か、パスキーをやり直した人です。管理画面で招待し直すか、招待を取り消します。だれも入れなければ、`docs/operations.md`「管理者が全員入れなくなったとき」を行います
   - 前の代表者が残る施設: いまの代表者が、戻した時点より後に参加しています。管理画面で代表者を招待し直し、その人に、前の代表者を外してもらいます

   施設には、戻した時点より後の操作（予約・取り消し・お客さんの情報・設定）が消えたことを知らせます

6. **片付ける**: 控えを、D1 とこの PC から消し、「7. ログアウトする」を行います

```bash
npx wrangler d1 execute futsal-booking --remote --file=scripts/restore/6-clean.sql
rm "$HOME/kept.sql"
```

7. **元の値に戻す**: 「消す設定にする」の 3 と 4 と同じ順で、`AUTO_ERASE` を `count` にしてデプロイします。次の朝の人数を見てから、同じ順で、元の値に戻します
