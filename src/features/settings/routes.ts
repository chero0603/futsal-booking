// 施設の設定: 案内・予約の受け方・コート・キャンセル料を決めて、公開する（docs/booking.md）。料金は src/features/rates
import { Hono } from "hono";
import { cityOf } from "../../domain/area.ts";
import { MAX_FEES } from "../../domain/cancel-fee.ts";
import { offered } from "../../domain/court-rate.ts";
import {
  type BookingRules,
  duration,
  lengthError,
  MAX_CLOSE_HOURS,
  MAX_COURTS,
  MAX_LENGTHS,
  MAX_OPEN_DAYS,
  MIN_LENGTHS,
  STEPS,
} from "../../domain/facility.ts";
import { pointText } from "../../domain/place.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { checkForm, sentValues } from "../../http/forms.ts";
import { courtOf, finish, managed, type OpenedSettings, SETTINGS, settingsPage } from "../../http/settings.ts";
import { citiesFor, courtForm, feeValues, guideForm, joinedCourtForm, readFees, rulesForm } from "./forms.ts";
import { courtContent, courtsContent, feesContent, guideContent, rulesContent } from "./views.ts";

export const settings = new Hono<AppEnv>();

const SLUG_TAKEN = "このアドレスは、ほかの施設が使っています。別の名前にしてください。";
const COURT_TAKEN = "同じ名前のコートがあります。別の名前にしてください。";

// ---------- 施設の案内 ----------

const guidePage = (c: C, o: OpenedSettings, sent: Record<string, string>, errors: FieldError[] = []) => {
  const cities = citiesFor(sent["city"] ?? "");
  const [city, ...others] = cities;
  const content = guideContent({
    base: o.base,
    values: city && !others.length ? { ...sent, city: city.label } : sent,
    errors,
    prefix: `${c.env.config.baseUrl}/f/`,
    cities: others.length ? cities.map(({ code, label }) => ({ value: code, label })) : [],
  });
  return settingsPage(c, o, "", content, errors);
};

settings.get(
  SETTINGS,
  managed((c, o) => {
    const { slug, about, city, address, access, point, phone } = o.facility;
    const cityName = cityOf(city)?.label ?? "";
    const place = point ? pointText(point) : "";
    return guidePage(c, o, { slug: slug ?? "", about, city: cityName, address, access, point: place, phone });
  }),
);

settings.post(
  SETTINGS,
  managed(async (c, o) => {
    const form = await checkForm(c, guideForm);
    if (!form.ok) return guidePage(c, o, form.sent, form.errors);
    const saved = await c.var.store.facilities.saveGuide(o.tenant.id, form.data);
    return saved ? finish(c, o, "", "saved") : guidePage(c, o, form.sent, errorOn("slug", SLUG_TAKEN));
  }),
);

// ---------- 予約の受け方 ----------

const lengths = (minutes: readonly number[]) => minutes.map((m) => ({ value: String(m), label: duration(m) }));
const rulesPage = (c: C, o: OpenedSettings, values: Record<string, string>, errors: FieldError[] = []) => {
  const content = rulesContent({
    base: o.base,
    values,
    errors,
    steps: lengths(STEPS),
    minLengths: lengths(MIN_LENGTHS),
    maxLengths: lengths(MAX_LENGTHS),
    maxOpenDays: MAX_OPEN_DAYS,
    maxCloseHours: MAX_CLOSE_HOURS,
  });
  return settingsPage(c, o, "/booking", content, errors);
};

const ruleValues = (r: BookingRules) => ({
  step: String(r.step),
  minMinutes: String(r.minMinutes),
  maxMinutes: String(r.maxMinutes),
  openDays: String(r.openDays),
  closeHours: String(r.closeHours),
  showTeam: r.showTeam ? "1" : "",
  showEvent: r.showEvent ? "1" : "",
});

settings.get(
  `${SETTINGS}/booking`,
  managed((c, o) => rulesPage(c, o, ruleValues(o.facility))),
);

settings.post(
  `${SETTINGS}/booking`,
  managed(async (c, o) => {
    const form = await checkForm(c, rulesForm);
    if (!form.ok) return rulesPage(c, o, form.sent, form.errors);
    const invalid = lengthError(form.data);
    if (invalid) return rulesPage(c, o, form.sent, errorOn(invalid.field, invalid.message));
    await c.var.store.facilities.saveRules(o.tenant.id, form.data);
    return finish(c, o, "/booking", "saved");
  }),
);

// ---------- コート ----------

const courtsPage = (c: C, o: OpenedSettings, values: Record<string, string> = {}, errors: FieldError[] = []) => {
  const { courts } = o.facility;
  const visible = o.facility.kinds.filter((kind) => !kind.hidden);
  const rows = courts.map(({ parts, rates, ...court }) => ({
    ...court,
    parts: parts && courts.filter((other) => parts.includes(other.id)).map((other) => other.name),
    priced: offered(rates, visible).length > 0,
  }));
  const kinds = visible.map((kind) => kind.name);
  const content = courtsContent({ base: o.base, values, errors, courts: rows, max: MAX_COURTS, kinds });
  return settingsPage(c, o, "/courts", content, errors);
};

