-- 1 週間分のイベントと休業の複製（docs/booking-staff.md「イベント」）

-- まとめて作ったイベントなら、その回（importRun）。いまは「1 週間分を複製する」（"kind" が 'week'）だけが入れる
alter table "event" add column "importId" text references "importRun" ("id");
create index "event_import" on "event" ("importId") where "importId" is not null;
