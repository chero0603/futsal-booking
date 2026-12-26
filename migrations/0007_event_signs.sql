-- イベントのレベルと印（docs/booking-staff.md「イベント」。選べる値は src/domain/event-signs.ts）
alter table "event" add column "level" text check ("level" in ('first', 'middle', 'expert')); -- はじめて歓迎・ふつう・経験者向け。決めなければ null
alter table "event" add column "alone" integer not null default 0 check ("alone" in (0, 1)); -- 1人でもOK
alter table "event" add column "ball" integer not null default 0 check ("ball" in (0, 1)); -- ボールあり
alter table "event" add column "bib" integer not null default 0 check ("bib" in (0, 1)); -- ビブスあり
alter table "event" add column "shoes" integer not null default 0 check ("shoes" in (0, 1)); -- くつを借りられる
