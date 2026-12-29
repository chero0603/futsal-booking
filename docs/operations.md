# 本番の運用

本番の運用のメモです（索引は `README.md`）。本番に届くコマンドは人だけが実行し、その前と後は、`docs/production.md`「本番環境に出す」のとおりにログインとログアウトをします。

## 運用メモ

ピーク時の応答時間と費用の見直しは、`docs/release-check.md`「公開前の判断と費用試算」のとおりに行います。外部からの到達性は[ログイン画面の外形監視](login-monitor.md)で、確認コードの送信と照合の異常は[確認コードの異常の通知](code-alerts.md)で確認します。

- 確認コード（ログイン・本人確認・会員登録・メールアドレスの登録と変更のメール）を送れなければ、画面にその旨を出します。そのため、これらの画面は送信が終わるまで応答を待ち、送信は、送り直しも含めて 5 秒ほどで打ち切ります。送り直すのは、SES が 429・5xx を返したときの 2 回までです。SMTP では送り直しません（レンタルサーバーの 4xx は送信数の上限のことが多く、送り直すと悪化するため）。
- ほかのメール（予約の確認、新しい端末など）は、D1 の送信待ちに入れ、応答の後（10 通まで）と 1 分ごとの処理で送ります（順番は `docs/booking.md`「前の日のお知らせ」）。送れなくても、ログインや予約はそのまま済みます（失敗はログに出ます）。1 通は 30 秒で打ち切り、その場では送り直しません。次の処理から、間隔を 1 分から 1 時間まで延ばして送り直し、入れてから 24 時間たっても送れなければ（打ち間違えたアドレスなど）、やめて毎日の掃除で消します。受付後に接続が切れると成否が分からず、送り直して重複する可能性があります（前の日のお知らせと週のまとめだけは、送り直しません）。
- 1 分ごとの処理が 1 回に送るのは 15 通（1 時間に 900 通）までで、SMTP の目安（`docs/release-check.md`）と、[外に送れる回数](https://developers.cloudflare.com/workers/platform/limits/#subrequests)（無料は 1 回の実行で 50 回）に収めています。前の日のお知らせ（`docs/booking.md`）は 18 時から 24 時までに送るので、ほかのメールと合わせて一晩に 5,400 通までです。毎回、次の日の予約を読み直すので、5,400 件なら、D1 の読取も一晩に約 500 万行の見積もりです（2026-12-24、手元の D1）。近づいたら、有料プランにして、`src/infra/notification-outbox.ts` の数を上げます（SMTP では目安を超えるので、先に専用の配送サービスへ替えます）。
- 週のまとめ（`docs/booking-staff.md`「数字」）は、月曜の 7 時から、同じ 1 分ごとの処理が、ほかのメールを送り終えた後に、受け取る人のいる施設を 1 つずつ数えて、送信待ちに入れます（60 施設で 8 時ごろまで）。途中で落ちたか、CPU の上限で止められた施設は、1 時間たってから数え直します。ほかの施設とほかのメールは、待たせません。処理が遅れて、その日の最後の回（23 時 59 分）まで残った施設は、続けて数え、その回で送ります（ほかのメールと合わせて 15 通まで）。
- `BASE_URL` が `https://` のとき、Cookie は `Secure` 付き（端末と登録の途中の Cookie は `__Host-` 付き）になり、HSTS ヘッダーも付きます。
- LINE アプリ内のブラウザではパスキーが使えない場合があります。その場合は Safari や Chrome で開き直すよう画面に案内しています。

### 最初のサービス管理者を招待するとき

2 人目からは管理画面（`/admin/admins`）で招待します。最初の 1 人だけ、人が本番の D1 に招待を足します（メールアドレスは小文字で書く）。招待のメールは送られないので、7 日以内に `/admin` を開き、「はじめて使う方」にそのメールアドレスを入力して、届いたコードを入れ、パスキーを登録します。

```sh
npx wrangler d1 execute DB --remote --command "INSERT INTO adminUser (id, name, email, emailVerified, joinedBefore, inviteExpiresAt, createdAt, updatedAt) VALUES (lower(hex(randomblob(16))), '<メールアドレス>', '<メールアドレス>', 0, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+7 days'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ON CONFLICT (email) DO UPDATE SET inviteExpiresAt = excluded.inviteExpiresAt"
```

7 日を過ぎてしまったら、同じコマンドをもう一度流すと、期限が延びます。1 人だけだと、パスキーを失くしたときに画面から戻せません。早めに 2 人目を招待します。

### 管理者が全員入れなくなったとき

パスキーを失くした管理者は、ほかの管理者が管理画面の「パスキーをやり直す」で戻します。ほかに入れる管理者がいないときだけ、人が本番の D1 でパスキーとログイン状態を消します（失くした端末がログイン中のことがあるため）。本人は、7 日以内に、はじめて使うときと同じ手順で登録し直します。この操作は画面の「操作の記録」に残らないので、日時と理由を別に控えます。

```sh
npx wrangler d1 execute DB --remote --command "UPDATE adminUser SET inviteExpiresAt = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+7 days'), joinedBefore = 1 WHERE email = '<メールアドレス>'; DELETE FROM adminPasskey WHERE userId = (SELECT id FROM adminUser WHERE email = '<メールアドレス>'); DELETE FROM adminSession WHERE userId = (SELECT id FROM adminUser WHERE email = '<メールアドレス>')"
```

### ストアの審査用のログイン

審査に出す前に、審査用の施設を作り、`REVIEW_LOGIN_EMAIL` と `REVIEW_LOGIN_CODE` を登録します。公開中も、使える状態を保ちます。手順は[ストアの審査の用意](store-review.md)にあります。

### 不適切なアイコンを消すとき

管理機能ができるまでは、人が本番の R2 と D1 を直します（本番に届くコマンドは人が実行する）。配信の画像は、見るたびに確かめ直させているので、消せばすぐに見られなくなります。

`icon.delete_failed`（変更や退会のときに、画像を消し損ねた）が出ても、手で消す必要はありません。会員が使っていない画像は、毎日の掃除がすべて消します。`cleanup.failed` が続いていないことだけを確かめます。

1. 画像の URL（`/icons/<キー>.webp`）から、キーの会員を確かめる

   ```sh
   npx wrangler d1 execute DB --remote --command "SELECT id, username, iconKey FROM user WHERE iconKey = '<キー>'"
   ```

2. 画像を消す

   ```sh
   npx wrangler r2 object delete futsal-booking-icons/icons/<キー>.webp --remote
   ```

3. 会員のアイコンを未設定にする（人の形の既定のアイコンに戻る）

   ```sh
   npx wrangler d1 execute DB --remote --command "UPDATE user SET iconKey = NULL, updatedAt = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE iconKey = '<キー>'"
   ```

### お問い合わせを受けたとき（メールアドレス・電話番号）

管理画面（`/admin/members`）で行います（#97。決まりは `docs/rules.md` の「サービス管理者」の「会員の連絡先を直す」）。本人の確かめ方（登録の日時や、登録があればお名前・電話番号を伺うなど）と、確かめられなかったときの扱いは、運営が決めます。

1. 管理画面の「会員」で、伺ったメールアドレス・携帯電話番号・会員の ID のどれかを入れて探す（完全一致だけ。連絡先は伏せて出る）
2. 会員の画面で、次のどちらかを行う。理由には問い合わせの番号などを書き、お名前・連絡先は書かない
   - メールアドレスが使えなくなった会員: 「メールアドレスを書き換える」に新しいアドレスを入れる。会員のログイン中の端末はすべてログアウトし、前と新しいアドレスに通知が届く
   - ほかの会員が登録している電話番号: 番号を登録している前の会員を探し、「電話番号を外す」。前の会員の確認済みのアドレスに通知が届き、その会員は電話番号の登録が無いまま使える
3. 乗っ取られてメールアドレスを変えられたと分かったとき（前のアドレスに届く通知から問い合わせがあったときなど）は、メールアドレスを書き換えたうえで、乗っ取られたあとに足されたパスキーと LINE・Google を確かめて消す。これは管理画面ではできないので、人が本番の D1 で行う（本番に届くコマンド（`--remote`）は人が実行する。`createdAt` で見分ける）

   ```sh
   npx wrangler d1 execute DB --remote --command "SELECT id, name, createdAt FROM passkey WHERE userId = '<会員の id>'"
   npx wrangler d1 execute DB --remote --command "SELECT id, providerId, createdAt FROM account WHERE userId = '<会員の id>'"
   npx wrangler d1 execute DB --remote --command "DELETE FROM passkey WHERE id = '<消すパスキーの id>' AND userId = '<会員の id>'"
   npx wrangler d1 execute DB --remote --command "DELETE FROM account WHERE id = '<消すログイン方法の id>' AND userId = '<会員の id>'"
   ```

### 情報を消してほしいと頼まれたとき

自分で消せる会員には、マイページの「退会する」を案内します。ここで消すのは、自分では消せない次の 3 つの人です（決まりは `docs/data-retention.md`「自分では消せない人」）。会員でないお客さんは、消す設定にした後は、頼まれなくても最後の利用から 6 か月で消えるので（同「会員でないお客さん」）、それより早く消してほしいときに使います。消したものは戻せません。お名前・連絡先は、コマンドの履歴に残るので、文に書きません（使うのは番号だけ）。

| 頼んだ人 | 本人の確かめ方 |
| --- | --- |
| 登録せずに予約した人 | 予約のときのメールアドレスから、受付番号（分からなければ、施設と利用した日時）を書いて問い合わせてもらう。差出人は偽れるので、下の 1 で出たアドレスに確かめのメールを送り、返信が来たら本人とする |
| スタッフが、メールアドレス無しで控えたお客さん | 施設と利用した日時を伺い、その施設に、控えのお名前・電話番号の本人かを確かめてもらう。下の 1 でアドレスが出たお客さんは、上と同じ |
| 利用を停止している会員 | 登録のメールアドレスに確かめのメールを送り、返信をもらう。乗っ取りの疑いで止めた人は、アドレスが本人のものと限らないので、登録の日時や予約した施設と日時も伺い、管理画面の登録日時と、下の「利用を停止している会員を消す」の 3 で出る予約に合うかを見る |

確かめられなければ消しません。記録があるかどうかも、確かめられるまでは伝えません。

**会員でないお客さんを消す**

1. 受付番号から、お客さんの番号（`id`）と、本人を確かめるアドレスを引く。受付番号が分からなければ、伺った施設に、お客さんの番号（お客さんの画面のアドレスの最後。`/customers/` の後）を聞き、同じ所に入れる。同じアドレスの、ほかの施設の行も出る。`userId` のある行は会員なので、ここでは消さない

   ```sh
   npx wrangler d1 execute DB --remote --command "SELECT c.id, t.name AS facility, c.userId, c.email FROM customer c JOIN tenant t ON t.id = c.tenantId WHERE c.id IN (SELECT o.id FROM customer o JOIN customer m ON o.id = m.id OR o.email = m.email WHERE m.id = '<受付番号かお客さんの番号>' OR m.id IN (SELECT customerId FROM booking WHERE code = replace('<受付番号かお客さんの番号>', ' ', '') UNION SELECT customerId FROM eventEntry WHERE code = replace('<受付番号かお客さんの番号>', ' ', '')))"
   ```

2. 消す前に、番号ごとに、次の文で 1 件だけ出ることを見る。何も出なければ、これからの予約か申し込みがあるか、会員か、番号が違うので、消さない。これからの予約は、先に本人か施設に取り消してもらう（使っている最中なら、終わるまで待つ）

   ```sh
   npx wrangler d1 execute DB --remote --command "SELECT id FROM customer WHERE id = '<お客さんの番号>' AND name <> '' AND userId IS NULL AND NOT EXISTS (SELECT 1 FROM booking b WHERE b.customerId = customer.id AND b.status IN ('booked', 'arrived') AND b.endAt > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AND NOT EXISTS (SELECT 1 FROM eventEntry n JOIN event e ON e.id = n.eventId WHERE n.customerId = customer.id AND n.status IN ('booked', 'arrived') AND e.endAt > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))"
   ```

3. 同じ条件で消す

   ```sh
   npx wrangler d1 execute DB --remote --command "DELETE FROM customer WHERE id = '<お客さんの番号>' AND name <> '' AND userId IS NULL AND NOT EXISTS (SELECT 1 FROM booking b WHERE b.customerId = customer.id AND b.status IN ('booked', 'arrived') AND b.endAt > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AND NOT EXISTS (SELECT 1 FROM eventEntry n JOIN event e ON e.id = n.eventId WHERE n.customerId = customer.id AND n.status IN ('booked', 'arrived') AND e.endAt > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) RETURNING id"
   ```

**利用を停止している会員を消す**

1. 管理画面の「会員」で、伺ったアドレスで探し、停止した日と理由を見る。無ければ、下の「この会員の操作の記録」で見る。どちらにも無ければ、迷惑行為で止めた人と同じに扱う
2. 迷惑行為で止めた人は、消すか、いつ消すかを、運営が 1 件ずつ決める。消すと、同じアドレスで登録し直せるため。ほかの理由なら、そのまま進む
3. 会員の番号（会員の画面のアドレスの最後）で、予約と申し込みの施設・日時（日本時間）・状態を引く（会員の画面には出ない）。終わっていない `booked` か `arrived` があれば、停止中は自分で取り消せないので、出た施設に取り消してもらう（使っている最中なら、終わるまで待つ）

   ```sh
   npx wrangler d1 execute DB --remote --command "WITH mine AS (SELECT p.id, t.name AS facility FROM user u JOIN customer p ON p.userId = u.id OR (p.userId IS NULL AND p.email = u.email) JOIN tenant t ON t.id = p.tenantId WHERE u.id = '<会員の番号>') SELECT m.facility, b.status, strftime('%Y-%m-%d %H:%M', b.startAt, '+9 hours') AS startsAt, strftime('%Y-%m-%d %H:%M', b.endAt, '+9 hours') AS endsAt FROM mine m JOIN booking b ON b.customerId = m.id UNION ALL SELECT m.facility, n.status, strftime('%Y-%m-%d %H:%M', e.startAt, '+9 hours'), strftime('%Y-%m-%d %H:%M', e.endAt, '+9 hours') FROM mine m JOIN eventEntry n ON n.customerId = m.id JOIN event e ON e.id = n.eventId ORDER BY startsAt DESC"
   ```

4. 消す前に、次の文で 1 件だけ出ることを見る。何も出なければ、停止していないか、これからの予約か申し込みがあるか、番号が違うので、消さない

   ```sh
   npx wrangler d1 execute DB --remote --command "SELECT id FROM user WHERE id = '<会員の番号>' AND banned = 1 AND NOT EXISTS (SELECT 1 FROM booking b JOIN customer p ON p.id = b.customerId WHERE (p.userId = user.id OR (p.userId IS NULL AND p.email = user.email)) AND b.status IN ('booked', 'arrived') AND b.endAt > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AND NOT EXISTS (SELECT 1 FROM eventEntry n JOIN event e ON e.id = n.eventId JOIN customer p ON p.id = n.customerId WHERE (p.userId = user.id OR (p.userId IS NULL AND p.email = user.email)) AND n.status IN ('booked', 'arrived') AND e.endAt > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))"
   ```

5. 同じ条件で消す

   ```sh
   npx wrangler d1 execute DB --remote --command "DELETE FROM user WHERE id = '<会員の番号>' AND banned = 1 AND NOT EXISTS (SELECT 1 FROM booking b JOIN customer p ON p.id = b.customerId WHERE (p.userId = user.id OR (p.userId IS NULL AND p.email = user.email)) AND b.status IN ('booked', 'arrived') AND b.endAt > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AND NOT EXISTS (SELECT 1 FROM eventEntry n JOIN event e ON e.id = n.eventId JOIN customer p ON p.id = n.customerId WHERE (p.userId = user.id OR (p.userId IS NULL AND p.email = user.email)) AND n.status IN ('booked', 'arrived') AND e.endAt > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) RETURNING id"
   ```

**どちらも、消した後に**

1. 返った番号（`RETURNING`）が 1 件だけで、頼まれた人のものかを見る。D1 が出す `changes` は、一緒に変わった予約なども数えるので、使わない。同じ文をもう一度流すと、何も返らない
2. 消えるものと残るものは、退会のときと同じ（`docs/data-retention.md`「退会」）。メモ・キャンセル待ち・受付番号も、その場で消える。会員のアイコンの画像は毎日の掃除で、操作の記録にある番号と理由は 2 日以内に消える
3. この操作は画面の「操作の記録」に残らないので、頼まれた日・消した日・3 つのうちのどの人か・行った人・問い合わせの番号を、別に控える。迷惑行為で止めた人は、決めたこと（消さないと決めたときも）とその理由も控える。お名前・連絡先と、消した番号は書かない
4. 頼んだ人に、次を伝える
   - 消えたもの: お名前・電話番号・メールアドレス・施設のメモ・チーム名・受付番号・共有のリンク。会員なら、会員情報とログイン方法も
   - 施設に残るもの: 日時・コート・料金・キャンセル料・人数・状態。だれのものか分からない形で、期限を決めずに残る
   - 施設が、アドレス無しか、ほかのアドレスで控えた記録は、本人のものと分からないので残る。それも消してほしければ、施設と利用した日時を知らせてもらい、上の「会員でないお客さんを消す」で消す
   - データベースの控えには、無料プランで 7 日、有料プランで 30 日残る（いまのプランのほうだけを伝える）
   - 施設が前に書き出したファイルと、取り込んだ元の表は、このサービスからは消せない。消してほしければ、施設に頼む
   - LINE で登録した会員なら、LINE に出した許可は残る。LINE アプリの「連動アプリ」から外せる
5. 後でデータベースを控えから戻すと、消した人の情報も戻る。`docs/production.md`「データベースを控えから戻す」の順で、もう一度消す
