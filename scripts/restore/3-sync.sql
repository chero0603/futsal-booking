-- 会員のアドレスと電話番号を、控えに合わせる（前のアドレスを読める人が、ログインできないように）。2 人が入れ替えていても直るように、変わるものを
-- 先にすべて外してから入れる。アドレスが変わると、同じアドレスのお客さんの行は、トリガー customer_follow_email が、会員の行にまとめる。
-- 控えに無い会員がまだ使っているものは入らず、外したままになる。退会した会員を消した後に、もう一度流すと直る。それでも残ったものは、
-- 4-gone.sql の "leftOver" に出る
update "user" set "email" = "id" || '@restore.invalid' where "email" <> (
  select "v" ->> 'email' from "kept" where "type" = 'user' and "id" = "user"."id" and "v" is not null);
update "user" set "email" = k."v" ->> 'email', "emailVerified" = k."v" ->> 'verified' from "kept" k
  where k."type" = 'user' and k."id" = "user"."id" and k."v" is not null and k."v" ->> 'email' <> "user"."email"
  and not exists (select 1 from "user" o where o."email" = k."v" ->> 'email');
update "user" set "phoneNumber" = null from "kept" k
  where k."type" = 'user' and k."id" = "user"."id" and k."v" is not null and k."v" ->> 'phone' is not "user"."phoneNumber";
update "user" set "phoneNumber" = k."v" ->> 'phone' from "kept" k
  where k."type" = 'user' and k."id" = "user"."id" and k."v" is not null and k."v" ->> 'phone' is not "user"."phoneNumber"
  and not exists (select 1 from "user" o where o."phoneNumber" = k."v" ->> 'phone');
