// 名簿から移ってきた、電話番号の無い人（docs/rules.md「会員登録の流れ」）に、行き先の画面の前に、番号を入れてもらう。入れるまで、本人の
// 画面（予約・申し込み・キャンセル待ち・予約の一覧・受付・マイページ）に進めない。番号を聞く画面は src/features/first-phone
import type { C } from "./context.ts";
import type { Facility, Visitor } from "./facility.ts";
import { moveOn } from "./opened-by.ts";
import { withNext } from "./session.ts";

/** 施設の、番号を聞く画面。next は、済んだ後に進む画面 */
export const firstPhonePath = ({ path }: Pick<Facility, "path">, next: string) => withNext(`${path}/phone`, next);

/** マイページと、予約の一覧とその中の画面。ログインの後に戻る画面（nextOf）より広く、開いていた画面にそのまま戻す */
const OWN_PAGE = /^\/(mypage|reservations(\/[\w-]+\/(cancel|share))?)(\?[\w=&-]+)?$/;
export const isOwnPage = (path: string) => OWN_PAGE.test(path);

/**
 * 番号を聞く人なら、その画面へ移す。聞かなくてよければ null。済むと、開こうとした画面（OWN_PAGE のとき）か、next へ進む。booking は、いま
 * 予約しようとしている施設（「使っていません」を押していても、もう一度聞く）
 */
export async function askPhone(c: C, who: Visitor, next: string, booking?: Pick<Facility, "tenantId">) {
  const slug = await c.var.store.firstPhones.asked(who, booking?.tenantId ?? null);
  if (slug === null) return null;
  const { pathname, search } = new URL(c.req.url);
  const opened = c.req.method === "GET" && isOwnPage(pathname + search) ? pathname + search : next;
  return moveOn(c, firstPhonePath({ path: `/f/${slug}` }, opened));
}
