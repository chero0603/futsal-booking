-- イベントと、その申し込みとキャンセル待ち（docs/booking.md「イベント」）。どれも施設ごとに持ち、別の施設の行は、下の外部キーで結べない

-- 使うコートは、courtUse に持つ。中止すると、courtUse の行だけを消す
create table "event" (
  "id" text not null primary key,
  "tenantId" text not null references "tenant" ("id") on delete cascade,
  "type" text not null check ("type" in ('pickup', 'tournament', 'school')), -- 個人参加・大会・スクール
  "name" text not null,
  "about" text not null, -- 対象やレベルなどの説明。無ければ ''
  "startAt" text not null, -- ISO 8601（UTC）
  "endAt" text not null,
  "capacity" integer not null check ("capacity" > 0), -- 定員（大会は、チームの数）
  "minimum" integer check ("minimum" between 1 and "capacity"), -- 最少の開催人数。決めなければ null
  "prices" text not null, -- 1 人分（大会は 1 チーム分）の料金（JSON。料金の種類の id から引く）
  "closeHours" integer not null check ("closeHours" >= 0), -- 開始の何時間前まで申し込めるか
  "showName" integer not null check ("showName" in (0, 1)), -- お客さんの表と一覧に出すか
  "canceledAt" text, -- 中止した時刻。中止していなければ null
  "version" integer not null default 1, -- 直すたびに 1 を足す（ほかの人が先に直したことに気づくため）
  "createdAt" text not null,
  unique ("tenantId", "id"),
  check ("startAt" < "endAt")
);
create index "event_start" on "event" ("tenantId", "startAt");

-- 1 行が、1 件の申し込み。何人分でも、まとめて 1 件にする。price・fees・code・status・cancelFee は、予約（booking）と同じ
create table "eventEntry" (
  "id" text not null primary key,
  "tenantId" text not null,
  "eventId" text not null,
  "customerId" text not null,
  "counts" text not null, -- 料金の種類ごとの人数（JSON。料金の種類の id から引く）
  "people" integer not null check ("people" > 0), -- 合わせた人数（大会は、チームの数）
  "price" integer not null check ("price" >= 0),
  "fees" text not null,
  "code" text not null unique,
  "status" text not null default 'booked' check ("status" in ('booked', 'arrived', 'noShow', 'canceled')),
  "arrivedBy" text check ("arrivedBy" in ('staff', 'customer')),
  "cancelFee" integer,
  "createdAt" text not null,
  "remindedAt" text, -- 前の日のお知らせを、最後に送信待ちに入れた時刻（予約と同じ）
  foreign key ("tenantId", "eventId") references "event" ("tenantId", "id") on delete cascade,
  foreign key ("tenantId", "customerId") references "customer" ("tenantId", "id") on delete cascade
);
create index "eventEntry_event" on "eventEntry" ("tenantId", "eventId");
create index "eventEntry_customer" on "eventEntry" ("customerId", "tenantId", "createdAt"); -- 0005_booking.sql のトリガーが、施設をまたいで引く

-- 申し込みを取り消したら（イベントの中止でも）、送信待ちの、前の日のお知らせをやめる。元には戻せないので、印は残してよい
create trigger "eventEntry_recall_reminder" after update of "status" on "eventEntry"
when new."status" = 'canceled'
begin
  delete from "mailOutbox" where "remindId" = new."id";
end;
-- イベントの名前を変えたら、送信待ちのお知らせをやめて、新しい名前で知らせ直す（0005_booking.sql の booking_recall_reminder と
-- 同じ）。お客さんのアドレスが変わったときは、customer_recall_reminder
create trigger "event_recall_reminder" after update of "name" on "event"
when new."name" <> old."name"
begin
  update "eventEntry" set "remindedAt" = null where "tenantId" = new."tenantId" and "eventId" = new."id"
    and exists (select 1 from "mailOutbox" where "remindId" = "eventEntry"."id" and "lockedUntil" is null);
  delete from "mailOutbox" where "remindId" in (
    select "id" from "eventEntry" where "tenantId" = new."tenantId" and "eventId" = new."id"
  );
end;

-- キャンセル待ち。1 行が、1 人（1 組）。空きが出ると、待っている全員にメールで知らせ、先に申し込んだ人から埋まる（自動では
-- 割り当てない）。申し込みではないので、受付番号・料金・状態は持たない。申し込むか、やめると、行を消す
create table "eventWait" (
  "tenantId" text not null,
  "eventId" text not null,
  "customerId" text not null,
  "counts" text not null, -- 待っている人数（eventEntry と同じ形）
  "createdAt" text not null,
  primary key ("tenantId", "eventId", "customerId"),
  foreign key ("tenantId", "eventId") references "event" ("tenantId", "id") on delete cascade,
  foreign key ("tenantId", "customerId") references "customer" ("tenantId", "id") on delete cascade
);
create index "eventWait_customer" on "eventWait" ("customerId", "tenantId"); -- 0005_booking.sql のトリガーが、施設をまたいで引く

create trigger "eventEntry_ends_wait" after insert on "eventEntry"
begin
  delete from "eventWait"
    where "tenantId" = new."tenantId" and "eventId" = new."eventId" and "customerId" = new."customerId";
end;
