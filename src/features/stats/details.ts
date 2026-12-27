// 「数字」の内訳と、その CSV のルート（docs/booking-staff.md「数字」。出すものは details-pages.ts）。期間は、日をまたいでも画面と CSV でずれない
// ように、いつも日付で URL に持つ。使えるのは、代表者・管理者・担当者で、CSV は、代表者と管理者だけ
import { Hono } from "hono";
import { z } from "zod";
import { dateOf } from "../../domain/jst.ts";
import { daysErrors, type Span, spansOf } from "../../domain/stats.ts";
import { type Detail, DETAILS, exportDetail } from "../../domain/stats-details.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { sendCsv } from "../../http/csv.ts";
import { opened } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { managed } from "../../http/settings.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { FILES, PAGES } from "./details-pages.ts";
import { detailBody } from "./details-views.ts";

export const statsDetails = new Hono<AppEnv>();

const PATH = "/staff/t/:id/stats/:kind{courts|events|cancels|away}/:from/:to";
/** 内訳の画面（施設の画面からのパス）。CSV も、ここへ送る */
export const detailPath = (kind: Detail, { first, last }: Span) => `/stats/${kind}/${first}/${last}`;

const asked = z.object({
  kind: z.enum(["courts", "events", "cancels", "away"]),
  from: z.iso.date(),
  to: z.iso.date(),
});
/** URL の内訳と、選んだ期間。選べない日付（画面のリンクからは起きない）なら null */
function askedOf(c: C, now: Date) {
  const sent = asked.safeParse(c.req.param());
  if (!sent.success) return null;
  const { kind, from, to } = sent.data;
  const span = { first: from, last: to };
  return daysErrors(span, now).length ? null : { kind, spans: spansOf(span, now), at: detailPath(kind, span) };
}
type Asked = NonNullable<ReturnType<typeof askedOf>>;
const openedAt = (c: C, o: OpenedFacility, { spans, at }: Asked, now: Date) => ({
  c,
  o,
  spans,
  now,
  path: `/staff/t/${o.tenant.id}${at}`,
});

statsDetails.get(
  PATH,
  opened(async (c, o) => {
    const now = new Date();
    const found = askedOf(c, now);
    if (!found) return c.notFound();
    const { first, last } = found.spans.now;
    const back = {
      href: `/staff/t/${o.tenant.id}/stats?period=days&from=${first}&to=${last}`,
      label: "「数字」に戻る",
    };
    const shown = await PAGES[found.kind](openedAt(c, o, found, now));
    return render(c, DETAILS[found.kind], detailBody({ back, ...shown }), { frame: tenantFrame(c, o) });
  }),
);

/** CSV。書き出したことを記録してから返す（記録できなければ、返さない） */
statsDetails.post(PATH, (c) => {
  const now = new Date();
  const found = askedOf(c, now);
  // 本人の確認の後は、同じ内訳へ戻す（押すと書き出すボタンが出る）
  return managed(
    async (c, o) => {
      if (!found) return c.notFound();
      const v = openedAt(c, o, found, now);
      const file = await FILES[found.kind](v);
      // 画面を開いた後に、書き出すものが無くなったか、多くなりすぎた
      if (!file) return c.redirect(v.path);
      await c.var.store.statsDetails.recordExport(
        o.tenant.id,
        exportDetail(found.kind, file.of),
        staffActor(c, o),
        now,
      );
      const { first, last } = found.spans.now;
      const days = found.kind === "away" ? dateOf(now) : `${first}-${last}`;
      return sendCsv(c, `suuji-${found.kind}-${days}.csv`, file.text);
    },
    { fresh: true, next: found?.at ?? "/stats" },
  )(c);
});
