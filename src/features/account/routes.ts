// 退会（docs/rules.md「退会」）。残っている予約は、まとめて取り消す
import { Hono } from "hono";
import { AUDIT_LOG_DAYS } from "../../domain/audit.ts";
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
import { getSession, requireFresh } from "../../http/session.ts";
import { leaveBody } from "./views.ts";

export const account = new Hono<AppEnv>();

const LEAVE = "/account/delete";

/** 退会する会員と、その予約を見分けるアドレス（確かめたものだけ） */
const bookerOf = ({ user }: Session) => ({ userId: user.id, email: user.emailVerified ? user.email : null });

/** 会員 member に、残っている予約と、いまのキャンセル料を見せる */
function leavePage(
  c: C,
  member: string,
  { canceling, using, total, terms }: ReturnType<typeof checkLeave<Own>>,
  isChanged = false,
) {
  const rowOf = (booking: Own) => ({ ...periodParts(booking), place: `${booking.facility}・${booking.what}` });
  const body = leaveBody({
    notice: isChanged ? FEE_CHANGED : null,
    canceling: canceling.map(({ booking, charge }) => ({ ...rowOf(booking), charge: chargeText(charge) })),
    total: total ? yen(total) : null,
    using: using.map(rowOf),
    terms,
    member,
    auditDays: AUDIT_LOG_DAYS,
    action: LEAVE,
  });
  return render(c, "退会する", body, { status: isChanged ? 400 : 200 });
}

/**
 * 退会を終えた会員が、もう一度押したものか（続けて 2 回押すと、要求が重なる）。先の退会で、ログインの記録が消えた後なら、退会の画面に
 * 入れておいた会員の番号（member）で見分ける
 */
async function hasLeft(c: C) {
  const s = await getSession(c);
  const { member = "" } = await sentValues(c);
  return c.var.store.ownBookings.hasLeft(s?.user.id ?? member);
}

/** 退会を終えた会員に、端末の Cookie を消して、退会したと案内する */
async function farewell(c: C) {
  const { config } = c.env;
  clearCookie(c, deviceCookieName(config));
  // ログイン中に、この端末で登録なしでアドレスを確かめた人がいても、その人の画面に戻らないようにする（共用の端末）
  clearCookie(c, signUpCookieName(config));
  const { headers } = await c.get("auth").api.signOut({ headers: c.req.raw.headers, asResponse: true });
  return redirectWithCookies(c, "/login?done=deleted", headers);
}

account.get(LEAVE, async (c) => {
  const s = await requireFresh(c, LEAVE, "退会");
  if (s instanceof Response) return s;
  const now = new Date();
  return leavePage(c, s.user.id, checkLeave(await c.var.store.ownBookings.upcoming(bookerOf(s), now), now));
});

account.post(LEAVE, async (c) => {
  const s = await requireFresh(c, LEAVE, "退会");
  if (s instanceof Response) return (await hasLeft(c)) ? farewell(c) : s;
  const { config } = c.env;
  const { id, email, iconKey } = s.user;
  const now = new Date();
  const who = bookerOf(s);
  const { ownBookings, openedTurns } = c.var.store;
  const { terms = "" } = await sentValues(c);
  const bookings = await ownBookings.upcoming(who, now);
  const check = checkLeave(bookings, now, terms);
  if (!check.ok) return (await hasLeft(c)) ? farewell(c) : leavePage(c, id, check, true);
  const cancels = await Promise.all(
    check.canceling.map(async ({ booking, charge }) => ({
      booking,
      ...(await cancelOf(c, booking, who, charge.fee, now)),
    })),
  );
  const mail = canUseEmailLogin(config, s.user) ? accountDeletedMail(config, email, formatJst(now)) : null;
  await openedTurns.link(id, who.email);
  // 確かめた後に、予約が変わったか増えていたら、何もしていないので、いまの内容を見せる
  if (!(await ownBookings.leave(who, bookings, cancels, actorOf(c, "member", id), mail, now)))
    return (await hasLeft(c)) ? farewell(c) : c.redirect(LEAVE);
  // 退会は済んだので、ここからの後片付けは、失敗しても止めない（消し損ねた画像は、src/infra/icons.ts の cleanupIcons が消す）
  c.var.sendQueuedMails();
  if (iconKey) await c.var.icons.remove(iconKey);
  return farewell(c);
});
