// 退会（docs/rules.md「退会」）。残っている予約は、まとめて取り消す
import { Hono } from "hono";
import { checkLeave } from "../../domain/booking.ts";
import { chargeText } from "../../domain/cancel-fee.ts";
import { yen } from "../../domain/court-rate.ts";
import { accountDeletedMail } from "../../domain/mail.ts";
import { canUseEmailLogin } from "../../domain/member.ts";
import { periodParts } from "../../domain/schedule.ts";
import { deviceCookieName } from "../../domain/session.ts";
import { signUpCookieName } from "../../domain/signup.ts";
import { formatJst } from "../../domain/ua.ts";
import { actorOf } from "../../http/actor.ts";
import { redirectWithCookies } from "../../http/auth-response.ts";
import { clearCookie } from "../../http/code-cookies.ts";
import type { AppEnv, C, Session } from "../../http/context.ts";
import { sentValues } from "../../http/forms.ts";
import { FEE_CHANGED } from "../../http/ledger.ts";
import { cancelOf, type Own } from "../../http/own-booking.ts";
import { render } from "../../http/render.ts";
import { requireFresh } from "../../http/session.ts";
import { leaveBody } from "./views.ts";

export const account = new Hono<AppEnv>();

const LEAVE = "/account/delete";

/** 退会する会員と、その予約を見分けるアドレス（確かめたものだけ） */
const bookerOf = ({ user }: Session) => ({ userId: user.id, email: user.emailVerified ? user.email : null });

/** 残っている予約と、いまのキャンセル料を見せる */
function leavePage(c: C, { canceling, using, total, terms }: ReturnType<typeof checkLeave<Own>>, isChanged = false) {
  const rowOf = (booking: Own) => ({ ...periodParts(booking), place: `${booking.facility}・${booking.what}` });
  const body = leaveBody({
    notice: isChanged ? FEE_CHANGED : null,
    canceling: canceling.map(({ booking, charge }) => ({ ...rowOf(booking), charge: chargeText(charge) })),
    total: total ? yen(total) : null,
    using: using.map(rowOf),
    terms,
    action: LEAVE,
  });
  return render(c, "退会する", body, { status: isChanged ? 400 : 200 });
}

account.get(LEAVE, async (c) => {
  const s = await requireFresh(c, LEAVE, "退会");
  if (s instanceof Response) return s;
  const now = new Date();
  return leavePage(c, checkLeave(await c.var.store.ownBookings.upcoming(bookerOf(s), now), now));
});

account.post(LEAVE, async (c) => {
  const s = await requireFresh(c, LEAVE, "退会");
  if (s instanceof Response) return s;
  const { config } = c.env;
  const { id, email, iconKey } = s.user;
  const now = new Date();
  const who = bookerOf(s);
  const { ownBookings, openedTurns } = c.var.store;
  const { terms = "" } = await sentValues(c);
  const bookings = await ownBookings.upcoming(who, now);
  const check = checkLeave(bookings, now, terms);
  if (!check.ok) return leavePage(c, check, true);
  const cancels = await Promise.all(
    check.canceling.map(async ({ booking, charge }) => ({
      booking,
      ...(await cancelOf(c, booking, who, charge.fee, now)),
    })),
  );
  const mail = canUseEmailLogin(config, s.user) ? accountDeletedMail(config, email, formatJst(now)) : null;
  await openedTurns.link(id, who.email);
  // 確かめた後に、予約が変わったか増えていたら、何もしていないので、いまの内容を見せる
  if (!(await ownBookings.leave(who, bookings, cancels, actorOf(c, "member", id), mail, now))) return c.redirect(LEAVE);
  // 退会は済んだので、ここからの後片付けは、失敗しても止めない（消し損ねた画像は、src/infra/icons.ts の cleanupIcons が消す）
  c.var.sendQueuedMails();
  if (iconKey) await c.var.icons.remove(iconKey);
  clearCookie(c, deviceCookieName(config));
  // ログイン中に、この端末で登録なしでアドレスを確かめた人がいても、その人の画面に戻らないようにする（共用の端末）
  clearCookie(c, signUpCookieName(config));
  const { headers } = await c.get("auth").api.signOut({ headers: c.req.raw.headers, asResponse: true });
  return redirectWithCookies(c, "/login?done=deleted", headers);
});
