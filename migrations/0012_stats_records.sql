-- 集計に要る記録（docs/booking-staff.md「数字」）。どれも後からさかのぼって作れないので、見せる画面より先に残し始める。足す前からある
-- 予約と申し込みでは、どの列も null（分からない）のまま

-- 予約の入口。online は、本人がネットで、staff は、スタッフが台帳で（毎週の予約と複製も）、import は、ほかのサービスからの取り込み
alter table "booking" add column "source" text check ("source" in ('online', 'staff', 'import'));
-- 取り消した時刻と、取り消した側（staff は、施設）。取り消していなければ null
alter table "booking" add column "canceledAt" text;
alter table "booking" add column "canceledBy" text check ("canceledBy" in ('customer', 'staff'));

-- イベントの申し込みも、予約と同じ。イベントの中止で取り消しになった分は、staff
alter table "eventEntry" add column "source" text check ("source" in ('online', 'staff', 'import'));
alter table "eventEntry" add column "canceledAt" text;
alter table "eventEntry" add column "canceledBy" text check ("canceledBy" in ('customer', 'staff'));

-- 出しているコートごとの、1 日の営業時間の控え（src/infra/db/court-days.ts）。料金表を後で変えても、過ぎた日の営業時間が変わらない
-- ように持つ。つなげて貸すコートにも 1 行を持つので、面ごとの営業時間は、その面を使うコートの hours を重ねて求める
create table "courtDay" (
  "tenantId" text not null,
  "date" text not null, -- 日本時間の YYYY-MM-DD
  "courtId" text not null,
  "minutes" integer not null, -- 営業時間の合計（分）。定休日なら 0
  "hours" text not null, -- 開いている時間帯（JSON。[始まり, 終わり] の配列で、0 時からの分）。時間帯ごとの稼働率に使う
  primary key ("tenantId", "date", "courtId"),
  foreign key ("tenantId", "courtId") references "court" ("tenantId", "id") on delete cascade
);
-- 控え終えた日。止まっていた日を見分ける（出しているコートが 1 つも無い日は、courtDay に行ができないため、分けて持つ）
create table "courtDayRun" ("date" text not null primary key);
