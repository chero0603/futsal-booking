import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import {
  adminInviteMail,
  supportChangedMail,
  tenantInviteMail,
  emailChangedMail,
  type Mail,
  newDeviceMail,
  otpMail,
  accountDeletedMail,
  accountRegisteredMail,
  leaveNoticeMail,
  memberChangedMail,
  signUpTakenMail,
  staffPasskeyMail,
  unusedErasedMail,
  weeklyMail,
} from "../src/domain/mail.ts";
import { eventMessageMail } from "../src/domain/booking-mail.ts";
import { timeOf } from "../src/domain/jst.ts";
import { type Figures, spansOf, type Summary } from "../src/domain/stats.ts";
import { BY_YOURSELF } from "../src/http/views/line-permission.ts";
import { appConfig } from "./helpers.ts";

const config = appConfig({ appName: "テスト会員", baseUrl: "https://member.example.jp" });
const WHEN = "2026年12月11日 09:00";
/** 2026-12-21（月）の 7 時 */
const MONDAY = timeOf("2026-12-21", 7 * 60);
const figures = (over: Partial<Figures> = {}): Figures => ({
  usage: { value: 50 },
  filled: { value: 70 },
  newcomers: { value: 3 },
  noShow: { value: 20 },
  sales: { value: 43000 },
  ...over,
});
/** 先週の数字と、前の週の数字 */
const summary = (over: Partial<Summary> = {}): Summary => ({
  spans: spansOf("last-week", MONDAY),
  figures: figures(),
  before: figures({ usage: { value: 25 }, newcomers: { value: 1 }, noShow: { value: 0 }, sales: { value: 23000 } }),
  advice: {
    text: "これからの 7 日に使える時間では、木曜の 12〜14 時が、いちばん空いています（稼働率 0%）。",
    label: "この時間でイベントを作る",
    to: "/events/new?date=2026-12-24&start=720&end=840",
  },
  ...over,
});

test("認証コードのメール: 件名と本文にコードと有効期限を書き、コードを他人に教えないよう注意する", () => {
  const m = otpMail(config, "taro@example.jp", "123456", "sign-in");
  assert.ok(m);
  assert.equal(m.to, "taro@example.jp");
  assert.equal(m.subject, "【テスト会員】認証コード 123456");
  assert.match(m.text, /認証コードは 123456 です/);
  assert.match(m.text, /5分以内/);
  assert.match(m.text, /他人に教えないでください。運営から電話やメッセージでコードを尋ねることはありません。/);
});

test("メールアドレスの登録・変更のコードは、通常の認証コードと文面を分ける", () => {
  const m = otpMail(config, "new@example.jp", "654321", "change-email");
  assert.ok(m);
  assert.equal(m.subject, "【テスト会員】確認コード 654321");
  assert.match(m.text, /メールアドレスの登録・変更の確認コードは 654321 です/);
});

test("新しい端末の通知: 日時と端末を書き、地域が分かるときだけ地域も書く", () => {
  const withRegion = newDeviceMail(config, "taro@example.jp", WHEN, "iPhone・Safari", "東京都");
  assert.ok(withRegion);
  assert.equal(withRegion.subject, "【テスト会員】新しい端末またはブラウザからログインがありました");
  assert.match(withRegion.text, new RegExp(`日時：${WHEN}（日本時間）`));
  assert.match(withRegion.text, /端末：iPhone・Safari/);
  assert.match(withRegion.text, /地域：東京都付近/);
  assert.match(withRegion.text, /ほかの端末をログアウト/);
  assert.doesNotMatch(newDeviceMail(config, "taro@example.jp", WHEN, "iPhone・Safari", null)?.text, /地域：/);
});