settings.get(
  `${SETTINGS}/courts`,
  managed((c, o) => courtsPage(c, o)),
);

settings.post(
  `${SETTINGS}/courts`,
  managed(async (c, o) => {
    const form = await checkForm(c, courtForm);
    if (!form.ok) return courtsPage(c, o, form.sent, form.errors);
    if (o.facility.courts.some((court) => court.name === form.data.name))
      return courtsPage(c, o, form.sent, errorOn("name", COURT_TAKEN));
    const added = await c.var.store.courts.add(o.tenant.id, { ...form.data, parts: null });
    return finish(c, o, "/courts", added ? "added" : "failed");
  }),
);

settings.post(
  `${SETTINGS}/courts/joined`,
  managed(async (c, o) => {
    const { courts } = o.facility;
    const form = await checkForm(c, joinedCourtForm);
    const parts = courts.filter((court) => !court.parts && form.sent[`part-${court.id}`] === "1").map((p) => p.id);
    const errors = form.ok ? [] : form.errors;
    if (form.ok && courts.some((court) => court.name === form.data.joinedName))
      errors.push(...errorOn("joinedName", COURT_TAKEN));
    if (parts.length < 2) errors.push(...errorOn("parts", "使う面を、2 面以上選んでください。"));
    if (!form.ok || errors.length) return courtsPage(c, o, form.sent, errors);
    const { joinedName: name, joinedNote: note } = form.data;
    const added = await c.var.store.courts.add(o.tenant.id, { name, note, parts });
    return finish(c, o, "/courts", added ? "added" : "failed");
  }),
);

const courtPage = (c: C, o: OpenedSettings, id: string, values: Record<string, string>, errors: FieldError[] = []) =>
  settingsPage(c, o, "/courts", courtContent({ base: o.base, id, values, errors }), errors);

settings.get(
  `${SETTINGS}/courts/:courtId`,
  managed((c, o) => {
    const court = courtOf(c, o);
    return court ? courtPage(c, o, court.id, { name: court.name, note: court.note }) : c.notFound();
  }),
);

settings.post(
  `${SETTINGS}/courts/:courtId`,
  managed(async (c, o) => {
    const court = courtOf(c, o);
    if (!court) return c.notFound();
    const form = await checkForm(c, courtForm);
    if (!form.ok) return courtPage(c, o, court.id, form.sent, form.errors);
    const saved = await c.var.store.courts.edit(o.tenant.id, court.id, form.data);
    return saved
      ? finish(c, o, "/courts", "saved")
      : courtPage(c, o, court.id, form.sent, errorOn("name", COURT_TAKEN));
  }),
);

settings.post(
  `${SETTINGS}/courts/:courtId/:operation{up|down|hide|show}`,
  managed(async (c, o) => {
    const { courts } = c.var.store;
    const court = courtOf(c, o);
    if (!court) return c.notFound();
    const operation = c.req.param("operation");
    if (operation === "hide" || operation === "show") {
      const done = await courts.hide(o.tenant.id, court.id, operation === "hide");
      if (!done) return finish(c, o, "/courts", "last");
      return finish(c, o, "/courts", operation === "hide" ? "hidden" : "shown");
    }
    const ids = o.facility.courts.map((other) => other.id);
    const from = ids.indexOf(court.id);
    // 端のコートは、それより先へ動かない
    const to = Math.min(Math.max(from + (operation === "up" ? -1 : 1), 0), ids.length - 1);
    ids.splice(to, 0, ...ids.splice(from, 1));
    await courts.sort(o.tenant.id, ids);
    return c.redirect(`${o.base}/courts`);
  }),
);

// ---------- キャンセル料 ----------

const feesPage = (c: C, o: OpenedSettings, values: Record<string, string>, errors: FieldError[] = []) =>
  settingsPage(c, o, "/cancel-fees", feesContent({ base: o.base, values, errors, rows: MAX_FEES }), errors);

settings.get(
  `${SETTINGS}/cancel-fees`,
  managed((c, o) =>
    feesPage(c, o, { ...feeValues("court", o.facility.courtFees), ...feeValues("event", o.facility.eventFees) }),
  ),
);

settings.post(
  `${SETTINGS}/cancel-fees`,
  managed(async (c, o) => {
    const sent = await sentValues(c);
    const [court, event] = [readFees("court", sent), readFees("event", sent)];
    const errors = [...court.errors, ...event.errors];
    if (errors.length) return feesPage(c, o, sent, errors);
    await c.var.store.facilities.saveFees(o.tenant.id, { court: court.fees, event: event.fees });
    return finish(c, o, "/cancel-fees", "saved");
  }),
);

// ---------- 公開 ----------

settings.post(
  `${SETTINGS}/publish`,
  managed(async (c, o) =>
    finish(c, o, "", (await c.var.store.facilities.publish(o.tenant.id)) ? "published" : "failed"),
  ),
);

settings.post(
  `${SETTINGS}/unpublish`,
  managed(async (c, o) => {
    await c.var.store.facilities.unpublish(o.tenant.id);
    return finish(c, o, "", "unpublished");
  }),
);
