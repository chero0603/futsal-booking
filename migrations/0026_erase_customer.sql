-- お客さんの行を消したら、予約と申し込みは、だれのものか分からない形で残す（docs/data-retention.md「退会」）。退会・自動の削除・運営の手順の、どれも
-- "customer" の行を消すだけで済むように、残す側の始末は、すべてここで行う

-- はじめての来店なら、「数字」の「はじめての人」に数える期間の、終わりの上限（その人の予約を取り込んだ日の、日本時間の 0 時か、無ければ
-- '9999'。期間は日で区切るので、時刻は要らない）。お客さんの行が消えるときにだけ付ける。ほかは null（src/infra/db/stats.ts）
alter table "booking" add column "firstUntil" text;
alter table "eventEntry" add column "firstUntil" text;

-- 行を消すときに、同じアドレスの会員の行へ電話番号を写していた。自動の削除でも動いてしまうので、まとめる所（下の customer_follow_email）に移す
drop trigger "customer_hand_over";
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
        iif(other."caution" = '', "customer"."caution", "customer"."caution" || '、' || other."caution")),
      -- 取り込んだ回と、残る行に無い電話番号も引き継ぐ（前は、行を消すときのトリガー customer_hand_over）
      "importId" = coalesce("customer"."importId", other."importId"),
      "phone" = iif("customer"."phone" = '', other."phone", "customer"."phone")
    from "customer" other
    where "customer"."userId" = new."id" and other."tenantId" = "customer"."tenantId"
      and other."email" = new."email" and other."userId" is null;
  delete from "customer" where "email" = new."email" and "userId" is null
    and "tenantId" in (select "tenantId" from "customer" where "userId" = new."id");
  update "customer" set "email" = new."email" where "userId" = new."id";
end;

-- 予約と申し込みを、施設に 1 つの、だれでもない行（ID は 'nobody:施設の ID'、名前は ''）に付け替えて、人の情報を消す。受付番号は、本人の
-- メールにあるので、行の ID に替える（空にできず、ほかと重なれないため）。施設ごと消すときは、何もしない
create trigger "customer_erase" before delete on "customer"
when old."id" <> 'nobody:' || old."tenantId" and exists (select 1 from "tenant" where "id" = old."tenantId")
begin
  update "mailOutbox" set "state" = 'recalled' where "remindId" in (
    select "id" from "booking" where "customerId" = old."id" and "tenantId" = old."tenantId"
    union all select "id" from "eventEntry" where "customerId" = old."id" and "tenantId" = old."tenantId"
  );
  -- はじめて受付が済んだ 1 件に付ける。無ければ、始まっているもののうち、いちばん後の 1 件（使っている最中のもの。後で受付を付けるか、
  -- 来なかったのを直したときに数える）に付ける。まだ始まっていないものは、退会では、この後に取り消すので、後に回す。取り込んだお客さんには
  -- 付けない
  update "booking" set "firstUntil" = coalesce((
      select strftime('%Y-%m-%dT%H:%M:%fZ', date(min("createdAt"), '+9 hours'), '-9 hours') from "booking"
        where "customerId" = old."id" and "tenantId" = old."tenantId" and "source" = 'import'
    ), '9999')
    where old."importId" is null and "id" = (
      select "id" from (
        select "id", "startAt", "status" from "booking"
          where "customerId" = old."id" and "tenantId" = old."tenantId" and "status" <> 'canceled'
        union all
        select n."id", e."startAt", n."status" from "eventEntry" n join "event" e on e."id" = n."eventId"
          where n."customerId" = old."id" and n."tenantId" = old."tenantId" and n."status" <> 'canceled'
      ) order by "status" <> 'arrived',
        iif("status" = 'arrived' or "startAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), "startAt", null), "startAt" desc, "id"
        limit 1
    );
  update "eventEntry" set "firstUntil" = coalesce((
      select strftime('%Y-%m-%dT%H:%M:%fZ', date(min("createdAt"), '+9 hours'), '-9 hours') from "booking"
        where "customerId" = old."id" and "tenantId" = old."tenantId" and "source" = 'import'
    ), '9999')
    where old."importId" is null and "id" = (
      select "id" from (
        select "id", "startAt", "status" from "booking"
          where "customerId" = old."id" and "tenantId" = old."tenantId" and "status" <> 'canceled'
        union all
        select n."id", e."startAt", n."status" from "eventEntry" n join "event" e on e."id" = n."eventId"
          where n."customerId" = old."id" and n."tenantId" = old."tenantId" and n."status" <> 'canceled'
      ) order by "status" <> 'arrived',
        iif("status" = 'arrived' or "startAt" > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), "startAt", null), "startAt" desc, "id"
        limit 1
    );
  insert into "customer" ("id", "tenantId", "name", "phone", "createdAt")
    select 'nobody:' || old."tenantId", old."tenantId", '', '', '2000-01-01T00:00:00.000Z'
    where not exists (select 1 from "customer" where "id" = 'nobody:' || old."tenantId")
      and (exists (select 1 from "booking" where "customerId" = old."id" and "tenantId" = old."tenantId")
        or exists (select 1 from "eventEntry" where "customerId" = old."id" and "tenantId" = old."tenantId"));
  -- 入れた時刻は、利用の始まりに替え、取り消した時刻は、「何日前に取り消したか」に要る日だけを残す（日本時間のその日の 0 時）。そのまま残すと、
  -- 毎週の予約（同じ時刻に入る）と、まとめての取り消しから、同じ人の予約どうしだと分かる。取り込みの回をまとめて取り消した時刻は、「数字」が
  -- 見分けに使うので、そのまま残す
  update "booking" set "customerId" = 'nobody:' || old."tenantId", "teamName" = '', "showName" = 0, "memo" = '',
      "code" = "id", "shareKey" = null, "guestMark" = null, "remindedAt" = null, "noReminder" = 0, "createdAt" = "startAt",
      "canceledAt" = iif(exists (select 1 from "importRun" i where i."id" = "booking"."importId" and i."canceledAt" = "booking"."canceledAt"),
        "canceledAt", strftime('%Y-%m-%dT%H:%M:%fZ', date("canceledAt", '+9 hours'), '-9 hours'))
    where "customerId" = old."id" and "tenantId" = old."tenantId";
  update "eventEntry" set "customerId" = 'nobody:' || old."tenantId", "code" = "id", "remindedAt" = null, "unreached" = 0,
      "createdAt" = (select "startAt" from "event" where "id" = "eventEntry"."eventId"),
      "canceledAt" = strftime('%Y-%m-%dT%H:%M:%fZ', date("canceledAt", '+9 hours'), '-9 hours')
    where "customerId" = old."id" and "tenantId" = old."tenantId";
