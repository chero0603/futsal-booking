// 新規登録の途中（docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。会員の作成を止める判定と、途中の情報の期限
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import {
  SIGNUP_ACCOUNT_TAKEN,
  SIGNUP_COOKIE_MAX_AGE_SEC,
  SIGNUP_EMAIL_TAKEN,
  SIGNUP_METHOD,
  SIGNUP_REQUIRED,
  editSignUp,
  enterSignUp,
  isReusable,
  readySignUp,
  resendSignUp,
  type SignUpData,
  signUpCookieName,
  signUpDataSchema,
  signUpExpiresAt,
  signUpGate,
  signUpMarkExpiresAt,
  socialSignUpData,
} from "../src/domain/signup.ts";
import { appConfig, T0 } from "./helpers.ts";

test("Better Auth が自分で会員を作る経路（メールのコード、LINE・Google のコールバックなど）は、すべて止めて登録の途中に回す", () => {
  for (const method of ["email-otp", "oauth", "magic-link", "anonymous"]) {
    assert.deepEqual(signUpGate({ action: "create-user", method }), { error: SIGNUP_REQUIRED }, method);
  }
});

test("登録の完了の処理は会員を作れる", () => {
  assert.equal(signUpGate({ action: "create-user", method: SIGNUP_METHOD }), undefined);
});

test("すでにいる会員へのログイン方法の追加と、ログインは止めない", () => {
  assert.equal(signUpGate({ action: "link-account", method: "oauth" }), undefined);
  assert.equal(signUpGate({ action: "sign-in", method: "oauth" }), undefined);
});

test("登録の途中の情報は 1 時間で無効になる", () => {
  const now = new Date("2026-12-13T09:00:00.000Z");
  assert.deepEqual(signUpExpiresAt(now), new Date("2026-12-13T10:00:00.000Z"));
  assert.deepEqual(signUpMarkExpiresAt(now), new Date("2026-12-14T10:00:00.000Z"));
});

test("入力を直して送り直したとき、前のコードを送ってから 4 分以内なら送り直さない（docs/rules.md「会員登録の流れ」）", () => {
  const MIN = 60_000;
  assert.equal(isReusable({ sentAt: T0 }, T0 + 4 * MIN - 1), true, "4 分たつ前は、前のコードを使ってもらう");
  assert.equal(
    isReusable({ sentAt: T0 }, T0 + 4 * MIN),
    true,
    "4 分ちょうどは 4 分以内なので、前のコードを使ってもらう",
  );
  assert.equal(isReusable({ sentAt: T0 }, T0 + 4 * MIN + 1), false, "4 分を過ぎたら送り直す");
});

test("入力を直して送り直したとき、その登録の画面で 3 回間違えたコードは使えないので、4 分以内でも送り直す（docs/rules.md「確認コードの再送」）", () => {
  assert.equal(isReusable({ sentAt: T0, wrong: 2 }, T0), true, "2 回までは、前のコードを使ってもらう");
  assert.equal(isReusable({ sentAt: T0, wrong: 3 }, T0), false);
  assert.equal(isReusable({ sentAt: T0, wrong: 4 }, T0), false);
});

test("会員を作る前に読み直した内容: 別のタブで直し終わっていれば、直した後の内容で登録し、直している途中か、アドレスが変わっていれば、登録しない（docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）", () => {
  const EMAIL = "hanako@example.jp";
  const [OLD, NEW] = ["a".repeat(43), "b".repeat(43)];
  const entered = { email: EMAIL, sentAt: T0, notified: false };
  const sent = { username: "はなこ", draftIcon: OLD, entered };
  const of = (current: SignUpData) => readySignUp(sent, current, EMAIL);

  assert.deepEqual(of(sent), { ...sent, editing: undefined }, "直していない");
  assert.deepEqual(of({ ...sent, editing: true }), { ...sent, editing: undefined }, "この送信で直した分");
  for (const change of [{ username: "はなこ2" }, { draftIcon: NEW }]) {
    const changed = { ...sent, ...change };
    assert.deepEqual(of(changed), { ...changed, editing: undefined }, "直し終わった");
    assert.equal(of({ ...changed, editing: true }), null, "直している途中");
  }
  assert.equal(of({ ...sent, entered: { ...entered, email: "jiro@example.jp" } }), null, "確かめていないアドレス");
  assert.equal(of({ username: "はなこ", draftIcon: OLD }), null, "アドレスが無い");
  assert.equal(of({ entered }), null, "ユーザーネームが無い");
  const byMail = { username: "はなこ", email: EMAIL };
  assert.deepEqual(of(byMail), { ...byMail, editing: undefined }, "メールのコードで始めたとき");
  assert.equal(of({ ...sent, email: "jiro@example.jp" }), null, "確かめ終えたアドレスを先に見る");
});

