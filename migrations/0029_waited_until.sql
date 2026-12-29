-- 消えたキャンセル待ちのうち、いちばん遅いイベントが終わる日時（無ければ ''）。待ちの行は、やめる・申し込む・イベントが中止になると消えるので、
-- 最後の利用の日（docs/data-retention.md「会員でないお客さん」）が分かるように、お客さんの行に残す（src/infra/db/retention.ts）
alter table "customer" add column "waitedUntil" text not null default '';
create trigger "eventWait_used" after delete on "eventWait"
begin
  update "customer" set "waitedUntil" = e."endAt" from "event" e
    where "customer"."id" = old."customerId" and "customer"."tenantId" = old."tenantId"
      and e."id" = old."eventId" and e."endAt" > "customer"."waitedUntil";
end;
