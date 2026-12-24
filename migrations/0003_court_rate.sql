-- 料金の種類と、コートの料金（docs/booking.md「料金と営業時間」）。手書きする理由は 0002_facility.sql と同じ

-- 料金の種類（JSON。src/domain/court-rate.ts の RateKind）。はじめは「一般」だけ
alter table "facility" add column "kinds" text not null default '[{"id":"general","name":"一般","note":"","hidden":false}]';

create table "courtRate" (
  "id" text not null primary key,
  "tenantId" text not null,
  "courtId" text not null,
  "days" text not null, -- 使う日（JSON の配列。1 = 月 … 7 = 日、8 = 祝）
  "start" integer not null, -- 0 時からの分
  "end" integer not null,
  "prices" text not null, -- 種類ごとの、1 時間の料金（JSON。種類の id から引く）
  check ("start" >= 0 and "start" < "end" and "end" <= 1440 and "start" % 15 = 0 and "end" % 15 = 0),
  foreign key ("tenantId", "courtId") references "court" ("tenantId", "id") on delete cascade
);
create index "courtRate_court" on "courtRate" ("courtId");
