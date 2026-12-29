-- 戻した時点より後に消えた人の一覧（表 gone）を作る。控えた後に登録した人は入れない。"goneList" は、見て確かめるための一覧、"leftOver" は、
-- 手で直すことが残っているもの。流すのは 1 回だけ（作り直すと、手で外した人が、また「消す人」に戻る。2 回目は、次の文が誤りになって止まる）
-- merged は、1 なら、1 人にまとまって消えた人なので、消さない（スタッフがまとめたか、会員がアドレスを変えて、予約がいまの会員のものになって
-- いるか、アドレスがいまの会員と同じ）。0 なら、消す
create table "gone" as
  select 'customer' as "type", c."id", coalesce(c."id" in (select "id" from "kept" where "type" = 'merged')
      or (c."userId" is null and c."email" in (select "id" from "kept" where "type" = 'email')), 0)
      or exists (select 1 from "booking" b where b."customerId" = c."id" and b."id" in (select "id" from "kept" where "type" = 'use'))
      or exists (select 1 from "eventEntry" n where n."customerId" = c."id" and n."id" in (select "id" from "kept" where "type" = 'use'))
      as "merged"
    from "customer" c where c."name" <> '' and c."createdAt" < (select "id" from "kept" where "type" = 'at')
      and c."id" not in (select "id" from "kept" where "type" = 'customer')
  union all
  select 'user', "id", 0 from "user" where "createdAt" < (select "id" from "kept" where "type" = 'at')
    and "id" not in (select "id" from "kept" where "type" = 'user');
-- 2 は、分からない人。まとめた先の人も、もういないが、消えたのか、会員にまとまったのかが分からず、予約が無いので、いまだれのものかも分からない
update "gone" set "merged" = 2 where "type" = 'customer' and "merged" = 0 and "id" in (
    select "id" from "kept" where "type" = 'mergedLost' and "v" not in (select "id" from "gone" where "type" = 'customer' and "merged" = 0))
  and not exists (select 1 from "booking" b where b."customerId" = "gone"."id")
  and not exists (select 1 from "eventEntry" n where n."customerId" = "gone"."id");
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
    where k."type" = 'user' and (k."v" ->> 'email' is not null or k."v" ->> 'phone' is not null)
  union all
  select '前の代表者が残る施設', "organizationId" from "tenantMember"
    where "role" = 'owner' and "createdAt" < (select "id" from "kept" where "type" = 'at')
      and "id" not in (select "id" from "kept" where "type" = 'staff' and "v" = 'owner')
  union all
  select '入れない管理者', "id" from "adminUser"
    where "disabledAt" is null and "inviteExpiresAt" is null and "id" not in (select "userId" from "adminPasskey")
  union all
  select iif(g."merged" = 0, '消していないお客さん', 'まとめた先の人がいないお客さん'), g."id" from "gone" g join "customer" c on c."id" = g."id"
    where g."type" = 'customer' and g."merged" <> 1
  union all
  select '消していない会員', g."id" from "gone" g join "user" u on u."id" = g."id" where g."type" = 'user';
