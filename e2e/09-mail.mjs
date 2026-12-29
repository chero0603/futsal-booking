// e2e の項目: SMTP での送信と、1 年使っていない会員への予告・消した後の知らせ（自動の削除も、ここだけ on にする）。送信方法を変えて起動し直し、元に戻さないので、最後に流す（順は scripts/e2e-files.ts）
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { addDays, dateOf, timeOf } from "../src/domain/jst.ts";
import { db, ENV_FILE, one, PERSIST, log, resetThrottle, restartDev, userId } from "./harness.mjs";
import { Client, UA, codeOf, cronAt, startSmtpServer, step } from "./helpers.mjs";

const MEMBER = "saburo@example.com";
const password = randomUUID();
const smtp = await startSmtpServer(password);

await step("メールを SMTP で送る（日本語の件名・本文が読める）", async () => {
  await new Client(UA.iphone).signUpByEmail(MEMBER, "さぶろう");
  const env = readFileSync(ENV_FILE, "utf8").replace(/^MAIL_TRANSPORT=.*$/m, "MAIL_TRANSPORT=smtp");
  const file = join(PERSIST, "smtp.env");
  writeFileSync(
    file,
    `${env}SMTP_HOST=127.0.0.1\nSMTP_PORT=${smtp.port}\nSMTP_USER=e2e\nSMTP_PASSWORD=${password}\nAUTO_ERASE=on\n`,
  );
  await restartDev(file);
  resetThrottle();

  // 登録済みの会員が新しい端末でログインする（認証コードと、新しい端末の通知の 2 通が届く）
  const C = new Client(UA.windows);
  const sent = await C.post("/login/email", { email: MEMBER });
  assert.equal(sent.location, "/login/email/code", sent.text);
  const mail = await smtp.wait((m) => m.to === MEMBER && /認証コード/.test(m.subject));
  assert.equal(mail.from, "no-reply@example.jp");
  assert.equal(mail.fromName, "フットサル予約", "差出人の名前は APP_NAME");
  assert.match(mail.subject, /^【フットサル予約】認証コード \d{6}$/);
  assert.match(mail.body, /^認証コードは \d{6} です。\r\n5分以内に画面に入力してください。/);
  const done = await C.post("/login/email/verify", { otp: codeOf(mail) });
  assert.equal(done.location, "/mypage", done.text);
  const notice = await smtp.wait((m) => m.to === MEMBER && /新しい端末/.test(m.subject));
  assert.match(notice.body, /ログインがありました/);
});

/** 会員 id が最後に使った日を、ずっと前にずらす（ログインは切れている） */
function leaveUnused(id) {
  const old = "2020-01-01T00:00:00.000Z";
  db.prepare('UPDATE "user" SET "createdAt" = ? WHERE "id" = ?').run(old, id);
  db.prepare('UPDATE "customer" SET "createdAt" = ? WHERE "userId" = ?').run(old, id);
  db.prepare('UPDATE "knownDevice" SET "lastSeenAt" = ? WHERE "userId" = ?').run(old, id);
  db.prepare('DELETE FROM "auditLog" WHERE "actorId" = ?').run(id);
  db.prepare('DELETE FROM "session" WHERE "userId" = ?').run(id);
}
/** 毎日の処理を、いまがメールを送る時間（朝 10 時から 24 時間）に入る日の 3:23 に動かし、続けて 1 分ごとの処理で、メールを送る */
async function runDaily() {
  const day = dateOf(new Date(Date.now() - 10 * 36e5));
  await cronAt(timeOf(day, 3 * 60 + 23), "23 18 * * *");
  await cronAt(new Date());
  return day;
}
const noticedAt = (id) => one('SELECT "noticedAt" FROM "leaveNotice" WHERE "userId" = ?', id)?.noticedAt;

await step(
  "1 年使っていない会員に、予告のメールが届く。ログインすると取り下げ、使わなければ消えて、消したと知らせる。どちらのメールにも、名前・施設・リンク・コードは無い",
  async () => {
    const id = userId(MEMBER);
    const dateText = (day) => day.replace(/^(\d+)-0?(\d+)-0?(\d+)$/, "$1年$2月$3日");
    /** 件名が subject に合うメールを待ち、入れない決まりのものが無いことを確かめる */
    const arrived = async (subject) => {
      const mail = await smtp.wait((m) => m.to === MEMBER && subject.test(m.subject));
      assert.doesNotMatch(mail.subject + mail.body, /さぶろう|https?:|フットサル場|\d{6}/);
      return mail;
    };
    leaveUnused(id);
    const day = await runDaily();
    const notice = await arrived(/1年近く使われていないため、会員の情報を消します$/);
    assert.ok(notice.body.includes(`このまま使われなければ、${dateText(addDays(day, 31))}に、会員の情報を消します。`));
    assert.ok(noticedAt(id));

    // ログインすると、次の毎日の処理が取り下げる
    resetThrottle();
    const back = new Client(UA.iphone);
    const before = smtp.inbox.length;
    await back.post("/login/email", { email: MEMBER });
    const code = await smtp.wait(
      (m) => m.to === MEMBER && /認証コード/.test(m.subject) && smtp.inbox.indexOf(m) >= before,
    );
    assert.equal((await back.post("/login/email/verify", { otp: codeOf(code) })).location, "/mypage");
    await runDaily();
    assert.equal(noticedAt(id), undefined);

    // また使わなくなり、予告から 31 日目の夜になると、消える
    leaveUnused(id);
    await runDaily();
    const month = timeOf(addDays(day, -31), 3 * 60 + 23).toISOString();
    db.prepare('UPDATE "leaveNotice" SET "noticedAt" = ? WHERE "userId" = ?').run(month, id);
    await runDaily();
    assert.equal(userId(MEMBER), undefined);
    const erased = await arrived(/会員の情報を消しました$/);
    assert.match(
      erased.body,
      /1年使われなかったため、消しました。\r\n\r\nもう一度使うときは、新しく会員登録をしてください。/,
    );
  },
);

await step("SMTP サーバーにつながらなければ、送れなかったことを画面で知らせる", async () => {
  await smtp.close();
  resetThrottle();
  const failed = await new Client(UA.iphone).post("/login/email", { email: "shiro@example.com" });
  assert.equal(failed.status, 400, `認証コード: ${failed.status} ${failed.location}`);
  assert.match(failed.text, /コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。/);
  assert.ok(!log.includes(password), "SMTP のパスワードをログに出さない");
});
