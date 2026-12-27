// お客さんが見る施設と予約の画面（features/facility・features/booking・features/reservations）で、いっしょに使うもの
import { z } from "zod";
import { DAY_END } from "../domain/court-rate.ts";
import { maskEmail } from "../domain/email.ts";
import { dateOf } from "../domain/jst.ts";
import { phoneOf } from "../domain/member.ts";
import { weekOf } from "../domain/schedule.ts";
import type { C, Session } from "./context.ts";
import { askPhone } from "./first-phone.ts";
import { topLink } from "./in-app.ts";
import { render } from "./render.ts";
import { dayId } from "./schedule.ts";
import { getSession, RESERVATIONS, withNext } from "./session.ts";
import { guestEmail } from "./signup.ts";
import { messageBody } from "./views/pages.ts";

type Found = NonNullable<Awaited<ReturnType<C["var"]["store"]["facilities"]["findPublic"]>>>;
/** 公開している施設。path は、施設のページのパス */
export type Facility = Found & { path: string };

/** 開いた人の、確かめたアドレス。確かめていなければ null */
const verifiedEmail = async (c: C) => (await visitorOf(c))?.email ?? null;

/** お客さんの画面で、開いた人に見せる施設のすべて */
export const publicFacilities = async (c: C) => c.var.store.facilities.listPublic(await verifiedEmail(c));

/** URL の施設を開いて、run に進む。公開していない施設・停止中の施設・見せない施設（審査用）・無い名前は、どれも同じ 404 */
export const onFacility =
  (run: (c: C, facility: Facility) => Response | Promise<Response>) =>
  async (c: C): Promise<Response> => {
    const slug = c.req.param("slug") ?? "";
    const found = await c.var.store.facilities.findPublic(slug, await verifiedEmail(c));
    return found ? run(c, { ...found, path: `/f/${slug}` }) : c.notFound();
  };

/**
 * 本人を確かめた人。ログイン中の会員か、メールアドレスを確かめた、会員でない人（userId は null）。email は、確かめたものだけ。
 * name と phone は、マイページのもの（無ければ空と null）
 */
export type Visitor = { name: string; phone: string | null } & (
  | { userId: string; email: string | null }
  | { userId: null; email: string }
);
/** ログイン中の会員 */
export const memberVisitor = ({ user }: Session): Visitor => ({
  userId: user.id,
  email: user.emailVerified ? user.email : null,
  name: user.name,
  phone: phoneOf(user),
});
/** 本人を確かめていなければ null */
export async function visitorOf(c: C): Promise<Visitor | null> {
  const s = await getSession(c);
  if (s) return memberVisitor(s);
  const email = await guestEmail(c);
  return email ? { userId: null, email, name: "", phone: null } : null;
}
/** 本人の画面を開ける人。まだ確かめていなければログインの画面へ、番号を聞く人ならその画面へ移す。どちらも、済むと next へ進む */
export async function readyVisitor(c: C, next: string): Promise<Visitor | Response> {
  const who = await visitorOf(c);
  return who ? ((await askPhone(c, who, next)) ?? who) : c.redirect(withNext("/login", next));
}

/** 会員でない人が確かめたアドレス（伏せ字）と、確かめ直す画面。path は、確かめた後に戻る画面。会員なら null */
export const guestOf = ({ userId, email }: Visitor, path: string) =>
  userId === null ? { email: maskEmail(email), change: withNext("/login", path) } : null;

/** 本人が、この施設のメンバー（期限が切れた人も）なら、施設に登録してある名前・電話番号・期限。メンバーでなければ null */
export async function memberOf(c: C, { tenantId }: Pick<Facility, "tenantId">, { userId, email }: Visitor) {
  // ネットで名乗る名前と電話番号は、本人の見分けに使わない（src/infra/db/customers.ts の SAME_CUSTOMER）
  const found = await c.var.store.customers.match(tenantId, { userId, email, name: "", phone: "" });
  return found?.memberUntil ? { name: found.name, phone: found.phone, memberUntil: found.memberUntil } : null;
}

/** 本人の、この施設のメンバーの期限。メンバーでなければ null、本人を確かめていなければ undefined */
export const memberUntilOf = async (c: C, facility: Facility, who: Visitor | null) =>
  who ? ((await memberOf(c, facility, who))?.memberUntil ?? null) : undefined;

/** 本人を確かめた人にだけ、run の画面を出す。まだなら、確かめた後に予約の一覧を開く（readyVisitor） */
export const onVisitor =
  (run: (c: C, who: Visitor) => Response | Promise<Response>) =>
  async (c: C): Promise<Response> => {
    const who = await readyVisitor(c, RESERVATIONS);
    return who instanceof Response ? who : run(c, who);
  };

/** 審査用の人が、ふつうの施設で予約か受付をしようとしたときの画面（docs/rules.md「ストアの審査用のログイン」） */
export const reviewOnlyPage = (c: C) => {
  const heading = "この施設は使えません";
  const text = "ストアの審査用のログインで予約と受付ができるのは、審査用の施設だけです。";
  return render(c, heading, messageBody({ heading, text, ...topLink(c) }), { status: 403 });
};

/** スケジュール表で、date の入る週を開く URL。過ぎた日なら、今日の週にする */
export function weekPath({ path }: Facility, date: string, query: Record<string, string> = {}) {
  const today = dateOf(new Date());
  return `${path}?${new URLSearchParams({ from: weekOf(date < today ? today : date, today), ...query })}`;
}
/** スケジュール表で、date の日を開く URL */
export const dayPath = (facility: Facility, date: string) => `${weekPath(facility, date)}#${dayId(date)}`;

const minutes = (max: number) => z.coerce.number().int().min(0).max(max);
/**
 * 借りる枠（コート・日付・時刻・料金の種類）を表す、URL の値。時刻は、0 時からの分。end は、長さを保ったままはじまりを遅くすると
 * 24:00 を過ぎることがある（開いたときに、借りられる所までに縮めて知らせる）
 */
export const slotQuery = z.object({
  court: z.string(),
  date: z.iso.date(),
  start: minutes(DAY_END),
  end: minutes(2 * DAY_END).catch(0),
  kind: z.string().catch(""),
});
export type Slot = z.infer<typeof slotQuery>;
const queryOf = (slot: Partial<Slot>) =>
  new URLSearchParams(Object.entries(slot).map(([name, value]) => [name, String(value)]));

/** スケジュール表を、枠を選んだところで開く URL。日付とはじまりだけなら、ほかは、開いたときに決まる */
export const slotPath = ({ path }: Pick<Facility, "path">, slot: Pick<Slot, "date" | "start"> & Partial<Slot>) =>
  `${path}?${queryOf(slot)}`;
/** 選んだ枠を確かめて、確定する画面の URL */
export const bookPath = ({ path }: Facility, slot: Slot) => `${path}/book?${queryOf(slot)}`;