test("会員登録・会員情報変更・退会の完了通知には、日時と不審なときの対処を書き、個人情報を含めない", () => {
  const registered = accountRegisteredMail(config, "taro@example.jp", WHEN);
  const changed = memberChangedMail(config, "taro@example.jp", WHEN, "お客様情報");
  const deleted = accountDeletedMail(config, "taro@example.jp", WHEN);

  assert.ok(registered);
  assert.ok(changed);
  assert.ok(deleted);
  assert.equal(registered.subject, "【テスト会員】会員登録が完了しました");
  assert.equal(changed.subject, "【テスト会員】会員情報を変更しました");
  assert.equal(deleted.subject, "【テスト会員】退会が完了しました");
  assert.match(registered.text, /テスト会員の会員登録が完了しました。/);
  assert.match(changed.text, /テスト会員の会員情報の「お客様情報」を変更しました。/);
  assert.match(deleted.text, /テスト会員の退会が完了しました。/);
  for (const mail of [registered, changed, deleted]) {
    assert.equal(mail.to, "taro@example.jp");
    assert.match(mail.text, new RegExp(`日時：${WHEN}（日本時間）`));
    assert.match(mail.text, /心当たりがない場合/);
    assert.doesNotMatch(mail.text, /taro@example\.jp|090\d{8}|https?:\/\/|mailto:/);
    assert.match(mail.text, /テスト会員からのメールにリンクは入っていません/);
  }
  for (const mail of [registered, changed, deleted]) {
    assert.match(mail.text, /ご自身の操作であれば、対応は不要です。/);
  }
  assert.match(registered.text, /ログイン画面の案内に従ってお問い合わせください。/);
  assert.match(changed.text, /ほかの端末をログアウト/);
  assert.match(deleted.text, /運営へお問い合わせください。/);
  const deletedWithSupport = accountDeletedMail(
    appConfig({ ...config, supportUrl: "https://example.jp/support" }),
    "taro@example.jp",
    WHEN,
  );
  assert.ok(deletedWithSupport);
  assert.match(deletedWithSupport.text, /お問い合わせ先へご連絡ください。/);
  assert.doesNotMatch(deletedWithSupport.text, /example\.jp\/support/);
});

test("1 年使っていない会員への予告: 使われていないこと、消える日、その前の日までのログインで残ること、消えるもの、LINE の許可の外し方を書く", () => {
  const { subject, text } = leaveNoticeMail(config, "2028-01-01");
  assert.equal(subject, "【テスト会員】1年近く使われていないため、会員の情報を消します");
  assert.equal(
    text,
    `このメールアドレスで登録した、テスト会員の会員の情報が、1年近く使われていません。
このまま使われなければ、2028年1月1日に、会員の情報を消します。消した情報は、元に戻せません。

残すときは、2027年12月31日までに、ブックマークか検索からテスト会員を開いて、ログインしてください。ログインすれば、このまま使えます。

消えるもの
・会員の情報（メールアドレス・ユーザーネーム・お名前・電話番号など）と、ログイン方法
・予約したことのある施設にある、お名前・連絡先・メンバーの期限
予約の記録は、だれのものか分からない形で残ります。

LINEでログインしたことのある方へ
会員の情報を消した後も、LINEに出した許可は残ります。LINEアプリの「設定」→「アカウント」→「連動アプリ」から、ご自分で外せます。

心当たりがない場合や、もう使わない場合は、何もしなくてかまいません。

――
テスト会員
テスト会員からのメールにリンクは入っていません。リンク付きのメールは開かずに削除してください。`,
  );
  assert.ok(text.includes(BY_YOURSELF), "許可の外し方は、画面の文と同じ");
});

test("1 年使われなかった会員を消した後の知らせ: 消した理由と、もう一度使うときは新しく登録することを書く", () => {
  const { subject, text } = unusedErasedMail(config);
  assert.equal(subject, "【テスト会員】会員の情報を消しました");
  assert.match(
    text,
    /^このメールアドレスで登録した、テスト会員の会員の情報は、1年使われなかったため、消しました。\n\nもう一度使うときは、新しく会員登録をしてください。前の情報と予約は、戻りません。\n\n――\n/,
  );
});

