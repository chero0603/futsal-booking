// 台帳の休業を、1 面ずつ見る・直す・やめる（docs/booking.md「台帳」）。入れる所は new.ts。
// 直す画面の動きは、予約（edit.ts）と同じ
import { Hono } from "hono";
import { dateOf, minutesOf } from "../../domain/jst.ts";
import { canClose, ledgerCourts } from "../../domain/ledger.ts";
import { periodText, placeText } from "../../domain/schedule.ts";
import { actorOf } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { checkValues, readForm, sentValues } from "../../http/forms.ts";
import { courtName, opened } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { dayOf, isUnmoved, movedTo, placeErrors, placeLines, placeOf, readTime } from "./change.ts";
import { readDay, spanOf, TAKEN, type Values } from "./entry.ts";
import { moveForm, reopenForm } from "./forms.ts";
import { ledgerPage, linkTo, noticeOf, shownKinds } from "./page.ts";
import { closurePanel, moveClosurePanel } from "./views.ts";

export const closures = new Hono<AppEnv>();

const CLOSURE = "/staff/t/:id/closures/:useId";
type Closure = NonNullable<Awaited<ReturnType<C["var"]["store"]["courtUses"]["closure"]>>>;

/** URL の休業を開いて、run に進む。ほかの施設の休業と、無い休業は 404 */
const onClosure = (run: (c: C, o: OpenedFacility, closure: Closure) => Response | Promise<Response>) =>
  opened(async (c, o) => {
    const closure = await c.var.store.courtUses.closure(o.tenant.id, c.req.param("useId") ?? "");
    return closure ? run(c, o, closure) : c.notFound();
  });

closures.get(
  CLOSURE,
  onClosure((c, o, closure) => {
    const { id, courtId, startAt, note, together } = closure;
    const date = dateOf(startAt);
    const panel = closurePanel({
      close: linkTo(c, o, "/schedule", { date }, date),
      notice: noticeOf(c),
      facts: [
        { label: "日時", value: periodText(closure) },
        { label: "コート", value: courtName(o, courtId) },
        ...(note ? [{ label: "理由", value: note }] : []),
      ],
      edit: linkTo(c, o, `/closures/${id}/edit`),
      action: linkTo(c, o, `/closures/${id}/remove`),
      together: together > 1 ? `同じ時間の ${together} 面の休業をやめる` : null,
    });
    return ledgerPage(c, o, { date, panel, picked: { id } });
  }),
);

closures.post(
  `${CLOSURE}/remove`,
  onClosure(async (c, o, closure) => {
    const { all } = await readForm(c, reopenForm);
    const date = dateOf(closure.startAt);
    const where = all ? `${closure.together} 面` : courtName(o, closure.courtId);
    await c.var.store.courtUses.reopen(o.tenant.id, closure, all, {
      actor: actorOf(c, "staff", o.userId),
      detail: placeText(where, closure),
    });
    return c.redirect(linkTo(c, o, "/schedule", { date, done: "reopened" }, date));
  }),
);

// ---------- 直す ----------

type Entry = NonNullable<Awaited<ReturnType<typeof open>>>;

/** 選んだ日とコート（1 面）を開く。courts は、台帳の行の面と、それを使うコート */
async function open(c: C, o: OpenedFacility, closure: Closure, sent: Values) {
  const kinds = shownKinds(o);
  const courts = ledgerCourts(o.facility.courts, kinds, [{ ...closure, closed: true }]);
  const court = courts.find(({ id, parts }) => id === sent["court"] && !parts);
  if (!court) return null;
  const { date, dateError } = dayOf(sent["date"], closure);
  return { ...(await readDay(c, o, date, (use) => use.id === closure.id)), dateError, court, courts, kinds };
}

/** 選んだ日時とコートと、動かせない理由 */
function resolve(entry: Entry, closure: Closure, sent: Values) {
  const time = readTime(sent);
  const to = { ...spanOf(entry.date, time), courtId: entry.court.id };
  const isFree = isUnmoved(closure, to) || canClose(entry, entry.court, time);
  return { time, to, errors: placeErrors(entry, sent, { time, isFree }) };
}

type Outcome = { errors?: FieldError[]; status?: 200 | 400; folded?: boolean };
function page(c: C, o: OpenedFacility, closure: Closure, entry: Entry, sent: Values, v: Outcome = {}) {
  const { time, to, errors: refused } = resolve(entry, closure, sent);
  const { errors = refused, status = 200, folded = false } = v;
  const { id } = closure;
  const { date, courts, court } = entry;
  const panel = moveClosurePanel({
    close: linkTo(c, o, `/closures/${id}`, {}, dateOf(closure.startAt)),
    action: linkTo(c, o, `/closures/${id}/edit`),
    before: placeLines(o, closure),
    after: refused.length ? null : placeLines(o, to),
    values: sent,
    errors,
    folded: folded && !errors.length,
    ...placeOf(entry, {
      own: closure,
      time,
      choices: courts.filter(({ parts }) => !parts),
      isFree: (other) => canClose(entry, other, time),
    }),
    together: closure.together,
  });
  return ledgerPage(c, o, { date, status, panel, picked: { id, time: { parts: [court.id], ...time } } });
}

/** 直したものを保存する。変わった所が無ければ（二重に送られたときも）、何もせずに休業を見せる */
async function save(c: C, o: OpenedFacility, closure: Closure, entry: Entry, sent: Values) {
  const { to, errors: refused } = resolve(entry, closure, sent);
  const v = checkValues(moveForm, sent);
  const errors = [...refused, ...(v.ok ? [] : v.errors)];
  if (!v.ok || errors.length) return page(c, o, closure, entry, sent, { errors, status: 400 });

  const { note } = v.data;
  const [from, after] = [closure, to].map((at) => placeText(courtName(o, at.courtId), at));
  const moved = from === after ? `${from}` : `${from} → ${after}`;
  // 理由は、変えたことだけを残す（お客さんのことを書くことがあるため）
  const detail = note === closure.note ? moved : `${moved}、理由`;
  const log = { actor: actorOf(c, "staff", o.userId), detail };
  const result =
    detail === from ? "changed" : await c.var.store.courtUses.move(o.tenant.id, closure.id, { ...to, note }, log);
  if (result === "gone") return c.notFound();
  if (result === "changed")
    return c.redirect(linkTo(c, o, `/closures/${closure.id}`, { done: "moved" }, dateOf(to.startAt)));
  const latest = await open(c, o, closure, sent);
  return latest ? page(c, o, closure, latest, sent, { errors: errorOn("start", TAKEN), status: 400 }) : c.notFound();
}

closures.get(
  `${CLOSURE}/edit`,
  onClosure(async (c, o, closure) => {
    const { startAt, endAt, courtId, note } = closure;
    const date = dateOf(startAt);
    const [start, end] = [startAt, endAt].map((at) => String(minutesOf(date, at)));
    const moved = movedTo(c);
    const values = { date, start: start ?? "", end: end ?? "", court: courtId, note, ...moved };
    const entry = await open(c, o, closure, values);
    return entry ? page(c, o, closure, entry, values, { folded: moved !== undefined }) : c.notFound();
  }),
);

closures.post(
  `${CLOSURE}/edit`,
  onClosure(async (c, o, closure) => {
    const sent = await sentValues(c);
    const entry = await open(c, o, closure, sent);
    if (!entry) return c.notFound();
    return sent["do"] === "save" ? save(c, o, closure, entry, sent) : page(c, o, closure, entry, sent);
  }),
);
