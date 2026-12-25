-- D1 の構造。Better Auth のテーブルは、設定や src/infra/schema.ts を変えたら npm run migration:generate で差分のファイルを足す。
-- ほかのテーブルは、このフォルダにだけ書く

-- ---------- 会員（src/infra/auth.ts） ----------

-- 会員。確かめたメールアドレスとユーザーネームで作り、氏名・カナ・電話番号・お住まいの地域はマイページで足す（docs/rules.md「会員登録の流れ」）
create table "user" (
  "id" text not null primary key,
  "name" text not null,
  "email" text not null unique,
  "emailVerified" integer not null,
  "image" text,
  "createdAt" date not null,
  "updatedAt" date not null,
  "phoneNumber" text,
  "familyName" text,
  "givenName" text,
  "familyNameKana" text,
  "givenNameKana" text,
  "username" text not null,
  "iconKey" text,
  "homeArea" text,
  "role" text,
  "banned" integer default 0,
  "banReason" text,
  "banExpires" date
);
create unique index "user_phoneNumber_uidx" on "user" ("phoneNumber");
create unique index "user_iconKey_uidx" on "user" ("iconKey");

create table "session" (
  "id" text not null primary key,
  "expiresAt" date not null,
  "token" text not null unique,
  "createdAt" date not null,
  "updatedAt" date not null,
  "ipAddress" text,
  "userAgent" text,
  "userId" text not null references "user" ("id") on delete cascade,
  "impersonatedBy" text
);
create index "session_userId_idx" on "session" ("userId");

-- 予約のお知らせを、アプリの通知でも受け取るスマホ（docs/booking.md「スマホの通知」）。ログインの行が消えると、いっしょに消える
create table "pushDevice" (
  "sessionId" text not null primary key references "session" ("id") on delete cascade,
  "token" text not null unique -- 送り先の番号（Expo が決める）。1 台で受け取るのは、最後に設定した会員だけ
);

-- 会員のログイン方法（LINE・Google）。同じアカウントは 1 つの会員だけが使える（一意の索引）。新規登録の完了を同時に送っても
-- 会員が 2 人にならないようにする（src/infra/signup-completion.ts）
create table "account" (
  "id" text not null primary key,
  "accountId" text not null,
  "providerId" text not null,
  "userId" text not null references "user" ("id") on delete cascade,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" date,
  "refreshTokenExpiresAt" date,
  "scope" text,
  "password" text,
  "createdAt" date not null,
  "updatedAt" date not null
);
create index "account_userId_idx" on "account" ("userId");
create unique index "account_providerId_accountId_uidx" on "account" ("providerId", "accountId");

-- 確認コードと、登録の途中の情報
create table "verification" (
  "id" text not null primary key,
  "identifier" text not null,
  "value" text not null,
  "expiresAt" date not null,
  "createdAt" date not null,
  "updatedAt" date not null
);
create index "verification_identifier_idx" on "verification" ("identifier");

create table "passkey" (
  "id" text not null primary key,
  "name" text,
  "publicKey" text not null,
  "userId" text not null references "user" ("id") on delete cascade,
  "credentialID" text not null,
  "counter" integer not null,
  "deviceType" text not null,
  "backedUp" integer not null,
  "transports" text,
  "createdAt" date,
  "aaguid" text
);
create index "passkey_userId_idx" on "passkey" ("userId");
create index "passkey_credentialID_idx" on "passkey" ("credentialID");

-- 会員がログインに使った端末（ブラウザ）。新しい端末からのログインの知らせに使う
create table "knownDevice" (
  "id" text not null primary key,
  "userId" text not null references "user" ("id") on delete cascade,
  "deviceIdHash" text not null,
  "label" text not null,
  "lastSeenAt" date not null,
  "notifiedAt" date -- 新しい端末として扱った日時。登録した直後の端末は null
);
create index "knownDevice_userId_idx" on "knownDevice" ("userId");
create index "knownDevice_deviceIdHash_idx" on "knownDevice" ("deviceIdHash");

-- 利用を停止した会員に、ログインの状態とログイン方法を足さない（docs/rules.md「会員の利用停止」）。
-- admin プラグインは、ログインの状態を作る前に停止を読んでから断るが、読んだ後に停止されると通り得る。
-- また、LINE・Google の自動のつなぎ込みは、ログインの状態を作る前にログイン方法を足すので、DB で同じ文の中で断る
CREATE TRIGGER "session_refuse_suspended" BEFORE INSERT ON "session"
WHEN (SELECT "banned" FROM "user" WHERE "id" = NEW."userId") = 1
BEGIN
  SELECT RAISE(ABORT, 'suspended');
END;

