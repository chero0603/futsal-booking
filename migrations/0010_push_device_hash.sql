-- 通知を受け取るスマホの、端末の Cookie のハッシュ（knownDevice の deviceIdHash と同じ値）。ログアウトせずに使い終えたスマホで、別の会員が
-- ログインしたときに、前の会員の設定を外すために使う（src/infra/db/push-devices.ts の leave）。足す前からの行は空のままで、受け取る設定に
-- し直すと入る
alter table "pushDevice" add column "deviceIdHash" text;
create index "pushDevice_deviceIdHash_idx" on "pushDevice" ("deviceIdHash");
