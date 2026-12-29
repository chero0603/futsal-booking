# 公開前の確かめ

公開する前に、管理者が確かめて決めることです（索引は `README.md`）。本番環境に出す手順は `docs/production.md` にあります。Cloudflare（wrangler と、ブラウザのダッシュボード）にログインする前に AI エージェントを止めることと、終わったらログアウトすることは、そこの「本番環境に出す」のとおりに、ここの確かめでも行います。

## 公開前に Cloudflare の防御を確かめる

管理者が公開前に、ほかのサービスから隔離した検証用ゾーンと Worker で、ダミーの会員と管理下の宛先を使って少量ずつ試します。実環境で負荷試験はしません。変更前に経路、ルールの順序・条件・動作、通知先の設定名、戻せるバージョンを控えます。設定は一つずつ変え、次の順で確認します。

### 1. Workers Logs に残る情報を調べる

`wrangler.jsonc` の `observability` には、はじめから次の設定が入っています（外れると `test/wrangler-config.test.ts` が落ちます）。検証用の Worker でも、上書きせずに、同じ設定で確かめます。名前と意味は、Cloudflare の文書（[Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/)、[Wrangler の設定](https://developers.cloudflare.com/workers/wrangler/configuration/#observability)、[トレース](https://developers.cloudflare.com/workers/observability/traces/)）で確かめました（2026-12-28）。

| 設定 | 意味 |
| --- | --- |
| `logs.invocation_logs` が `false` | 呼び出し（要求と cron）ごとに 1 件の自動のログ（URL・ヘッダー・IP アドレスなど）を残さない |
| `redact_query_string` が `true` | ログとトレースで、要求の URL からクエリを除く。パスとヘッダーには効かない |
| `traces.enabled` が `false` | トレース（URL のパスも入る）を残さない。今の既定も `false` だが、Cloudflare は、`observability.enabled` だけでトレースも残すように変える予定（`compatibility_date` を新しくしたときから） |

残す割合（`head_sampling_rate`）は書かず、既定の 1（すべて）のままです。

URL に入る秘密のうち、LINE・Google からの戻りの `code`・`state` と、ログイン画面などの `next` は、クエリです。共有のリンク（`/r/:key`）と店頭の QR（`/f/:slug/in/:key`）の合い言葉は、パスなので、`redact_query_string` では守れません。`Referer` ヘッダーには、どちらの合い言葉も入りません（`docs/security-booking.md`）。

文書に無く、未確認のこと:

- アプリのログと例外に、要求の URL やヘッダーが付くか。付けば、パスの合い言葉も残ります。Cloudflare が URL の中の秘密と見なして伏せるのは、16 進なら 32 文字以上なので（[Tail Workers](https://developers.cloudflare.com/workers/runtime-apis/handlers/tail/#tailrequest) と同じ規則）、共有の合い言葉（32 文字）は伏せられ、QR の合い言葉（20 文字）は伏せられません。
- 呼び出しごとの自動のログを止めても、捕まえていない例外と、CPU 時間の超過など、アプリがログを出せずに止まったことが残るか。残らないものは、[Metrics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/) の Errors by outcome で件数だけを見ます。
- リアルタイムのログ（ダッシュボードの Live と `wrangler tail`。保存はされない）にも、これらの設定が効くか。

この設定が効くのは、Worker のログとトレースだけです。ゾーンの [Security Events](https://developers.cloudflare.com/waf/analytics/security-events/) には防御が働いた要求のパスが、Pro 以上のプランの [HTTP Traffic](https://developers.cloudflare.com/analytics/account-and-zone-analytics/zone-analytics/) には要求のパスとクエリが出ます。

確かめ方:

- 正常な画面表示、ダミーの `code`・`state` を付けた OAuth の戻り、共有のリンク、店頭の QR のリンク（ログインしていない端末でも開き、`next` の付いたログイン画面を通す。開いた後は、予約の一覧へも進む）を試します。検証専用の処理でも、目印をクエリ、パス（16 進の 20 文字と 32 文字）、Cookie、認証ヘッダー、`Referer`、本文に分けて入れ、固定文のログと未捕捉例外をそれぞれ発生させます。実際の秘密は使いません。
- 保存後の Logs で時刻を絞り、呼び出しごとの自動ログがなく（1 分ごとの cron のものも）、試験用のログと例外が届いたことを確認します。各レコードを開き、基盤が付けたリクエスト情報や例外の詳細も含めて全項目を調べます。目印、共有と QR の合い言葉、IP、会員情報、認証情報が残らないことを確認します。ログ未着なら判定を保留します。
- ダッシュボードの Live を開いて同じ要求を送り、URL が見えるか（見えるのは、開いている間だけ）を控えます。
- 漏れがあれば公開を止め、該当の出力・収集を止めて閲覧を制限し、影響範囲と秘密の失効の要否を調べます。修正後に再試験し、検証専用の処理は取り除きます。

### 2. 公開経路を絞る

1. Workers & Pages で対象 Worker の Domains & Routes を開き、独自ドメイン、別名、ワイルドカードのルート、[workers.dev](https://developers.cloudflare.com/workers/configuration/routing/workers-dev/)、[Version URLs](https://developers.cloudflare.com/workers/configuration/previews/) を棚卸しします。各経路でゾーンの防御が適用されるか確認します。
2. 管理下の独自ドメインで HTTPS と下記の正常系を先に確認します。既存のパスキーのホスト名、`BASE_URL`、OAuth の戻り先を維持します。不要な別名・ルートだけを削除し、不要な場合は Wrangler 設定の最上位に `"workers_dev": false` と `"preview_urls": false` を明記します。画面だけで停止すると再デプロイで戻ることがあります。
3. 反映後と再デプロイ後に、停止対象からログイン画面や認証 API に到達できず、正規ホストからは使えることを確認します。必要な経路まで止まったら、保護を確認した経路だけを控えた設定に戻し、再度両方を試します。

### 3. 防御と通知を確認する

- ゾーンのセキュリティ設定で [Free Managed Ruleset](https://developers.cloudflare.com/waf/managed-rules/) の有効状態と、既存のスキップ条件に認証経路が入っていないかを確認します。誤遮断は Security Events で時刻・ルール・動作を照合します。表示には標本化があるため、全件数として扱いません。
- アカウントの Notifications で [HTTP DDoS Attack Alert](https://developers.cloudflare.com/ddos-protection/reference/alerts/) の対象ゾーンと管理者のメール受信先を確認し、未設定なら追加します。送信サービスと独立した宛先でテスト通知の受信時刻を確認します。試験機能がなければ未確認とし、攻撃を再現しません。この通知では個々の WAF 拒否は分かりません。
- Turnstile を使う場合はウィジェットに対象ホストを登録し、同じ組の `TURNSTILE_SITE_KEY`（`docs/production.md` の手順 2）と `TURNSTILE_SECRET_KEY`（同じ文書の手順 3）を設定します。一方でも欠けると画面表示もサーバー検証も無効です。初回のメール送信で表示と成功を確認し、隔離環境で [テスト鍵](https://developers.cloudflare.com/turnstile/troubleshooting/testing/) の拒否例も試します。確認未完了の表示でメールが送られないことを確認します。再送と、会員登録・本人確認・メールアドレスの変更で送るコードには、この検証がありません。検証先の障害や鍵の不一致でも失敗し得るため、画面だけで攻撃と判定しません。テスト鍵は公開に使いません。

### 4. 無料のレート制限を試す

[Rate Limiting](https://developers.cloudflare.com/waf/rate-limiting-rules/) の Free 枠はゾーンで 1 ルールです。既存の用途があれば上書きしません。候補は、確認コードを送る次の 11 パスを、IP ごとに完全一致でまとめて数える設定です。

```text
http.request.uri.path in {"/login/email" "/login/email/resend" "/signup" "/signup/resend" "/reauth/email" "/email/change" "/email/change/resend" "/staff/login" "/staff/login/resend" "/admin/login" "/admin/login/resend"}
```

ホストや HTTP メソッドで絞れません。送信の POST に加えて画面の GET・再表示、同じ出口 IP の別端末、同じゾーンの別ホストの同一パスも対象です。先に同一 IP の複数端末でこれらを試し、通常ピークに余裕を持たせて期間・回数・遮断時間を決めます。検証用ゾーンだけで一時的に低い回数にして少数の GET で遮断と解除後の回復を確認し、候補値に戻して再試験します。衝突する場合は再送だけに絞り、それでも影響があれば適用を見送ります。パスキーなどの認証 API には掛けず、D1 の宛先別・IP 別制限と Better Auth の制限も維持します。

### 判定と復旧

変更の前後でメール送信、待ち時間後の再送と照合、LINE・Google の往復、パスキーの登録とログインを試し、予期しない遮断やチャレンジがないことを確認します。問題があれば公開を保留し、追加した制限だけを無効化するか、原因となったルール・通知設定・鍵の組を直前の確認済み状態に戻します。正常系と拒否例、通知の再受信を確認します。

検証日時、対象環境、設定の版、制限値、各試験の期待結果と実績、復旧結果、未確認事項を記録します。鍵、受信先、ログ原文は転記しません。実際の設定・受信・保存内容は管理者が確認するまで未検証です。

## 公開前の判断と費用試算

公開のときは、`AUTO_ERASE` を `count`（数えるだけ）のままにします。公開の 6 か月後までに、`count` の人数を見て `on` にします（手順は `docs/production.md`「消す設定にする」）。それまでは、使わなくなったお客さんの情報が、6 か月を過ぎても残ります。

無料枠で公開するかは、管理者が検証用 Worker で CPU の p99、D1 の課金行数と待ち時間、ピーク時の応答とエラー率を測ってから決めます。値が収まっても、無料枠をわざと使い切られると、全員が止まります（`docs/security-risks.md`）。違う確認コードを入れたときに D1 が書く行の数（`rows_written`）が、会員のアドレスとそうでないアドレスで同じかも、1 回比べます。診断ログと匿名集計の負荷は、手元で測っただけです（2026-12-18。DB の呼び出しと同期通信は増えず、p95 の増分を 5% 以内にする目標は一部で未達。確認コードの送信が全件失敗する 3 並列で 1.544 ms から 1.851 ms）。

次は無料枠などの 70% の目安です。日次は同じアカウントのほかの用途も含む直近 7 日の最大値、月次は当月の見込みで見ます。達しただけでは移行しません。

| 項目 | 70% の目安 | 次の判断 |
| --- | --- | --- |
| [Workers](https://developers.cloudflare.com/workers/platform/pricing/) | 7 万要求/日、認証の CPU p99 が 7 ms | 停止が見込まれれば Paid を比較 |
| [D1](https://developers.cloudflare.com/d1/platform/pricing/) | 読取 350 万行/日、書込 7 万行/日、1 DB 350 MB | SQL と保存期間を点検し、不足なら Paid を比較 |
| [Observability](https://developers.cloudflare.com/observability/pricing/) | 0.35 GB/日 | 自動記録と重複を確認（取込が止まると復旧用のログも欠ける） |
| [Analytics Engine](https://developers.cloudflare.com/analytics/analytics-engine/pricing/) | 7 万点/日、7,000 照会/日 | 課金の状況を再確認 |
| [Images](https://developers.cloudflare.com/images/pricing/) | 3,500 変換/月 | 変換数と配信方法を点検 |
| [R2](https://developers.cloudflare.com/r2/pricing/) | 7 GB-month、月 A 70 万回・B 700 万回 | 従量費を確認 |
| [XServer SMTP](https://www.xserver.ne.jp/support/faq/service_mail_transmission_limit.php) | 1,050 通/時、10,500 通/日 | 遅延や拒否が続けば専用の配送サービスを比較 |

- スケジュール表と台帳は、見えている間、1 分ごとに取り直します。1 回に読むのは、4 面・1 面に 1 日 8 件で、約 930 行と 1,160 行です（2026-12-27、手元の D1 の `rows_read`）。1 日 10 時間見せた画面 5〜6 つで、読取の目安に届きます。
- 「数字」の画面が 1 回に読むのは、同じ施設で、1 週間なら約 5,400 行、1 年なら約 19 万行です（2026-12-29、同上。どちらも、勧める時間を選ぶための、これからの 7 日のふさがりの約 270 行を含む）。押して開く内訳は、いちばん多いコート別で、1 週間なら約 2,100 行、1 年なら約 10 万行です。取り直しはしません（`docs/security-stats.md`）。週のまとめのメールは、月曜の 7 時から、1 分に 1 施設ずつ、同じ約 5,400 行を読みます。手元の Node では、1 施設の計算に、はじめの 1 回で 5〜9 ms かかるので（2026-12-29。これからの 7 日が埋まっている施設ほど長い）、公開した後の最初の月曜に、1 分ごとの処理の CPU が 10 ms に収まり、7 時台に届いたかを確かめます。
- CPU は、台帳の 1 週間の表、枠を選ぶ窓、コートを借りる画面（`/court?date=…`）、予約の確定、名簿（100 人分）と予約とイベント（50 件分ずつ）の確認と取り込み、「数字」の画面と内訳（起動してすぐの 1 回目も）、1 週間分の複製（100 回分）の確かめと作成、「この回から後」（12 回分）をまとめて直す・中止する確かめと保存、イベントに申し込んだ人への連絡の送信、イベントの多い一覧、予約の多い会員の退会と、メールがたまったときの 1 分ごとの処理も測ります（無料枠は、どれも 1 回 10 ms まで）。複製は、続きを持つ長いアドレスで、最後まで進めるかも 1 回見ます。コートを借りる画面は、並べる施設を 30 件までにしているので、公開中の施設が 100 件でも、手元では約 10 ms です（2026-12-24、4 面・1 面に 1 日 8 件）。その半分近くは、施設が 1 件も無くてもかかる分です。1 分ごとの処理は、SES で 15 通を送るだけで、手元の workerd では 5〜7 ms です（2026-12-24、D1 の分は別）。
- 7 万要求/日に近づき、静的な要求が 20% 以上なら、CSS・JS だけを [Static Assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) で直接配信できるか調べます。
- 1 日 8 万実行・平均 CPU 5 ms なら月 240 万実行・1,200 万 CPU ms です。Workers Paid は月 1,000 万実行・3,000 万 CPU ms まで基本料 5 ドル、月 1,500 万実行・平均 7 ms なら 5 + 5 × 0.30 + 75 × 0.02 = 8 ドルです（税・為替・ほかの製品は別）。仮の予算を月 10 ドルとし、7 ドルの見込みで調べ、9 ドルで対策を決めます。
