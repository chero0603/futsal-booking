-- イベントを中止したときに、メールアドレスが無くて、中止を知らせるメールを送れなかった申し込みか。スタッフの画面に、電話で知らせる人として
-- 出す（src/features/events/roster.ts）。後からアドレスを登録しても変わらないように、中止したときに決める。足す前に中止した分は 0 のまま
alter table "eventEntry" add column "unreached" integer not null default 0 check ("unreached" in (0, 1));
