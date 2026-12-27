// 台帳の入力（docs/booking-staff.md「台帳」）。欄の名前は、画面の欄の id と同じ
import { z } from "zod";
import { MAX_TOTAL } from "../../domain/court-rate.ts";
import { MAX_MEMO, MAX_NOTE } from "../../domain/ledger.ts";
import {
  customerEmail,
  customerName,
  customerPhone,
  field,
  optionalLine,
  paragraph,
  teamName,
  yen,
} from "../../http/forms.ts";

/** 送られた電話番号を、数字だけにそろえたもの。形が違えば null */
export const readPhone = (sent: string | undefined) => customerPhone.safeParse(sent).data ?? null;

/** 予約の、お客さんと料金とメモ */
export const bookingForm = z.object({
  phone: customerPhone,
  name: customerName,
  teamName,
  email: customerEmail,
  price: yen("料金", MAX_TOTAL),
  memo: paragraph("メモ", MAX_MEMO),
});
/** 送られた料金。金額として読めなければ null */
export const readPrice = (sent: string | undefined) => bookingForm.shape.price.safeParse(sent).data ?? null;
/**
 * お客さんと、その前の予約を見分けるのに使うもの。形の誤ったアドレスとチーム名は、聞いていないものとする（直すまでの間、メンバーの料金が
 * 変わらないように）
 */
export const customerForm = bookingForm
  .pick({ phone: true, name: true })
  .extend({ email: customerEmail.catch(null), teamName: teamName.catch("") });
/** 予約を直すときに、日時・コート・種類のほかに直せるもの */
export const changeForm = bookingForm.pick({ price: true, teamName: true, memo: true });

/** 休業を直すときに、日時とコートのほかに直せるもの（台帳に出す理由） */
export const moveForm = z.object({ note: optionalLine("理由", MAX_NOTE) });
/** 休業の範囲と理由 */
export const closeForm = moveForm.extend({ scope: z.enum(["one", "all", "day"]).catch("one") });

/** show は、お客さんの表に出すチーム名（押した人が見ていたもの）。出さないなら空 */
export const teamNameForm = z.object({ show: field });
