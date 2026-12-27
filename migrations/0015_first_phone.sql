-- 名簿から移ってきた、電話番号の無い人（docs/booking-staff.md「メンバーの料金」）が、番号を聞く画面で「この施設は使っていません」を押したか。
-- 押した人には、その施設で予約するときだけ、もう一度聞く
alter table "customer" add column "phoneSkipped" integer not null default 0 check ("phoneSkipped" in (0, 1));
