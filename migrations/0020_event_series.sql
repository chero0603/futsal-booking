-- 毎週まとめて作ったイベントのまとまり（docs/booking-staff.md「イベント」）

-- 毎週くり返して、一度に作った回に付ける、同じ印。1 回だけ作ったもの・複製したもの・前からあるものは null
alter table "event" add column "seriesId" text;
create index "event_series" on "event" ("seriesId", "startAt") where "seriesId" is not null;
