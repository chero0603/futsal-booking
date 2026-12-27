-- スタッフがお客さんについて書く、メモ（note）と、帯で出す注意（caution）（docs/booking-staff.md「お客さんの画面」）。予約のメモ
-- （booking の memo）とは別のもの。長さは、画面で確かめる（src/features/customers/）。2 つの行がまとまると超えることがあるので、ここでは
-- 縛らない
alter table "customer" add column "note" text not null default '';
alter table "customer" add column "caution" text not null default '';

-- 会員が退会したら、メモと注意も消す（ほかは、0005_booking.sql のまま）
drop trigger "customer_forget";
create trigger "customer_forget" before delete on "user"
begin
  delete from "eventWait" where "customerId" in (
      select "id" from "customer"
      where "userId" = old."id" or ("userId" is null and "email" = old."email" and old."emailVerified" = 1)
    );
  update "customer" set "userId" = null, "email" = null, "name" = '', "phone" = '', "memberUntil" = null,
      "note" = '', "caution" = ''
    where "userId" = old."id" or ("userId" is null and "email" = old."email" and old."emailVerified" = 1);
end;

-- 会員がアドレスを変えて 2 つの行がまとまるときは、メモと注意を、両方とも残す。書いた注意が、だれも気づかずに消えないように（ほかは、
-- 0005_booking.sql のまま）
drop trigger "customer_follow_email";
create trigger "customer_follow_email" after update of "email" on "user"
when new."email" <> old."email"
begin
  update "customer" set "userId" = new."id"
    where "email" = old."email" and "userId" is null and old."emailVerified" = 1;
  update "booking" set "customerId" = (
      select "id" from "customer" where "userId" = new."id" and "tenantId" = "booking"."tenantId"
    ) where "customerId" in (
      select other."id" from "customer" other join "customer" mine on mine."userId" = new."id" and mine."tenantId" = other."tenantId"
      where other."email" = new."email" and other."userId" is null
    );
  -- イベントの申し込み（0006_event.sql）も、同じように移す
  update "eventEntry" set "customerId" = (
      select "id" from "customer" where "userId" = new."id" and "tenantId" = "eventEntry"."tenantId"
    ) where "customerId" in (
      select other."id" from "customer" other join "customer" mine on mine."userId" = new."id" and mine."tenantId" = other."tenantId"
      where other."email" = new."email" and other."userId" is null
    );
  -- キャンセル待ちも移す。どちらの行でも同じイベントを待っていれば、残ったほうは、下でお客さんの行と一緒に消える
  update or ignore "eventWait" set "customerId" = (
      select "id" from "customer" where "userId" = new."id" and "tenantId" = "eventWait"."tenantId"
    ) where "customerId" in (
      select other."id" from "customer" other join "customer" mine on mine."userId" = new."id" and mine."tenantId" = other."tenantId"
      where other."email" = new."email" and other."userId" is null
    );
  -- まとめたことで、もう申し込んでいるイベントを待つことになったら、待つのは終わり
  delete from "eventWait" where "customerId" in (select "id" from "customer" where "userId" = new."id") and exists (
      select 1 from "eventEntry" n where n."tenantId" = "eventWait"."tenantId" and n."eventId" = "eventWait"."eventId"
        and n."customerId" = "eventWait"."customerId" and n."status" <> 'canceled'
    );
  update "customer" set ("name", "phone", "byStaff", "bySelf", "memberUntil") = (
      select same."name", same."phone", same."byStaff", same."bySelf", same."memberUntil" from "customer" same
      where same."tenantId" = "customer"."tenantId"
        and (same."userId" = new."id" or (same."userId" is null and same."email" = new."email"))
      order by same."memberUntil" desc, same."userId" is null limit 1
    ) where "userId" = new."id";
  -- 消える行のメモと注意を、残る行の後ろに足す（同じ文なら、1 つだけ）
  update "customer" set
      "note" = iif("customer"."note" in ('', other."note"), other."note",
        iif(other."note" = '', "customer"."note", "customer"."note" || char(10) || other."note")),
      "caution" = iif("customer"."caution" in ('', other."caution"), other."caution",
        iif(other."caution" = '', "customer"."caution", "customer"."caution" || '、' || other."caution"))
    from "customer" other
    where "customer"."userId" = new."id" and other."tenantId" = "customer"."tenantId"
      and other."email" = new."email" and other."userId" is null;
  delete from "customer" where "email" = new."email" and "userId" is null
    and "tenantId" in (select "tenantId" from "customer" where "userId" = new."id");
  update "customer" set "email" = new."email" where "userId" = new."id";
end;
