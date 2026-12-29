# アプリ（iPhone・Android）

お客さんの画面を、スマホのアプリで使えるようにしたものです。ストアには、まだ出していません。手元の実機で動かす開発用のアプリの名前と ID は、仮のものです。

## 作り

画面・文言・予約の決まりは、Web（`src/`）だけにあります。アプリ（`app/`）は、つなぎ先のサーバーの画面を 4 つのタブ（参加する・コート・予約・マイページ）に映し、スマホ側の動き（タブ、戻る、通信できないときの画面、ほかのアプリで開くもの、カレンダーと共有の画面、店頭の QR を読むカメラ）だけを受け持ちます。Expo（React Native）と `react-native-webview` で作っています。

| 直すもの | 直す所 | アプリに出すには |
| --- | --- | --- |
| 画面・文言・予約の決まり | `src/`。アプリの中だけ変えるときは、`inApp(c)`（`src/http/in-app.ts`） | サーバーに出すだけ |
| タブ、戻る、外で開くもの、カレンダーと共有、QR を読むカメラ | `app/src/` | 開発用のアプリでは、PC の `npx expo start` から自動で入れ替わる |
| 名前、ID、許可の文、ネイティブの部品 | 名前と ID は、開発用が `app/store.ts`、ストア用が `app/eas.json`。ほかは `app/app.config.ts`、`app/package.json` | 作り直して、入れ直す |

- **サーバーからの見分け方**: アプリは、User-Agent の最後に `FutsalApp/<版> (<タブのはじめの画面のパス>)` を付けます（`app/src/server.ts` の `appName`）。ログアウトの後などに、ほかのタブの画面を出さないためです（`src/http/in-app.ts` の `tabHome`）。権限の判断には使いません（使う所は `docs/security.md`）
- **画面からアプリへの知らせと頼み**: `src/client/app.client.js` と、開いた画面のアドレスと、使っている人の印（下の「ログインが切れたとき」）を知らせる `opened.client.js` が送り、`app/src/bridge.ts` が読みます。印は、画面を読み終わる前と、フォームを送った結果の画面でも、`app.client.js` が送ります。読むのは、つなぎ先の画面からの、決まった形のものだけです。スマホの機能を使うボタンには、頼みの中身を `data-app` に書きます
- **読み直し**: ほかのタブで予約やログインなどを終えた後と、日付（日本時間）が変わってからアプリに戻るか、ほかのタブから移ったときは、前に出した画面を読み直します（前の日の画面には、当日の受付の入口が無いため。同じタブを見続けている間は、日付が変わっても、そのまま）。打ちかけの画面は、次に開くまで待ちます（`app/src/stale.ts`）。読み直す前に、サーバーに届くかを 5 秒まで確かめます。届かないか、その間に打つか、ほかの画面へ進んだら、前に出した画面を残し、次に開いたときにまた試します。リンクを押して、次の画面を待つ間（10 秒まで）も読み直しません
- **ログアウトの後**: ログアウト・退会・会員登録の取り消しなどで本人でなくなったら、4 つのタブとも、打ちかけでも圏外でも、WebView を作り直して、戻る履歴ごと捨てます。読み直すだけでは、iPhone で画面の端からなぞって戻ると、前の人の画面の絵が見えるためです。退会を断られ、結果の画面が本人のままなら、捨てません
- **ログインが切れたとき**: 期限が切れるか、ほかの端末からログアウトされたことは、次に開いた画面で、読み終わる前に分かります（フォームを送って分かったときも同じ）。画面は、使っている人の印（だれかは読めない。だれも本人を確かめていなければ空。`src/http/opened-by.ts` の `appMarks`）を知らせ、アプリは、タブごとに、出ている画面と戻る履歴に残っている人をすべて覚え、最後に本人を確かめた人と比べます（読み終わる前にほかの画面へ進んでも、後から前の人の画面が届いても、覚える。戻る履歴ごと捨てるまで、忘れない）。だれもいなくなったら、前の人の画面と、そこへ戻る履歴を隠します。別の人がログインしたら、前の人の画面が残っているタブを、ログアウトの後と同じように捨て、同じ人なら、隠すのをやめるだけです（打ちかけの画面に戻れる）。登録なしで使い始めた人は、会員になっても、その後でアドレスを変えても、同じ人です。会員登録をせずに予約する人の確認（1 時間）が切れたときも同じです
- **依存**: `app/` は、直下とは別の `package.json` を持ちます。直下の依存は増えません。検査は、直下の `npm run check` に入っています
- **通知**: いつ、だれに、何を送るかは、サーバーが決めます（`src/infra/notification-outbox.ts`、`src/domain/push.ts`）。アプリは、スマホの許可を求めて、送り先の番号を画面に渡し（`app/src/push.ts`）、通知を押したときに、その画面をタブに開きます（`app/src/app/_layout.tsx`。アプリを閉じていたときは `app/src/app/+native-intent.ts`。開ける画面は `app/src/links.ts` の `linkOf`）。番号を取ると、`expo-notifications` は、受け取るのをやめても、アプリを開くたびに、要れば番号を Expo に送り直します。そこで、画面が、このスマホで受け取る設定かを知らせ（`src/http/push.ts`。ログインしていなければ、受け取らない）、受け取らなければ、アプリが送り直しを止めます（`app/src/push-token.ts` の `keepResending`）
- **現在地**: 「いまいる場所」を押したときだけ調べます。iPhone は、画面のブラウザ（WebView）が調べます。Android は、アプリが「おおよその位置情報」の許可で調べ（`app/src/location.ts`）、約 1km に丸めて（`app/src/place.ts`）、画面に渡します。Android の WebView は「正確な位置情報」の許可が無いと調べないので、アプリが、つなぎ先の画面の `navigator.geolocation` を置き換えます（`app/src/bridge.ts` の `askLocation`。画面とサーバーは、違いを知らない）

