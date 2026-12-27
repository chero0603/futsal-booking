// 名簿から移ってきた、電話番号の無い人（docs/rules.md「会員登録の流れ」）に、行き先の画面の前に、番号を入れてもらう。入れるまで、本人の
// 画面（予約・申し込み・キャンセル待ち・予約の一覧・受付・マイページ）に進めない。番号を聞く画面は src/features/first-phone
import type { C } from "./context.ts";
import type { Facility, Visitor } from "./facility.ts";
import { moveOn } from "./opened-by.ts";
import { withNext } from "./session.ts";

/** 施設の、番号を聞く画面。next は、済んだ後に進む画面 */
export const firstPhonePath = ({ path }: Pick<Facility, "path">, next: string) => withNext(`${path}/phone`, next);

/**
 * 番号を聞く人なら、その画面へ移す。聞かなくてよければ null。booking は、いま予約しようとしている施設（「使っていません」を押していても、
 * もう一度聞く）
 */
export async function askPhone(c: C, who: Visitor, next: string, booking?: Pick<Facility, "tenantId">) {
  const slug = await c.var.store.firstPhones.asked(who, booking?.tenantId ?? null);
  return slug === null ? null : moveOn(c, firstPhonePath({ path: `/f/${slug}` }, next));
}
