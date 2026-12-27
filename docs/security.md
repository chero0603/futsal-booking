# 登録・認証の守り

会員の登録・認証の守りです（索引は `README.md`）。サービス管理者の画面は `docs/security-admin.md`、施設のスタッフの画面は `docs/security-staff.md`、施設さがしと予約は `docs/security-booking.md` にあります。

## 登録・認証の守り

会員登録・ログイン・本人確認・連絡先の変更・回復の流れ全体を、情報漏えいの観点で調べた結果です（#95）。拠り所は OWASP ASVS 5.0（認証・セッション・個人情報の章）、WSTG（Identity Management・Authentication のテスト）、Cheat Sheet（Authentication、Session Management）です。ルートを足したら、下の表にも書きます（`test/routes-doc.test.ts` が書き忘れを止めます）。

### ルートごとの値・メール・ログ・Cookie

どのルートにも共通すること:

- 表の「ログ」はルート固有の項目です。「なし」でも、5xx 応答は共通の `http.failed`（原因を記録済みなら重ねない）、通知と、端末の延長の失敗は、それぞれのイベントで記録します。`/api/auth/*` の例外は better-call の標準エラー出力に渡さず、API 固有の応答と転送は維持します。
- HTML と JSON の応答には `Cache-Control: no-store`、すべての応答にセキュリティのヘッダー（CSP・`X-Frame-Options`・`Referrer-Policy` など。`src/http/headers.ts`）を付けます
- POST は、ほかのサイトからの送信を拒否します（`hono/csrf`。`src/app.ts`）
- スマホのアプリの中かは、User-Agent の `FutsalApp/<版>` で見分けます（`src/http/in-app.ts`）。どのタブかも、その後ろに付きます。だれでも名乗れるので、お客さんの画面の見た目・ログイン方法（`docs/rules.md`「アプリでのログイン」）・アプリへの知らせ・チーム名を表に出すか・ログアウトの後の行き先の出し分けにだけ使い、権限の判断には使いません（`test/app-screens.test.ts`）
- 診断ログは固定イベントの JSON です。HTTP と cron ごとにサーバーで `operation_id` を作り、非同期処理は親と同じ ID で `phase` を `background` に分けます。1 つの処理で、同じイベントは 1 回だけ記録します。決めた項目だけを選んで書き（`src/infra/log.ts`）、画像のキー（URL が分かる）、URL、宛先、本文、秘密、例外の詳細は記録しません。Better Auth の標準ログは無効です。ローカルのダミー送信 `[mail]` は別です。ログ障害でも処理を続けるので監査証跡には使えません。基盤側の付加情報・自動ログは別に公開前の確認が必要です
- 会員本人の操作は、成功したときだけ操作の記録（`auditLog`）に端末名つきで残します（表の「ログ」の「記録」）。メールアドレス・電話番号の変更は画面が、ほかは `src/infra/member-audit.ts` が書きます。書けなくても操作は止めず `audit.write_failed` を出します。退会だけは、会員を消すのと同じトランザクションで書きます。IP・連絡先・お名前・User-Agent は残しません
- Cookie はすべて `HttpOnly`・`SameSite=Lax`、https では `Secure` です。画面をまたいで覚える値は暗号化し（`src/http/cookies.ts`。利用者にも読めない）、そのほかは乱数です。選んだ場所（`area`。地域の番号か、施設のページの名前）だけは、だれのものか分からないので、そのまま置きます。会員のセッションと端末は、延長時にも置きます
- 接続元の IP アドレスから推定した都道府県（Cloudflare が付ける `cf.regionCode`）は、新しい端末からのログインの知らせのメールと、お客さんの画面のはじめの場所（`docs/booking.md`「場所を選ぶ」）にだけ使います。はじめの場所に使ったものは、D1・Cookie・ログに残しません
- ストアの審査用のログインは、決めた 1 つのアドレスだけ、メールを送らずに、決めたコードと照合します。回数の制限と期限は、ほかと同じです（守りと残る危険は `docs/store-review.md`）
- 通知を受け取るスマホの番号（Expo が決める送り先）は、ログインに結んで D1 に置き、画面・ログ・操作の記録に出しません。ログインといっしょに消えます
- `/login` で始まるルートと `/push` は、URL の `next`（終わった後に戻る画面）も受け取ります。受け付けるのは、予約・イベントの申し込み・キャンセル待ちを確かめる画面（`/f/<名前>/book?…` など）・予約した後の画面（`/f/<名前>/booked/…`）・予約の一覧（`/reservations`）・店頭の QR で受付する画面（`/f/<名前>/in/…`）だけです（`src/http/session.ts` の `nextOf`）。`next` があれば、ログインの後も、会員でない人がメールのコードを確かめた後も、表の `/mypage` の代わりにそこへ送ります。LINE・Google から会員登録をする間は、登録の途中の情報（D1）に入れて持ちます

