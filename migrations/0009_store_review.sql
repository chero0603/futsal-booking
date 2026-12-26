-- ストアの審査用のログイン（docs/rules.md）

-- 審査用の施設。審査用の人だけに見せ、審査用の人だけが、ネットで予約できる
alter table "facility" add column "review" integer not null default 0 check ("review" in (0, 1));

-- 審査用のコードで確かめたアドレス。本物のメールを受け取れるかは確かめていないので、審査用のログインをやめた後（秘密の値を消したか、
-- 替えた後）に残ったログインでも、ふつうの施設を予約できないように、消さずに残す
create table "reviewer" (
  "email" text not null primary key,
  "confirmedAt" text not null -- 最後に確かめた時刻
);
