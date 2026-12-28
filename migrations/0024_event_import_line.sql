-- 先のイベントの取り込み（docs/booking-staff.md「取り込み」）

-- 表から取り込んだイベントなら、表の何行目か。同じ表を送り直しても、二重に入れないため（1 週間分の複製では null で、いくつあっても
-- ぶつからない）
alter table "event" add column "importLine" integer;
drop index "event_import";
create unique index "event_import" on "event" ("importId", "importLine") where "importId" is not null;
