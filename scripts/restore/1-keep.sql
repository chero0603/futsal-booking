-- D1 を控えから戻す前に、いまの状態を、表 kept に控える（手順は docs/production.md「データベースを控えから戻す」。確かめるのは
-- test/restore-db.test.ts）。入れるのは、番号と、止めているかなどの状態だけ。アドレスと電話番号は、この 30 日に、それか停止の状態が変わった
-- 会員の分だけ（戻せるのは 30 日前まで。それより前に変わったものは、戻しても変わらない）。D1 は、つなげる SELECT が 5 つまでなので、文を分ける
drop table if exists "kept";
create table "kept" ("type" text not null, "id" text not null, "v" text);
insert into "kept" values ('at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), null);
insert into "kept" select 'customer', "id", null from "customer";
insert into "kept" select 'merged', replace("detail", '消えたほうの ID ', ''), null from "auditLog"
  where "action" = 'customer.merge' and "detail" is not null;
insert into "kept" select 'login', "id", null from "account";
insert into "kept" select 'login', "id", null from "passkey";
insert into "kept" select 'login', "id", null from "staffPasskey";
insert into "kept" select 'login', "id", null from "adminPasskey";
insert into "kept" select 'staff', "id", "role" from "tenantMember";
insert into "kept" select 'tenant', "id", "disabledAt" from "tenant";
insert into "kept" select 'admin', "id", "disabledAt" from "adminUser";
insert into "kept" select 'checkin', "tenantId", "checkinKey" from "facility";
insert into "kept" select 'user', "id", iif(
    exists (select 1 from "auditLog" l where l."targetId" = "user"."id"
      and l."action" in ('account.change_email', 'account.change_phone', 'member.change_email', 'member.remove_phone', 'member.suspend', 'member.resume')
      and l."createdAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-31 days')),
    json_object('email', "email", 'verified', "emailVerified", 'phone', "phoneNumber", 'banned', "banned", 'reason', "banReason", 'until', "banExpires"),
    null
  ) from "user";
insert into "kept" select 'email', "v" ->> 'email', null from "kept" where "type" = 'user' and "v" is not null;
