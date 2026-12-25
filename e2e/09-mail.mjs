// e2e の項目: SMTP での送信。送信方法を変えて起動し直し、元に戻さないので、最後に流す（順は scripts/e2e-files.ts）
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ENV_FILE, PERSIST, log, resetThrottle, restartDev } from "./harness.mjs";
import { Client, UA, codeOf, startSmtpServer, step } from "./helpers.mjs";

const MEMBER = "saburo@example.com";

await step(
  "メールを SMTP で送る（日本語の件名・本文が読める）。SMTP サーバーにつながらなければ画面で知らせる",
  async () => {
    await new Client(UA.iphone).signUpByEmail(MEMBER, "さぶろう");
    const password = randomUUID();
    const smtp = await startSmtpServer(password);
    const env = readFileSync(ENV_FILE, "utf8").replace(/^MAIL_TRANSPORT=.*$/m, "MAIL_TRANSPORT=smtp");
    const file = join(PERSIST, "smtp.env");
    writeFileSync(
      file,
      `${env}SMTP_HOST=127.0.0.1\nSMTP_PORT=${smtp.port}\nSMTP_USER=e2e\nSMTP_PASSWORD=${password}\n`,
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

    // SMTP サーバーが止まっていれば、送れなかったことを画面で知らせる
    await smtp.close();
    resetThrottle();
    const failed = await new Client(UA.iphone).post("/login/email", { email: "shiro@example.com" });
    assert.equal(failed.status, 400, `認証コード: ${failed.status} ${failed.location}`);
    assert.match(failed.text, /コードを送れませんでした。メールアドレスを確かめて、もう一度お試しください。/);
    assert.ok(!log.includes(password), "SMTP のパスワードをログに出さない");
  },
);