| ルート | 受け取る値 | 返す値（画面・転送先） | 送るメール | ログ | 置く Cookie |
| --- | --- | --- | --- | --- | --- |
| `GET` `/login` | `?error`・`?done`（決まったコードだけを文に引く） | ログイン画面。ログイン中は `/mypage`（`?error=signup_busy` なら、登録が済んだか処理中かの案内の画面）、`?error=SIGNUP_REQUIRED` は `/signup` へ | なし | なし | なし |
| `POST` `/login/:provider{line\|google}` | なし | LINE・Google の認可の画面へ | なし | なし | Better Auth の state（OAuth の照合） |
| `POST` `/logout` | なし（アプリでは、User-Agent の最後のタブの名前。付けない前のアプリでは、`court` かどうかだけを見る `from` と、`Referer` のパス） | `/` へ。アプリでは、4 つのタブのうち、開いているタブのはじめの画面へ（マイページと予約の一覧は、ログイン画面になる） | なし | 記録（ログアウト） | セッションと `signup` を消す |
| `GET` `POST` `/login/email` | メールアドレス、Turnstile のトークン | コードの画面へ（会員の有無で変わらない）。誤りがあればログイン画面。`GET` は `/login` へ | 認証コード（会員の有無を問わず。回数制限） | なし | `otp_email`（暗号化・10 分） |
| `GET` `/login/email/code` | なし | コードの画面（宛先は伏せる）。確かめ終わっていれば、次の画面（無ければ `/mypage`）へのリンク。どちらでもなければ `/login` へ | なし | なし | なし |
| `POST` `/login/email/resend` | なし | コードの画面と再送の案内 | 認証コード | なし | なし |
| `POST` `/login/email/verify` | 確認コード | 会員なら `/mypage`、いなければ会員を作らずに `/signup`（`next` があれば、そこへ） | 新しい端末の通知（会員で、初めての端末のとき） | 会員なら記録（ログイン） | セッション・端末（`mdev`）、登録の途中（`signup`。乱数で、D1 にはハッシュ）、確かめ終わった印（`otp_email`・1 時間） |
| `GET` `POST` `/signup` | ユーザーネーム（確かめたアドレスが無ければメールアドレスも）、任意の画像・解除指定・表示した一時画像の識別用ハッシュ | 一時画像を引き継ぐときは画面と保存中の画像が一致するか確認する。画像は登録ごとに20回まで。変換後のWebPのみR2の非公開領域に置き、登録完了後に別のキーで公開。残った一時画像は作成から2時間経過後の日次処理で回収。入力の画面。完了なら `/mypage/area?done=registered`、コードが要れば `/signup/verify`、途中の情報が無い・期限切れならログイン画面、登録を完了する処理が先に受け付けていれば `/login?error=signup_busy` | 完了なら確認済みメールアドレスへ会員登録完了通知。コードが要るときは、認証コードか、会員のアドレスならお知らせ | 完了なら記録（ログイン） | 完了ならセッション・端末を置く（`signup` は済んだ印を指したまま、切れるまで残る） |
| `GET` `/signup/verify` | なし | コードの画面（宛先は伏せる。会員の有無で変わらない） | なし | なし | なし |
| `POST` `/signup/resend` | なし | コードの画面と再送の案内 | 認証コードかお知らせ | なし | なし |
| `POST` `/signup/verify` | 確認コード | 完了なら `/mypage/area?done=registered`、確かめるあいだに同じアドレスの会員ができたら `/login?error=signup_registered` | 完了なら確認済みメールアドレスへ会員登録完了通知 | 完了なら記録（ログイン） | セッション・端末を置く（`signup` は同上） |
| `POST` `/signup/cancel` | なし | `/login?done=signup_cancelled`。登録を完了する処理が先に受け付けていれば `/login?error=signup_busy` | なし | なし | `signup` を消す |
| `GET` `/mypage` | `?done`・`?error`（決まったコードだけ）・`?edit=customer` | マイページ（本人の情報だけ）。最近の操作（本人と運営の操作。運営は管理者と理由を出さず「運営」と出す）。編集時は本人確認後に同じページで入力 | なし | なし | 編集時は `reauth_intent`（ログインから 10 分を過ぎたとき。暗号化） |
| `POST` `/mypage/customer` | 姓・名・セイ・メイ・電話番号（どれも任意。空なら消す）・編集開始時の値のハッシュ | 本人確認後に一括更新し `/mypage?done=customer#customer` へ。入力不備・重複・回数超過・競合は更新せず 400 | 実際に変更した場合だけ会員情報変更通知を1通 | 電話番号を変えたら記録（電話番号の変更） | `reauth_intent` |
| `POST` `/sessions/revoke-others` | なし | `/mypage?done=revoked` | なし | 記録（ほかの端末のログアウト） | なし |
| `POST` `/push` | スマホの番号（形が違えば 400） | `next` か `/mypage#push` へ | なし | なし | なし |
| `POST` `/push/off` | なし | `/mypage#push` へ | なし | なし | なし |
| `GET` `/reauth` | なし | 本人確認の画面（本人のログイン方法だけ） | なし | なし | なし |
| `GET` `/reauth/cancel` | なし | 元の画面へ | なし | なし | `reauth_intent` を消す |
| `POST` `/reauth/:provider{line\|google}` | なし | LINE・Google の認可の画面へ | なし | なし | Better Auth の state |
| `POST` `/reauth/email` | なし | コードの画面（宛先は本人の確認済みのアドレスだけ） | 認証コード | なし | なし |
| `POST` `/reauth/email/verify` | 確認コード | `/reauth/done` | なし | 記録（ログイン） | 新しいセッション、`reauth_intent` を入れ直す |
| `GET` `/reauth/done` | なし | 続きの画面へ（決まったパスだけ。別の会員なら操作しない） | なし | なし | `reauth_intent` を消す |
| `POST` `/mypage/public-profile` | ユーザーネーム・画像（10MB まで）・削除指定 | 本人の名前と画像をまとめて変更。削除時はD1の一括更新後に画像を消し、消せなければ後続の編集を上書きしない条件で元に戻して 503。入力不備 400、上限超過 429、変換サービスの障害 503 | 実際に変更した場合だけ会員情報変更通知を1通 | 画像処理の障害、画像を消せなかったこと | なし |
| `GET` `/signup/icon` | なし | 有効な登録途中の Cookie に対応する一時画像だけを返す。保存禁止。無ければ 404 | なし | なし | なし |
| `GET` `/icons/:file{[A-Za-z0-9_-]{43}\.webp}` | キー | アイコンの画像（ログインは要らない。無ければ 404。`Cache-Control: no-cache` と、キーを値にした `ETag`。確かめ直しで変わっていなければ 304） | なし | なし | なし |
| `GET` `POST` `/email/change` | 新しいメールアドレス | コードの画面へ | 新しいアドレスに確認コード（ほかの会員のアドレスには送らない） | なし | `change_email`（暗号化・10 分）、`reauth_intent` |
| `GET` `/email/change/code` | なし | コードの画面（宛先は伏せる） | なし | なし | なし |
| `POST` `/email/change/resend` | なし | コードの画面と再送の案内 | 確認コード | なし | なし |
| `POST` `/email/change/verify` | 確認コード | `/mypage?done=email` | 前のアドレスに不正検知通知（新しいアドレスは伏せる）、新しいアドレスに変更完了通知 | 記録（メールアドレスの変更） | `change_email` を消す |
| `GET` `POST` `/link/:provider{line\|google}` | なし | 確認の画面、LINE・Google の認可の画面へ | 連携成功後に会員情報変更通知 | なし | Better Auth の state、`reauth_intent` |
| `GET` `POST` `/unlink/:provider{line\|google}` | なし | 確認の画面、`/mypage?done=unlinked` | 解除成功後に会員情報変更通知 | 記録（LINE・Google の解除） | `reauth_intent` |
| `GET` `/passkeys/add` | なし | パスキーの登録の画面（登録は `/api/auth/passkey/*`） | なし | なし | `reauth_intent` |
| `GET` `POST` `/passkeys/:id{[A-Za-z0-9_-]+}/delete` | パスキーの id（本人のものだけ） | 確認の画面、`/mypage?done=passkey-deleted` | 削除成功後に会員情報変更通知 | 記録（パスキーの削除） | `reauth_intent` |
| `GET` `POST` `/account/delete` | 確定するときは、見せた予約とキャンセル料の文と、会員の番号（退会を終えたかを見分ける） | 確認の画面（残っている予約と、キャンセル料の合計も）、`/login?done=deleted`。見せたものと変わっていれば、何も変えずに 400 で同じ画面 | 退会成功後、削除前の確認済みアドレスへ、予約の取り消し（1 件に 1 通）と退会完了通知。取り消したイベントの申し込みの空きは、待っている全員へ知らせる | 記録（退会と、取り消した予約ごとのキャンセル料。1 年残す） | セッション・端末（`mdev`）・登録の途中（`signup`）を消す |
| `GET` `/help/recovery` | なし | 案内のページ（会員の情報は出さない） | なし | なし | なし |
| `GET` `/help/delete-account` | なし | 退会の案内（会員の情報は出さない） | なし | なし | なし |
| `GET` `/api/me` | なし | ログイン中の本人の情報（JSON。ID・登録した日時・ユーザーネーム・メールアドレスと、確認済みか・アイコンの URL・氏名とその読み・電話番号。未設定の項目は `null`）。未ログインは 401 | なし | なし | なし |
| `GET` `POST` `/api/auth/*` | Better Auth の API（下の表） | Better Auth の応答 | 新しい端末の通知（ログインのとき） | 記録（下の表）。5xx は共通の診断ログ | セッション・端末・登録の途中・Better Auth の state など |