test("会員登録のお知らせ: 新規登録で入力したアドレスが会員のものなら、コードの代わりに、ログインしてから追加するよう案内する", () => {
  const m = signUpTakenMail(config, "taro@example.jp", "LINE");
  assert.ok(m);
  assert.equal(m.to, "taro@example.jp");
  assert.equal(m.subject, "【テスト会員】会員登録についてのお知らせ");
  assert.doesNotMatch(m.text, /\d{6}/, "コードは書かない");
  // アプリのマイページでは足せないので、ブラウザで開いてもらう（docs/rules.md「アプリでのログイン」）
  assert.match(
    signUpTakenMail(config, "taro@example.jp", "Google")?.text,
    /ブラウザ（Safari や Chrome など）でテスト会員を開き、.*マイページで Google を追加/,
  );
});

test("メールアドレスの変更の通知（前のアドレスへ）: 変えた日時と、伏せた新しいアドレスと、心当たりが無いときの案内を書く", () => {
  const m = emailChangedMail(config, "taro@example.jp", WHEN, "ne*@example.jp");
  assert.ok(m);
  assert.equal(m.to, "taro@example.jp");
  assert.equal(m.subject, "【テスト会員】メールアドレスを変更しました");
  // お問い合わせ先が設定されていないときは、お問い合わせを案内せず、ほかのログイン方法で戻せることを書く
  assert.doesNotMatch(m.text, /お問い合わせ/);
  const emailOnly = emailChangedMail(
    appConfig({ ...config, providers: { line: false, google: false } }),
    "taro@example.jp",
    WHEN,
    "ne*@example.jp",
  );
  assert.ok(emailOnly);
  assert.match(emailOnly.text, /顔・指紋でログインできれば/, "設定していないログイン方法は書かない");
  assert.doesNotMatch(emailOnly.text, /LINE|Google/);
  const withSupport = emailChangedMail(
    appConfig({ ...config, supportUrl: "https://example.jp/support" }),
    "taro@example.jp",
    WHEN,
    "ne*@example.jp",
  );
  assert.ok(withSupport);
  assert.match(withSupport.text, /お問い合わせください/);
  assert.doesNotMatch(withSupport.text, /example\.jp\/support/, "お問い合わせ先の URL は書かない（リンクを入れない）");
});

const EVENT = { facility: "うみ", phone: "03-0000-0000", event: "エンジョイ個サル" };
const FRIDAY = { startAt: timeOf("2026-12-25", 19 * 60), endAt: timeOf("2026-12-25", 21 * 60) };
test("イベントに申し込んだ人への連絡: 施設・イベント・日時と、施設の電話番号を書き、書いた文の HTML は、そのままの文字で出す", () => {
  const body = '<b>雨</b>の予報です。\n<a href="x">ここ</a>を見て & 確かめて';
  const { subject, text } = eventMessageMail(config, EVENT, FRIDAY, { subject: "<i>雨</i>のとき", body });
  assert.equal(subject, "【テスト会員】<i>雨</i>のとき");
  for (const part of [
    /^うみから、/,
    /\n日時：2026年12月25日（金） 19:00〜21:00\n/,
    /\nイベント：エンジョイ個サル\n/,
    /施設（電話 03-0000-0000）へご連絡ください。/,
  ])
    assert.match(text, part);
  assert.ok(text.includes(`\n\n${body}\n\n`), text);
});

