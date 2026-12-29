-- gone のうち、merged が 0 の人を消す。何度流してもよい

-- 戻した後に、また使い始めた人は、消さずに gone から外す。ログインした会員（ログアウトしていても、操作の記録で分かる）と、予約か申し込みを
-- 入れた人。まだ会員に結んでいない行と、同じアドレスの会員は、一緒に外す（退会では、一緒に消えるため）
with "members" as (
  select "userId" as "id" from "session"
  union all
  select "targetId" from "auditLog" where "action" = 'account.sign_in' and "createdAt" > (select "id" from "kept" where "type" = 'at')
), "back" as (
  select "id", "userId", "email" from "customer"
    where "userId" in (select "id" from "members")
      or ("userId" is null and "email" in (select "email" from "user" where "id" in (select "id" from "members")))
      or "id" in (select "customerId" from "booking" where "createdAt" > (select "id" from "kept" where "type" = 'at'))
      or "id" in (select "customerId" from "eventEntry" where "createdAt" > (select "id" from "kept" where "type" = 'at'))
)
delete from "gone" where "id" in (select "id" from "members") or "id" in (select "id" from "back") or "id" in (select "userId" from "back")
  or "id" in (select "id" from "user" where "email" in (select "email" from "back"));

-- これからの予約がある人は、だれのものか分からない予約を施設の表に残さないように、取り消されるまで消さない（会員の行も）
delete from "user" where "id" in (select "id" from "gone" where "type" = 'user')
  and "id" not in (select "userId" from "goneList" where "coming" > 0 and "userId" is not null)
  and "email" not in (
    select c."email" from "goneList" g join "customer" c on c."id" = g."id" where g."coming" > 0 and c."email" is not null);
delete from "customer" where "id" in (select "id" from "gone" where "type" = 'customer' and "merged" = 0)
  and "id" not in (select "id" from "goneList" where "coming" > 0);
