// スタッフが、イベントを直す（docs/booking-staff.md「イベント」）。毎週まとめて作ったものは、「この回から後」を選んで、まとめて直せる。
// 日時とコートの欄は place.ts、まとめて直すときの決まりは src/domain/event-series.ts
import { Hono } from "hono";
import { changedText, changesOf, placesAfter, planAfter, savedAs, seenOf } from "../../domain/event-series.ts";
import { contentChange, countError, type EventContent } from "../../domain/event.ts";
import { canChange, canMove, countText, isAccepting, leftOf } from "../../domain/event-status.ts";
import { dateOf, timeOf } from "../../domain/jst.ts";
import { periodParts, whenOf } from "../../domain/schedule.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { type Event, placeOf } from "../../http/events.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { checkForm } from "../../http/forms.ts";
import { eventLink, movedTo, onOpenEvent, onStaffEvent } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { whenText } from "../../http/views/whole.ts";
import { CHOICES, contentForm, contentValues, errorList, type Values } from "./forms.ts";
import { type Placed, placeChoices, placeFor, placeValues, readMove, refusalsOf } from "./place.ts";
import { openedOf } from "./roster.ts";
import { editAfterBody, scopeField } from "./series-views.ts";
import { dayOf, laterOf, titleOf } from "./series.ts";
import { editBody } from "./views.ts";

export const editEvent = new Hono<AppEnv>();
const EDIT = "/staff/t/:id/events/:eventId/edit";

const doneLink = (o: OpenedFacility, event: Event, done: string) => `${eventLink(o, event.id)}?done=${done}`;
const STALE = "見ている間に、内容か申し込みが変わりました。いまの内容を出したので、もう一度直してください。";

type Outcome = { values?: Values; errors?: FieldError[]; notice?: string; status?: 200 | 400 };
async function editPage(c: C, o: OpenedFacility, event: Event, v: Outcome) {
  const now = new Date();
  const later = await laterOf(c, o, event, now);
  const last = later?.at(-1);
  const isMovable = canMove(event, now);
  const filled = { values: v.values ?? { ...contentValues(event), ...placeValues(event) }, errors: v.errors ?? [] };
  const body = editBody({
    action: `${eventLink(o, event.id)}/edit`,
    back: eventLink(o, event.id),
    when: whenText(periodParts(event)),
    place: placeOf(event),
    choices: isMovable ? placeChoices(o, event) : null,
    version: String(event.version),
    notice: v.notice ?? null,
    scope:
      later && last
        ? scopeField(filled, {
            after: `この回から後の ${later.length} 回（${dayOf(last)}まで）`,
            canMove: isMovable,
          })
        : "",
    ...filled,
    ...CHOICES,
  });
  return render(c, "イベントを直す", body, { frame: tenantFrame(c, o), form: true, status: v.status ?? 400 });
}

/** 台帳でつかんで動かしたなら、動かした先を欄に入れて開く。そこに変えられなければ（過ぎた時刻など）、開いたときから知らせる */
editEvent.get(
  EDIT,
  onOpenEvent((c, o, event) => {
    const now = new Date();
    const values = { ...contentValues(event), ...placeValues(event, canMove(event, now) ? movedTo(c) : undefined) };
    const move = readMove(o, event, values, now);
    return editPage(c, o, event, { values, errors: move && !move.ok ? move.errors : [], status: 200 });
  }),
);

/** イベント（event）を、確かめた内容（data）と、動かす先（move。日時もコートも元のままなら null）に直した後 */
const editedOf = (event: Event, data: EventContent, move: Placed | null): Event => ({
  ...event,
  ...data,
  ...(move && {
    startAt: timeOf(move.when.date, move.when.start),
    endAt: timeOf(move.when.date, move.when.end),
    courtIds: move.chosen.map((court) => court.id),
    courts: move.chosen.map((court) => court.name),
  }),
});
/** 直して空くことを、待っている全員に知らせる文。空くのは、定員を増やしたときと、空きを残して締め切った後で、締め切りを延ばしたとき */
const openedBy = (c: C, o: OpenedFacility, before: Event, after: Event, now: Date) =>
  after.capacity > before.capacity || !isAccepting(before, now) ? openedOf(c, o, after, now) : null;
