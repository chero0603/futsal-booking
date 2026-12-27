-- 先の予約と休業の取り込み（docs/booking-staff.md「取り込み」）

-- 何を取り込んだ回か。customers（お客さん）・bookings（予約）・closures（休業）。値の一覧は src/domain/import.ts
alter table "importRun" add column "kind" text not null default 'customers';

-- 取り込んだ予約なら、その回
alter table "booking" add column "importId" text references "importRun" ("id");
-- 取り込んだときのままか。回を取り消すと取り消す予約を、"version" が 1 であることと合わせて見分ける。チーム名を出すか出さないかを変えると、
-- "version" は進まずに、ここが 0 になる
alter table "booking" add column "asImported" integer not null default 0 check ("asImported" in (0, 1));
-- 前の日のお知らせを送らないか。取り込むときに、送らないと決めた予約だけが 1
alter table "booking" add column "noReminder" integer not null default 0 check ("noReminder" in (0, 1));
-- 取り込んだ行の、名前と連絡先の要約（32 ビット。src/domain/import.ts の guestMark）。同じ表をもう一度送ったときに、お客さんが違うかを見分ける。
-- 前からいる人の名前と連絡先は変えないので、"customer" の行とは比べられない
alter table "booking" add column "guestMark" integer;
create index "booking_import" on "booking" ("importId") where "importId" is not null;

-- 取り込んだときのままの休業なら、その回。直すと入れ直すので（src/infra/db/court-uses.ts の move）、付かなくなる
alter table "courtUse" add column "importId" text references "importRun" ("id");
