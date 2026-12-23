# 施設の画面の守り

施設のスタッフの画面と URL、守りです（索引は `README.md`、規則は `docs/rules.md`「施設とスタッフ」と `docs/booking.md`）。すべてのルートに共通する守り（ヘッダー、ほかのサイトからの送信の拒否、ログ、Cookie の属性）は `docs/security.md` と同じです。

## 画面と URL

| URL | 内容 |
| --- | --- |
| `/staff/login`、`/staff/login/code` | スタッフのログイン（パスキーかメールのコード） |
| `/staff`、`/staff/t/:id` | 所属している施設と届いている招待、施設の画面（代表者・管理者はスタッフの管理） |
| `/staff/t/:id/settings` とその下 | 施設の設定（案内・予約の受け方・コートと料金・キャンセル料）と公開。代表者・管理者だけ |
| `/staff/passkey` | パスキーの登録（ログインから 10 分以内） |
| `/staff/api/auth/passkey/*` | スタッフのパスキーの登録とログイン（Better Auth。この 4 つだけを開く） |

## 登録・認証の守り

- 会員・サービス管理者とは、テーブル・Cookie の名前・API の経路を分けます（`src/infra/staff-auth.ts`）。会員・管理者の Cookie では施設の画面を開けず、名前を付け替えても通りません（e2e `13-tenants`）。
- 施設・所属・招待は、Better Auth の `organization` プラグインの標準のテーブルと参加の処理を使います。スタッフが自分で施設を作ることはできません。施設の作成と代表者の招待は、サービス管理者の画面からだけ行います。
- メールのコードを送るのは、スタッフのアカウントがある人と、停止されていない施設の期限内の招待がある人だけです。ほかのアドレスにも同じ応答を返し、コードは送りません（管理画面と同じ部品、`src/http/code-login.ts`）。
- ログインは、使い続けていても 7 日で切れます（`disableSessionRefresh`）。辞めた人の端末に、ログインが残り続けないようにするためです。
- スタッフの招待・招待の取り消し・役割の変更・解除は、ログインから 10 分以内の人だけができます（`src/http/staff.ts` の `openTenant`）。過ぎていれば、画面にはボタンの代わりに「本人の確認をする」を出し、送られた操作も受け付けずに `/staff/login` へ移します。確かめると、元の画面に戻ります。戻り先（`?next`）は `/staff` の下のパスだけです。
- 「ほかの端末をログアウト」で、同じアカウントのほかのログインと、パスキーをすべて消せます（e2e `14-staff`）。共有アカウントに自分のスマホのパスキーを登録した人が、辞めた後もログインできないようにするためです。押せるのは、ログインから 10 分以内の人だけです（辞めた人が、ログインしたままの端末から、残った人を締め出せないようにする）。
- 同じ端末でログインし直すと（本人の確認も）、前のログインは消えます（`src/infra/staff-auth.ts`）。
- パスキーを登録すると、そのアカウントのメールアドレスに、日時と端末を知らせます（`src/infra/staff-auth.ts`）。心当たりが無いときは「ほかの端末をログアウト」を押すよう案内します（パスキーを 1 つずつ消す画面は、ありません）。
- 招待で参加できるのは、招待されたアドレスでログインした本人が、期限（7 日）内の参加待ちの招待を使うときだけです（プラグインが確かめる）。停止中の施設の招待では参加できません。
- 施設の画面は、開くたびに所属と施設の停止を確かめます（`src/domain/tenant.ts` の `canOpenTenant`）。停止するとログイン中のスタッフもすぐ使えません。
- スタッフの管理は、操作する人の役割と相手の役割から `src/domain/tenant.ts` の `canManageStaff`・`canChangeStaff` で判定し、通ったものだけ Better Auth の API を呼びます。プラグインも、招待・役割の変更・解除では同じ規則（担当者は扱えない、管理者は代表者に触れない、最後の代表者は外せない）で確かめ直します。ただし招待の取り消しでは、プラグインは取り消す招待の役割を確かめないので、`canManageStaff` だけが守ります（`cancelInvitation` を呼ぶ経路を足すときは、必ずこれを通す）。最後の代表者は、DB のトリガー（`migrations/0001_init.sql` の `tenantMember_keep_owner_on_update`・`tenantMember_keep_owner_on_delete`）でも外せません。
- 施設の設定は、画面を開くときも保存するときも、代表者か管理者かを確かめます（`src/http/staff.ts` の `openTenant`）。担当者には 403、ほかの施設のスタッフには、施設が無いときと同じ 404 を返します。設定のルートを足すと、`test/facility-screens.test.ts` がそのルートも確かめます。書き込みは、どれも URL の施設の行だけに絞ります。
- 操作の対象（スタッフ・招待）は、URL の施設のものだけから探します。ほかの施設の ID を入れても見つからず、何もしません（e2e `14-staff`）。
- 残る危険: スタッフの管理の操作の記録は、Better Auth の操作が済んだあとに書くので、記録の書き込みだけが失敗すると、操作だけが残ります。
- 残る危険: 招待されたメールを読める人は、本人として参加できます（会員のメールでのログインと同じ）。参加したあとで気づいたら、サービス管理者が施設を停止します。
- 残る危険: 会員の画面と同じオリジンなので、会員の画面にスクリプトを差し込まれると、ログイン中のスタッフの操作に及びます。CSP で自分のスクリプトだけを許して抑えています。