const [ICON, OTHER_ICON] = ["a".repeat(43), "b".repeat(43)];

test("入力の画面から直したとき: いまの中身に、直した所だけを重ねる。画像を選んだか外したら、LINE・Google の画像という印を外す。見ていない画像に替わっていれば、重ねない", () => {
  const seen: SignUpData = { username: "はなこ", draftIcon: ICON, socialIcon: true };
  const [revision, editing] = ["1", true];
  const edited = (current: SignUpData, username: string | null, icon: { key: string | undefined } | null) =>
    editSignUp(seen, current, { revision, username, icon });
  /** 読んだ後に、別のタブで直された中身 */
  const renamed = { ...seen, username: "はなこ2" };
  const changed = { ...seen, draftIcon: OTHER_ICON };

  assert.deepEqual(edited(seen, "はなえ", null), { ...seen, username: "はなえ", editing, revision });
  assert.deepEqual(edited(renamed, null, null), { ...renamed, editing, revision }, "変えていない名前は、いまのまま");
  assert.equal(edited(changed, "はなえ", null), null, "見ていない画像");
  for (const current of [renamed, changed]) {
    const { username } = current;
    const chosen = { username, draftIcon: OTHER_ICON, socialIcon: undefined, editing, revision };
    assert.deepEqual(edited(current, null, { key: OTHER_ICON }), chosen, "画像を選んだ");
    assert.deepEqual(edited(current, null, { key: undefined }), { ...chosen, draftIcon: undefined }, "画像を外した");
  }
});

test("コードを送り終えたとき: 送っている間に、別のタブで直し始めていれば、送ったことだけを残し、直し終わっていれば、何も変えない", () => {
  const entered = { email: "hanako@example.jp", sentAt: T0, notified: false };
  const mine = { username: "はなこ", editing: true, revision: "1" };
  assert.deepEqual(enterSignUp(mine, "1", entered), { ...mine, editing: undefined, entered });
  const others = { ...mine, username: "はなこ2", revision: "2" };
  assert.deepEqual(enterSignUp(others, "1", entered), { ...others, entered }, "直している途中");
  const done = { ...others, editing: undefined, entered: { ...entered, email: "jiro@example.jp" } };
  assert.deepEqual(enterSignUp(done, "1", entered), done, "直し終わった");
});

test("コードを送り直したとき: 送り直したことを、いまの中身に重ねる。送っている間に、別のタブでアドレスを変え終わっていれば、何も変えない", () => {
  const entered = { email: "hanako@example.jp", sentAt: T0, notified: false };
  const again = { ...entered, sentAt: T0 + 60_000 };
  assert.deepEqual(resendSignUp({ username: "はなこ2", entered }, again), { username: "はなこ2", entered: again });
  const moved = { username: "はなこ", entered: { ...entered, email: "jiro@example.jp" } };
  assert.deepEqual(resendSignUp(moved, again), moved);
  assert.deepEqual(resendSignUp({ username: "はなこ" }, again), { username: "はなこ" }, "アドレスが無い");
});

test("登録の途中を指す Cookie は、HTTPS で公開しているときは __Host- を付ける", () => {
  assert.equal(signUpCookieName(appConfig({ secure: true })), "__Host-signup");
  assert.equal(signUpCookieName(appConfig({ secure: false })), "signup");
});

test("登録の途中を指す Cookie は、途中の情報より 1 日長く持つ（期限が過ぎたことを、ログイン画面で知らせるため）", () => {
  assert.equal(SIGNUP_COOKIE_MAX_AGE_SEC, 3600 + 86400);
});

const GOOGLE_PROFILE = {
  sub: "g-1",
  name: "高橋 花子",
  family_name: "高橋",
  given_name: "花子",
  email: "hanako@gmail.com",
};

test("Google から戻ったとき: 確かめた識別子と、メールアドレスの下書きを持つ。お名前は本名のことが多いので使わない", () => {
  assert.deepEqual(
    socialSignUpData({
      providerId: "google",
      accountId: "g-1",
      email: "Hanako@Gmail.com",
      profile: GOOGLE_PROFILE,
    }),
    {
      data: {
        account: { providerId: "google", accountId: "g-1" },
        draftEmail: "hanako@gmail.com",
      },
      picture: null,
    },
  );
});

test("不正なアドレスや LINE のメールは下書きにも使わない", () => {
  for (const [providerId, email] of [
    ["google", "invalid"],
    ["line", "taro@example.jp"],
  ] as const) {
    const data = socialSignUpData({ providerId, accountId: "1", email, profile: {} });
    assert.deepEqual(data, { data: { account: { providerId, accountId: "1" } }, picture: null });
  }
});