const refusedOn = (refusals: string[]) =>
  errorOn("courts", `コートに入れられないので、直していません。${refusals.join("")}`);

/** この回だけを、確かめた内容（after）で保存する。sent は、送られたままの値 */
async function save(c: C, o: OpenedFacility, event: Event, after: Event, move: Placed | null, sent: Values) {
  const now = new Date();
  const { events: store } = c.var.store;
  const log = { actor: staffActor(c, o), detail: contentChange(event, after) };
  const refusals = async () => (move ? refusalsOf(c, o, move, [move.when.date], event) : []);
  const refused = await refusals();
  const result = refused.length
    ? "taken"
    : await store.change(o.tenant.id, event, after, log, openedBy(c, o, event, after, now), now);
  if (result === "changed") {
    c.var.sendQueuedMails();
    return c.redirect(doneLink(o, event, "saved"));
  }
  if (result === "stale") {
    // 読んでから書き込むまでに、ほかの人が直したか、申し込みが入った
    const latest = await store.find(o.tenant.id, event.id);
    return latest ? editPage(c, o, latest, { notice: STALE }) : c.notFound();
  }
  // 空きを確かめた後に、ほかの人が入れたなら、もう一度確かめて、ふさがっている所を出す
  const errors = refusedOn(refused.length ? refused : await refusals());
  return editPage(c, o, event, { values: sent, errors });
}

/** 送られた値を、いまのイベントと比べたもの。after は、直した後（誤りがあれば null） */
function readEdit(o: OpenedFacility, event: Event, v: Awaited<ReturnType<typeof sentEdit>>, now: Date) {
  const move = readMove(o, event, v.sent, now);
  const errors = [
    ...(move && !move.ok ? move.errors : []),
    ...(v.ok ? errorList(countError(event.type, v.data, event.entered)) : v.errors),
  ];
  const place = move?.ok ? move : null;
  const after = v.ok && (place || !move) ? editedOf(event, v.data, place) : null;
  return {
    move: place,
    after,
    errors,
    /** 変わった所が無いか（二重に送られたときの、2 回めも） */
    isSame: after !== null && !move && !contentChange(event, after),
    // ほかの人が先に直したか、申し込みが入って動かせなくなっている
    isStale: v.sent["version"] !== String(event.version) || (move !== null && !canMove(event, now)),
  };
}
const sentEdit = (c: C) => checkForm(c, contentForm);

// ---------- 「この回から後」をまとめて直す ----------

const CHANGED =
  "見ている間に、回の内容か、申し込みか、コートの空きが変わりました。いまの内容を出したので、確かめて、もう一度押してください。";
const SAME =
  "変えた所がありません。「この回から後」には、この画面で変えた所だけが入ります。この回だけを先に直してあるときは、「次の回」を開いて、同じように直してください。";
const DATE_KEPT =
  "「この回から後」では、日付は変えられません。日付を変えるときは、「この回だけ」を選んで、1 回ずつ直してください。";

/** この回（event）を to に直すときに、後の回がどう変わるか。isMoving は、時間かコートを変えたか */
async function planOf(c: C, o: OpenedFacility, event: Event, { to, isMoving }: { to: Event; isMoving: boolean }) {
  const now = new Date();
  const { eventSeries, courtUses } = c.var.store;
  const weeks = await eventSeries.after(o.tenant.id, event.seriesId ?? "", event.startAt, now);
  const edited = { event, to, weeks };
  const places = placesAfter(edited);
  const courtIds = [...new Set(places.flatMap((place) => place.courtIds))];
  return planAfter(edited, {
    courts: placeFor(o).courts,
    all: o.facility.courts,
    uses: isMoving ? await courtUses.during(o.tenant.id, courtIds, places) : [],
    step: o.facility.step,
  });
}
type Plan = Awaited<ReturnType<typeof planOf>>;
/** 変えられない所があって、元のまま残すか */
const isKept = ({ kept }: Plan[number]) => kept.place !== null || kept.limit !== null;

