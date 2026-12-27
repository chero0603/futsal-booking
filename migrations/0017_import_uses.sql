-- 先の予約と休業の取り込み（docs/booking-staff.md「取り込み」）

-- 何を取り込んだ回か。customers（お客さん）・bookings（予約）・closures（休業）。値の一覧は src/domain/import.ts
alter table "importRun" add column "kind" text not null default 'customers';

-- 取り込んだ予約なら、その回。回を取り消すと、取り込んだときのまま（"version" が 1）の予約だけを取り消す
alter table "booking" add column "importId" text references "importRun" ("id");
-- 前の日のお知らせを送らないか。取り込むときに、送らないと決めた予約だけが 1
alter table "booking" add column "noReminder" integer not null default 0 check ("noReminder" in (0, 1));
create index "booking_import" on "booking" ("importId") where "importId" is not null;

-- 取り込んだときのままの休業なら、その回。直すと入れ直すので（src/infra/db/court-uses.ts の move）、付かなくなる
alter table "courtUse" add column "importId" text references "importRun" ("id");