test("どのメールにもリンクを入れず、リンク付きのメールは偽物だと案内する", () => {
  const mails: Mail[] = [
    otpMail(config, "taro@example.jp", "123456", "sign-in"),
    otpMail(config, "taro@example.jp", "123456", "change-email"),
    accountRegisteredMail(config, "taro@example.jp", WHEN),
    memberChangedMail(config, "taro@example.jp", WHEN, "お客様情報"),
    accountDeletedMail(config, "taro@example.jp", WHEN),
    newDeviceMail(config, "taro@example.jp", WHEN, "iPhone・Safari", "東京都"),
    signUpTakenMail(config, "taro@example.jp", "LINE"),
    adminInviteMail(config, "taro@example.jp"),
    tenantInviteMail(config, "taro@example.jp", "さくら", "member"),
    staffPasskeyMail(config, "taro@example.jp", WHEN, "Windows・Chrome"),
    supportChangedMail(config, "taro@example.jp", WHEN, "email"),
    supportChangedMail(config, "taro@example.jp", WHEN, "phone"),
    supportChangedMail(config, "taro@example.jp", WHEN, "suspend"),
    supportChangedMail(config, "taro@example.jp", WHEN, "resume"),
    emailChangedMail(
      appConfig({ ...config, supportUrl: "https://example.jp/support" }),
      "taro@example.jp",
      WHEN,
      "ne*@example.jp",
    ),
    { to: "taro@example.jp", ...weeklyMail(config, "うみ", summary(), MONDAY) },
    { to: "taro@example.jp", ...leaveNoticeMail(config, "2028-01-01") },
    { to: "taro@example.jp", ...unusedErasedMail(config) },
    {
      to: "taro@example.jp",
      ...eventMessageMail(config, EVENT, FRIDAY, { subject: "連絡", body: "見て: https://a.jp" }),
    },
  ];
  for (const m of mails) {
    assert.ok(m);
    assert.doesNotMatch(m.text, /https?:\/\/|member\.example\.jp/, m.subject);
    assert.match(m.text, /テスト会員からのメールにリンクは入っていません/, m.subject);
  }
});

test("通知のメールの本文: 何があったか、日時と内容、操作した本人と心当たりが無い人がすることを、この順に書く", () => {
  const footer =
    "\n\n――\nテスト会員\nテスト会員からのメールにリンクは入っていません。リンク付きのメールは開かずに削除してください。";
  const to = "taro@example.jp";
  assert.equal(
    newDeviceMail(config, to, WHEN, "iPhone・Safari", null)?.text,
    `次の端末またはブラウザから、テスト会員へのログインがありました。\n\n日時：${WHEN}（日本時間）\n端末：iPhone・Safari\n\nご自身のログインであれば、対応は不要です。\n心当たりがない場合は、ブックマークか検索からテスト会員を開き、マイページの「ほかの端末をログアウト」を押してください。あわせて、LINE・Googleのパスワードも変更してください。${footer}`,
  );
  assert.equal(
    memberChangedMail(config, to, WHEN, "お客様情報")?.text,
    `テスト会員の会員情報の「お客様情報」を変更しました。\n\n日時：${WHEN}（日本時間）\n\nご自身の操作であれば、対応は不要です。\n心当たりがない場合は、ブックマークか検索からテスト会員を開いてログインし、「ほかの端末をログアウト」してください。${footer}`,
  );
  assert.equal(
    signUpTakenMail(config, to, "LINE")?.text,
    `テスト会員の会員登録で、このメールアドレスが入力されました。\n\nこのメールアドレスは会員登録済みです。ブラウザ（Safari や Chrome など）でテスト会員を開き、メールアドレスでログインしてから、マイページで LINE を追加してください。\nお心当たりが無い場合は、このメールは破棄してください。${footer}`,
  );
  assert.equal(
    emailChangedMail(config, to, WHEN, "ne*@example.jp")?.text,
    `テスト会員の会員情報のメールアドレスを変更しました。このアドレスには、今後はお知らせが届きません。\n\n日時：${WHEN}（日本時間）\n新しいメールアドレス：ne*@example.jp\n\nご自身の操作であれば、対応は不要です。\n心当たりがない場合は、ブックマークか検索からテスト会員を開き、ログイン画面の「メールアドレスが使えなくなった方」をご覧ください。顔・指紋、LINE、Google のどれかでログインできれば、マイページでメールアドレスを戻せます。${footer}`,
  );
  const invite = adminInviteMail(config, to);
  assert.deepEqual([invite?.to, invite?.subject], [to, "【テスト会員】管理者への招待"]);
  assert.equal(
    invite?.text,
    `テスト会員の管理者に招待されました。\n\n7日以内に、招待した管理者から伝えられた管理画面のアドレスを開き、「はじめて使う方」にこのメールアドレスを入力してください。\n心当たりがない場合は、このメールを削除してください。${footer}`,
  );
});

