-- ふさがっている面と時間（docs/booking.md「スケジュール表」）。予約もイベントも休業も、使う面ごとに 1 行を持つ。取り消したら行を消す。
-- 二重予約は、ここで断る（アプリが空きを確かめてから書き込むまでのあいだに、ほかの予約が入っても防げる）
create table "courtUse" (
  "id" text not null primary key,
  "tenantId" text not null,
  "courtId" text not null, -- 1 面のコート。つなげて貸すコートは、使う面の数だけ行を作る
  "startAt" text not null, -- ISO 8601（UTC）
  "endAt" text not null,
  "bookingId" text, -- 予約の行（0005_booking.sql）
  "eventId" text, -- イベントの行（0006_event.sql）
  "note" text, -- 休業の理由（書かなければ ''）。この 3 つは、どれか 1 つだけを入れる
  check (("bookingId" is null) + ("eventId" is null) + ("note" is null) = 2),
  check ("startAt" < "endAt"),
  check (unixepoch("endAt") - unixepoch("startAt") <= 86400), -- 1 行は 24 時間まで（src/infra/db/court-uses.ts が頼る）
  foreign key ("tenantId", "courtId") references "court" ("tenantId", "id") on delete cascade,
  foreign key ("tenantId", "bookingId") references "booking" ("tenantId", "id") on delete cascade,
  foreign key ("tenantId", "eventId") references "event" ("tenantId", "id") on delete cascade
);
create index "courtUse_court" on "courtUse" ("courtId", "startAt");
create index "courtUse_booking" on "courtUse" ("tenantId", "bookingId");
create index "courtUse_event" on "courtUse" ("tenantId", "eventId");

-- 同じ面の行どうしは重ならないので、新しい行の終わりより前に始まる行のうち、いちばん遅いものだけを見ればよい
create trigger "courtUse_no_overlap" before insert on "courtUse"
when (
  select "endAt" from "courtUse" where "courtId" = new."courtId" and "startAt" < new."endAt" order by "startAt" desc limit 1
) > new."startAt"
begin
  select raise(abort, 'court taken');
end;

create trigger "courtUse_single_court" before insert on "courtUse"
when exists (select 1 from "court" where "id" = new."courtId" and "parts" is not null)
begin
  select raise(abort, 'not a single court');
end;

create trigger "courtUse_no_move" before update of "courtId", "startAt", "endAt" on "courtUse"
begin
  select raise(abort, 'delete and insert instead');
end;
