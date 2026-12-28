// 代表者と管理者が、他社から移すお客さんの名簿・先の予約・休業・イベントを取り込み、回ごとに取り消す（docs/booking-staff.md「取り込み」）。画面の
// 流れは pages.ts、表の種類ごとに違うところは customers.ts・bookings.ts・closures.ts・events.ts、回の文と取り消し方は runs.ts
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { IMPORT_KINDS, type ImportKind } from "../../domain/import.ts";
import { formatJst } from "../../domain/ua.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { managed } from "../../http/settings.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { messageBody } from "../../http/views/pages.ts";
import { bookings } from "./bookings.ts";
import { closures } from "./closures.ts";
import { customers } from "./customers.ts";
import { events } from "./events.ts";
import { dataPage, MAX_BODY, page, receive, tooLongPage, topOf } from "./pages.ts";
import { RUN_KINDS, runPath } from "./runs.ts";
import type { Sheet, SheetOf } from "./sheet.ts";
import { runBody } from "./views.ts";

export const imports = new Hono<AppEnv>();

const PATH = "/staff/t/:id/import";
const NEXT = "/import/customers";
type Run = Awaited<ReturnType<C["var"]["store"]["imports"]["find"]>>;

/** 表の種類 1 つの、画面と送る先 */
function serve<Row>(sheet: SheetOf<Row>) {
  const path = `${PATH}/${sheet.path}`;
  const opened = { fresh: true, next: `/import/${sheet.path}` } as const;
  imports.get(
    path,
    managed((c, o) => dataPage(c, o, sheet), opened),
  );
  imports.post(
    path,
    bodyLimit({ maxSize: MAX_BODY, onError: managed((c, o) => tooLongPage(c, o, sheet), opened) }),
    managed((c, o) => receive(c, o, sheet)),
  );
}
serve(customers);
serve(bookings);
serve(closures);
serve(events);
const SHEETS: Record<ImportKind, Sheet> = { customers, bookings, closures, events };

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
/** 回を開いて、run に進む。まだ 1 つも届いていない回の種類は、リンクに付けたもの（kind）で決める */
const onRun =
  (run: (c: C, o: OpenedFacility, id: string, sheet: Sheet, found: Run) => Response | Promise<Response>) => (c: C) => {
    const id = z.uuid().safeParse(c.req.param("runId")).data;
    const next = id ? `/import/runs/${id}` : NEXT;
    const open = async (o: OpenedFacility) => {
      const found = id ? await c.var.store.imports.find(o.tenant.id, id) : null;
      const kind = found?.kind ?? z.enum(IMPORT_KINDS).catch("customers").parse(c.req.query("kind"));
      return id ? run(c, o, id, SHEETS[kind], found) : c.notFound();
    };
    return managed((_, o) => open(o), { fresh: true, next })(c);
  };

imports.get(
  RUN,
  onRun((c, o, id, sheet, found) => {
    const { count = 0, lines = 0, canceled = false } = found ?? {};
    const texts = RUN_KINDS[sheet.path];
    const kept = canceled ? count : (found?.kept ?? 0);
    const keptText = (verb: string) => (kept ? texts.keptText(kept, verb) : "");
    const body = runBody({
      heading: canceled ? "この回は、取り消しました" : `${found ? formatJst(found.createdAt) : "いま"}の取り込み`,
      texts: canceled
        ? [keptText("残しました") || texts.none]
        : texts.before(count, count - kept, keptText("残します")),
      count: lines,
      action: canceled ? null : runPath(o.tenant.id, sheet.path, id),
      back: { href: `${topOf(o)}/import/${sheet.path}`, label: `${sheet.words.about}の取り込みに戻る` },
    });
    return page(c, o, sheet, body);
  }),
);

imports.post(
  RUN,
  onRun(async (c, o, id, { path }) => {
    await RUN_KINDS[path].cancel(c.var.store, o.tenant.id, id, staffActor(c, o));
    return c.redirect(runPath(o.tenant.id, path, id));
  }),
);
