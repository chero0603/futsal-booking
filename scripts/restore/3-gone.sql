-- 戻した時点より後に消えた人の一覧（表 gone）を作る。控えた後に登録した人は入れない。"goneList" は、見て確かめるための一覧、"leftOver" は、
-- 手で直すことが残っているもの。流すのは 1 回だけ（作り直すと、手で外した人が、また「消す人」に戻る。2 回目は、次の文が誤りになって止まる）
-- merged は、1 なら、1 人にまとまって消えた人なので、消さない。スタッフがまとめたか、予約か申し込みが、いまの会員のものになっている（会員が
-- アドレスを変えて、まとまった）。予約も申し込みも無ければ、アドレスで見分ける（いまの会員と同じ。退会した会員のアドレスを、別の会員が
-- 使い始めたときは、退会した会員のものなので、除く）。0 なら、消す
-- 2 は、分からない人。まとめた先の人も、もういないが、消えたのか、会員にまとまったのかが分からず、予約が無いので、いまだれのものかも分からない
-- "uses" は、予約と申し込み。coming は、これからのものか
create view "uses" as
  select "id", "customerId", "createdAt", "status" = 'booked' and "startAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now') as "coming" from "booking"
  union all
  select n."id", n."customerId", n."createdAt", n."status" = 'booked' and e."startAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    from "eventEntry" n join "event" e on e."id" = n."eventId";
create table "gone" as
  select 'customer' as "type", c."id", c."id" in (select "id" from "kept" where "type" = 'merged')
      or exists (select 1 from "uses" s where s."customerId" = c."id" and s."id" in (select "id" from "kept" where "type" = 'use')) as "merged"
    from "customer" c where c."name" <> '' and c."createdAt" < (select "id" from "kept" where "type" = 'at')
      and c."id" not in (select "id" from "kept" where "type" = 'customer')
  union all
  select 'user', "id", 0 from "user" where "createdAt" < (select "id" from "kept" where "type" = 'at')
    and "id" not in (select "id" from "kept" where "type" = 'user');
update "gone" set "merged" = 1 where "type" = 'customer' and not exists (select 1 from "uses" s where s."customerId" = "gone"."id")
  and "id" in (select "id" from "customer" where "email" in (select "id" from "kept" where "type" = 'email')
    and "email" not in (select "email" from "user" where "id" not in (select "id" from "kept" where "type" = 'user')));
update "gone" set "merged" = 2 where "type" = 'customer' and not exists (select 1 from "uses" s where s."customerId" = "gone"."id")
  and "id" in (select "id" from "kept" where "type" = 'mergedLost'
    and "v" not in (select "id" from "gone" where "type" = 'customer' and "merged" = 0));
create view "goneList" as
  select c."tenantId", c."id", c."userId", g."merged",
      (select count(*) from "uses" s where s."customerId" = c."id" and s."coming") as "coming"
    from "gone" g join "customer" c on c."id" = g."id" where g."type" = 'customer';
create view "leftOver" as
  select '会員のアドレスか電話番号' as "what", u."id" from "kept" k join "user" u on u."id" = k."id"
    where k."type" = 'user' and (k."v" ->> 'email' is not null or k."v" ->> 'phone' is not null)
  union all
  select 'お客さんのアドレス', c."id" from "kept" k join "customer" c on c."id" = k."id" where k."type" = 'customer' and k."v" ->> 'email' is not null
  union all
  select '前の代表者が残る施設', "organizationId" from "tenantMember"
    where "role" = 'owner' and "createdAt" < (select "id" from "kept" where "type" = 'at')
      and "id" not in (select "id" from "kept" where "type" = 'staff' and "v" = 'owner')
  union all
  select '入れない管理者', "id" from "adminUser"
    where "disabledAt" is null and "inviteExpiresAt" is null and "id" not in (select "userId" from "adminPasskey")
  union all
  select case when g."type" = 'user' then '消していない会員' when g."merged" = 0 then '消していないお客さん' else 'まとめた先の人がいないお客さん' end, g."id"
    from "gone" g where iif(g."type" = 'user', g."id" in (select "id" from "user"), g."merged" <> 1 and g."id" in (select "id" from "customer"));
