-- 会員が退会したら、取り込んだ予約に残した、名前と連絡先の要約（0017_import_uses.sql の guestMark）も消す（ほかは、0018_customer_note.sql
-- のまま）。お客さんの行の会員の番号とアドレスで引くので、それを空にする文より先に置く
drop trigger "customer_forget";
create trigger "customer_forget" before delete on "user"
begin
  delete from "eventWait" where "customerId" in (
      select "id" from "customer"
      where "userId" = old."id" or ("userId" is null and "email" = old."email" and old."emailVerified" = 1)
    );
  update "booking" set "guestMark" = null where "guestMark" is not null and "customerId" in (
      select "id" from "customer"
      where "userId" = old."id" or ("userId" is null and "email" = old."email" and old."emailVerified" = 1)
    );
  update "customer" set "userId" = null, "email" = null, "name" = '', "phone" = '', "memberUntil" = null,
      "note" = '', "caution" = ''
    where "userId" = old."id" or ("userId" is null and "email" = old."email" and old."emailVerified" = 1);
end;

-- 前に退会した人（名前が空の行。0005_booking.sql）の予約に残っている分も消す
update "booking" set "guestMark" = null
  where "guestMark" is not null and "customerId" in (select "id" from "customer" where "name" = '');
