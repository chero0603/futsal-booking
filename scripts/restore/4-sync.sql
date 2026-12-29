-- 2-cut.sql で外した、会員のアドレスと電話番号、スタッフが直したお客さんのアドレスに、控えにあるいまのものを入れる。控えに無い人がまだ使っている
-- ものは、入らない。その人を消した後に、もう一度流すと入る。それでも残ったものは、3-gone.sql の "leftOver" に出る。
-- 何度流してもよい。外したままのものにだけ入れ、入った分は控えから消すので、戻した後に本人・スタッフ・運営が変えたものは、元に戻さない

-- 会員にアドレスを入れると、同じアドレスのお客さんの行は、トリガー customer_follow_email が、会員の行にまとめる。予約がいまその会員の
-- ものでない人（その前に消えた人、別の人にまとまった人）は、まとまらないように、先にアドレスを外す
update "customer" set "email" = null where "id" in (select "id" from "gone" where "type" = 'customer')
  and "email" in (select "v" ->> 'email' from "kept" where "type" = 'user') and "email" not in (select "email" from "user")
  and exists (select 1 from "uses" s where s."customerId" = "customer"."id"
    and (s."id", "customer"."email") not in (select "id", "v" from "kept" where "type" = 'use'));
update "user" set "email" = k."v" ->> 'email', "emailVerified" = k."v" ->> 'verified' from "kept" k
  where k."type" = 'user' and k."id" = "user"."id" and k."v" ->> 'email' is not null and "user"."email" = "user"."id" || '@restore.invalid'
  and not exists (select 1 from "user" o where o."email" = k."v" ->> 'email');
update "user" set "phoneNumber" = k."v" ->> 'phone' from "kept" k
  where k."type" = 'user' and k."id" = "user"."id" and k."v" ->> 'phone' is not null and "user"."phoneNumber" is null
  and not exists (select 1 from "user" o where o."phoneNumber" = k."v" ->> 'phone');
update "kept" set "v" = json_set("v", '$.email', null) where "type" = 'user' and "v" ->> 'email' is not null
  and exists (select 1 from "user" u where u."id" = "kept"."id" and u."email" <> u."id" || '@restore.invalid');
update "kept" set "v" = json_set("v", '$.phone', null) where "type" = 'user' and "v" ->> 'phone' is not null
  and exists (select 1 from "user" u where u."id" = "kept"."id" and u."phoneNumber" is not null);

update "customer" set "email" = k."v" ->> 'email', "emailUsed" = k."v" ->> 'used' from "kept" k
  where k."type" = 'customer' and k."id" = "customer"."id" and k."v" ->> 'email' is not null
  and "customer"."email" is null
  and not exists (select 1 from "customer" o where o."tenantId" = "customer"."tenantId" and o."email" = k."v" ->> 'email');
update "kept" set "v" = json_set("v", '$.email', null) where "type" = 'customer' and "v" ->> 'email' is not null
  and exists (select 1 from "customer" c where c."id" = "kept"."id" and c."email" is not null);