test("LINE から戻ったとき: 識別子と、ユーザーネームの初めの値を持つ（仮のアドレスは使わない）", () => {
  assert.deepEqual(
    socialSignUpData({
      providerId: "line",
      accountId: "U123",
      email: "line-U123@noemail.invalid",
      profile: { sub: "U123", name: "たろう" },
    }),
    { data: { username: "たろう", account: { providerId: "line", accountId: "U123" } }, picture: null },
  );
});

test("LINE・Google の画像の URL は、取り込める配信元のときだけ返し、登録の途中の情報には入れない", () => {
  const google = (picture: unknown) =>
    socialSignUpData({
      providerId: "google",
      accountId: "g-1",
      email: "hanako@gmail.com",
      profile: { ...GOOGLE_PROFILE, picture },
    })?.picture;
  assert.equal(google("https://lh3.googleusercontent.com/a/x=s96-c"), "https://lh3.googleusercontent.com/a/x=s96-c");
  assert.equal(google("https://evil.example/a.png"), null);
  assert.equal(google(undefined), null);
  const line = socialSignUpData({
    providerId: "line",
    accountId: "U123",
    email: "",
    profile: { sub: "U123", picture: "https://profile.line-scdn.net/0hAb" },
  });
  assert.deepEqual(line, {
    data: { account: { providerId: "line", accountId: "U123" } },
    picture: "https://profile.line-scdn.net/0hAb",
  });
});

test("LINE・Google 以外と、識別子が空のときは登録の途中にしない", () => {
  const base = { email: "a@example.com", profile: {} };
  assert.equal(socialSignUpData({ ...base, providerId: "github", accountId: "1" }), null);
  assert.equal(socialSignUpData({ ...base, providerId: "google", accountId: "" }), null);
});

test("止めた理由の code は、空でなく、どれも違う（画面は code で行き先を分ける）", () => {
  const codes = [SIGNUP_REQUIRED, SIGNUP_EMAIL_TAKEN, SIGNUP_ACCOUNT_TAKEN, SIGNUP_METHOD];
  assert.ok(codes.every(Boolean), codes.join("、"));
  assert.equal(new Set(codes).size, codes.length);
});

test("D1 に置いた登録の途中の情報は、すべての項目を読み戻せ、形の違うものは受け付けない", () => {
  const data = {
    email: "taro@example.jp",
    draftEmail: "initial@example.jp",
    account: { providerId: "google", accountId: "g-123" },
    username: "はな",
    draftIcon: "a".repeat(43),
    socialIcon: true,
    entered: { email: "hanako@example.jp", sentAt: T0, notified: false, wrong: 2, reused: true },
    editing: true,
    revision: "1",
    next: "/reservations",
  };
  assert.deepEqual(signUpDataSchema.safeParse(data), { success: true, data });
  assert.deepEqual(signUpDataSchema.parse({}), {}, "どの項目も無くてよい");
  for (const bad of [
    { account: {} },
    { account: { providerId: "google", accountId: "" } },
    { account: { providerId: "github", accountId: "1" } },
    { username: 1 },
    { entered: {} },
    { socialIcon: false },
    { draftIcon: "!" + "b".repeat(43) },
    { draftIcon: "b".repeat(43) + "!" },
    { draftIcon: "b".repeat(42) },
  ]) {
    assert.equal(signUpDataSchema.safeParse(bad).success, false, JSON.stringify(bad));
  }
});

test("Google のメールアドレスは前後の空白を除く", () => {
  const google = { accountId: "1", profile: GOOGLE_PROFILE, providerId: "google", email: " Hanako@Gmail.com " };
  assert.deepEqual(socialSignUpData(google)?.data, {
    account: { providerId: "google", accountId: "1" },
    draftEmail: "hanako@gmail.com",
  });
});

test("LINE だけ表示名を整え、使える先頭30文字まで取り込む", () => {
  const data = (providerId: string, name: unknown) =>
    socialSignUpData({ providerId, accountId: "1", email: "", profile: { name } })?.data;
  const line = { providerId: "line", accountId: "1" };
  assert.deepEqual(data("line", " <猫>　 \n\u202e" + "🐈".repeat(30)), {
    account: line,
    username: "猫 " + "🐈".repeat(28),
  });
  for (const value of [undefined, 123, "<>\t", "\u200d"]) assert.deepEqual(data("line", value), { account: line });
  assert.deepEqual(data("google", "本名"), { account: { ...line, providerId: "google" } });
});