test("施設のスタッフがパスキーを登録したときの通知: 日時と端末と、心当たりが無いときに押すボタンを書く", () => {
  const m = staffPasskeyMail(config, "taro@example.jp", WHEN, "Windows・Chrome");
  assert.deepEqual([m?.to, m?.subject], ["taro@example.jp", "【テスト会員】パスキーを登録しました"]);
  assert.match(
    m.text,
    new RegExp(
      `^このメールアドレスのアカウントに、テスト会員の画面にログインできるパスキーを登録しました。\n\n` +
        `日時：${WHEN}（日本時間）\n端末：Windows・Chrome\n\nご自身の操作であれば、対応は不要です。\n` +
        `心当たりがない場合は、施設の画面にログインし、「ほかの端末をログアウト」を押してください。登録したパスキーも消えます。\n`,
    ),
  );
});

test("施設のスタッフへの招待: 施設の名前と役割、7 日以内にログインして参加することを書く", () => {
  assert.equal(
    tenantInviteMail(config, "taro@example.jp", "さくら", "admin")?.subject,
    "【テスト会員】施設の管理者への招待",
  );
  const m = tenantInviteMail(config, "taro@example.jp", "さくらゴルフ", "owner");
  assert.equal(m?.to, "taro@example.jp");
  assert.equal(m?.subject, "【テスト会員】施設の代表者への招待");
  assert.match(
    m.text,
    /^テスト会員で、「さくらゴルフ」の代表者に招待されました。\n\n7日以内に、招待した方から伝えられた施設の画面のアドレスを開き、/,
  );
  assert.match(
    m.text,
    /ログインして「参加する」を押してください。\n心当たりがない場合は、このメールを削除してください。/,
  );
});

test("施設のスタッフへの招待: 施設の名前がアドレスの形でも、開けない形にする", () => {
  for (const [name, shown] of [
    ["umi.example.jp", "umi. example. jp"],
    ["https://umi.example.jp/a", "（リンクは省略）"],
  ] as const) {
    const { text } = tenantInviteMail(config, "taro@example.jp", name, "member");
    assert.ok(text.startsWith(`テスト会員で、「${shown}」の`), text);
  }
});

test("運営が連絡先を直したときの通知: 運営が変えたこと、ログアウトしたこと、次にすることを書く", () => {
  const email = supportChangedMail(config, "taro@example.jp", WHEN, "email");
  assert.deepEqual(
    [email?.to, email?.subject],
    ["taro@example.jp", "【テスト会員】運営がメールアドレスを変更しました"],
  );
  assert.match(
    email.text,
    /^テスト会員の会員情報のメールアドレスを、お問い合わせを受けて運営が変更しました。ログイン中の端末は、すべてログアウトしました。/,
  );
  assert.match(email?.text ?? "", /今後は、新しいメールアドレスでログインしてください。/);
  const phone = supportChangedMail(config, "taro@example.jp", WHEN, "phone");
  assert.equal(phone?.subject, "【テスト会員】運営が電話番号の登録を外しました");
  assert.match(phone?.text ?? "", /お使いの携帯電話番号は、マイページの「お客様情報」で登録できます。/);
  for (const m of [email, phone]) {
    assert.match(m?.text ?? "", new RegExp(`日時：${WHEN}（日本時間）`));
    assert.match(
      m?.text ?? "",
      /心当たりがない場合は、ブックマークか検索からテスト会員を開き、ログイン画面の案内に従ってお問い合わせください。/,
    );
  }
});