### ルートごとの値・メール・ログ・Cookie

| ルート | 受け取る値 | 返す値（画面・転送先） | 送るメール | ログ | 置く Cookie |
| --- | --- | --- | --- | --- | --- |
| `GET` `/staff/login` | `?next`（`/staff` の下のパスだけ） | パスキーでのログインと、メールアドレスの入力画面。`?next` があり、ログイン中なら、自分のアドレスの入った本人の確認の画面 | なし | なし | なし |
| `POST` `/staff/login` | メールアドレス、Turnstile のトークン、`?next`（同上。コードの入力まで引き継ぐ） | `/staff/login/code` へ（コードを使えないアドレスでも同じ） | 認証コード（アカウントか使える招待がある人だけ） | `code.send_failed`（画面には出さない） | `staff_otp_email`（暗号化） |
| `GET` `/staff/login/code` | `?next`（同上） | コードの入力画面（アドレスは伏せ字） | なし | なし | なし |
| `POST` `/staff/login/resend` | `?next`（同上） | コードの入力画面 | 認証コード（同上） | `code.send_failed`（画面には出さない） | なし |
| `POST` `/staff/login/verify` | コード、`?next`（同上） | `?next` の画面へ。無ければ `/staff` へ（はじめての人はアカウントができる）。誤りはコードの入力画面（コードを使えないアドレスでも同じ応答） | なし | なし | スタッフのセッション。`staff_otp_email` を消す |
| `GET` `POST` `/staff/api/auth/passkey/:operation{generate-register-options\|verify-registration\|generate-authenticate-options\|verify-authentication}` | パスキーの応答 | Better Auth の応答。登録はログインから 10 分以内の本人だけ | パスキーの登録の知らせ | 通知の失敗は共通のイベント（5xx は共通の診断ログ） | チャレンジの Cookie、スタッフのセッション |
| `POST` `/staff/logout` | なし | `/staff/login` へ | なし | なし | スタッフのセッションを消す |
| `POST` `/staff/sessions/revoke-others` | なし | `/staff` へ。同じアカウントの、ほかのセッションと、すべてのパスキーを消す。ログインから 10 分を過ぎていれば `/staff/login` へ | なし | なし | なし |
| `GET` `/staff` | `?done`（決まったコードだけを文に引く） | 自分のアドレス、所属している施設（役割・停止中）、参加できる招待 | なし | なし | なし |
| `POST` `/staff/invitations/:id/accept` | 招待の ID | `/staff` へ（使えない招待は失敗の案内） | なし | なし | なし |
| `GET` `/staff/t/:id` | 施設の ID、`?done`（決まったコードだけを文に引く） | 施設の名前と自分の役割。代表者・管理者には、スタッフ（メールアドレス・役割）と参加待ちの招待。所属していないか停止中なら 404 | なし | なし | なし |
| `POST` `/staff/t/:id/invite` | メールアドレス、役割 | `/staff/t/:id` へ。ログインから 10 分を過ぎていれば `/staff/login` へ（取り消し・役割の変更・解除も同じ） | スタッフへの招待（リンクなし） | 通知の失敗は共通のイベント | なし |
| `POST` `/staff/t/:id/invitations/:invitationId/cancel` | 招待の ID（その施設の参加待ちだけ） | `/staff/t/:id` へ | なし | なし | なし |
| `POST` `/staff/t/:id/members/:memberId/:operation{role\|remove}` | 所属の ID（その施設のものだけ）、役割（変更のとき） | `/staff/t/:id` へ | なし | なし | なし |
| `GET` `POST` `/staff/t/:id/settings` | 施設の ID、`?done`（決まったコードだけを文に引く）。保存は、ページのアドレス・紹介文・住所・行き方・電話番号 | 施設の案内と公開の状態。保存したら同じ画面へ。誤りがあれば 400 で同じ画面（この下の設定も同じ）。代表者・管理者でなければ 403、所属していないか停止中なら 404（この下のすべてで同じ） | なし | なし | なし |
| `GET` `POST` `/staff/t/:id/settings/booking` | 予約の受け方（刻み・長さ・期間・締め切り・名前を出すか） | 予約の受け方 | なし | なし | なし |
| `GET` `POST` `/staff/t/:id/settings/courts` | コートの名前と説明 | コートの一覧。`POST` はコートを足す | なし | なし | なし |
| `POST` `/staff/t/:id/settings/courts/joined` | 名前と説明、使う面（この施設の 1 面のコートだけ） | コートの一覧へ | なし | なし | なし |
| `GET` `POST` `/staff/t/:id/settings/courts/:courtId` | コートの ID（この施設のものだけ）、名前と説明 | コートを直す画面。保存したら一覧へ | なし | なし | なし |
| `POST` `/staff/t/:id/settings/courts/:courtId/:operation{up\|down\|hide\|show}` | コートの ID（この施設のものだけ） | コートの一覧へ | なし | なし | なし |
| `GET` `POST` `/staff/t/:id/settings/kinds` | 料金の種類の名前・注意書き・隠すか | 料金の種類 | なし | なし | なし |
| `GET` `POST` `/staff/t/:id/settings/courts/:courtId/rates` | コートの ID（この施設のものだけ）、曜日・時間帯・種類ごとの金額 | コートの料金。`POST` は料金を足す | なし | なし | なし |
| `POST` `/staff/t/:id/settings/courts/:courtId/rates/copy` | コートの ID（写す先と、写すもと。どちらもこの施設のものだけ） | コートの料金へ | なし | なし | なし |
| `POST` `/staff/t/:id/settings/courts/:courtId/rates/:rateId/delete` | コートと料金の ID（この施設のものだけ） | コートの料金へ | なし | なし | なし |
| `GET` `POST` `/staff/t/:id/settings/cancel-fees` | コートの予約とイベントの、キャンセル料の段 | キャンセル料 | なし | なし | なし |
| `POST` `/staff/t/:id/settings/publish` | なし | 施設の案内へ（足りないものがあれば公開しない） | なし | なし | なし |
| `POST` `/staff/t/:id/settings/unpublish` | なし | 施設の案内へ | なし | なし | なし |
| `GET` `/staff/passkey` | なし | パスキーの登録の画面。ログインから 10 分を過ぎていれば `/staff/login` へ | なし | なし | なし |