/** 保存すると、空きのお知らせのメールが届く回（待っている人がいて、直した後に空く回） */
const mailedIn = (c: C, o: OpenedFacility, plan: Plan, now: Date) =>
  plan.filter(({ week, after }) => week.waiting && leftOf(after) > 0 && openedBy(c, o, week, after, now));

/** 保存する前に、変わる回と、変わらない所がある回と、空きのお知らせのメールが届く回の数を見せる */
async function planPage(
  c: C,
  o: OpenedFacility,
  event: Event,
  v: { to: Event; plan: Plan; mailed: Plan; sent: Values },
) {
  const { sent } = v;
  const rowOf = (planned: Plan[number]) => {
    const rest = planned.isChanged ? "ほかの所は変わります。" : "";
    const reasons = [planned.kept.place, planned.kept.limit, rest];
    const same = planned.isChanged ? "" : "もう、同じ内容になっています。";
    const count = `申し込み ${countText(planned.after)}`;
    const notes = [count, ...(isKept(planned) ? reasons : [same]), planned.now];
    return { title: titleOf(planned.after), notes: notes.flatMap((text) => text || []) };
  };
  const back = eventLink(o, event.id);
  const body = editAfterBody({
    action: `${back}/edit`,
    back,
    notice: sent["seen"] ? CHANGED : null,
    changes: changesOf(event, v.to).map(({ label, from, to }) => ({
      label,
      text: from || to ? `${from} → ${to}` : "書き直した説明にします。",
    })),
    kept: v.plan.filter((planned) => isKept(planned) || !planned.isChanged).map(rowOf),
    changing: v.plan.filter((planned) => !isKept(planned) && planned.isChanged).map(rowOf),
    count: v.plan.filter(({ isChanged }) => isChanged).length,
    mail: v.mailed.length ? `待っている人がいる ${v.mailed.length} 回では、空きのお知らせのメールが届きます。` : "",
    hidden: Object.fromEntries(Object.entries(sent).filter(([name]) => name !== "seen" && name !== "do")),
    seen: await seenOf(v.plan, v.mailed),
  });
  const status = sent["seen"] ? 400 : 200;
  return render(c, "この回から後を直す", body, { frame: tenantFrame(c, o), status });
}

/**
 * 見せたとおりの plan で、まとめて保存する。書けたら true。変わらない回も渡して、見たままかを確かめる。待っている人は、空きを知らせる回だけ
 * 確かめる
 */
async function saveAfter(c: C, o: OpenedFacility, event: Event, v: { to: Event; plan: Plan; now: Date }) {
  const weeks = v.plan.map(({ week, after, isChanged }) => {
    const opened = openedBy(c, o, week, after, v.now);
    return { ...after, isChanged, opened, waiters: opened && week.waiters };
  });
  const log = { actor: staffActor(c, o), detail: changedText(v.plan, event, v.to) };
  const result = await c.var.store.events.changeAfter(o.tenant.id, event.id, weeks, log, v.now);
  if (result === "changed") c.var.sendQueuedMails();
  return result === "changed";
}

/**
 * 見せた結果（seen）のとおりに、もう保存してあるか（savedAs）。この回を後の時刻に動かした後でも、同じ日のほかの回を見落とさないように、その日の
 * はじめから読む
 */
async function savedBefore(c: C, o: OpenedFacility, event: Event, seen: string, now: Date) {
  const from = timeOf(dateOf(event.startAt), 0);
  return savedAs(seen, await c.var.store.eventSeries.after(o.tenant.id, event.seriesId ?? "", from, now));
}

