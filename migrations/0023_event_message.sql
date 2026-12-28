-- 施設が、イベントに申し込んだ人にまとめて送った連絡（docs/booking-staff.md「イベント」）。1 行が 1 回の送信。1 日の回数を数え、同じ送信が
-- 2 回届いたことを見分けるために持つ。件名・本文・宛先は持たない
create table "eventMessage" (
  "id" text not null primary key, -- 確かめる画面を出すたびに作る、送信の番号
  "tenantId" text not null,
  "eventId" text not null,
  "sentAt" text not null, -- 送信待ちに入れた時刻（ISO 8601、UTC）
  "people" integer not null check ("people" > 0), -- メールを送った人数
  foreign key ("tenantId", "eventId") references "event" ("tenantId", "id") on delete cascade
);
create index "eventMessage_event" on "eventMessage" ("tenantId", "eventId", "sentAt");

-- 施設が書いた連絡なら、そのイベント。ほかのメールと、中止になったことを書き足した後（src/infra/db/events.ts の MARK_MESSAGES）は null。
-- 連絡の "bulk" は 2 にして、中止の知らせなど（1）の後に送る
alter table "mailOutbox" add column "eventId" text;
