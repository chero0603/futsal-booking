-- 操作の記録から、もういない人の番号を消すとき（src/infra/db/retention.ts の forgetIds）に、番号のある記録だけを見る
create index "auditLog_memberActor" on "auditLog" ("actorId") where "actorType" = 'member' and "actorId" <> '';
create index "auditLog_memberTarget" on "auditLog" ("targetId") where "targetType" = 'member' and "targetId" <> '';
create index "auditLog_customerTarget" on "auditLog" ("targetId") where "targetType" = 'customer' and "targetId" <> '';
