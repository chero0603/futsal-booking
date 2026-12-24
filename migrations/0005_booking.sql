-- 施設のお客さんと、コートの予約（docs/booking.md「予約」）。どちらも施設ごとに持ち、別の施設の行は、下の外部キーで結べない

create table "customer" (
  "id" text not null primary key,
  "tenantId" text not null references "tenant" ("id") on delete cascade,
  "userId" text references "user" ("id") on delete set null, -- ネットで予約した会員。同じ施設では、1 人に 1 行
  "email" text, -- 同じ施設では、1 つのアドレスに 1 行。聞いていなければ null
  "name" text not null, -- 退会した会員なら ''
  "phone" text not null, -- ハイフンなしの数字。退会した会員なら ''
  "byStaff" integer not null default 0 check ("byStaff" in (0, 1)), -- いまの名前と電話番号を、スタッフが聞いて入れたか
  "bySelf" integer not null default 0 check ("bySelf" in (0, 1)), -- いまの名前と電話番号を、このアドレスの本人がネットで入れたか（どちらも同じものを入れれば、両方 1）
  "emailUsed" integer not null default 0 check ("emailUsed" in (0, 1)), -- いまのアドレスを、本人が確かめて、ネットの予約に使ったか
  "memberUntil" text, -- 施設のメンバーの期限の日（日本時間の YYYY-MM-DD）。この日の利用まで、メンバーの料金になる。メンバーでなければ null
  "createdAt" text not null,
  unique ("tenantId", "id"),
  unique ("userId", "tenantId"), -- 施設をまたいで、会員とアドレスから引けるように、どちらも先に置く
  unique ("email", "tenantId")
);
create index "customer_phone" on "customer" ("phone", "tenantId");

-- ふさがっている面と時間は、courtUse に持つ
create table "booking" (
  "id" text not null primary key,
  "tenantId" text not null,
  "courtId" text not null, -- つなげて貸すコートなら、そのコートの ID
  "customerId" text not null,
  "startAt" text not null, -- ISO 8601（UTC）
  "endAt" text not null,
  "kind" text not null, -- 料金の種類（facility.kinds の id）
  "price" integer not null check ("price" >= 0), -- 予約したときに決めた料金（円）
  "fees" text not null, -- 予約したときの、キャンセル料の段（JSON。src/domain/cancel-fee.ts）
  "teamName" text not null, -- 無ければ ''
  "showName" integer not null check ("showName" in (0, 1)), -- お客さんの表に、チーム名を出すか
  "memo" text not null default '', -- スタッフだけが見るメモ。無ければ ''
  "code" text not null unique, -- 受付番号（8 桁の数字）
  "status" text not null default 'booked' check ("status" in ('booked', 'arrived', 'noShow', 'canceled')), -- arrived は受付済み、noShow は来なかった
  "arrivedBy" text check ("arrivedBy" in ('staff', 'customer')), -- 受け付けた人（customer は、お客さんが店頭の QR で）。受付済みでなければ null
  "cancelFee" integer, -- 取り消したときか、来なかったときに決めたキャンセル料（円）
  "version" integer not null default 1, -- 直すか、受付か取り消しで状態を変えるたびに 1 を足す（ほかの人が先に変えたことに気づくため）
  "shareKey" text unique, -- 共有のリンクの合い言葉（src/domain/share.ts）。共有していなければ null
  "createdAt" text not null,
  "remindedAt" text, -- 前の日のお知らせ（src/domain/reminder.ts）を、最後に送信待ちに入れた時刻。まだなら null
  unique ("tenantId", "id"),
  check ("startAt" < "endAt"),
  foreign key ("tenantId", "courtId") references "court" ("tenantId", "id") on delete cascade,
  foreign key ("tenantId", "customerId") references "customer" ("tenantId", "id") on delete cascade
);
create index "booking_customer" on "booking" ("customerId", "tenantId", "createdAt"); -- 下のトリガーが、施設をまたいで引く
create index "booking_start" on "booking" ("tenantId", "startAt"); -- 1 日の予約の一覧

-- 前の日のお知らせに書いたことが変わったら（取り消したときも）、送信待ちのお知らせをやめる
create trigger "booking_recall_reminder" after update on "booking"
when (new."startAt", new."endAt", new."courtId", new."price", new."status")
  <> (old."startAt", old."endAt", old."courtId", old."price", old."status")
begin
  update "mailOutbox" set "state" = 'recalled' where "remindId" = new."id";
end;

-- お客さんのメールアドレスが変わったとき（会員が変えた、スタッフが直した、退会して消えた）も、同じようにやめる。前のアドレスには
-- 届けず、新しいアドレスに知らせ直す。イベントの申し込み（0006_event.sql）も同じ
create trigger "customer_recall_reminder" after update of "email" on "customer"
when new."email" is not old."email"
begin
  update "mailOutbox" set "state" = 'recalled' where "remindId" in (
    select "id" from "booking" where "tenantId" = new."tenantId" and "customerId" = new."id"
    union all select "id" from "eventEntry" where "tenantId" = new."tenantId" and "customerId" = new."id"
  );
end;

