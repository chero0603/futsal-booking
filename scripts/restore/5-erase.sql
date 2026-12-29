-- gone のうち、merged が 0 の人を消す。何度流してもよい

-- 戻した後に、また使い始めた人は、消さずに gone から外す。ログインした会員（ログアウトしていても、操作の記録で分かる）と、その会員の行（まだ
-- 結んでいない、同じアドレスの行も）と、予約か申し込みを入れた人（会員の行なら、その会員も。退会では、一緒に消えるため）
with "members" as (
  select "id" from "gone" where "type" = 'user' and ("id" in (select "userId" from "session") or "id" in (
    select "targetId" from "auditLog" where "action" = 'account.sign_in' and "createdAt" > (select "id" from "kept" where "type" = 'at')))
), "back" as (
  select "id", "userId" from "customer" where "userId" in (select "id" from "members")
    or "email" in (select "email" from "user" where "id" in (select "id" from "members"))
    or "id" in (select "customerId" from "uses" where "createdAt" > (select "id" from "kept" where "type" = 'at'))
)
delete from "gone" where "id" in (select "id" from "members") or "id" in (select "id" from "back") or "id" in (select "userId" from "back");

-- 会員を消すと、トリガー customer_forget が、同じアドレスの、結んでいない行も消す。いまもいる人や、まとまって消えた人を巻き込まないように、
-- "emailVerified" を 0 にして、結んだ行だけを消させる（結んでいない、消す行は、最後の文が、番号で消す）
update "user" set "emailVerified" = 0 where "id" in (select "id" from "gone" where "type" = 'user');
-- これからの予約がある人は、だれのものか分からない予約を施設の表に残さないように、取り消されるまで消さない（会員の行なら、その会員も）
delete from "user" where "id" in (select "id" from "gone" where "type" = 'user')
  and "id" not in (select "userId" from "goneList" where "coming" > 0 and "userId" is not null);
delete from "customer" where "id" in (select "id" from "gone" where "type" = 'customer' and "merged" = 0)
  and "id" not in (select "id" from "goneList" where "coming" > 0);
