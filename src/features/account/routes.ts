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
/** 画面を開いた会員と、ログイン中の会員が違ったときに、見せ直す画面（本人確認から戻る先の一覧は src/http/session.ts） */
const SWITCHED = `${LEAVE}?switched=1`;
const SWITCHED_NOTICE =
  "画面を開いた後に、ログインしている方が替わったようなので、まだ退会していません。いまログインしている方をマイページで確かめて、その方が退会するときだけ、もう一度押してください。";

/** 退会する会員と、その予約を見分けるアドレス（確かめたものだけ） */
const bookerOf = ({ user }: Session) => ({ userId: user.id, email: user.emailVerified ? user.email : null });

/** 会員 member に、残っている予約と、いまのキャンセル料を見せる。notice は、押しても退会しなかった理由 */
function leavePage(
  c: C,
  member: string,
  { canceling, using, total, terms }: ReturnType<typeof checkLeave<Own>>,
  { notice = null, status = 200 }: { notice?: string | null; status?: 200 | 400 } = {},
) {
  const rowOf = (booking: Own) => ({ ...periodParts(booking), place: `${booking.facility}・${booking.what}` });
  const body = leaveBody({
    notice,
    canceling: canceling.map(({ booking, charge }) => ({ ...rowOf(booking), charge: chargeText(charge) })),
    total: total ? yen(total) : null,
    using: using.map(rowOf),
    terms,
    member,
    auditDays: AUDIT_LOG_DAYS,
    action: LEAVE,
  });
  return render(c, "退会する", body, { status });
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
  const isSwitched = c.req.query("switched") === "1";
  const s = await requireFresh(c, isSwitched ? SWITCHED : LEAVE, "退会");
  if (s instanceof Response) return s;
  const now = new Date();
  const check = checkLeave(await c.var.store.ownBookings.upcoming(bookerOf(s), now), now);
  return leavePage(c, s.user.id, check, { notice: isSwitched ? SWITCHED_NOTICE : null });
});

account.post(LEAVE, async (c) => {
  // member は、画面を開いた会員の番号
  const { terms = "", member = "" } = await sentValues(c);
  const { ownBookings, openedTurns } = c.var.store;
  // 画面を開いたまま、同じブラウザで別の会員がログインしていたら、その会員を消さない。番号が無いか、書き換えられたときも同じ。その番号の
  // 会員がいるかも、退会したかも、ログイン中の会員には知らせない
  const current = await getSession(c);
  if (current && current.user.id !== member) return c.redirect(SWITCHED);
  /** 退会を終えた会員が、もう一度押したものか（続けて 2 回押すと、要求が重なる）。先の退会で、ログインの記録が消えた後でも見分ける */
  const hasLeft = () => ownBookings.hasLeft(member);
  const s = await requireFresh(c, LEAVE, "退会");
  if (s instanceof Response) return (await hasLeft()) ? farewell(c) : s;
  const { config } = c.env;
  const { id, email, iconKey } = s.user;
  const now = new Date();
  const who = bookerOf(s);
  const bookings = await ownBookings.upcoming(who, now);
  const check = checkLeave(bookings, now, terms);
  if (!check.ok) return (await hasLeft()) ? farewell(c) : leavePage(c, id, check, { notice: FEE_CHANGED, status: 400 });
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
    return (await hasLeft()) ? farewell(c) : c.redirect(LEAVE);
  // 退会は済んだので、ここからの後片付けは、失敗しても止めない（消し損ねた画像は、src/infra/icons.ts の cleanupIcons が消す）
  c.var.sendQueuedMails();
  if (iconKey) await c.var.icons.remove(iconKey);
  return farewell(c);
});
