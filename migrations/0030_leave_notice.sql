-- 1 年使っていない会員に、消す前に送る予告（docs/data-retention.md「1 年使っていない会員」）。会員を消すと、一緒に消える
create table "leaveNotice" (
  "userId" text not null primary key references "user" ("id") on delete cascade,
  "noticedAt" text, -- 予告を送信待ちに入れた時刻。送れずに終わり、次にやり直すなら null
  "tries" integer not null default 1, -- 続けて予告した回数
  "mailId" text, -- 送信待ち（"mailOutbox"）の ID。期限まで残っていたら、送れなかったと分かる
  "dueAt" text -- 消すと決めた時刻。同じトランザクションの中だけで使う
);
create index "leaveNotice_mailId" on "leaveNotice" ("mailId");

-- アドレスが変わったら、予告をやり直す（前のアドレスにしか届いていないため。運営の書き換えは、会員が使ったと数えない）
create trigger "leaveNotice_email" after update of "email" on "user"
when old."email" is not new."email"
begin
  delete from "leaveNotice" where "userId" = new."id";
end;
