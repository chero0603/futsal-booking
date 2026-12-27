// 「数字」の画面（docs/booking-staff.md「数字」）。混み具合・はじめての人・来なかった割合を、前の期間と比べて出し、次の手を 1 つ勧める。
// 使えるのは、代表者・管理者・担当者。売上の見込みは、代表者と管理者にだけ渡す。お客さんの名前と連絡先は、読まない
import { Hono } from "hono";
import { z } from "zod";
import { DAY_LABELS } from "../../domain/court-rate.ts";
import { addDays, dateOf } from "../../domain/jst.ts";
import { ledgerCourts } from "../../domain/ledger.ts";
import {
  adviceOf,
  comparedText,
  daysErrors,
  type Figures,
  figuresOf,
  figureText,
  gridOf,
  isPeriod,
  OLDEST,
  type Period,
  PERIODS,
  type Span,
  type Spans,
  spansOf,
  spanText,
  type Unit,
} from "../../domain/stats.ts";
import { isManager } from "../../domain/tenant.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { checkValues, field } from "../../http/forms.ts";
import { opened, shownKinds } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { statsBody } from "./views.ts";

export const stats = new Hono<AppEnv>();

const NOT_YET = "まだ出せません";
/** 札に出す順と、書き方 */
const CARDS: readonly (readonly [keyof Figures, Unit])[] = [
  ["usage", "percent"],
  ["filled", "percent"],
  ["newcomers", "people"],
  ["noShow", "percent"],
  ["sales", "yen"],
];

const date = field.pipe(z.iso.date("日付を入力してください。"));
const daysForm = z.object({ from: date, to: date });
/** 選んだ日付。はじめて開いたとき（日付が無い）は、先週。誤りがあれば、span は null */
function askedDays(c: C, now: Date) {
  const [from, to] = [c.req.query("from"), c.req.query("to")];
  const usual = spansOf("last-week", now).now;
  const isFirst = from === undefined && to === undefined;
  const values = isFirst ? { from: usual.first, to: usual.last } : { from: from ?? "", to: to ?? "" };
  const v = checkValues(daysForm, values);
  if (!v.ok) return { values, errors: v.errors, span: null };
  const span: Span = { first: v.data.from, last: v.data.to };
  const errors = daysErrors(span, now);
  return { values, errors, span: errors.length ? null : span };
}

/** 数えている日と、比べている日。1 日も終わっていなければ、無し（いちばん見てほしいことに、そのことを書く） */
function leadOf({ now, before }: Spans, period: Period, today: string) {
  if (now.last < now.first) return null;
  const until = period === "week" || period === "month" ? "（昨日まで）" : "";
  return { now: `${spanText(now, today)}の数字です${until}。`, before: `前の期間は、${spanText(before, today)}です。` };
}

/** 期間の数字と、いちばん見てほしいこと */
async function shownOf(c: C, o: OpenedFacility, period: Period, spans: Spans, now: Date) {
  const { recorded, ...counts } = await c.var.store.stats.read(o.tenant.id, spans);
  const today = dateOf(now);
  const figuresIn = (which: keyof Spans) => figuresOf(counts[which], { span: spans[which], recorded, today });
  const [figures, before] = [figuresIn("now"), figuresIn("before")];
  const { hours } = counts.now;
  const courts = ledgerCourts(o.facility.courts, shownKinds(o), []);
  const { text, label, to } = adviceOf({ period, span: spans.now, hours, figures, courts, now });
  const shown = CARDS.filter(([id]) => id !== "sales" || isManager(o.role));
  return {
    lead: leadOf(spans, period, today),
    advice: { text, label, href: `/staff/t/${o.tenant.id}${to}` },
    cards: shown.map(([id, unit]) => {
      const { value, why } = figures[id];
      return value === null
        ? { id, value: NOT_YET, note: why }
        : { id, value: figureText(value, unit), note: comparedText(value, before[id], unit) };
    }),
    // 稼働率を出せないときは、表も、同じわけで出せない
    grid: figures.usage.value === null ? null : { days: DAY_LABELS.slice(0, 7), rows: gridOf(hours) },
    noGrid: `${NOT_YET}。${figures.usage.why ?? ""}`,
  };
}

stats.get(
  "/staff/t/:id/stats",
  opened(async (c, o) => {
    const now = new Date();
    const base = `/staff/t/${o.tenant.id}/stats`;
    const sent = c.req.query("period") ?? "";
    const period = isPeriod(sent) ? sent : "last-week";
    const days = period === "days" ? askedDays(c, now) : null;
    const asked = period === "days" ? days?.span : period;
    const body = statsBody({
      base,
      picks: Object.entries(PERIODS).map(([id, label]) => ({
        label,
        href: `${base}?period=${id}`,
        current: id === period,
      })),
      days: days && { ...days, min: OLDEST, max: addDays(dateOf(now), -1) },
      shown: asked ? await shownOf(c, o, period, spansOf(asked, now), now) : null,
    });
    const status = asked ? 200 : 400;
    return render(c, "数字", body, { frame: tenantFrame(c, o), wide: true, form: Boolean(days), status });
  }),
);
