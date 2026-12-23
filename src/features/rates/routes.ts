// 施設の設定: 料金の種類と、コートごとの料金（docs/booking.md「料金と営業時間」）
import { Hono } from "hono";
import {
  clock,
  closedDays,
  type CourtRate,
  DAY_END,
  DAY_LABELS,
  daysText,
  MAX_KINDS,
  offered,
  overlaps,
  rateLine,
  type RateKind,
  SLOT,
} from "../../domain/court-rate.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { sentValues } from "../../http/forms.ts";
import { courtOf, finish, managed, type OpenedSettings, SETTINGS, settingsPage } from "../../http/settings.ts";
import { readKinds, readRate } from "./forms.ts";
import { kindsContent, ratesContent } from "./views.ts";

export const rates = new Hono<AppEnv>();

const KINDS = `${SETTINGS}/kinds`;
const RATES = `${SETTINGS}/courts/:courtId/rates`;
type Court = OpenedSettings["facility"]["courts"][number];
type Values = Record<string, string>;

// ---------- 料金の種類 ----------

/** 画面を開いたときの一覧。保存するときに一緒に送り、その間にほかの人が変えていたら、黙って元に戻さないように、保存しない */
const seenOf = (o: OpenedSettings) => JSON.stringify(o.facility.kinds);

const kindsPage = (c: C, o: OpenedSettings, values: Values, errors: FieldError[] = []) => {
  const { kinds } = o.facility;
  const content = kindsContent({ base: o.base, seen: seenOf(o), values, errors, kinds, max: MAX_KINDS });
  return settingsPage(c, o, "/courts", content, errors);
};

const kindValues = (kinds: RateKind[]): Values =>
  Object.fromEntries(
    kinds.flatMap(({ id, name, note, hidden }) => [
      [`kind-${id}-name`, name],
      [`kind-${id}-note`, note],
      [`kind-${id}-hidden`, hidden ? "1" : ""],
    ]),
  );

rates.get(
  KINDS,
  managed((c, o) => kindsPage(c, o, kindValues(o.facility.kinds))),
);

rates.post(
  KINDS,
  managed(async (c, o) => {
    const sent = await sentValues(c);
    if (sent["seen"] !== seenOf(o)) return finish(c, o, "/kinds", "failed");
    const { kinds, errors } = readKinds(o.facility.kinds, sent);
    if (errors.length) return kindsPage(c, o, sent, errors);
    if (kinds.length > MAX_KINDS) return finish(c, o, "/kinds", "failed");
    const saved = await c.var.store.rates.saveKinds(o.tenant.id, o.facility.kinds, kinds);
    return finish(c, o, "/kinds", saved ? "saved" : "failed");
  }),
);

// ---------- コートの料金 ----------

/** URL のコートを開いて、run に進む */
const onCourt = (run: (c: C, o: OpenedSettings, court: Court) => Response | Promise<Response>) =>
  managed((c, o) => {
    const court = courtOf(c, o);
    return court ? run(c, o, court) : c.notFound();
  });
const pathOf = (court: Court) => `/courts/${court.id}/rates`;

const times = (from: number, to: number) =>
  Array.from({ length: (to - from) / SLOT + 1 }, (_, i) => from + i * SLOT).map((m) => ({
    value: String(m),
    label: clock(m),
  }));
/** 欄のはじめの値。よくある営業時間にしておく */
const EMPTY = { start: String(9 * 60), end: String(23 * 60) };

const ratesPage = (c: C, o: OpenedSettings, court: Court, values: Values = EMPTY, errors: FieldError[] = []) => {
  const { kinds, courts } = o.facility;
  const visible = kinds.filter((kind) => !kind.hidden);
  const labeled = kinds.map((kind) => (kind.hidden ? { ...kind, name: `${kind.name}（隠しています）` } : kind));
  const closed = closedDays(offered(court.rates, visible));
  const content = ratesContent({
    base: o.base,
    path: `${o.base}${pathOf(court)}`,
    court: court.name,
    values,
    errors,
    rates: court.rates.map((rate) => ({ id: rate.id, ...rateLine(rate, labeled) })),
    closed: daysText(closed.filter((day) => day <= 7)),
    closedOnHolidays: closed.includes(8),
    days: DAY_LABELS.map((label, i) => ({ value: String(i + 1), label })),
    starts: times(0, DAY_END - SLOT),
    ends: times(SLOT, DAY_END),
    kinds: visible,
    sources: courts
      .filter((other) => other.id !== court.id && other.rates.length)
      .map((other) => ({ value: other.id, label: other.name })),
  });
  return settingsPage(c, o, "/courts", content, errors);
};

/** 重なっている料金の誤り。無ければ空 */
function overlapErrors(court: Court, rate: CourtRate): FieldError[] {
  const other = court.rates.find((registered) => overlaps(registered, rate));
  if (!other) return [];
  const { days, hours } = rateLine(other, []);
  return errorOn(
    "days",
    `「${days} ${hours}」の料金と重なっています。曜日か時間帯を変えるか、先にその料金を消してください。`,
  );
}

rates.get(
  RATES,
  onCourt((c, o, court) => ratesPage(c, o, court)),
);

rates.post(
  RATES,
  onCourt(async (c, o, court) => {
    const sent = await sentValues(c);
    const { rate, errors } = readRate(
      o.facility.kinds.filter((kind) => !kind.hidden),
      sent,
    );
    const found = errors.length ? errors : overlapErrors(court, rate);
    if (found.length) return ratesPage(c, o, court, sent, found);
    const added = await c.var.store.rates.add(o.tenant.id, court.id, rate);
    return finish(c, o, pathOf(court), added ? "rateAdded" : "failed");
  }),
);

rates.post(
  `${RATES}/copy`,
  onCourt(async (c, o, court) => {
    const { from } = await sentValues(c);
    const source = o.facility.courts.find((other) => other.id === from && other.id !== court.id && other.rates.length);
    if (!source) return finish(c, o, pathOf(court), "failed");
    const copied = await c.var.store.rates.copy(o.tenant.id, source.id, court.id);
    return finish(c, o, pathOf(court), copied ? "copied" : "failed");
  }),
);

rates.post(
  `${RATES}/:rateId/delete`,
  onCourt(async (c, o, court) => {
    const removed = await c.var.store.rates.remove(o.tenant.id, court.id, c.req.param("rateId") ?? "");
    return finish(c, o, pathOf(court), removed ? "rateRemoved" : "failed");
  }),
);
