-- 戻した時点より後に消えた人の一覧（表 gone）を作る。控えた後に登録した人は入れない。"goneList" は、見て確かめるための一覧、"leftOver" は、
-- 手で直すことが残っているもの
drop view if exists "goneList";
drop view if exists "leftOver";
drop table if exists "gone";
-- merged は、1 人にまとまって消えた人。スタッフがまとめた人（操作の記録で分かる）と、いまの会員のアドレスと同じ、会員に結んでいない行（会員が
-- アドレスを変えて、まとまった）
create table "gone" as
  select 'customer' as "type", "id", "id" in (select "id" from "kept" where "type" = 'merged')
      or coalesce("userId" is null and "email" in (select "id" from "kept" where "type" = 'email'), 0) as "merged"
    from "customer" where "name" <> '' and "createdAt" < (select "id" from "kept" where "type" = 'at')
      and "id" not in (select "id" from "kept" where "type" = 'customer')
  union all
  select 'user', "id", 0 from "user" where "createdAt" < (select "id" from "kept" where "type" = 'at')
    and "id" not in (select "id" from "kept" where "type" = 'user');
-- coming は、これからの予約と申し込みの数
create view "goneList" as
  select c."tenantId", c."id", c."userId", g."merged", (
      select count(*) from "booking" b
        where b."customerId" = c."id" and b."status" = 'booked' and b."startAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    ) + (
      select count(*) from "eventEntry" n join "event" e on e."id" = n."eventId"
        where n."customerId" = c."id" and n."status" = 'booked' and e."startAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    ) as "coming"
  from "gone" g join "customer" c on c."id" = g."id" where g."type" = 'customer';
create view "leftOver" as
  select '会員のアドレスか電話番号' as "what", u."id" from "kept" k join "user" u on u."id" = k."id"
    where k."type" = 'user' and k."v" is not null and (k."v" ->> 'email' <> u."email" or k."v" ->> 'phone' is not u."phoneNumber")
  union all
  select '前の代表者が残る施設', m."organizationId" from "tenantMember" m
    where m."role" = 'owner' and m."createdAt" < (select "id" from "kept" where "type" = 'at')
      and not exists (select 1 from "kept" k where k."type" = 'staff' and k."id" = m."id" and k."v" = 'owner')
  union all
  select iif("type" = 'user', '消していない会員', '消していないお客さん'), "id" from "gone"
    where "merged" = 0 and ("id" in (select "id" from "customer") or "id" in (select "id" from "user"));
