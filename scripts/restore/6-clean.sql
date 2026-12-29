-- 控えと一覧を片付ける。戻すのをやめて、戻す前の状態に戻ったとき（控えだけがある）にも使う
drop view if exists "leftOver";
drop view if exists "goneList";
drop view if exists "uses";
drop table if exists "gone";
drop table if exists "cutOnce";
drop table if exists "kept";
