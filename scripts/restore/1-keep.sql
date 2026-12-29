-- D1 を控えから戻す前に、いまの状態を、表 kept に控える（手順は docs/production.md「データベースを控えから戻す」。確かめるのは
-- test/restore-db.test.ts）。入れるのは、番号と、止めているかなどの状態だけ。アドレスと電話番号は、この 31 日に変わったかもしれない会員の分
-- と、スタッフがアドレスを直したお客さんの分だけ（戻せるのは 30 日前まで。それより前に変わったものは、戻しても変わらない）。会員が変わったかは、
-- 行の "updatedAt" で見分ける。本人の操作の記録は、書けなくても操作が止まらないので、使わない（スタッフの操作は、記録と一緒に書く）。D1 は、
-- つなげる SELECT が 5 つまでなので、文を分ける
drop table if exists "kept";
create table "kept" ("type" text not null, "id" text not null, "v" text);
insert into "kept" values ('at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), null);
insert into "kept" select 'customer', "id", iif("id" in (
    select "targetId" from "auditLog" where "action" = 'customer.change' and "detail" like '%メールアドレス%'
      and "createdAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-31 days')), json_object('email', "email", 'used', "emailUsed"), null)
  from "customer" where "name" <> '';
insert into "kept" select 'mine', "id", "userId" from "customer" where "userId" is not null;
insert into "kept" select 'login', "id", null from "account";
insert into "kept" select 'login', "id", null from "passkey";
insert into "kept" select 'login', "id", null from "staffPasskey";
insert into "kept" select 'login', "id", null from "adminPasskey";
insert into "kept" select 'staff', "id", "role" from "tenantMember";
insert into "kept" select 'tenant', "id", "disabledAt" from "tenant";
insert into "kept" select 'admin', "id", "disabledAt" from "adminUser";
insert into "kept" select 'checkin', "tenantId", "checkinKey" from "facility";
insert into "kept" select 'user', "id", iif("updatedAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-31 days'),
    json_object('email', "email", 'verified', "emailVerified", 'phone', "phoneNumber", 'banned', "banned", 'reason', "banReason", 'until', "banExpires"),
    null
  ) from "user";
insert into "kept" select 'email', "v" ->> 'email', null from "kept" where "type" = 'user' and "v" is not null;
-- 1 人にまとまって消えた人（v は、まとめた先）。先の人も、もういなければ、分けておく
insert into "kept" select iif("targetId" in (select "id" from "customer"), 'merged', 'mergedLost'), replace("detail", '消えたほうの ID ', ''), "targetId"
  from "auditLog" where "action" = 'customer.merge' and "detail" is not null;
-- 会員がアドレスを変えると、同じアドレスのお客さんは、記録を残さずに会員にまとまる。予約と申し込みが、いまだれのものかで見分ける
-- （v は、その会員のアドレス）
insert into "kept" select 'use', b."id", u."v" ->> 'email' from "kept" u join "customer" c on c."userId" = u."id"
  join "booking" b on b."customerId" = c."id" where u."type" = 'user' and u."v" is not null;
insert into "kept" select 'use', n."id", u."v" ->> 'email' from "kept" u join "customer" c on c."userId" = u."id"
  join "eventEntry" n on n."customerId" = c."id" where u."type" = 'user' and u."v" is not null;