### /api/auth で開いている API

表示名と画像を検査なしで変更できる `/api/auth/update-user` は `disabledPaths` で閉じています。画面から呼ぶ API（メールのコードの送信と確かめ、メールアドレスの変更、新規登録の完了）は `disabledPaths` と `SERVER_ONLY` で、画面が使わない API（退会、セッションを 1 つ・すべて消す）は `disabledPaths` で閉じています（`src/infra/auth.ts`。`test/auth.test.ts`「画面から呼ぶだけの API は…」）。開いているものは次のとおりです。どれも Better Auth の回数制限（同じ IP は 1 分に 60 回）と、ほかのサイトからの呼び出しや戻り先を拒否する仕組み（`trustedOrigins`）が付きます。Better Auth の更新で API が増えると、`test/routes-doc.test.ts` が書き忘れを止めます。「使わない」は、画面から呼ばないものです。

| API | 受け取る値 | 返す値 | 送るメール | ログ | 置く Cookie | 守り |
| --- | --- | --- | --- | --- | --- | --- |
| `GET` `POST` `/api/auth/callback/:id` | LINE・Google からの code・state | 会員なら戻り先（`/mypage` など）。新しい人は会員を作らず `/login?error=SIGNUP_REQUIRED`、失敗は `/login?error=…` | 新しい端末の通知（会員で、初めての端末のとき）、ログイン方法の追加完了通知 | 会員なら記録（ログイン・追加）。5xx は共通の診断ログ | セッション・端末（会員）、`signup`（新しい人）。state を消す | state を Cookie と照合する。新しい会員は作らない（`src/infra/social-signup.ts`） |
| `POST` `/api/auth/sign-in/social` | provider・戻り先（`callbackURL` など）・ID トークン | LINE・Google の認可の画面の URL（ID トークンなら会員のセッション。新しい人は登録の途中） | 新しい端末の通知・追加したら会員情報変更通知（ID トークンで会員のとき） | ID トークンで会員なら記録（ログイン・追加） | state、セッション・端末、`signup` | 戻り先は同じオリジンだけ（`test/auth.test.ts`「ほかのサイトからの要求と、ほかのサイトへの戻り先は…」）。画面は `/login/:provider` から呼ぶ |
| `GET` `/api/auth/passkey/generate-authenticate-options` | なし | パスキーでのログインのチャレンジ | なし | なし | チャレンジの Cookie | 会員の情報を返さない |
| `POST` `/api/auth/passkey/verify-authentication` | パスキーの応答 | 会員のセッション（JSON） | 新しい端末の通知 | 記録（ログイン） | セッション・端末 | 署名を確かめる（Playwright の e2e「パスキーの登録・ログイン…」） |
| `GET` `/api/auth/passkey/generate-register-options` | なし | 登録のチャレンジ | なし | なし | チャレンジの Cookie | ログイン中だけ |
| `POST` `/api/auth/passkey/verify-registration` | パスキーの応答 | 登録する | 成功後に会員情報変更通知 | 記録（パスキーの追加） | なし | 本人確認（ログインから 10 分以内）が要る |
| `GET` `/api/auth/passkey/list-user-passkeys` | なし | 本人のパスキー | なし | なし | なし | 本人のものだけ |
| `POST` `/api/auth/passkey/update-passkey` | id・名前 | 名前を変える | なし | なし | なし | 本人のものだけ（使わない） |
| `POST` `/api/auth/passkey/delete-passkey` | id | 削除する | 成功後に会員情報変更通知 | 記録（パスキーの削除） | なし | 本人のものだけ。本人確認が要る（`hooks.before`）（画面は `/passkeys/:id/delete` から呼ぶ） |
| `GET` `POST` `/api/auth/get-session` | なし | 本人のセッションと会員の情報（JSON。使わない欄の `image` は返さない） | なし | なし | セッションと端末の延長 | 本人だけ。`no-store`（使わない。画面はサーバーの中で呼ぶ） |
| `GET` `/api/auth/list-sessions` | なし | 本人のセッション | なし | なし | なし | ログインから 10 分以内だけ（使わない） |
| `GET` `/api/auth/list-accounts` | なし | 本人のログイン方法 | なし | なし | なし | 本人だけ（使わない） |
| `GET` `/api/auth/account-info` | accountId | 本人の LINE・Google のプロフィール | なし | なし | なし | 本人のアカウントだけ（使わない） |
| `POST` `/api/auth/get-access-token` | accountId | 本人の LINE・Google のトークン | なし | なし | なし | 本人のものだけ（使わない） |
| `POST` `/api/auth/refresh-token` | accountId | 本人の新しいトークン | なし | なし | なし | 本人のものだけ（使わない） |
| `POST` `/api/auth/sign-out` | なし | ログアウトする | なし | 記録（ログアウト） | セッションを消す | 本人だけ（画面は `/logout` から呼ぶ） |
| `POST` `/api/auth/revoke-other-sessions` | なし | ほかのセッションを消す | なし | 記録（ほかの端末のログアウト） | なし | 本人だけ（画面は `/sessions/revoke-others` から呼ぶ） |
| `POST` `/api/auth/update-session` | 追加の項目 | 更新する | なし | なし | なし | 基本の項目は変えられない（使わない） |
| `POST` `/api/auth/link-social` | provider・戻り先 | LINE・Google の認可の画面の URL | ID トークンなら会員情報変更通知 | ID トークンなら記録（追加） | state | 本人確認（10 分以内）が要る（`hooks.before`）。戻り先は同じオリジンだけ（画面は `/link/:provider` から呼ぶ） |
| `POST` `/api/auth/unlink-account` | accountId | ログイン方法を外す | 成功後に会員情報変更通知 | 記録（LINE・Google の解除） | なし | 本人確認が要る。直接呼ぶと最後のログイン方法も外せる（下の「残る危険」）（画面は `/unlink/:provider` から呼ぶ） |
| `POST` `/api/auth/sign-up/email` | メールアドレス・パスワード・表示名 | 断る | なし | なし（5xx は共通の診断ログ） | なし | パスワードを有効にしていない。会員の作成も止める（`test/auth.test.ts`「パスワードの API は使えず…」） |
| `POST` `/api/auth/sign-in/email` | メールアドレス・パスワード | 断る | なし | なし（5xx は共通の診断ログ） | なし | パスワードを有効にしていない（同上） |
| `POST` `/api/auth/request-password-reset` | メールアドレス | 断る | なし | なし（5xx は共通の診断ログ） | なし | パスワードの再設定のメールを設定していない（同上） |
| `GET` `/api/auth/reset-password/:token` | トークン・戻り先 | 断る（403） | なし | なし | なし | 戻り先は同じオリジンだけ（`test/auth.test.ts`「ほかのサイトからの要求と、ほかのサイトへの戻り先は…」）。トークンができない |
| `POST` `/api/auth/reset-password` | トークン・パスワード | 断る | なし | なし | なし | トークンができない |
| `POST` `/api/auth/change-password` | 今と新しいパスワード | 断る | なし | なし | なし | パスワードのログイン方法を作らない |
| `POST` `/api/auth/verify-password` | パスワード | 断る | なし | なし | なし | パスワードのログイン方法を作らない |
| `POST` `/api/auth/send-verification-email` | メールアドレス | 断る | なし | なし（5xx は共通の診断ログ） | なし | 確認のメールを設定していない（`test/auth.test.ts`「パスワードの API は使えず…」） |
| `GET` `/api/auth/verify-email` | トークン | 断る | なし | なし | なし | 確認のメールを送らないので、トークンができない（トークンは秘密の値で署名） |
| `GET` `/api/auth/ok` | なし | `{ "ok": true }` | なし | なし | なし | 会員の情報を返さない |
| `GET` `/api/auth/error` | `?error` | Better Auth の誤りの画面 | なし | なし | なし | 会員の情報を出さない（使わない。誤りは `/login` に回す） |

