-- 施設の設定とコート（docs/booking.md）。予約に使う表は、生成（scripts/generate-migration.mjs。認証の表だけが対象）ではなく
-- ここに直接書く。値の範囲と、別の施設の行を結べないことを、データベースでも守るため

-- 施設の設定。1 つの施設（tenant）に 1 行。施設を作ると、下のトリガーが一緒に作る
create table "facility" (
  "tenantId" text not null primary key references "tenant" ("id") on delete cascade,
  "slug" text unique, -- 公開ページのアドレス（/f/<slug>）。決めるまで空
  "about" text not null default '',
  "city" text not null default '', -- 市区町村の番号（5 桁。src/domain/area.ts）。案内を保存するまで空
  "address" text not null default '',
  "lat" real, -- 施設の位置（緯度と経度）。登録していなければ、どちらも空（市区町村の中心を使う）
  "lng" real,
  "access" text not null default '',
  "phone" text not null default '',
  "step" integer not null default 30 check ("step" in (15, 30, 60)), -- 始まる時刻と長さの刻み（分）
  "minMinutes" integer not null default 60, -- いちばん短い時間
  "maxMinutes" integer not null default 240, -- ネットでの長さの上限
  "openDays" integer not null default 60 check ("openDays" between 1 and 90), -- 何日先まで受けるか
  "closeHours" integer not null default 1 check ("closeHours" between 0 and 24), -- 開始の何時間前まで受けるか
  "showTeam" integer not null default 1 check ("showTeam" in (0, 1)), -- 表にチームの名前を出すかの、はじめの値
  "showEvent" integer not null default 1 check ("showEvent" in (0, 1)),
  "courtFees" text not null default '[]', -- コートの予約のキャンセル料の段（JSON。src/domain/cancel-fee.ts）
  "eventFees" text not null default '[]', -- イベントのキャンセル料の段
  "publishedAt" text, -- 公開した時刻。公開していなければ空
  "checkinKey" text not null default (lower(hex(randomblob(10)))), -- 店頭の QR の合い言葉（80 ビットの乱数）。作り直せる
  check (("lat" is null) = ("lng" is null)),
  check ("minMinutes" > 0 and "minMinutes" <= "maxMinutes" and "minMinutes" % "step" = 0 and "maxMinutes" % "step" = 0)
);

create trigger "tenant_add_facility" after insert on "tenant" begin
  insert into "facility" ("tenantId") values (new."id");
end;

create table "court" (
  "id" text not null primary key,
  "tenantId" text not null references "tenant" ("id") on delete cascade,
  "name" text not null,
  "note" text not null default '', -- 広さ・床・屋根などの説明
  "position" integer not null, -- 並び順（小さいほうが先）
  "hidden" integer not null default 0 check ("hidden" in (0, 1)),
  "parts" text, -- つなげて貸すコートだけ: 使う面の ID の一覧（JSON）
  unique ("tenantId", "id"),
  unique ("tenantId", "name")
);
