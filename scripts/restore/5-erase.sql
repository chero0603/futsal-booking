-- gone の人を消す。何度流してもよい。戻した後にログインし直した会員は、また使い始めたので、消さずに gone から外す。まとまって消えた人（merged）は
-- 消さない。これからの予約がある人は、だれのものか分からない予約を施設の表に残さないように、取り消されるまで消さない（会員の行も）
delete from "gone" where "id" in (select "userId" from "session")
  or "id" in (select "id" from "customer" where "userId" in (select "userId" from "session"));
delete from "user" where "id" in (select "id" from "gone" where "type" = 'user') and not exists (
  select 1 from "goneList" g join "customer" c on c."id" = g."id"
    where g."coming" > 0 and (c."userId" = "user"."id" or (c."userId" is null and c."email" = "user"."email")));
delete from "customer" where "id" in (select "id" from "gone" where "type" = 'customer' and "merged" = 0)
  and "id" not in (select "id" from "goneList" where "coming" > 0);