### 観点ごとの守りとテスト

| 観点 | 守っている仕組み | 確かめるテスト |
| --- | --- | --- |
| (1) 会員の有無が分かる応答 | メールアドレスでのログインは、会員の有無を問わず同じ応答で、同じく認証コードを送る。予約の途中でも同じで、会員か、その施設のお客さんやメンバーかは、コードを確かめた後にだけ分かる。LINE などの新規登録で入力したアドレスが会員のものでも、同じ応答にし、コードの代わりにお知らせを送る（コードは作るが送らず、間違えた回数・期限の応答も、送り先が不調なときの打ち切りと送り直しも同じ） | `test/login.test.ts`「コードを確かめるまでの応答は…」・`test/signup-screens.test.ts`「ほかの会員のメールアドレスを入力したとき: …」、e2e「コードを確かめるまで、そのアドレスが会員か、施設のお客さんかは…」 |
| (2) URL・ログ・画面・メールに出る個人情報と確認コード | 転送先は決まったパスだけ。ログには宛先とコードを出さない（コードを出す送信方法 `console` は `BASE_URL` が localhost のときだけ）。画面の宛先は伏せる。Cookie は暗号化。メールにリンクを入れない | 単体テストのすべての応答の転送先とヘッダー（`test/app.ts` の `assertSafe`）と、そのあいだのログ（同じファイルの `startApp`）・`test/mail.test.ts`、e2e「wrangler のログに、会員のメールアドレス・電話番号・確認コードが出ない」 |
| (3) Cookie の属性と中身 | `HttpOnly`・`SameSite=Lax`、https では `Secure`（端末と登録の途中は `__Host-` も）。アプリが置く Cookie の属性は 1 か所（`src/domain/session.ts` の `cookieOptions`）で決める。画面をまたぐ値は暗号化（AES-GCM。Cookie の名前を結び付け、付け替えを防ぐ）、そのほかは乱数（上の `area` を除く） | 単体テストのすべての応答の Cookie（`test/app.ts` の `assertSafe`。`Secure` は、https の設定で動かす `test/auth.test.ts`「LINE で新規登録する: …」「端末の Cookie: …」・`test/auth-common.test.ts`「https では、パスキーのチャレンジの Cookie にも…」）・`test/cookies.test.ts`・`test/seal.test.ts`・`test/signup.test.ts`・`test/session.test.ts` |
| (4) 登録の途中の情報 | 32 バイトの乱数の Cookie で指し、D1 にはハッシュだけ。1 時間で無効。完了・取り消し・期限切れと、同じ端末での会員のログイン（`src/infra/auth.ts`）で消し（完了では、会員の情報を含まない受け付けた印だけを、Cookie が切れる 25 時間まで残す）、同じ Cookie では二度と完了できない。Cookie を持つブラウザだけが続けられる。会員登録をせずに予約する人の、確かめたアドレスも、これで持つ。使うたびに、期限と、同じアドレスの会員がいないことを確かめる（`src/http/signup.ts` の `guestEmail`） | `test/login.test.ts`「会員のいないアドレスのコードが合えば…」・`test/signup-race.test.ts`・`test/signup-screens.test.ts`・`test/booking-guest-screens.test.ts`、e2e「確かめた状態は 1 時間で切れ…」 |
| (5) セッション | ログイン・登録の完了・本人確認で、Better Auth が新しいセッションを作る（前のものを引き継がず、別の会員のものは消す）。登録の途中の Cookie はセッションの代わりにならない（開けるのは、確かめたアドレスの予約だけ）。本人確認の続きは、会員とセッションに結び付けて暗号化する | `test/login.test.ts`「会員のいないアドレスのコードが合えば…」「メールのコードでの本人確認: …」「本人確認が済んでいないうちは…」 |
| (6) LINE・Google | state を Cookie と照合（Better Auth）。戻り先は、固定のパスか、上の `next` だけ。Google は信頼済みに含めず、メールアドレスが確認済み同士のときだけ自動で結び付く。識別子は確かめたトークンから取り、フォームや URL からは受け取らない | `test/auth.test.ts`「LINE・Google の画面へ送るとき…」「Google 自動連携は…」「Google 新規登録は…」・`test/signup.test.ts` |
| (7) 確認コード | 6 桁・5 分・3 回まで（Better Auth。ハッシュで保存）。再送は間隔を延ばし、同じ宛先は 1 時間に 5 回、同じ IP は 30 回まで。ほかの会員のアドレスに作るコードは、本人の認証コードとは別の種類。予約の途中で送るコードも、制限と Turnstile（設定したとき）は同じで、利用を停止した会員は進めない | `test/auth.test.ts`「確認コード: 6 桁で…」・`test/http.test.ts`「確認コードは、3 回間違えるか…」・`test/send-code.test.ts`・`test/signup-screens.test.ts`「ほかの会員のメールアドレスを入力したとき: コードを間違えても…」（本人の認証コードは使える）・`test/login.test.ts`「メールアドレスでのログイン: Turnstile を通らなければ…」（予約の途中も同じ処理）、e2e「予約の途中で送るコードにも…」 |
| (8) 回数制限の抜け道 | IP は Cloudflare が付ける `cf-connecting-ip` だけを使い、IPv6 は /64 で 1 つと数える（アドレスを変えてすり抜けられないように。Better Auth の制限と同じ）。送信は宛先ごと・IP ごと、ほかの会員のものかの確かめ（1 時間に 30 回）・予約の確定（1 日に 30 件）・Better Auth の API は IP ごと | `test/login.test.ts`「同時に送っても、送信の上限をすり抜けない: …」・`test/send-code.test.ts`・`test/throttle.test.ts`・`test/changes.test.ts`・`test/booking-guest-screens.test.ts`・`test/auth.test.ts`「認証の API の回数制限: …」 |
| (9) 他サイトからの送信・オープンリダイレクト | `hono/csrf` と Better Auth の `trustedOrigins`。本人確認の戻り先は決まったパスだけで、ログインの後は、マイページか上の `next` だけ（`src/http/session.ts`）。Better Auth の API に渡す戻り先も同じオリジンだけ | `test/http.test.ts`「ほかのサイトからのフォームの送信は 403 にし…」・`test/auth.test.ts`「ほかのサイトからの要求と、ほかのサイトへの戻り先は…」・`test/login-next.test.ts` |
| (10) キャッシュと `Referrer-Policy` | HTML と JSON に `no-store`。`Referrer-Policy: strict-origin-when-cross-origin`。URL に個人情報を入れない | 単体テストのすべての応答（`test/app.ts` の `assertSafe`）・`test/http.test.ts`「どの応答にも守りのヘッダーを付ける…」 |
| (12) アイコンの画像 | 形式は拡張子ではなく中身で決め、JPEG・PNG・WebP・GIF だけを受け付ける（SVG は中にスクリプトを持てるので受け付けない）。10MB・縦横それぞれ 12,000 ピクセル・縦×横 1 億ピクセルまで。保存する前に必ず 512×512 の WebP に作り直し、EXIF（撮影場所など）と元の画像は残さない。配信は `image/webp` と `nosniff` で、キーは推測できない乱数（会員の ID を含まず、登録のたびに変える）。登録は同じ会員で 1 日 20 回まで（変換の費用を抑える）。変更・削除・退会で前の画像を消し（変換のあいだに退会したら、置いた画像も消す。消し損ねても、だれも使っていない画像は、毎日の掃除で消える。`src/infra/icons.ts` の `cleanupIcons`）、ブラウザーなどには使うたびに確かめ直させるので、消した画像は前の URL では見られない。Better Auth の `image` は応答から外す（`src/infra/schema.ts`） | `test/icon.test.ts`・`test/icon-screens.test.ts`、e2e「JavaScript なしでアイコンを登録すると…」「JavaScript があれば、丸い枠の中で…」 |
| (13) LINE・Google の画像の取り込み（ほかの場所への接続） | 新規登録のために認証から戻ったときに、LINE・Google の ID トークンの `picture` を取りに行く。https で、LINE は `profile.line-scdn.net`、Google は `lh3`〜`lh6.googleusercontent.com` だけ（ポートの指定・利用者名つきは受け付けない。`src/domain/icon.ts` の `iconSourceUrl`）。転送は追わず、3 秒・10MB で打ち切る（大きさを申告しない応答も読んだ分で数える）。取れた画像は自分で登録したときと同じ判定と作り直しを通し、登録中は本人の Cookie でだけ読める非公開の一時画像にする。登録完了時に別のキーで公開する。配信元 URL は保存も表示もしない。取り込めなくても登録は完了する。取り込みの失敗は URL を含めずにログに出す | `test/icon.test.ts`・`test/signup.test.ts`・`test/social-icon.test.ts` |
| (11) 同時に送ったときの二重登録 | `user` の `email`・`phoneNumber`、`account` の（`providerId`・`accountId`）の一意の制約。完了のときに確かめ直して、どれと重なったかを知らせる | `test/signup-screens.test.ts`「会員を作るところで、同じメールアドレスかアカウントの登録が先に済んでいたとき: …」・`test/signup-race.test.ts`・`test/auth.test.ts`「LINE・Google の同じアカウントは…」 |

