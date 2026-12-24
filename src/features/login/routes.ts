// ログイン画面、LINE・Google でのログイン、ログアウト。メールアドレスでのログインは email.ts
import { Hono } from "hono";
import { providerSchema } from "../../domain/member.ts";
import { SIGNUP_REQUIRED } from "../../domain/signup.ts";
import { redirectUrl, redirectWithCookies } from "../../http/auth-response.ts";
import type { AppEnv } from "../../http/context.ts";
import { render } from "../../http/render.ts";
import { getSession, nextOf, toLogin, withNext } from "../../http/session.ts";
import { cancelSignUp, readSignUp, saveSignUp } from "../../http/signup.ts";
import { messageBody } from "../../http/views/pages.ts";
import { emailLogin } from "./email.ts";
import { loginPage } from "./page.ts";

export const login = new Hono<AppEnv>();

login.get("/login", async (c) => {
  const next = nextOf(c);
  if (await getSession(c)) {
    if (c.req.query("error") !== "signup_busy") return c.redirect(next ?? "/mypage");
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
  if (c.req.query("error") === SIGNUP_REQUIRED) {
    const s = next ? await readSignUp(c) : null;
    if (next && s?.kind === "active") await saveSignUp(c, s.tokenHash, { ...s.data, next });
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

login.post("/logout", async (c) => {
  const res = await c.get("auth").api.signOut({ headers: c.req.raw.headers, asResponse: true });
  // この端末で、ログインの前に登録なしでアドレスを確かめた人がいても、その人の画面に戻らないようにする（共用の端末）
  const s = await readSignUp(c);
  if (s.kind === "active") await cancelSignUp(c, s.tokenHash, s.data.draftIcon);
  return redirectWithCookies(c, "/", res.headers);
});

login.route("/", emailLogin);
