-- 公開するまでの一覧（docs/booking-staff.md「公開するまでの一覧」）。済んだかは、いまのデータから決めるので、持たない。持つのは、データから
-- 分からない 2 つだけ

-- 「使わない」と決めた作業の ID（src/domain/setup.ts の OPTIONAL_STEPS。json の配列）
alter table "facility" add column "unusedSteps" text not null default '[]';
-- 最後に紙を出した、受付の QR（公開ページのアドレス/合い言葉）。まだなら null。いまの QR と違えば、紙は古い
alter table "facility" add column "posterFor" text;