## つなぎ先

`app/.env.local`（git に入らない）に書きます。変えたら、`npx expo start` を起動し直します。

| 名前 | 値 |
| --- | --- |
| `EXPO_PUBLIC_SERVER_URL` | サーバーのアドレス。無ければ `http://localhost:8787`。http は、開発用のアプリだけで使える |
| `EAS_BUILD_PROJECT_ID` | Expo のプロジェクトの ID（Expo のクラウドで、Android のアプリかストア用のアプリを作る人だけ） |

## Android で動かす（USB でつなぐ）

PC（Mac か WSL2）に `adb` が要ります。WSL2 では、Windows に [SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools) を入れ、下の `adb` を `adb.exe` に読み替えます。

1. アプリを、Expo のクラウドで作ります（最初と、ネイティブの部品を変えたとき。[Expo](https://expo.dev/signup) の無料のアカウントが要る）。`app/` のファイルだけが、Expo に送られます

   ```bash
   cd app
   npm ci
   npm run eas -- login
   npm run eas -- init
   npm run eas -- build --platform android --profile development
   ```

   `init` は、プロジェクトの ID を出してから「設定に書けない」という誤りで終わります（ID をリポジトリに残さないため）。その ID を `app/.env.local` に `EAS_BUILD_PROJECT_ID=<ID>` と書いてから、`build` に進みます。

2. スマホの「開発者向けオプション」で USB デバッグをオンにし、つないで入れます

   ```bash
   adb install <できた APK>     # WSL2: adb.exe install "$(wslpath -w <できた APK>)"
   adb reverse tcp:8081 tcp:8081
   adb reverse tcp:8787 tcp:8787
   ```

   `adb reverse` は、スマホの `localhost` を PC につなぐものです。ケーブルを抜くと消えるので、つなぎ直したらもう一度行います。

3. リポジトリの直下で、サーバーを起動します（`npm run dev`。ダミーの設定で試すなら `PORT=8787 npm run dev:isolated`）
4. 別の端末で `cd app && npx expo start --localhost` を起動し、スマホのアプリを開いて、`http://localhost:8081` を入れます（2 回目からは一覧に出る）

## Android で通知を受け取る

Google の Firebase と Expo に、人が 1 回だけ設定します。しなくても、通知のほかは動きます（通知のボタンを押すと「通知を受け取れるようにできませんでした」と出る）。

1. [Firebase](https://console.firebase.google.com/) でプロジェクトを作り、Android アプリ `com.example.futsalbooking.poc` を足して、受け取ったファイルを `app/google-services.json` に置き（git に入らない）、Expo に預けます

   ```bash
   cd app
   npm run eas -- env:set development --name GOOGLE_SERVICES_JSON --type file --value ./google-services.json --visibility secret
   ```

2. Firebase の「プロジェクトの設定」の「サービス アカウント」で、秘密鍵（JSON）を作り、リポジトリの外に保存します。`npm run eas -- credentials` で、Android、Google Service Account、「Manage your Google Service Account Key for Push Notifications (FCM V1)」、「Set up a Google Service Account Key for Push Notifications (FCM V1)」の順に選び、「Path to Google Service Account file」に、そのファイルの場所を入れます。登録したら、手元のファイルは消します
3. 「Android で動かす」の 1 の `build` をもう一度行って、入れ直します

手元のサーバーから送るには、秘密の値のファイル（`docs/setup.md`「秘密の値の置き場所」）に `PUSH_TRANSPORT=expo` と書いて、`npm run dev` を起動し直します（Expo の画面でアクセストークンを必須にしていれば、`EXPO_ACCESS_TOKEN` も書く。本番と同じトークンは使わない）。アプリのマイページで受け取る設定にしてから、ブラウザで施設のスタッフとしてログインし、その会員の予約を直すと届きます。見本の値の `console` と、`npm run dev:isolated` では、送らずに、ターミナルに `[push]` の行だけが出ます。

iPhone で通知を受け取れるのは、ストア用のアプリ（下の「ストア用のアプリを作る」）だけです。無料の Apple ID では、通知の入ったアプリを入れられないためです。開発用のアプリで通知のボタンを押すと、「このアプリでは、通知を受け取れません」と出ます。

## iPhone で動かす（Mac でつなぐ）

Mac に Xcode（26.4 以上）を入れ、Xcode の設定で Apple ID を足します（無料のものでよい）。iPhone（iOS 16.4 以上）は、USB でつないで信頼し、「設定 → プライバシーとセキュリティ → デベロッパモード」をオンにします。

1. リポジトリの直下で `npm run dev` を起動し、出てきた「iPhone 等」のアドレスを `app/.env.local` に `EXPO_PUBLIC_SERVER_URL=http://<Mac の名前>.local:8787` と書きます。iPhone と Mac は、同じ Wi-Fi につなぎます
2. アプリを作って入れます（最初と、ネイティブの部品を変えたとき）

   ```bash
   cd app
   npm ci
   npx expo run:ios --device
   ```

   署名の証明書が無いと言われたら、`npx expo prebuild --platform ios` の後、`app/ios/app.xcworkspace` を Xcode で開き、「Signing & Capabilities」の Team で自分の Personal Team を選んで、もう一度行います。証明書が「無効」のままなら、Mac の「キーチェーンアクセス」で「Apple Worldwide Developer Relations Certification Authority」（Apple の中間証明書）を見ます。期限の切れたものしか無ければ、[Apple のページ](https://www.apple.com/certificateauthority/)の「Worldwide Developer Relations - G3」を開いて入れます。

3. iPhone の「設定 → 一般 → VPN とデバイス管理」で、自分の Apple ID を信頼してから開きます。信頼する前は、2 のコマンドが、アプリを入れた後、起動の失敗で終わりますが、作り直しは要りません（4 から続ける）
4. 次からは、`cd app && npx expo start`（`--localhost` は付けない）でつながります

無料の Apple ID で入れたアプリは、7 日で開けなくなります。2 をもう一度行います。

## ストア用のアプリを作る

ストア用は、名前と ID の違う、別のアプリです。iPhone の通知が入り、開発用のパソコンにつなぐための許可は入りません（`app/app.config.ts`）。

1. 次のものを置いて、git に入れます。どれも、アプリを持つ人に見える値です

   | 用意するもの | 置く所 |
   | --- | --- |
   | アプリの正式な名前 | `app/eas.json` の `production` の `env` に、`STORE_APP_NAME` |
   | 正式な ID（iPhone と Android で同じ。公開した後は変えられない。持っているドメインを逆に並べ、英字で始まる英数字だけを「.」でつなぐ。`-` は Android で、`_` は iPhone で使えない） | 同じ所に、`STORE_APP_ID` |
   | 本番のサーバーの https のアドレス | 同じ所に、`EXPO_PUBLIC_SERVER_URL` |
   | 背景の色（`#0b5d3b` のように、`#` と 6 桁）。起動画面と、Android のアイコンの背景になる | 同じ所に、`STORE_COLOR` |
   | アイコン（1024x1024 の PNG。背景まで塗り、角丸と透過は付けない。透けた所は、iPhone で白くなる。角は丸く切られるので、絵は角に置かない） | `app/` の `assets/icon.png` |
   | 絵だけの画像（1024x1024 の PNG。背景は透過）。背景の色の上に置いて、起動画面と、Android のアイコンにする | `app/` の `assets/logo.png` |

   `logo.png` の絵は、端まで描けます。Android はアイコンと起動画面を丸などに切りますが、四隅まで残る大きさに縮めて置くためです（`app/app.config.ts`）。余白を付けると、その分だけ小さく出ます。背景の色を `icon.png` の背景とそろえると、iPhone と Android で同じ見た目になります

2. 「Android で動かす」の 1 を、`init` で出た Expo のプロジェクトの ID を `app/.env.local` に書くところまで行います（iPhone だけのときも同じ。前に行っていれば、その ID を使う）。`build` は行いません
3. 通知の鍵を Expo に預けます。`npm run eas -- credentials` で、`production` を選びます
   - iPhone（Apple Developer Program の登録が要る）: 「Push Notifications: Manage your Apple Push Notifications Key」、「Set up your project to use Push Notifications」の順に選びます
   - Android: 「Android で通知を受け取る」の 1 と 2 を、正式な ID のアプリで行います。1 の `development` は `production` に読み替えます
4. Android だけは、先に Google Play Console でアプリを作り、ストアに上げるための鍵を Expo に預けます（画面の写真は [Expo の手順](https://expo.fyi/creating-google-service-account)）
   - 鍵を作る: [Google Cloud](https://console.cloud.google.com/) で、Firebase で作ったプロジェクトを選び、[Google Play Android Developer API](https://console.cloud.google.com/apis/library/androidpublisher.googleapis.com) を有効にします。「IAM と管理」の「サービス アカウント」で新しいアカウントを作り（ロールは付けない）、「鍵を管理」で JSON の鍵を作って、リポジトリの外に保存します
   - 権限を付ける: Google Play Console の「ユーザーと権限」の「新しいユーザーを招待」に、作ったアカウントのメールアドレスを入れます。「アプリの権限」でこのアプリだけを選び、次の 6 つを付けます。管理者、売上、注文、レビューへの返信の権限は付けません
     - アプリ情報の閲覧（読み取り専用）
     - 未公開のアプリの編集、削除
     - 製品版としてのリリース、デバイスの除外、Play アプリ署名の使用
     - テストトラックへのアプリのリリース
     - テストトラックの管理、テスターリストの編集
     - ストアでの表示の管理
   - 預ける: `npm run eas -- credentials` の「Google Service Account」、「Manage your Google Service Account Key for Play Store Submissions」で、鍵のファイルの場所を入れます。登録したら、手元のファイルは消します
5. 本番のサーバーの `PUSH_TRANSPORT` を `expo` にして、デプロイします（`docs/production.md`。アプリを公開する前に、同じ文書の「スマホの通知を、このアプリからしか送れないようにする」も行う）。空のままだと、通知を受け取る設定のボタンが、アプリに出ません
6. 作って、上げます。iPhone は TestFlight に、Android は内部テストに上がります（お客さんには、まだ出ない）。App Store Connect のアプリは、はじめて上げるときに、日本語を主言語にして自動で作られます

   ```bash
   npm run store -- --platform ios --auto-submit
   npm run store -- --platform android --auto-submit
   ```

- 1 のものが足りないか、仮の値（`com.example` で始まる ID、開発用と同じ名前）か、片方の OS で使えない ID か、大きさの違う画像か、透けた所のある `icon.png` か、透けた所の無い `logo.png` だと、作る前に止まり、用意するものが出ます。`npm run eas -- build --profile production` でも止まりますが、eas-cli は理由を出しません
- 上げるだけの `npm run eas -- submit` は使いません。`app/eas.json` の `env` を読まず、開発用の ID で上げようとするためです
- 申請のたびに上げる番号（`buildNumber`・`versionCode`）は、Expo が持ち、作るたびに 1 つ上がります。お客さんに見える版は、`app/app.config.ts` の `version` を手で上げます
- 上げた後に、Apple から `ITMS-90683` のメール（許可の文が無い）が届いたら、名指しされた文を `app/app.config.ts` に足して、作り直します。アプリが使わなくても、部品が許可を求める API を含むと、文を求められることがあるためです（[Apple の文書](https://developer.apple.com/documentation/uikit/requesting-access-to-protected-resources)）。カレンダー・リマインダー・マイクの文は、アプリが許可を求めないので入れていません（`calendarPermission`・`remindersPermission`・`microphonePermission` の `false`）
- 設定を変えたら、できるアプリの中身を、`app/` の写しで確かめます（`app/` で作ると、次に入れる開発用のアプリまで、ストア用の中身になる）

   ```bash
   # app/ で。D は写し。画像がまだ無ければ、仮のものを置く
   D=$(mktemp -d) && cp -R app.config.ts store.ts package.json src assets "$D" && ln -s "$PWD/node_modules" "$D/node_modules" && cd "$D"
   [ -f assets/logo.png ] || sips -z 1024 1024 assets/notification.png --out assets/logo.png
   # icon.png は、透けていると作れないので、JPEG を通す
   [ -f assets/icon.png ] || { sips -s format jpeg assets/logo.png --out icon.jpg && sips -s format png icon.jpg --out assets/icon.png; }
   APP_VARIANT=production STORE_APP_NAME=みほん STORE_APP_ID=jp.co.example.futsal STORE_COLOR=#0b5d3b EXPO_PUBLIC_SERVER_URL=https://example.com npx expo prebuild --no-install
   plutil -p ios/*/Info.plist | grep -E 'UsageDescription|Bonjour|NonExempt'
   plutil -extract NSAppTransportSecurity xml1 -o - ios/*/Info.plist
   plutil -extract CFBundleURLTypes json -o - ios/*/Info.plist; echo
   grep android:scheme android/app/src/main/AndroidManifest.xml
   grep -rn usesCleartextTraffic android/app/src/main
   open ios/*/Images.xcassets/SplashScreenLogo.imageset/image@3x.png
   ```

   `open` で出る起動画面の絵は、背景が透けています（透けていなければ、`logo.png` を直す。作る前には、透過を入れられる形かだけを確かめる）。文字で出るのは、カメラと位置情報の文と、`ITSAppUsesNonExemptEncryption`（false）と、`NSAllowsArbitraryLoads`（false）だけの通信の設定と、アプリを開ける URL の形です。URL の形は、iPhone が `futsalbooking` とアプリの ID、Android が `futsalbooking` と、ブラウザがあるかを調べる `https` で、開発用の `exp+` で始まるものは出ません。最後の `grep` には、何も出ません（`android/app/src/` の `debug` と `debugOptimized` に残る `usesCleartextTraffic` は、ストア用には入らない）

## ストアの審査に出すとき

審査の担当者は、当サービスのメールを受け取れないので、審査用のログインと、審査用の施設を使います（決まりは `docs/rules.md`「ストアの審査用のログイン」、用意のしかたと、公開した後も使える状態を保つことは `docs/store-review.md`）。隠した機能と見なされないように、審査用の施設が審査用の人にだけ見えることも、審査メモに書きます。

| 入れるもの | App Store Connect | Google Play Console |
| --- | --- | --- |
| 審査用のアドレスとコード | 「App Review に関する情報」の、サインインのユーザー名とパスワード | 「アプリのアクセス権」の、ユーザー名とパスワード |
| 下の審査メモ（どちらかの言葉で） | 同じ画面の「メモ」（埋めた後に [4,000 バイト](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information)まで。日本語は 1 文字 3 バイト） | 同じ画面の、そのほかの手順。欄に入りきらなければ、1〜3 と 5、QR の画像のリンクを先に書く |
| 受付の QR の画像 | 同じ画面の「添付ファイル」 | 画像を付ける欄が無ければ、画像を開けるリンクを書く |

下の `<…>` を埋めます。アドレスとコードは、ストアの画面にだけ入れ、このファイルには書きません。画面の言葉を変えたら、ひな形も直します（`test/store-review-memo.test.ts` が落ちて、分かる）。ストア用のアプリに、書いた機能が入っていることも、出す前に確かめます。

**日本語**

```text
フットサルのコートを予約し、個人参加などのイベントに申し込むアプリです。

1. ログイン
下のアドレスとコードを使ってください。コードのメールは届きません。
- 「マイページ」タブの「メールアドレス」に <審査用のアドレス> を入れ、「コードを送る」を押す
- 「確認コード」に <審査用のコード> を入れ、「確認する」を押す（6桁と出ますが、この長いコードです）
- 会員登録の画面が出たら、ユーザーネームを入れて「登録する」、次の画面で「あとで決める」を押す
- コードを送れるのは1時間に5回まで、試せるのは送ってから5分間に3回までです
- ほかの担当者も、同じアドレスを使います。予約が消えるか、ログインが切れたら、1 からやり直してください

2. 予約
見本の施設「<施設の名前>」を使ってください。審査用のアドレスでログインした方にだけ見えます。ほかの施設は、実際に営業しているので、予約できません。
- 「コート」タブの「名前を入れる」を押し、「<施設の名前>」をさがして選ぶ（日にちが先に出たら、上の場所の名前を押す）
- 「今日」を押し、その施設の「昼」か「夜」を押して、表の「○」を押す。時間とコートを選び、「この内容で進む」を押す
- 名前と電話番号（090 で始まる11桁なら、何でも可）を入れ、「予約を確定する」を押す
- 支払いは施設で行い、アプリの中では行いません
- 深夜（日本時間）で「○」が無いときは、0時を過ぎてから「今日」を選ぶ。予約だけなら、ほかの日でも可
- イベントは、施設のページの「イベント」で選び、「参加する」、次の画面の「申し込む」の順に押す。申し込み済みなら、ほかの回を選ぶ

3. 受付（店頭の QR をカメラで読む）
- 今日の予約があると「予約」タブに出る「受付」を押し、カメラを許可する
- 添付の QR の画像を、別の画面に出して読み取り、「受付する」を押す
- 終わりの時刻を過ぎた予約は、受付できません

4. スマホの機能
- カメラ: 店頭の QR を読む
- カレンダー: 予約の後の「カレンダー」で「このスマホのカレンダー」を選び、予定に入れる
- 共有: 予約の後の「チームに共有」かイベントの「友だちに教える」（「予約」タブでは「共有」）、次の画面の「共有する」の順に押す。イベントのリンクは、審査用のログインをした端末でだけ開く
- 通知: 予約の変更や、前の日のお知らせ（マイページの「このスマホの通知」）
- 現在地: 近くの施設をさがす（「いまいる場所」を押したときだけ）

5. 退会（ほかの担当者の予約とログインも消えるので、最後に試してください）
- マイページの「退会する」を押す。ログインから10分を過ぎていると「本人確認」が出るので、「メール（<審査用のアドレス>）にコードを送る」を押し、1 と同じコードを入れて「確認する」を押す
- 予約があれば「すべて取り消して退会する」、無ければ「退会する」を押す。すぐに、1 から登録し直せます

6. そのほか
- 空き・料金・予約は、サーバーから出しています。タブ・カメラ・カレンダー・共有・通知・通信できないときの画面は、アプリのものです
- 施設のスタッフの画面は、アプリには無く、ブラウザで使います（施設にだけ案内）
```

**英語**

```text
This app lets people book futsal courts and join pickup games, classes and tournaments in Japan. The app is in Japanese only; the labels you need are quoted below.

1. Sign in
Please use the address and code below. No code email is sent for this address.
- In the "マイページ" (My Page) tab, enter <review address> in "メールアドレス" and tap "コードを送る" (Send code).
- Enter <review code> in "確認コード" and tap "確認する" (Confirm). The screen mentions 6 digits, but please enter this longer code.
- If a sign-up screen appears, enter any user name, tap "登録する" (Register), then "あとで決める" (Decide later).
- A code can be requested up to 5 times per hour. It works for 5 minutes and can be tried 3 times.
- Other reviewers may be using the same address. If your bookings disappear or you are signed out, please start again from step 1.

2. Book a court
Please use the sample facility "<facility name>". Only people signed in with the review address can see it. Other facilities are real businesses: you can view them but not book them.
- In the "コート" (Courts) tab, tap "名前を入れる" (Enter a name), search for "<English word in the facility name>" and choose "<facility name>". If dates appear first, tap the place name at the top.
- Tap "今日" (Today), then "昼" (daytime) or "夜" (evening) under that facility, then a "○" in the timetable. Choose the time and court, and tap "この内容で進む" (Continue).
- Enter a name and phone number (any 11 digits starting with 090) and tap "予約を確定する" (Confirm booking).
- Payment is made at the facility. There is no payment in the app.
- If no "○" is left for today (late at night in Japan), choose "今日" again after midnight Japan time. You can book any other day, but check-in needs a booking for today.
- Events: open "イベント" (Events) on the facility page, choose one, tap "参加する" (Join), then "申し込む" (Apply). If you have already joined it, choose another.

3. Check in (scan the QR code at the front desk with the camera)
- When you have a booking for today, "受付" (Check in) appears in the "予約" (Bookings) tab. Tap it and allow camera access.
- Show the attached QR code on another screen, scan it, and tap "受付する" (Check in).
- Check-in is not possible after the booking's end time.

4. Device features
- Camera: scans the QR code to check in.
- Calendar: after booking, "カレンダー" (Calendar), then "このスマホのカレンダー" (This phone's calendar).
- Sharing: after booking, "チームに共有" (Share with team), or "友だちに教える" (Tell a friend) for an event, then "共有する" (Share). Both appear as "共有" in the "予約" tab. The event link opens only on a device signed in with the review address.
- Notifications: booking changes and reminders ("このスマホの通知" in My Page).
- Location: finds nearby facilities, only when you tap "いまいる場所" (Current location).

5. Delete the account (please try this last: it also cancels the bookings of other reviewers using this address and signs them out)
- Tap "退会する" (Delete account) in My Page. If you signed in more than 10 minutes ago, "本人確認" (Verify it's you) appears: tap "メール（<review address>）にコードを送る" (Send code), enter the same code as in step 1, and tap "確認する".
- Tap "すべて取り消して退会する" (Cancel all bookings and delete) or, with no upcoming bookings, "退会する". You can register again right away with the same address and code.

6. Other notes
- Availability, prices and bookings come from our server. The tabs, camera, calendar, sharing, notifications and offline screen are provided by the app itself.
- Facility staff use separate screens in a web browser, not in this app.
```

## うまくいかないとき

| 起きること | 直し方 |
| --- | --- |
| Android で「通信できません」と出る、開発サーバーにつながらない | `adb reverse` の 2 行をもう一度行う。`npx expo start` に `--localhost` を付ける |
| フォームを送ると断られる | つなぎ先と、サーバーのアドレスをそろえる。`localhost` の代わりに `127.0.0.1` と書くか、スマホ側と PC 側でポートを変えると、他サイトからの送信とみなして断る |
| 店頭の QR を読むと「受付の QR ではありません」と出る | 手元のサーバーでは、スタッフの画面を開いたアドレスが QR に入る。「受付の QR」を、アプリのつなぎ先と同じアドレスで開く |
| マイページや予約でエラーになり、サーバーのターミナルに `no such table` か `no such column`・`has no column named` と出る | 手元のデータベースが、前の版で作ったもの。サーバーを止め、リポジトリの直下の `.wrangler/state`（`npm run dev:isolated` なら `.wrangler/isolated`）を消して、起動し直す（手元のデータは消える） |
| 「通知を受け取れるようにできませんでした」と出る | 通信できないか、Android なら「Android で通知を受け取る」の設定が入っていない。iPhone は、会社や学校の Wi-Fi が通知の通信を止めていることもあるので、携帯の回線でも試す。何度押しても出るなら、アプリを終了し、開き直してから押す（返事の来ない頼みは、アプリを終了するまで使い回される） |
| 通知が届かない | サーバーのターミナルを見る。`[push]` の行が出ていれば、`PUSH_TRANSPORT` が `console` になっている。`notification.push_failed` が出ていれば、Expo につながらないか、Expo が断った（アクセストークンを必須にしていれば、`EXPO_ACCESS_TOKEN` が無いか、誤っているときも）。`push.read_failed` が出ていれば、送り先のスマホを、データベース（D1）から読めなかった（Expo には頼んでいない。その通知は送り直さないので、もう一度、予約を直すなどして試す）。どれも出なければ、`PUSH_TRANSPORT` が空でないか、通知の鍵（Android は「Android で通知を受け取る」の 2、iPhone は「ストア用のアプリを作る」の 3）、スマホの設定の、このアプリの通知を確かめる |
| Android で、アイコンの画像を選ぶときに「カメラ」が出ない | カメラを許可する前は、画像の一覧からだけ選べる（WebView の決まり）。店頭の QR を読む画面（ホームか予約の一覧の「受付」）で、カメラを許可すると出る |
| Android で「位置情報の利用が、許可されていません」と出て、許可の窓が出ない | 2 回断ると、もう聞かれない。スマホの設定で、このアプリの位置情報を許可する（「おおよその位置情報」でよい） |
| Android で「現在地が分かりませんでした」と出る | スマホの位置情報が切ってあるか、10 秒たっても分からなかった。スマホの設定で位置情報をオンにし、もう一度押す。スマホの時計が 10 分より進んでいるときも、調べた位置を古いと見なして、こう出る |
| iPhone の iOS 16 で「このスマホのカレンダー」が開かない | iOS 17 から使える。「Google カレンダー」を選ぶ |
| iPhone で現在地が使えない | https でないと使えない。手元の http では試せない |
| iPhone で、開発用のアプリの ID を登録できないと言われる | `app/store.ts` の `DRAFT` の `id` を、ほかと重ならないものに変える |
