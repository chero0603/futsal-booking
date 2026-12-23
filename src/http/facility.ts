// お客さんが見る施設の画面（features/facility・features/booking）で、いっしょに使うもの
import { dateOf } from "../domain/jst.ts";
import { phoneOf } from "../domain/member.ts";
import { weekOf } from "../domain/schedule.ts";
import type { C } from "./context.ts";
import { getSession } from "./session.ts";
import { guestEmail } from "./signup.ts";

type Found = NonNullable<Awaited<ReturnType<C["var"]["store"]["facilities"]["findPublic"]>>>;
/** 公開している施設。path は、施設のページのパス */
export type Facility = Found & { path: string };

/** URL の施設を開いて、run に進む。公開していない施設・停止中の施設・無い名前は、どれも同じ 404 */
export const onFacility =
  (run: (c: C, facility: Facility) => Response | Promise<Response>) =>
  async (c: C): Promise<Response> => {
    const slug = c.req.param("slug") ?? "";
    const found = await c.var.store.facilities.findPublic(slug);
    return found ? run(c, { ...found, path: `/f/${slug}` }) : c.notFound();
  };

/** 施設の電話番号と、電話をかけるリンクに使う数字 */
export const phoneLink = ({ phone }: Facility) => ({ phone, tel: phone.replaceAll("-", "") });

/**
 * 本人を確かめた人。ログイン中の会員か、メールアドレスを確かめた、会員でない人（userId は null）。email は、確かめたものだけ。
 * name と phone は、マイページのもの（無ければ空と null）
 */
export type Visitor = { name: string; phone: string | null } & (
  | { userId: string; email: string | null }
  | { userId: null; email: string }
);
/** 本人を確かめていなければ null */
export async function visitorOf(c: C): Promise<Visitor | null> {
  const user = (await getSession(c))?.user;
  if (user) {
    const email = user.emailVerified ? user.email : null;
    return { userId: user.id, email, name: user.name, phone: phoneOf(user) };
  }
  const email = await guestEmail(c);
  return email ? { userId: null, email, name: "", phone: null } : null;
}

/** スケジュール表で、date の入る週を開く URL。過ぎた日なら、今日の週にする */
export function weekPath({ path }: Facility, date: string, query: Record<string, string> = {}) {
  const today = dateOf(new Date());
  return `${path}?${new URLSearchParams({ from: weekOf(date < today ? today : date, today), ...query })}`;
}