-- 退会するか、会員でないお客さんのアドレスをスタッフが直したら、その人の予約の共有を止める（前のアドレスの人は、もう自分で
-- 止められない）。会員が自分でアドレスを変えたときは、続ける
create trigger "customer_stop_sharing" after update of "userId", "email" on "customer"
when new."userId" is null and (old."userId" is not null or new."email" is not old."email")
begin
  update "booking" set "shareKey" = null where "tenantId" = new."tenantId" and "customerId" = new."id";
end;

-- 会員の利用を停止したときも、同じように止める（停止中は、ログインして止められない）。再開しても、戻さない
create trigger "user_stop_sharing" after update of "banned" on "user"
when new."banned" = 1
begin
  update "booking" set "shareKey" = null where "customerId" in (
      select "id" from "customer"
      where "userId" = new."id" or ("userId" is null and "email" = new."email" and new."emailVerified" = 1)
    );
end;

-- やめたお知らせを消す。届いていなければ、知らせた印も消して、新しい内容で知らせ直せるようにする。送っている途中のものは、届いたかが
-- 分かってから消す（src/infra/db/mail-outbox.ts の retry が、確保を外したとき。届いたら markSent が消し、知らせ直さない）
create trigger "mailOutbox_recall_reminder" after update on "mailOutbox"
when new."state" = 'recalled' and new."lockedUntil" is null
begin
  update "booking" set "remindedAt" = null where "id" = new."remindId" and new."unsure" = 0;
  update "eventEntry" set "remindedAt" = null where "id" = new."remindId" and new."unsure" = 0;
  delete from "mailOutbox" where "id" = new."id";
end;

-- 会員が退会したら、その会員のお客さんの行（まだ結んでいない、確かめたアドレスが同じ行も）から、だれか分かる値を消す。
-- 予約の記録は、施設に残す（退会の画面と API の、どちらで退会しても通る。登録の途中で作り損ねた会員を消すときは、先に
-- 「確かめていない」に戻して、ここで消えないようにする。src/infra/signup-completion.ts）
create trigger "customer_forget" before delete on "user"
begin
  delete from "eventWait" where "customerId" in (
      select "id" from "customer"
      where "userId" = old."id" or ("userId" is null and "email" = old."email" and old."emailVerified" = 1)
    );
  update "customer" set "userId" = null, "email" = null, "name" = '', "phone" = '', "memberUntil" = null
    where "userId" = old."id" or ("userId" is null and "email" = old."email" and old."emailVerified" = 1);
end;

-- 会員がメールアドレスを変えたら、その会員のお客さんの行も変える（アドレスを変える所は、会員の画面と管理画面の 2 つある）。
-- 前のアドレスを後で別の人が使っても、その人のものにならないように、前のアドレスで入れた行を先に会員と結ぶ。
-- 新しいアドレスの行が別にあれば、1 行にまとめる（名前・電話番号・それをスタッフが聞いたか・メンバーの期限は、期限の遅いほうの
-- ものを残す）
create trigger "customer_follow_email" after update of "email" on "user"
when new."email" <> old."email"
begin
  update "customer" set "userId" = new."id"
    where "email" = old."email" and "userId" is null and old."emailVerified" = 1;
  update "booking" set "customerId" = (
      select "id" from "customer" where "userId" = new."id" and "tenantId" = "booking"."tenantId"
    ) where "customerId" in (
      select other."id" from "customer" other join "customer" mine on mine."userId" = new."id" and mine."tenantId" = other."tenantId"
      where other."email" = new."email" and other."userId" is null
    );
  -- イベントの申し込み（0006_event.sql）も、同じように移す
  update "eventEntry" set "customerId" = (
      select "id" from "customer" where "userId" = new."id" and "tenantId" = "eventEntry"."tenantId"
    ) where "customerId" in (
      select other."id" from "customer" other join "customer" mine on mine."userId" = new."id" and mine."tenantId" = other."tenantId"
      where other."email" = new."email" and other."userId" is null
    );
  -- キャンセル待ちも移す。どちらの行でも同じイベントを待っていれば、残ったほうは、下でお客さんの行と一緒に消える
  update or ignore "eventWait" set "customerId" = (
      select "id" from "customer" where "userId" = new."id" and "tenantId" = "eventWait"."tenantId"
    ) where "customerId" in (
      select other."id" from "customer" other join "customer" mine on mine."userId" = new."id" and mine."tenantId" = other."tenantId"
      where other."email" = new."email" and other."userId" is null
    );
  -- まとめたことで、もう申し込んでいるイベントを待つことになったら、待つのは終わり
  delete from "eventWait" where "customerId" in (select "id" from "customer" where "userId" = new."id") and exists (
      select 1 from "eventEntry" n where n."tenantId" = "eventWait"."tenantId" and n."eventId" = "eventWait"."eventId"
        and n."customerId" = "eventWait"."customerId" and n."status" <> 'canceled'
    );
  update "customer" set ("name", "phone", "byStaff", "bySelf", "memberUntil") = (
      select same."name", same."phone", same."byStaff", same."bySelf", same."memberUntil" from "customer" same
      where same."tenantId" = "customer"."tenantId"
        and (same."userId" = new."id" or (same."userId" is null and same."email" = new."email"))
      order by same."memberUntil" desc, same."userId" is null limit 1
    ) where "userId" = new."id";
  delete from "customer" where "email" = new."email" and "userId" is null
    and "tenantId" in (select "tenantId" from "customer" where "userId" = new."id");
  update "customer" set "email" = new."email" where "userId" = new."id";
end;
