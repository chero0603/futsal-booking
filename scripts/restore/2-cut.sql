-- D1 を控えから戻した直後に、戻した時点より後に取り消したもの（ログイン・招待・所属・停止など）を、もう一度取り消す。戻すと、失くした端末や、
-- 外したスタッフが、また入れるため。流すのは 1 回だけ（後で流すと、戻した後に変えたものまで取り消す。2 回目は、
-- 次の文が誤りになって止まる）
create table "cutOnce" ("id" text);

-- 全員のログインと、使われていない招待・確認コードと、予約の共有は、見分けずに、すべてやめる
delete from "session";
delete from "staffSession";
delete from "adminSession";
delete from "verification";
delete from "staffVerification";
delete from "adminVerification";
update "tenantInvitation" set "status" = 'canceled' where "status" = 'pending';
update "booking" set "shareKey" = null where "shareKey" is not null;

-- 1 年使っていない会員への予告を、すべて消す（古い予告で、会員を消さないように。使っていなければ、予告からやり直す）
delete from "leaveNotice";

-- 控えに無いログイン方法（LINE・Google・パスキー）を消す
delete from "account" where "id" not in (select "id" from "kept" where "type" = 'login');
delete from "passkey" where "id" not in (select "id" from "kept" where "type" = 'login');
delete from "staffPasskey" where "id" not in (select "id" from "kept" where "type" = 'login');
delete from "adminPasskey" where "id" not in (select "id" from "kept" where "type" = 'login');

-- 管理者（控えに無い人は、招待を取り消した人か、期限で消えた人。前の停止の日か招待の期限を残し、夜の処理がまた消せるようにする）・施設・
-- 会員の停止と、受付の QR を、控えに合わせる。管理者の招待は、すべてやめる。会員の "updatedAt" も進める（続けて
-- もう一度戻すときの控えに、変わった会員として入るように）
update "adminUser" set "inviteExpiresAt" = null, "disabledAt" = iif("id" in (select "id" from "kept" where "type" = 'admin'),
  (select "v" from "kept" where "type" = 'admin' and "id" = "adminUser"."id"),
  coalesce("disabledAt", "inviteExpiresAt", strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
update "tenant" set "disabledAt" = k."v" from "kept" k where k."type" = 'tenant' and k."id" = "tenant"."id";
update "facility" set "checkinKey" = k."v" from "kept" k where k."type" = 'checkin' and k."id" = "facility"."tenantId";
update "user" set "banned" = k."v" ->> 'banned', "banReason" = k."v" ->> 'reason', "banExpires" = k."v" ->> 'until',
    "updatedAt" = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  from "kept" k where k."type" = 'user' and k."id" = "user"."id" and k."v" is not null;

-- お客さんの行を、いまの会員に結ぶ（会員がアドレスを変えると、前のアドレスのお客さんの行も、その会員のものになるため）。控えた会員が、戻した
-- 所にまだいなければ、結ばない。1 人に 2 行になる施設があっても、止めずに飛ばす
update or ignore "customer" set "userId" = k."v" from "kept" k
  where k."type" = 'mine' and k."id" = "customer"."id" and k."v" in (select "id" from "user");
-- 会員のアドレスと電話番号と、スタッフが直したお客さんのアドレスのうち、控えと違うものを外す（前のアドレスを読める人が、ログインしたり、
-- 予約を見たりできないように）。いまのものは、4-sync.sql が入れる。2 人が入れ替えていても入るように、先にすべて外す。
-- "emailVerified" を 0 にするのは、トリガー customer_follow_email が、その前に消えた人の行まで、前のアドレスを見て会員に結ばないように
update "customer" set "email" = null from "kept" k
  where k."type" = 'customer' and k."id" = "customer"."id" and k."v" is not null and k."v" ->> 'email' is not "customer"."email";
update "user" set "emailVerified" = 0 from "kept" k
  where k."type" = 'user' and k."id" = "user"."id" and k."v" ->> 'email' <> "user"."email";
update "user" set "email" = "user"."id" || '@restore.invalid' from "kept" k
  where k."type" = 'user' and k."id" = "user"."id" and k."v" ->> 'email' <> "user"."email";
update "user" set "phoneNumber" = null from "kept" k
  where k."type" = 'user' and k."id" = "user"."id" and k."v" is not null and k."v" ->> 'phone' is not "user"."phoneNumber";

-- スタッフの所属と役割を、控えに合わせる。代表者にするのを先にする（最後の代表者は外せないため）。いまの代表者が、戻した時点より後に参加した
-- 施設では、前の代表者を外せないので、3-gone.sql の "leftOver" に出す
update "tenantMember" set "role" = 'owner'
  where "role" <> 'owner' and "id" in (select "id" from "kept" where "type" = 'staff' and "v" = 'owner');
delete from "tenantMember" where "id" not in (select "id" from "kept" where "type" = 'staff')
  and ("role" <> 'owner' or "organizationId" in (
    select "organizationId" from "tenantMember" where "id" in (select "id" from "kept" where "type" = 'staff' and "v" = 'owner')));
update "tenantMember" set "role" = k."v" from "kept" k
  where k."type" = 'staff' and k."id" = "tenantMember"."id" and k."v" <> "tenantMember"."role"
  and ("tenantMember"."role" <> 'owner' or "tenantMember"."organizationId" in (
    select "organizationId" from "tenantMember" where "id" in (select "id" from "kept" where "type" = 'staff' and "v" = 'owner')));
