// 台帳の入力（docs/booking.md「台帳」）。欄の名前は、画面の欄の id と同じ
import { z } from "zod";
import { MAX_TOTAL } from "../../domain/court-rate.ts";
import { normalizeField } from "../../domain/fields.ts";
import { checkSendableEmail } from "../../http/fields.ts";
import { checked, field, line, optionalLine, paragraph, yen } from "../../http/forms.ts";

/** お客さんの電話番号。固定電話も受け付け、数字だけにそろえる */
const phone = field
  .transform((v) => normalizeField("phone", v))
  .pipe(z.string().regex(/^0\d{9,10}$/, "電話番号は、0 で始まる 10 桁か 11 桁で入力してください。"));
/** 送られた電話番号を、数字だけにそろえたもの。形が違えば null */
export const readPhone = (sent: string | undefined) => phone.safeParse(sent).data ?? null;

/** お客さんのメールアドレス。聞いていなければ null */
const email = field
  .transform((v) => normalizeField("email", v))
  .superRefine((v, ctx) => {
    for (const { message } of v ? checkSendableEmail(v) : []) ctx.addIssue({ code: "custom", message });
  })
  .transform((v) => v || null);

/** 予約の、お客さんと料金とメモ */
export const bookingForm = z.object({
  phone,
  name: line("名前", 60),
  teamName: optionalLine("チーム名", 30),
  email,
  price: yen("料金", MAX_TOTAL),
  memo: paragraph("メモ", 200),
});
/** 送られた料金。金額として読めなければ null */
export const readPrice = (sent: string | undefined) => bookingForm.shape.price.safeParse(sent).data ?? null;
/** 予約を直すときに、日時・コート・種類のほかに直せるもの */
export const changeForm = bookingForm.pick({ price: true, teamName: true, memo: true });

/** 休業を直すときに、日時とコートのほかに直せるもの（台帳に出す理由） */
export const moveForm = z.object({ note: optionalLine("理由", 30) });
/** 休業の範囲と理由 */
export const closeForm = moveForm.extend({ scope: z.enum(["one", "all", "day"]).catch("one") });

export const teamNameForm = z.object({ show: checked });
export const reopenForm = z.object({ all: checked });
