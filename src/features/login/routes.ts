// ログイン画面、LINE・Google でのログイン、ログアウト。メールアドレスでのログインは email.ts
import { Hono } from "hono";
import { providerSchema } from "../../domain/member.ts";
import { SIGNUP_REQUIRED } from "../../domain/signup.ts";
import { redirectUrl, redirectWithCookies } from "../../http/auth-response.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { inApp, tabHome } from "../../http/in-app.ts";
import { currentDeviceHash } from "../../http/member.ts";
import { render } from "../../http/render.ts";
import { getSession, nextOf, RESERVATIONS, toLogin, withNext } from "../../http/session.ts";
import { leaveSignUp, readSignUp, saveSignUp } from "../../http/signup.ts";
import { messageBody } from "../../http/views/pages.ts";
import { emailLogin } from "./email.ts";
import { loginPage } from "./page.ts";

export const login = new Hono<AppEnv>();

/**
 * ログイン中の人を、ログイン画面から移す画面。結果（error・done）を受け取る人は、まだログインしていない。いまログインしているのは別の人かもしれ
 * ないので、受け取る人の行き先（next）は開かずに、ログアウトできるマイページへ移す
 */
const signedInPath = (c: C) => (c.req.query("error") || c.req.query("done") ? null : nextOf(c)) ?? "/mypage";

login.get("/login", async (c) => {
  const next = nextOf(c);
  const error = c.req.query("error");
  // LINE・Google から戻ったが、途中の Cookie（src/infra/auth.ts）と合わない。next は、Cookie にあった、ほかのタブで選んだ枠かもしれない
  if (error === "state_mismatch" && next) return c.redirect(`/login?error=${error}`);
  if (await getSession(c)) {
    // 長くいるとブラウザが途中の Cookie を捨てるので、ログイン方法の追加や本人確認の途中の会員も、始めた画面ではなくここに戻る。
    // 黙って移すと、続きに戻れなかったことが分からない
    if (error === "state_mismatch") return c.redirect(`/mypage?error=${error}`);
    if (error !== "signup_busy") return c.redirect(signedInPath(c));
    // 「登録をやめる」や送り直しを断った（src/features/signup）。マイページへ移す前に、理由をここで伝える
    const done = (await readSignUp(c)).kind === "done";
    return render(
      c,
      "会員登録",
      messageBody({
        heading: done ? "会員登録は完了しています" : "会員登録の処理が進んでいます",
        text: `${done ? "登録が先に済んだ" : "処理がすでに進んでいた"}ため、受け付けられませんでした。`,
        href: "/mypage",
        link: "マイページへ",
      }),
    );
  }
  // LINE・Google で、まだ会員でない方が戻ってきた（会員は作らず、登録の途中の情報を作った。src/infra/social-signup.ts）
  if (error === SIGNUP_REQUIRED) {
    const s = next ? await readSignUp(c) : null;
    if (next && s?.kind === "active") await saveSignUp(c, s.tokenHash, (current) => ({ ...current, next }));
    return c.redirect("/signup");
  }
  return loginPage(c);
});

login.post("/login/:provider{line|google}", async (c) => {
  const provider = providerSchema.parse(c.req.param("provider"));
  if (!c.env.config.providers[provider]) return toLogin(c);
  const next = nextOf(c);
  const res = await c.get("auth").api.signInSocial({
    body: {
      provider,
      callbackURL: next ?? "/mypage",
      errorCallbackURL: withNext("/login", next),
      requestSignUp: true,
    },
    headers: c.req.raw.headers,
    asResponse: true,
  });
  const url = await redirectUrl(res);
  if (!url) return c.redirect(withNext("/login", next, { error: "unknown" }));
  return redirectWithCookies(c, url, res.headers);
});

/**
 * ログアウトの後に開く画面。アプリでは、開いているタブのはじめの画面にする（マイページと予約の一覧は、ログインしていないので、
 * ログイン画面になる）。どのタブかを名乗らない前のアプリでは、ボタンのある画面で決める。マイページと予約の一覧からは、その画面
 * （入力を断った画面は、アドレスが送り先（/mypage/customer など）のまま）、コートを借りる画面のボタン（src/http/views/booking.ts の
 * endGuest）からは、「コート」のタブの画面
 */
function afterLogout(c: C) {
  const home = tabHome(c);
  if (home || !inApp(c)) return home ?? "/";
  if (c.req.query("from") === "court") return "/court";
  const from = URL.parse(c.req.header("referer") ?? "")?.pathname;
  return ["/mypage", RESERVATIONS].find((path) => path === from || from?.startsWith(`${path}/`)) ?? "/";
}

login.post("/logout", async (c) => {
  await getSession(c); // 本人確認の直後なら、その前のログインも終わらせる
  // この端末に残った通知の設定を外す。外せなくても、ログアウトは止めない（止めると、共用の端末にログインが残る）
  const device = await currentDeviceHash(c);
  await c.var.store.pushDevices.leave(device, null).catch(() => c.var.emit({ event: "push.leave_failed" }));
  const res = await c.get("auth").api.signOut({ headers: c.req.raw.headers, asResponse: true });
  // 登録なしで確かめた人の「この端末での確認を終える」でも使う。ログイン中に確かめた人がいても、その人の画面に戻らない（共用の端末）
  await leaveSignUp(c);
  return redirectWithCookies(c, afterLogout(c), res.headers);
});

login.route("/", emailLogin);