### 残る危険

| 危険 | 抑えている仕組み | 受け入れる理由 |
| --- | --- | --- |
| 電話番号の重複の案内で、その番号が会員のものと分かる | 同じ IP から 1 時間に 30 回まで | 番号は確認コードで確かめない連絡先で、重複は受け付けないため、知らせないと入力し直せない（運営初期の割り切り。#89） |
| メールアドレスの変更で、ほかの会員のアドレスにはコードを送らないので、応答が速い | 本人確認（ログインから 10 分以内）が要り、宛先ごと・IP ごとの回数制限がある | Better Auth の作りによる差で、ログイン中の会員だけが試せる（`docs/production.md` の「運用メモ」） |
| ストアの審査用のコードが漏れると、その会員としてログインできる（low） | 予約できるのは、審査用の施設だけ。止め方は `docs/store-review.md` | 審査の担当者は、メールを受け取れない |
| 新規登録の完了の時点で、同じメールアドレスの会員がいると「すでに会員登録されています」と出す | コードで本人のアドレスと確かめたあとだけ | アドレスの持ち主にだけ分かることなので、漏えいにならない |
| 登録の途中の Cookie を持つブラウザを、ほかの人が 1 時間のうちに使うと、登録を続けられる。登録なしで予約した人のものなら、その人として予約と取り消しができ、名前・電話番号も見える | 期限 1 時間。「登録をやめる」か「この端末での確認を終える」（予約の画面）で、すぐ消せる | 端末を直接触る前提で、期限が短い |
| 本人確認（10 分ルール）のあいだに LINE・Google のログインで別の会員に入ると、続きの操作をしない | 続きは会員とセッションに結び付けて確かめる | 正しく止まる（`test/login.test.ts` で確かめている） |
| 他人が、ある宛先へのコードの送信を 1 時間の上限（5 回）まで使い切ると、その人はメールでのログイン・本人確認ができなくなる（middle） | 再送の間隔を延ばす。Turnstile（設定したとき）は最初の送信にかかる | 宛先ごとの上限は、他人のアドレスへの大量の送信（費用と迷惑）を止めるために要る。直すなら、ログイン中の本人の操作の枠を分ける、宛先と IP の組で数える、再送にも Turnstile をかける |
| IPv6 の /64 を多く持つ人や、多くの IPv4 を使う人は、IP ごとの上限を超えて試せる（middle） | IPv6 は /64 で数える。送信は宛先ごとの上限もある | IP で数える限り避けられない。直すなら、`/signup` でメールアドレスを入力するときと `/email/change` に Turnstile をかけるか、Cloudflare の WAF で回数を制限する |
| `/api/auth/unlink-account` を直接呼ぶと、最後のログイン方法も外せる（low） | 本人確認（10 分以内）が要る | 本人の操作で本人が困るだけ（画面は `canRemove` で止める）。直すなら、`/unlink-account` を `disabledPaths` に入れる |
| アイコンの URL を知る人は、ログインしていなくても画像を見られる（low） | URL は推測できない乱数で、会員の ID を含まず、登録のたびに変わる | ほかの会員に見せてよいと決めた画像で、本人が選んで登録する（docs/rules.md「ユーザーネームとアイコン」） |
| アイコンの変更・退会のときに、R2 の障害で前の画像を消し損ねると、次の毎日の掃除までは、前の URL を知る人はその画像を見られる（low） | URL は推測できない乱数。削除の画面は、画像を消せなければアイコンを外さない | 変更・退会は、会員の情報を先に変えないと、新しいアイコンや退会を止めることになる |
| Google・LINE が画像の配信元を変えると、新規登録でアイコンを取り込めなくなる（low） | 取り込めなくても登録は完了し、アイコンはあとで登録できる | 配信元を広く許すと、ほかの場所へ取りに行かせる余地が増える。配信元は ID トークンの `picture` から確かめて足す |
| 確認コードをメールの件名に入れているので、ロック画面の通知などに出る（low） | コードは 5 分で無効、3 回まで | 入力しやすさのため（多くのサービスと同じ）。直すなら、件名からコードを外す |
| 確認コードを塩なしの SHA-256 で D1 に置いている（6 桁なので、D1 の写しがあれば戻せる）（low） | コードは 5 分で無効。D1 は Cloudflare の中だけ | D1 の写しを持つ人には、ほかの情報も見える。直すなら、Better Auth の `storeOTP` を `"encrypted"` にする |
| Google がメールアドレスを未確認と返すと、会員のアドレスなら「同じメールアドレスの会員情報がすでにあります」と出る（low・未確認） | Google のアカウント 1 つにつき 1 回しか試せない | Google が未確認と返すアカウントを作れるかは確かめていない。直すなら、汎用の文にする |
| 画面をまたいで覚える Cookie（`otp_email`・`change_email`・`reauth_intent`・`here`）に `__Host-` を付けていない（low） | 暗号化しているので、差し込まれても読めず、書き換えも通らない | 同じドメインの別のサブドメインを使っていない。直すなら、https では `__Host-` を付ける |
