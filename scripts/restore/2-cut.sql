-- D1 を控えから戻した直後に、戻した時点より後に取り消したもの（ログイン・招待・所属・停止など）を、もう一度取り消す。戻すと、失くした端末や、
-- 外したスタッフが、また入れるため。続けて 3-sync.sql を流す

-- 全員のログインと、使われていない招待と、予約の共有は、見分けずに、すべてやめる
delete from "session";
delete from "staffSession";
delete from "adminSession";
update "tenantInvitation" set "status" = 'canceled' where "status" = 'pending';
update "adminUser" set "inviteExpiresAt" = null;
update "booking" set "shareKey" = null where "shareKey" is not null;

-- 控えに無いログイン方法（LINE・Google・パスキー）を消す
delete from "account" where "id" not in (select "id" from "kept" where "type" = 'login');
delete from "passkey" where "id" not in (select "id" from "kept" where "type" = 'login');
delete from "staffPasskey" where "id" not in (select "id" from "kept" where "type" = 'login');
delete from "adminPasskey" where "id" not in (select "id" from "kept" where "type" = 'login');

-- 管理者（控えに無い人は、招待を取り消した人）・施設・会員の停止と、受付の QR を、控えに合わせる
update "adminUser" set "disabledAt" = iif("id" in (select "id" from "kept" where "type" = 'admin'),
  (select "v" from "kept" where "type" = 'admin' and "id" = "adminUser"."id"), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
update "tenant" set "disabledAt" = (select "v" from "kept" where "type" = 'tenant' and "id" = "tenant"."id")
  where "id" in (select "id" from "kept" where "type" = 'tenant');
update "facility" set "checkinKey" = (select "v" from "kept" where "type" = 'checkin' and "id" = "facility"."tenantId")
  where "tenantId" in (select "id" from "kept" where "type" = 'checkin');
update "user" set ("banned", "banReason", "banExpires") = (
    select "v" ->> 'banned', "v" ->> 'reason', "v" ->> 'until' from "kept" where "type" = 'user' and "id" = "user"."id"
  ) where "id" in (select "id" from "kept" where "type" = 'user' and "v" is not null);

-- スタッフの所属と役割を、控えに合わせる。代表者にするのを先にする（最後の代表者は外せないため）。いまの代表者が、戻した時点より後に参加した
-- 施設では、前の代表者を外せないので、4-gone.sql の "leftOver" に出す
update "tenantMember" set "role" = 'owner'
  where "role" <> 'owner' and "id" in (select "id" from "kept" where "type" = 'staff' and "v" = 'owner');
delete from "tenantMember" where "id" not in (select "id" from "kept" where "type" = 'staff')
  and ("role" <> 'owner' or "organizationId" in (
    select m."organizationId" from "tenantMember" m join "kept" k on k."type" = 'staff' and k."id" = m."id" and k."v" = 'owner'));
update "tenantMember" set "role" = (select "v" from "kept" where "type" = 'staff' and "id" = "tenantMember"."id")
  where "role" <> (select "v" from "kept" where "type" = 'staff' and "id" = "tenantMember"."id")
  and ("role" <> 'owner' or "organizationId" in (
    select m."organizationId" from "tenantMember" m join "kept" k on k."type" = 'staff' and k."id" = m."id" and k."v" = 'owner'));
