-- 施設のお客さんと、コートの予約（docs/booking.md「予約」）。どちらも施設ごとに持ち、別の施設の行は、下の外部キーで結べない

create table "customer" (
  "id" text not null primary key,
  "tenantId" text not null references "tenant" ("id") on delete cascade,
  "email" text, -- 同じ施設では、1 つのアドレスに 1 行。聞いていなければ null
  "name" text not null,
  "phone" text not null, -- ハイフンなしの数字
  "createdAt" text not null,
  unique ("tenantId", "id"),
  unique ("tenantId", "email")
);
create index "customer_phone" on "customer" ("tenantId", "phone");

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
  "cancelFee" integer, -- 取り消したときか、来なかったときに決めたキャンセル料（円）
  "version" integer not null default 1, -- 直すか、受付の状態を変えるたびに 1 を足す（ほかの人が先に変えたことに気づくため）
  "createdAt" text not null,
  unique ("tenantId", "id"),
  check ("startAt" < "endAt"),
  foreign key ("tenantId", "courtId") references "court" ("tenantId", "id") on delete cascade,
  foreign key ("tenantId", "customerId") references "customer" ("tenantId", "id") on delete cascade
);
create index "booking_customer" on "booking" ("tenantId", "customerId");
create index "booking_start" on "booking" ("tenantId", "startAt"); -- 1 日の予約の一覧
