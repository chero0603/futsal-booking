// 代表者と管理者が、他社から移すお客さんの名簿を取り込み、回ごとに取り消す（docs/booking-staff.md「取り込み」）。画面の流れは pages.ts、
// 表の種類ごとに違うところは customers.ts
import { Hono } from "hono";
import { z } from "zod";
import { formatJst } from "../../domain/ua.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { managed } from "../../http/settings.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { messageBody } from "../../http/views/pages.ts";
import { customers } from "./customers.ts";
import { dataPage, page, receive, topOf } from "./pages.ts";
import type { SheetOf } from "./sheet.ts";
import { runBody } from "./views.ts";

export const imports = new Hono<AppEnv>();

const PATH = "/staff/t/:id/import";
const NEXT = "/import/customers";

/** 表の種類 1 つの、画面と送る先 */
function serve<Row>(sheet: SheetOf<Row>) {
  const path = `${PATH}/${sheet.path}`;
  imports.get(
    path,
    managed((c, o) => dataPage(c, o, sheet), { fresh: true, next: `/import/${sheet.path}` }),
  );
  imports.post(
    path,
    managed((c, o) => receive(c, o, sheet)),
  );
}
serve(customers);

/** 取り込みの途中で、新しいタブで本人を確かめ直した人を、元のタブに戻す */
imports.get(
  `${PATH}/confirmed`,
  managed((c, o) => {
    const body = messageBody({
      heading: "本人の確認ができました",
      text: "このタブを閉じて、取り込みの画面に戻り、「続ける」を押してください。",
      href: `${topOf(o)}${NEXT}`,
      link: "はじめから取り込む",
    });
    return page(c, o, customers, body);
  }),
);

// ---------- 取り込んだ回 ----------

const RUN = `${PATH}/runs/:runId`;
const onRun = (run: (c: C, o: OpenedFacility, id: string) => Response | Promise<Response>) => (c: C) => {
  const id = z.uuid().safeParse(c.req.param("runId")).data;
  const next = id ? `/import/runs/${id}` : NEXT;
  return managed((c, o) => (id ? run(c, o, id) : c.notFound()), { fresh: true, next })(c);
};

imports.get(
  RUN,
  onRun(async (c, o, id) => {
    const found = await c.var.store.imports.find(o.tenant.id, id);
    const { count = 0, canceled = false } = found ?? {};
    const kept = canceled ? count : (found?.kept ?? 0);
    const keptText = (verb: string) =>
      kept ? `取り込んだ後に直した人と、予約か申し込みなどのある人の ${kept} 人は、${verb}。` : "";
    const body = runBody({
      heading: canceled ? "この回は、取り消しました" : `${found ? formatJst(found.createdAt) : "いま"}の取り込み`,
      texts: canceled
        ? [keptText("残しました") || "この回で入った人は、もういません。"]
        : [
            `この回で入ったのは、${count} 人です。取り消すと、${count - kept} 人を消します。${keptText("残します")}元には戻せません。`,
            "この後に、ほかの表も取り込んでいると、その表で「もう登録されている人」としてとばした人も、この回で入っていれば消えます。取り消した後に、その表をもう一度取り込んでください。",
          ],
      count,
      action: canceled ? null : `${topOf(o)}/import/runs/${id}`,
      back: `${topOf(o)}${NEXT}`,
    });
    return page(c, o, customers, body);
  }),
);

imports.post(
  RUN,
  onRun(async (c, o, id) => {
    await c.var.store.imports.cancel(o.tenant.id, id, staffActor(c, o));
    return c.redirect(`${topOf(o)}/import/runs/${id}`);
  }),
);
