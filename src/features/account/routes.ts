// 退会（docs/rules.md「退会」）
import { Hono } from "hono";
import { accountDeletedMail } from "../../domain/mail.ts";
import { canUseEmailLogin } from "../../domain/member.ts";
import { deviceCookieName } from "../../domain/session.ts";
import { signUpCookieName } from "../../domain/signup.ts";
import { formatJst } from "../../domain/ua.ts";
import { actorOf } from "../../http/actor.ts";
import { redirectWithCookies } from "../../http/auth-response.ts";
import { clearCookie } from "../../http/code-cookies.ts";
import type { AppEnv } from "../../http/context.ts";
import { visitorOf } from "../../http/facility.ts";
import { render } from "../../http/render.ts";
import { requireFresh, RESERVATIONS } from "../../http/session.ts";
import { confirmBody, messageBody } from "../../http/views/pages.ts";

export const account = new Hono<AppEnv>();

account.get("/account/delete", async (c) => {
  const who = await visitorOf(c);
  // これからの予約があるあいだは退会できないので（断るのは src/infra/db/own-bookings.ts の leave）、先に案内する
  if (who?.userId && (await c.var.store.ownBookings.upcoming(who)).length)
    return render(
      c,
      "退会する",
      messageBody({
        heading: "いまは退会できません",
        text: "これからの予約があります。先に、予約の一覧で取り消してください。取り消さない予約は、終わってから退会できます。",
        href: RESERVATIONS,
        link: "予約の一覧を見る",
      }),
    );
  const s = await requireFresh(c, "/account/delete", "退会");
  if (s instanceof Response) return s;
  return render(
    c,
    "退会する",
    confirmBody({
      heading: "退会する",
      lines: [
        "退会すると、会員情報・登録したログイン方法・ログイン中の端末の記録をすべて削除します。",
        "予約した施設からも、お名前・電話番号・メールアドレスを消します。施設には、予約の記録（日時・コート・料金など）だけが残ります。",
        "削除した情報は元に戻せません。もう一度使うときは、新しく会員登録が必要です。",
      ],
      action: "/account/delete",
      button: "退会する",
      danger: true,
    }),
  );
});

account.post("/account/delete", async (c) => {
  const s = await requireFresh(c, "/account/delete", "退会");
  if (s instanceof Response) return s;
  const { config } = c.env;
  const { id, email, emailVerified, iconKey } = s.user;
  const now = new Date();
  const mail = canUseEmailLogin(config, s.user) ? accountDeletedMail(config, email, formatJst(now)) : null;
  const who = { userId: id, email: emailVerified ? email : null };
  await c.var.store.openedTurns.link(id, [who.email]);
  if (!(await c.var.store.ownBookings.leave(who, actorOf(c, "member", id), mail, now)))
    return c.redirect("/account/delete");
  // 退会は済んだので、ここからの後片付けは、失敗しても止めない（消し損ねた画像は、src/infra/icons.ts の cleanupIcons が消す）
  c.var.sendQueuedMails();
  if (iconKey) await c.var.icons.remove(iconKey);
  clearCookie(c, deviceCookieName(config));
  // ログイン中に、この端末で登録なしでアドレスを確かめた人がいても、その人の画面に戻らないようにする（共用の端末）
  clearCookie(c, signUpCookieName(config));
  const { headers } = await c.get("auth").api.signOut({ headers: c.req.raw.headers, asResponse: true });
  return redirectWithCookies(c, "/login?done=deleted", headers);
});