CREATE TRIGGER "account_refuse_suspended" BEFORE INSERT ON "account"
WHEN (SELECT "banned" FROM "user" WHERE "id" = NEW."userId") = 1
BEGIN
  SELECT RAISE(ABORT, 'suspended');
END;

-- ---------- 共通 ----------

-- 回数制限（アプリ側）
create table "throttle" (
  "key" text not null primary key,
  "count" integer not null,
  "windowStart" integer not null,
  "lastAt" integer not null
);

-- 回数制限（Better Auth）
create table "rateLimit" (
  "id" text not null primary key,
  "key" text not null unique,
  "count" integer not null,
  "lastRequest" bigint not null
);

-- 送信待ちのメール（src/infra/notification-outbox.ts）。送り終えるか、送るのをやめる時（expiresAt）が過ぎるまで持つ
create table "mailOutbox" (
  "id" text not null primary key,
  "to" text not null,
  "subject" text not null,
  "text" text not null,
  "push" text, -- いっしょに、会員のスマホの通知でも知らせる内容（JSON。src/domain/push.ts）。知らせないメールなら null
  "attempts" integer not null, -- 送ろうとした回数
  "unsure" integer not null default 0, -- 1 なら、届いたか分からない（送っている間も 1 にし、届かなかったと分かれば 0 に戻す）
  "state" text not null, -- ready は送ってよい、prepared は操作が終わるのを待っている、recalled は前の日のお知らせをやめた（0005_booking.sql）
  "nextAttemptAt" date not null,
  "lockedUntil" date,
  "bulk" integer not null default 0, -- 1 なら、イベントの全員への一斉のメール。1 人ずつに送るメールの後に送る
  "remindId" text, -- 前の日のお知らせなら、その予約か申し込みの ID。ほかのメールなら null
  "expiresAt" date not null -- 送るのをやめる時。前の日のお知らせは予約の日の 0 時、ほかのメールは入れてから 24 時間
);
create index "mailOutbox_state_idx" on "mailOutbox" ("state");
create index "mailOutbox_nextAttemptAt_idx" on "mailOutbox" ("nextAttemptAt");

-- 会員・サービス管理者・施設のスタッフの操作の記録（src/domain/audit.ts）。操作した人や対象を消しても残すので、ID は参照（外部キー）に
-- しない。連絡先・IP アドレスなどの値は入れない
create table "auditLog" (
  "id" text not null primary key,
  "actorId" text not null,
  "action" text not null,
  "targetId" text not null,
  "createdAt" date not null,
  "reason" text, -- 管理者が入力した操作の理由（会員の連絡先の修正と、利用の停止・再開のとき）
  "actorType" text not null, -- 操作した人の種類
  "targetType" text not null, -- 対象の ID が指すもの
  "device" text, -- 端末名。User-Agent そのものは残さない
  "detail" text, -- 対象のコートと時間や、前と後の金額（予約と休業のとき）
  "tenantId" text -- どの施設の記録か。施設の操作でなければ null
);
create index "auditLog_createdAt_idx" on "auditLog" ("createdAt");
create index "auditLog_actorId_idx" on "auditLog" ("actorId");
create index "auditLog_targetId_idx" on "auditLog" ("targetId");
create index "auditLog_tenantId_createdAt_idx" on "auditLog" ("tenantId", "createdAt");

-- ---------- サービス管理者（src/infra/admin-auth.ts） ----------

create table "adminUser" (
  "id" text not null primary key,
  "name" text not null,
  "email" text not null unique,
  "emailVerified" integer not null,
  "image" text,
  "createdAt" date not null,
  "updatedAt" date not null,
  "inviteExpiresAt" date,
  "disabledAt" date,
  "joinedBefore" integer not null
);

create table "adminPasskey" (
  "id" text not null primary key,
  "name" text,
  "publicKey" text not null,
  "userId" text not null unique references "adminUser" ("id") on delete cascade,
  "credentialID" text not null,
  "counter" integer not null,
  "deviceType" text not null,
  "backedUp" integer not null,
  "transports" text,
  "createdAt" date,
  "aaguid" text
);
create index "adminPasskey_credentialID_idx" on "adminPasskey" ("credentialID");

create table "adminSession" (
  "id" text not null primary key,
  "expiresAt" date not null,
  "token" text not null unique,
  "createdAt" date not null,
  "updatedAt" date not null,
  "ipAddress" text,
  "userAgent" text,
  "userId" text not null references "adminUser" ("id") on delete cascade,
  "passkeyId" text references "adminPasskey" ("id") on delete cascade
);
create index "adminSession_userId_idx" on "adminSession" ("userId");

