-- 週のまとめのメール（docs/booking-staff.md「数字」）を受け取る、代表者と管理者。行が無ければ、受け取らない。所属ごとに持つので、2 つの
-- 施設の代表者は、施設ごとに選ぶ
create table "weeklyMail" (
  "memberId" text not null primary key references "tenantMember" ("id") on delete cascade,
  -- 最後に済ませた月曜（日本時間の YYYY-MM-DD）。受け取ると決めたときは、その週の月曜。だから、次の月曜から届き、やめて選び直しても、同じ
  -- 週に 2 通は届かない
  "doneOn" text not null,
  "triedAt" text -- 最後に数え始めた時刻。途中で落ちた施設を、すぐに数え直さないように、間をあける
);
create index "weeklyMail_doneOn" on "weeklyMail" ("doneOn"); -- 月曜の、1 分ごとの処理が、まだの施設をさがす

-- 担当者か外部スタッフになったら、受け取るのをやめる（代表者か管理者に戻っても、選び直すまで届かない）
create trigger "tenantMember_stop_weekly" after update of "role" on "tenantMember"
when new."role" not in ('owner', 'admin')
begin
  delete from "weeklyMail" where "memberId" = new."id";
end;

-- 届かなくなった人の、送信待ちのまとめをやめる（mailOutbox の remindId は、まとめなら、受け取る人の所属の ID。やめたものを消すのは、
-- 0005_booking.sql の mailOutbox_recall_reminder）。受け取りをやめたとき・上のトリガー・解除（所属と一緒に行が消える）
create trigger "weeklyMail_recall" after delete on "weeklyMail"
begin
  update "mailOutbox" set "state" = 'recalled' where "remindId" = old."memberId";
end;
-- 施設の利用を停止したとき
create trigger "tenant_recall_weekly" after update of "disabledAt" on "tenant"
when new."disabledAt" is not null
begin
  update "mailOutbox" set "state" = 'recalled' where "remindId" in (
    select "id" from "tenantMember" where "organizationId" = new."id"
  );
end;
-- スタッフのアドレスが変わったとき
create trigger "staffUser_recall_weekly" after update of "email" on "staffUser"
when new."email" <> old."email"
begin
  update "mailOutbox" set "state" = 'recalled' where "remindId" in (
    select "id" from "tenantMember" where "userId" = new."id"
  );
end;
