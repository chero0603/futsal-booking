-- 2-cut.sql で外した、会員のアドレスと電話番号に、控えにあるいまのものを入れる。アドレスを入れると、同じアドレスのお客さんの行は、トリガー
-- customer_follow_email が、会員の行にまとめる。控えに無い会員がまだ使っているものは、入らない。退会した会員を消した後に、もう一度流すと入る。
-- それでも残ったものは、4-gone.sql の "leftOver" に出る。
-- 何度流してもよい。外したままのものにだけ入れ、入った会員の分は控えから消すので、戻した後に本人や運営が変えたものは、元に戻さない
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
