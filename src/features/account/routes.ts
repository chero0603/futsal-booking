// 退会（docs/rules.md「退会」）
import { Hono } from "hono";
import { deviceCookieName } from "../../domain/session.ts";
import { redirectWithCookies } from "../../http/auth-response.ts";
import { clearCookie } from "../../http/code-cookies.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { visitorOf } from "../../http/facility.ts";
import { render } from "../../http/render.ts";
import { requireFresh, RESERVATIONS } from "../../http/session.ts";
import { confirmBody, messageBody } from "../../http/views/pages.ts";

export const account = new Hono<AppEnv>();

/** これからの予約があるか。あるあいだは退会できない（断るのは src/infra/auth.ts。画面では、先に案内する） */
async function hasUpcoming(c: C) {
  const who = await visitorOf(c);
  return Boolean(who?.userId && (await c.var.store.ownBookings.upcoming(who)).length);
}

account.get("/account/delete", async (c) => {
  if (await hasUpcoming(c))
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
  const res = await c.get("auth").api.deleteUser({ body: {}, headers: c.req.raw.headers, asResponse: true });
  if (!res.ok) {
    if (await hasUpcoming(c)) return c.redirect("/account/delete");
    c.var.emit({ event: "account.delete_failed", upstream_status: res.status });
    return c.redirect("/mypage?error=delete_failed");
  }
  clearCookie(c, deviceCookieName(c.env.config));
  return redirectWithCookies(c, "/login?done=deleted", res.headers);
});
