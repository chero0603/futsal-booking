// 施設の設定: 案内・予約の受け方・コート・キャンセル料を決めて、公開する（docs/booking.md）。使えるのは代表者と管理者だけ
import { Hono } from "hono";
import { MAX_FEES } from "../../domain/cancel-fee.ts";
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
import { isManager } from "../../domain/tenant.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { checkForm, sentValues } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { openTenant, tenantFrame } from "../../http/staff.ts";
import type { Html } from "../../http/views/layout.ts";
import { courtForm, feeValues, guideForm, joinedCourtForm, readFees, rulesForm } from "./forms.ts";
import {
  courtContent,
  courtsContent,
  feesContent,
  guideContent,
  rulesContent,
  settingsBody,
  type TabPath,
} from "./views.ts";

export const settings = new Hono<AppEnv>();

const TOP = "/staff/t/:id/settings";
const DONE_NOTICES = new Map(
  Object.entries({
    saved: "保存しました。",
    added: "コートを足しました。",
    hidden: "コートを隠しました。お客さんの画面には出ません。",
    shown: "コートをまた出しました。",
    published: "公開しました。下のアドレスで、お客さんが見られます。",
    unpublished: "公開をやめました。",
    failed: "操作できませんでした。今の状態を確かめて、もう一度お試しください。",
  }),
);
const SLUG_TAKEN = "このアドレスは、ほかの施設が使っています。別の名前にしてください。";
const COURT_TAKEN = "同じ名前のコートがあります。別の名前にしてください。";

/** 代表者か管理者として開いた施設と、その設定 */
async function open(c: C) {
  const o = await openTenant(c, isManager);
  if (o instanceof Response) return o;
  const facility = await c.var.store.facilities.find(o.tenant.id);
  return facility ? { ...o, facility, base: `/staff/t/${o.tenant.id}/settings` } : c.notFound();
}
type Opened = Exclude<Awaited<ReturnType<typeof open>>, Response>;

/** どの画面と操作も、open を通ってから run に進む */
const managed = (run: (c: C, o: Opened) => Response | Promise<Response>) => async (c: C) => {
  const o = await open(c);
  return o instanceof Response ? o : run(c, o);
};

const page = (c: C, o: Opened, tab: TabPath, content: Html, errors: FieldError[]) => {
  const { facility } = o;
  const done = c.req.query("done") ?? "";
  const missing: { path: TabPath; label: string }[] = [];
  if (!facility.slug) missing.push({ path: "", label: "施設の案内（アドレス・住所・電話番号）" });
  if (facility.courts.every((court) => court.hidden)) missing.push({ path: "/courts", label: "コート（1 面から）" });
  const body = settingsBody({
    base: o.base,
    tab,
    notice: errors.length ? null : (DONE_NOTICES.get(done) ?? null),
    failed: done === "failed",
    publicUrl: facility.publishedAt ? `${c.env.config.baseUrl}/f/${facility.slug}` : null,
    missing,
    content,
  });
  return render(c, "設定", body, { frame: tenantFrame(c, o), form: true, status: errors.length ? 400 : 200 });
};
/** 操作のあと、結果の知らせ（done）を出す画面へ移る */
const finish = (c: C, o: Opened, tab: TabPath, done: string) => c.redirect(`${o.base}${tab}?done=${done}`);

// ---------- 施設の案内 ----------

const guidePage = (c: C, o: Opened, values: Record<string, string>, errors: FieldError[] = []) =>
  page(c, o, "", guideContent({ base: o.base, values, errors, prefix: `${c.env.config.baseUrl}/f/` }), errors);

settings.get(
  TOP,
  managed((c, o) => {
    const { slug, about, address, access, phone } = o.facility;
    return guidePage(c, o, { slug: slug ?? "", about, address, access, phone });
  }),
);

settings.post(
  TOP,
  managed(async (c, o) => {
    const form = await checkForm(c, guideForm);
    if (!form.ok) return guidePage(c, o, form.sent, form.errors);
    const saved = await c.var.store.facilities.saveGuide(o.tenant.id, form.data);
    return saved ? finish(c, o, "", "saved") : guidePage(c, o, form.sent, errorOn("slug", SLUG_TAKEN));
  }),
);

// ---------- 予約の受け方 ----------

const lengths = (minutes: readonly number[]) => minutes.map((m) => ({ value: String(m), label: duration(m) }));
const rulesPage = (c: C, o: Opened, values: Record<string, string>, errors: FieldError[] = []) => {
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
  return page(c, o, "/booking", content, errors);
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
  `${TOP}/booking`,
  managed((c, o) => rulesPage(c, o, ruleValues(o.facility))),
);

settings.post(
  `${TOP}/booking`,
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

const courtsPage = (c: C, o: Opened, values: Record<string, string> = {}, errors: FieldError[] = []) => {
  const { courts } = o.facility;
  const rows = courts.map(({ parts, ...court }) => ({
    ...court,
    parts: parts && courts.filter((other) => parts.includes(other.id)).map((other) => other.name),
  }));
  return page(c, o, "/courts", courtsContent({ base: o.base, values, errors, courts: rows, max: MAX_COURTS }), errors);
};

settings.get(
  `${TOP}/courts`,
  managed((c, o) => courtsPage(c, o)),
);

settings.post(
  `${TOP}/courts`,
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
  `${TOP}/courts/joined`,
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

const courtOf = (c: C, o: Opened) => o.facility.courts.find((court) => court.id === c.req.param("courtId"));

const courtPage = (c: C, o: Opened, id: string, values: Record<string, string>, errors: FieldError[] = []) =>
  page(c, o, "/courts", courtContent({ base: o.base, id, values, errors }), errors);

settings.get(
  `${TOP}/courts/:courtId`,
  managed((c, o) => {
    const court = courtOf(c, o);
    return court ? courtPage(c, o, court.id, { name: court.name, note: court.note }) : c.notFound();
  }),
);

settings.post(
  `${TOP}/courts/:courtId`,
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
  `${TOP}/courts/:courtId/:operation{up|down|hide|show}`,
  managed(async (c, o) => {
    const { courts } = c.var.store;
    const court = courtOf(c, o);
    if (!court) return c.notFound();
    const operation = c.req.param("operation");
    if (operation === "hide" || operation === "show") {
      await courts.hide(o.tenant.id, court.id, operation === "hide");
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

const feesPage = (c: C, o: Opened, values: Record<string, string>, errors: FieldError[] = []) =>
  page(c, o, "/cancel-fees", feesContent({ base: o.base, values, errors, rows: MAX_FEES }), errors);

settings.get(
  `${TOP}/cancel-fees`,
  managed((c, o) =>
    feesPage(c, o, { ...feeValues("court", o.facility.courtFees), ...feeValues("event", o.facility.eventFees) }),
  ),
);

settings.post(
  `${TOP}/cancel-fees`,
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
  `${TOP}/publish`,
  managed(async (c, o) =>
    finish(c, o, "", (await c.var.store.facilities.publish(o.tenant.id)) ? "published" : "failed"),
  ),
);

settings.post(
  `${TOP}/unpublish`,
  managed(async (c, o) => {
    await c.var.store.facilities.unpublish(o.tenant.id);
    return finish(c, o, "", "unpublished");
  }),
);