end;

-- 情報を消した予約と申し込みに、後から人の情報が書かれても（開いたままの画面、退会でのまとめての取り消し、イベントの中止など）、同じ文の中で
-- 消す。断らずに消すのは、受付・取り消し・イベントの中止を、消した人が 1 人いるだけで止めないため
create trigger "booking_stay_erased" after update on "booking"
when new."customerId" = 'nobody:' || new."tenantId" and (new."teamName" <> '' or new."showName" <> 0 or new."memo" <> ''
  or new."code" <> new."id" or new."shareKey" is not null or new."guestMark" is not null or new."remindedAt" is not null
  or new."noReminder" <> 0 or new."canceledAt" is not old."canceledAt")
begin
  update "booking" set "teamName" = '', "showName" = 0, "memo" = '', "code" = "id", "shareKey" = null, "guestMark" = null,
      "remindedAt" = null, "noReminder" = 0,
      "canceledAt" = iif(exists (select 1 from "importRun" i where i."id" = "booking"."importId" and i."canceledAt" = "booking"."canceledAt"),
        "canceledAt", strftime('%Y-%m-%dT%H:%M:%fZ', date("canceledAt", '+9 hours'), '-9 hours'))
    where "id" = new."id";
end;
create trigger "eventEntry_stay_erased" after update on "eventEntry"
when new."customerId" = 'nobody:' || new."tenantId" and (new."code" <> new."id" or new."remindedAt" is not null
  or new."unreached" <> 0 or new."canceledAt" is not old."canceledAt")
begin
  update "eventEntry" set "code" = "id", "remindedAt" = null, "unreached" = 0,
      "canceledAt" = strftime('%Y-%m-%dT%H:%M:%fZ', date("canceledAt", '+9 hours'), '-9 hours') where "id" = new."id";
end;
-- だれでもない行は、変えられず、施設ごと消すときのほかは消せない（消すと、付け替えた予約とコートのふさがりが、一緒に消える）
create trigger "customer_keep_nobody" before delete on "customer"
when old."id" = 'nobody:' || old."tenantId" and exists (select 1 from "tenant" where "id" = old."tenantId")
begin
  select raise(abort, 'nobody');
end;
create trigger "customer_nobody_stays_empty" before update on "customer" when old."id" = 'nobody:' || old."tenantId"
begin
  select raise(abort, 'nobody');
end;

-- 会員が退会したら、その会員のお客さんの行（まだ結んでいない、確かめたアドレスが同じ行も）を消す（登録の途中で作り損ねた会員を消すときの
-- 決まりは、0005_booking.sql のまま）
drop trigger "customer_forget";
create trigger "customer_forget" before delete on "user"
begin
  delete from "customer"
    where "userId" = old."id" or ("userId" is null and "email" = old."email" and old."emailVerified" = 1);
end;

-- 前に退会して、空のまま残っている行も、同じように消す
delete from "customer" where "name" = '' and "id" <> 'nobody:' || "tenantId";
