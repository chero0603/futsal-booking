-- 開催が決まった時刻（docs/booking-staff.md「イベント」の「開催決定」）。申し込みが、最少の開催人数にはじめて届いた時刻で、最少の開催人数を
-- 決めなければ、作った時刻。まだ決まっていなければ null。一度入れたら、申し込みが取り消されても、最少の開催人数を上げても消さない
alter table "event" add column "decidedAt" text;

-- どの経路で人数か最少の開催人数が変わっても、決まったことを漏らさないように、データベースで入れる
create trigger "event_decide_on_insert" after insert on "event"
when new."minimum" is null
begin
  update "event" set "decidedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') where "id" = new."id";
end;
create trigger "event_decide_on_minimum" after update of "minimum" on "event"
when new."decidedAt" is null
begin
  update "event" set "decidedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where "id" = new."id" and coalesce(new."minimum", 0) <= (
    select coalesce(sum("people"), 0) from "eventEntry"
    where "tenantId" = new."tenantId" and "eventId" = new."id" and "status" <> 'canceled'
  );
end;
create trigger "eventEntry_decide" after insert on "eventEntry"
begin
  update "event" set "decidedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  where "tenantId" = new."tenantId" and "id" = new."eventId" and "decidedAt" is null and "minimum" <= (
    select sum("people") from "eventEntry"
    where "tenantId" = new."tenantId" and "eventId" = new."eventId" and "status" <> 'canceled'
  );
end;
-- 前からあるイベントにも、同じ決まりで入れる（上の event_decide_on_minimum を動かす）
update "event" set "minimum" = "minimum";