/** まとめて直す前に、この回を確かめる。直した後（to）か、直す画面に戻って出すもの（outcome） */
async function checkOwn(
  c: C,
  o: OpenedFacility,
  event: Event,
  { sent, ...read }: ReturnType<typeof readEdit> & { sent: Values },
): Promise<{ to: Event } | { to: null; outcome: Outcome }> {
  const backTo = (outcome: Outcome) => ({ to: null, outcome });
  // 直す画面に戻ることと、入力の誤りより先に知らせる（いまの版が付くと、次に保存したときに、ほかの人の直しを消してしまうため）
  if (read.isStale) return backTo({ notice: STALE });
  if (sent["do"] === "back") return backTo({ values: sent, status: 200 });
  if (read.isSame) return backTo({ values: sent, errors: errorOn("scope", SAME) });

  const { date } = whenOf(event);
  const isDateMoved = sent["date"] !== undefined && sent["date"] !== date;
  const errors = isDateMoved
    ? [...errorOn("date", DATE_KEPT), ...read.errors.filter(({ field }) => field !== "date")]
    : read.errors;
  if (!read.after || errors.length) return backTo({ values: sent, errors });
  const refusals = read.move ? await refusalsOf(c, o, read.move, [date], event) : [];
  return refusals.length ? backTo({ values: sent, errors: refusedOn(refusals) }) : { to: read.after };
}

/**
 * この回から後を、まとめて直す。はじめは、変わる回を見せるだけで、見せたとおりのまま、もう一度送られたら保存する。canWrite は、書けなかった
 * 後に、いまの内容を見せ直すだけのときに false
 */
async function editAfter(
  c: C,
  o: OpenedFacility,
  event: Event,
  v: Awaited<ReturnType<typeof sentEdit>>,
  canWrite = true,
): Promise<Response> {
  const now = new Date();
  if (!canChange(event, now)) return c.redirect(doneLink(o, event, "series-stopped"));
  const { sent } = v;
  const read = readEdit(o, event, v, now);
  // 二重に送られたときの 2 回め
  const saved = read.isSame && sent["seen"] ? await savedBefore(c, o, event, sent["seen"], now) : null;
  if (saved) return c.redirect(doneLink(o, event, `series-${saved}`));
  const own = await checkOwn(c, o, event, { ...read, sent });
  if (!own.to) return editPage(c, o, event, own.outcome);

  const { to } = own;
  const plan = await planOf(c, o, event, { to, isMoving: read.move !== null });
  const mailed = mailedIn(c, o, plan, now);
  const isAsSeen = canWrite && sent["seen"] === (await seenOf(plan, mailed));
  if (!isAsSeen) return planPage(c, o, event, { to, plan, mailed, sent });
  if (await saveAfter(c, o, event, { to, plan, now }))
    return c.redirect(doneLink(o, event, plan.some(isKept) ? "series-partly" : "series-saved"));
  const latest = await c.var.store.events.find(o.tenant.id, event.id);
  return latest ? editAfter(c, o, latest, v, false) : c.notFound();
}

editEvent.post(
  EDIT,
  onStaffEvent(async (c, o, event) => {
    const now = new Date();
    const v = await sentEdit(c);
    if (event.seriesId && v.sent["scope"] === "after") return editAfter(c, o, event, v);
    if (!canChange(event, now)) return c.redirect(eventLink(o, event.id));
    const { move, after, errors, isSame, isStale } = readEdit(o, event, v, now);
    if (isSame) return c.redirect(doneLink(o, event, "saved"));
    // 入力の誤りより先に知らせる（誤りを直してもう一度送ると、その人の直しを消してしまうため）
    if (isStale) return editPage(c, o, event, { notice: STALE });
    if (!after || errors.length) return editPage(c, o, event, { values: v.sent, errors });
    return save(c, o, event, after, move, v.sent);
  }),
);