test("利用の停止・再開の通知: 運営が止めたこと・戻したことと、次にすることを書く", () => {
  const suspend = supportChangedMail(config, "taro@example.jp", WHEN, "suspend");
  assert.equal(suspend?.subject, "【テスト会員】会員情報の利用を停止しました");
  assert.match(
    suspend?.text ?? "",
    /^テスト会員の会員情報の利用を、運営が停止しました。ログイン中の端末は、すべてログアウトしました。\n\n日時：/,
  );
  assert.match(
    suspend?.text ?? "",
    /停止中は、どの方法でもログインできません。ログインしようとすると、お問い合わせ先をご案内します。/,
  );
  const resume = supportChangedMail(config, "taro@example.jp", WHEN, "resume");
  assert.equal(resume?.subject, "【テスト会員】会員情報の利用を再開しました");
  assert.match(resume?.text ?? "", /^テスト会員の会員情報の利用を、運営が再開しました。\n\n日時：/);
  assert.match(resume?.text ?? "", /これまでと同じ方法で、ログインしてご利用ください。/);
});

const STOP =
  "受け取りをやめるときは、施設の画面にログインし、「その他」の「数字」のいちばん下の「受け取るかを選ぶ」を開いて、「受け取りをやめる」を押してください。";

test("週のまとめ: 施設・期間・4 つの数字と差・いちばん見てほしいこと・受け取りをやめる順を、この順に書く", () => {
  assert.deepEqual(weeklyMail(config, "うみ", summary(), MONDAY), {
    subject: "【テスト会員】うみの週のまとめ（12月14日〜12月20日）",
    text: `うみの、先週の数字です。

期間：12月14日（月）〜12月20日（日）
前の期間：12月7日（月）〜12月13日（日）

・稼働率：50%
　前の期間は 25%（+25 ポイント）
・イベントの埋まり具合：70%
　前の期間は 70%（同じ）
・はじめての人：3 人
　前の期間は 1 人（+2 人）
・来なかった割合：20%
　前の期間は 0%（+20 ポイント）

いちばん見てほしいこと
これからの 7 日に使える時間では、木曜の 12〜14 時が、いちばん空いています（稼働率 0%）。
進めるときは、施設の画面にログインし、「その他」の「数字」を開いて、「この時間でイベントを作る」を押してください。

${STOP}

――
テスト会員
テスト会員からのメールにリンクは入っていません。リンク付きのメールは開かずに削除してください。`,
  });
});

test("週のまとめ: 年をまたぐ週は、本文の期間に、年も書く", () => {
  const now = timeOf("2027-01-04", 7 * 60);
  const mail = weeklyMail(config, "うみ", summary({ spans: spansOf("last-week", now) }), now);
  assert.equal(mail.subject, "【テスト会員】うみの週のまとめ（12月28日〜1月3日）");
  assert.match(
    mail.text,
    /\n期間：2026年12月28日（月）〜2027年1月3日（日）\n前の期間：2026年12月21日（月）〜2026年12月27日（日）\n/,
  );
});

test("週のまとめ: 売上の見込みは、数えられていても、言葉も額も書かない", () => {
  const { subject, text } = weeklyMail(config, "うみ", summary(), MONDAY);
  assert.doesNotMatch(subject + text, /売上|円|43,?000|23,?000/);
});

test("週のまとめ: 出せない数字は「まだ出せません」と、わけを書く", () => {
  const none = { value: null, why: "この期間に、イベントがありません。" };
  const { text } = weeklyMail(
    config,
    "うみ",
    summary({ figures: figures({ filled: none }), before: figures({ usage: none }) }),
    MONDAY,
  );
  assert.match(text, /・稼働率：50%\n　前の期間は、まだ出せません\n/);
  assert.match(text, /・イベントの埋まり具合：まだ出せません\n　この期間に、イベントがありません。\n/);
});

test("週のまとめ: 施設の名前がアドレスの形でも、件名と本文のどちらでも、開けない形にする", () => {
  for (const [name, shown] of [
    ["umi.example.jp", "umi. example. jp"],
    ["https://umi.example.jp/a", "（リンクは省略）"],
  ] as const) {
    const { subject, text } = weeklyMail(config, name, summary(), MONDAY);
    assert.equal(subject, `【テスト会員】${shown}の週のまとめ（12月14日〜12月20日）`);
    assert.ok(text.startsWith(`${shown}の、先週の数字です。\n`), text);
  }
});
