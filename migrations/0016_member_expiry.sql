-- 今月で期限が切れるメンバーを、「今日」の画面を開くたび（開いたままなら 1 分ごと）に数えるときに、施設のお客さんをすべて読まないように
create index "customer_member" on "customer" ("tenantId", "memberUntil") where "memberUntil" is not null;
