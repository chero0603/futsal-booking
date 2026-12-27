-- お客さんの名簿の取り込み（docs/booking-staff.md「取り込み」）。確かめている間の名簿は、どこにも持たない

-- 取り込んだ回。1 行が、1 回（500 人まで）。番号は、確かめる画面が決める。取り消した回には、遅れて届いた分も、もう入らない
create table "importRun" (
  "id" text not null primary key,
  "tenantId" text not null references "tenant" ("id") on delete cascade,
  "createdAt" text not null,
  "canceledAt" text -- 取り消した時刻。取り消していなければ null
);
create index "importRun_tenant" on "importRun" ("tenantId", "createdAt");

-- 取り込んだお客さんなら、その回。回を取り消した後に残った人でも、消さない（「はじめての人」に数えないため）
alter table "customer" add column "importId" text references "importRun" ("id");
-- 取り込んだときのままか。回を取り消すと消してよい人を、見分けるのに使う
alter table "customer" add column "asImported" integer not null default 0 check ("asImported" in (0, 1));
create index "customer_import" on "customer" ("importId") where "importId" is not null;

-- 取り込んだ後に、スタッフか本人が直したか、会員と結んだら、取り込んだときのままではなくなる
create trigger "customer_differs_from_import"
after update of "name", "phone", "email", "memberUntil", "userId" on "customer"
when old."asImported" = 1 and (new."name", new."phone", new."email", new."memberUntil", new."userId")
  is not (old."name", old."phone", old."email", old."memberUntil", old."userId")
begin
  update "customer" set "asImported" = 0 where "id" = new."id";
end;

-- 会員がアドレスを変えて、取り込んだ人の行が、その会員の行にまとまるとき（0005_booking.sql の customer_follow_email）に、回を引き継ぐ
create trigger "customer_hand_over_import" before delete on "customer"
when old."importId" is not null
begin
  update "customer" set "importId" = old."importId"
    where "tenantId" = old."tenantId" and "importId" is null
      and "userId" in (select "id" from "user" where "email" = old."email");
end;
