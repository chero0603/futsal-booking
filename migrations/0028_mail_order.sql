-- 送信待ちのメールを、送る順（src/infra/db/mail-outbox.ts の claimNext）に並べておく。どの 1 通を次に送るかを、たまっている数によらず、先頭の
-- 数行だけを読んで決めるため。前の 2 つの索引（state と nextAttemptAt）では、送るたびに、たまっている全部を読んで並べ替えていた
drop index "mailOutbox_state_idx";
drop index "mailOutbox_nextAttemptAt_idx";
create index "mailOutbox_next" on "mailOutbox" ("state", "remindId" is not null, "bulk", "attempts", "nextAttemptAt", "id");
-- 予約と申し込みを取り消すたびに、トリガー（0005_booking.sql など）が、その前の日のお知らせをさがす。お知らせと週のまとめだけの、小さい索引にする
create index "mailOutbox_remind" on "mailOutbox" ("remindId") where "remindId" is not null;