create table "adminAccount" (
  "id" text not null primary key,
  "accountId" text not null,
  "providerId" text not null,
  "userId" text not null references "adminUser" ("id") on delete cascade,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" date,
  "refreshTokenExpiresAt" date,
  "scope" text,
  "password" text,
  "createdAt" date not null,
  "updatedAt" date not null
);
create index "adminAccount_userId_idx" on "adminAccount" ("userId");

create table "adminVerification" (
  "id" text not null primary key,
  "identifier" text not null,
  "value" text not null,
  "expiresAt" date not null,
  "createdAt" date not null,
  "updatedAt" date not null
);
create index "adminVerification_identifier_idx" on "adminVerification" ("identifier");

-- ---------- 施設のスタッフ（src/infra/staff-auth.ts） ----------

create table "staffUser" (
  "id" text not null primary key,
  "name" text not null,
  "email" text not null unique,
  "emailVerified" integer not null,
  "image" text,
  "createdAt" date not null,
  "updatedAt" date not null,
  "lastLoginAt" date
);

create table "staffSession" (
  "id" text not null primary key,
  "expiresAt" date not null,
  "token" text not null unique,
  "createdAt" date not null,
  "updatedAt" date not null,
  "ipAddress" text,
  "userAgent" text,
  "userId" text not null references "staffUser" ("id") on delete cascade,
  "activeOrganizationId" text
);
create index "staffSession_userId_idx" on "staffSession" ("userId");

create table "staffAccount" (
  "id" text not null primary key,
  "accountId" text not null,
  "providerId" text not null,
  "userId" text not null references "staffUser" ("id") on delete cascade,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" date,
  "refreshTokenExpiresAt" date,
  "scope" text,
  "password" text,
  "createdAt" date not null,
  "updatedAt" date not null
);
create index "staffAccount_userId_idx" on "staffAccount" ("userId");

create table "staffVerification" (
  "id" text not null primary key,
  "identifier" text not null,
  "value" text not null,
  "expiresAt" date not null,
  "createdAt" date not null,
  "updatedAt" date not null
);
create index "staffVerification_identifier_idx" on "staffVerification" ("identifier");

create table "staffPasskey" (
  "id" text not null primary key,
  "name" text,
  "publicKey" text not null,
  "userId" text not null references "staffUser" ("id") on delete cascade,
  "credentialID" text not null,
  "counter" integer not null,
  "deviceType" text not null,
  "backedUp" integer not null,
  "transports" text,
  "createdAt" date,
  "aaguid" text
);
create index "staffPasskey_userId_idx" on "staffPasskey" ("userId");
create index "staffPasskey_credentialID_idx" on "staffPasskey" ("credentialID");

create table "tenant" (
  "id" text not null primary key,
  "name" text not null,
  "slug" text not null unique,
  "logo" text,
  "createdAt" date not null,
  "metadata" text,
  "disabledAt" date
);

create table "tenantMember" (
  "id" text not null primary key,
  "organizationId" text not null references "tenant" ("id") on delete cascade,
  "userId" text not null references "staffUser" ("id") on delete cascade,
  "role" text not null,
  "createdAt" date not null,
  "renewedAt" date
);
create index "tenantMember_organizationId_idx" on "tenantMember" ("organizationId");
create index "tenantMember_userId_idx" on "tenantMember" ("userId");

create table "tenantInvitation" (
  "id" text not null primary key,
  "organizationId" text not null references "tenant" ("id") on delete cascade,
  "email" text not null,
  "role" text,
  "status" text not null,
  "expiresAt" date not null,
  "createdAt" date not null,
  "inviterId" text references "staffUser" ("id") on delete set null
);
create index "tenantInvitation_organizationId_idx" on "tenantInvitation" ("organizationId");
create index "tenantInvitation_email_idx" on "tenantInvitation" ("email");

-- 施設の最後の代表者を、解除やほかの役割への変更で外さない（docs/rules.md「施設とスタッフ」）。
-- organization プラグインも数えてから断るが、同時の操作では両方が通り得るので、DB でも断る
CREATE TRIGGER "tenantMember_keep_owner_on_update" BEFORE UPDATE OF "role" ON "tenantMember"
WHEN OLD."role" = 'owner' AND NEW."role" <> 'owner'
  AND (SELECT count(*) FROM "tenantMember" WHERE "organizationId" = OLD."organizationId" AND "role" = 'owner') <= 1
BEGIN
  SELECT RAISE(ABORT, 'last owner');
END;

CREATE TRIGGER "tenantMember_keep_owner_on_delete" BEFORE DELETE ON "tenantMember"
WHEN OLD."role" = 'owner'
  AND (SELECT count(*) FROM "tenantMember" WHERE "organizationId" = OLD."organizationId" AND "role" = 'owner') <= 1
BEGIN
  SELECT RAISE(ABORT, 'last owner');
END;
