// 台帳の休業を、1 面ずつ見る・直す・やめる・複製する（docs/booking-staff.md「台帳」）。入れる所は new.ts。
// 直す画面の動きは、予約（edit.ts）と同じ
import { Hono } from "hono";
import { dateOf, minutesOf } from "../../domain/jst.ts";
import { canClose, ledgerCourts } from "../../domain/ledger.ts";
import { periodParts, placeText } from "../../domain/schedule.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { errorOn, type FieldError, pageError } from "../../http/fields.ts";
import { checkValues, sentValues } from "../../http/forms.ts";
import { askedDate, courtName, movedTo, opened, shownKinds } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { whenText } from "../../http/views/whole.ts";
import { datesOf, dayOf, isUnmoved, placeErrors, placeLines, placeOf } from "./change.ts";
import { readDay, readTime, spanOf, TAKEN, type Values } from "./entry.ts";
import { moveForm } from "./forms.ts";
import { copyPage } from "./new.ts";
import { closureLink, ledgerPage, linkTo, noticeOf } from "./page.ts";
import { closurePanel, moveClosurePanel } from "./views.ts";

export const closures = new Hono<AppEnv>();

const CLOSURE = "/staff/t/:id/closures/:useId";
const STALE = "ほかの人が、この休業を先に直しました。いまの内容を出したので、もう一度直してください。";
const CHANGED = "ほかの人が、この休業を先に変えました。いまの内容を確かめて、もう一度押してください。";
type Closure = NonNullable<Awaited<ReturnType<C["var"]["store"]["courtUses"]["closure"]>>>;
/** 画面を開いたときの中身。押すまでに、ほかの人が直していないかを見分ける */
const seen = ({ courtId, startAt, endAt, note }: Closure) => JSON.stringify([courtId, startAt, endAt, note]);

type Run = (c: C, o: OpenedFacility, closure: Closure) => Response | Promise<Response>;
/** URL の休業を開いて、run に進む。ほかの施設の休業と、無い休業は 404（見る画面と直す画面は toTable） */
const onClosure = (
  run: Run,
  onMissing: (c: C, o: OpenedFacility) => Response | Promise<Response> = (c) => c.notFound(),
) =>
  opened(async (c, o) => {
    const closure = await c.var.store.courtUses.closure(o.tenant.id, c.req.param("useId") ?? "");
    return closure ? run(c, o, closure) : onMissing(c, o);
  });
/**
 * 台帳の、date の入る週の表へ移り、done の知らせ（page.ts の DONE_NOTICES）を出す。知らせは表の上に出るので、その日の所ではなく、画面の
 * 一番上へ移る。#top と書くのは、# が無いと、ブラウザが、元の URL（closureLink）の #d-日付 を引き継ぐため
 */
const toNotice = (c: C, o: OpenedFacility, date: string, done: "gone" | "reopened") =>
  c.redirect(`${linkTo(c, o, "/schedule", { date, done })}#top`);
/** もう無い休業だと知らせて、sent の日の台帳の表へ移る */
const goneFrom = (c: C, o: OpenedFacility, sent: string) => toNotice(c, o, askedDate(sent), "gone");
/**
 * 休業を見る画面か、直す画面を開いている間に、ほかの人がその休業をやめたとき。読み直しても、1 分ごとの取り直し（schedule.client.js）でも、
 * 直したものを送っても、URL の日付（closureLink）の表へ移る。日付が無ければ、どの日の表を出すか分からないので、404
 */
function toTable(c: C, o: OpenedFacility) {
  const sent = c.req.query("date");
  return sent ? goneFrom(c, o, sent) : c.notFound();
}

// ---------- 見る・やめる ----------

/**
 * やめる面の選び方。together は、まとめてやめる面の数（この面だけなら 0）。value は、ボタンの値。見ていた中身と面の数も入れ、
 * ほかの人が先に変えていたら、合わなくなるようにする
 */
const removals = (closure: Closure) => {
  const { together } = closure;
  const all = { together, label: `同じ時間の ${together} 面の休業をやめる`, value: `${together} ${seen(closure)}` };
  return [{ together: 0, label: "この休業をやめる", value: seen(closure) }, ...(together > 1 ? [all] : [])];
};

function closurePage(c: C, o: OpenedFacility, closure: Closure, error: string | null = null) {
  const { id, courtId, startAt, note } = closure;
  const date = dateOf(startAt);
  const panel = closurePanel({
    close: linkTo(c, o, "/schedule", { date }, date),
    notice: noticeOf(c),
    error,
    facts: [
      { label: "日時", value: whenText(periodParts(closure)) },
      { label: "コート", value: courtName(o, courtId) },
      ...(note ? [{ label: "理由", value: note }] : []),
    ],
    edit: linkTo(c, o, `/closures/${id}/edit`, { date }),
    copy: linkTo(c, o, `/closures/${id}/copy`),
    action: linkTo(c, o, `/closures/${id}/remove`, { date }),
    removals: removals(closure),
  });
  return ledgerPage(c, o, { date, panel, picked: { id }, status: error ? 400 : 200 });
}
closures.get(
  CLOSURE,
  onClosure((c, o, closure) => closurePage(c, o, closure), toTable),
);
closures.get(
  `${CLOSURE}/copy`,
  onClosure((c, o, closure) => copyPage(c, o, closure, { note: closure.note }, { closing: true })),
);

/** 見ていた中身のままならやめる。ほかの人が先に変えていたら、いまの内容を出し直す。sent は、押したボタンの値 */
async function reopen(c: C, o: OpenedFacility, closure: Closure, sent: string | undefined): Promise<Response> {
  const chosen = removals(closure).find(({ value }) => value === sent);
  if (!chosen) return closurePage(c, o, closure, CHANGED);
  const { courtUses } = c.var.store;
  const date = dateOf(closure.startAt);
  const where = chosen.together ? `${chosen.together} 面` : courtName(o, closure.courtId);
  const log = { actor: staffActor(c, o), detail: placeText(where, closure) };
  if (await courtUses.reopen(o.tenant.id, closure, chosen.together, log)) return toNotice(c, o, date, "reopened");
  // 読んでから書き込むまでに、ほかの人が変えた
  const latest = await courtUses.closure(o.tenant.id, closure.id);
  return latest ? reopen(c, o, latest, sent) : c.notFound();
}
// 確かめ直しを出した画面（400）を、開き直したときと、1 分ごとに取り直すとき（schedule.client.js）。何もやめない
closures.get(
  `${CLOSURE}/remove`,
  onClosure((c, o, { id, startAt }) => c.redirect(closureLink(c, o, id, dateOf(startAt))), toTable),
);
closures.post(
  `${CLOSURE}/remove`,
  onClosure(async (c, o, closure) => reopen(c, o, closure, (await sentValues(c))["remove"])),
);

// ---------- 直す ----------

type Entry = NonNullable<Awaited<ReturnType<typeof open>>>;

/** 選んだ日とコート（1 面）を開く。courts は、台帳の行の面と、それを使うコート */
async function open(c: C, o: OpenedFacility, closure: Closure, sent: Values) {
  const kinds = shownKinds(o);
  const courts = ledgerCourts(o.facility.courts, kinds, [{ ...closure, closed: true }]);
  const court = courts.find(({ id, parts }) => id === sent["court"] && !parts);
  if (!court) return null;
  const { date, dateError } = dayOf(sent["date"], closure.startAt);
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
    close: closureLink(c, o, id, dateOf(closure.startAt)),
    action: linkTo(c, o, `/closures/${id}/edit`, { date: dateOf(closure.startAt) }),
    before: placeLines(o, closure),
    after: refused.length ? null : placeLines(o, to),
    values: sent,
    errors,
    folded: folded && !errors.length,
    dates: datesOf(closure.startAt),
    place: placeOf(entry, {
      time,
      choices: courts.filter(({ parts }) => !parts),
      isFree: (other) => canClose(entry, other, time),
    }),
    together: closure.together,
  });
  return ledgerPage(c, o, { date, status, panel, picked: { id, time: { parts: [court.id], ...time } } });
}

/** いまの休業か、表で動かした先（moved）を入れた画面 */
async function current(c: C, o: OpenedFacility, closure: Closure, v: Outcome & { moved?: Values }) {
  const { startAt, endAt, courtId, note } = closure;
  const date = dateOf(startAt);
  const [start = "", end = ""] = [startAt, endAt].map((at) => String(minutesOf(date, at)));
  const values = { date, start, end, court: courtId, note, seen: seen(closure), ...v.moved };
  const entry = await open(c, o, closure, values);
  return entry ? page(c, o, closure, entry, values, v) : c.notFound();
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
  const saved = () => c.redirect(closureLink(c, o, closure.id, dateOf(to.startAt), { done: "moved" }));
  if (detail === from) return saved();
  const stale = { errors: pageError(STALE), status: 400 } as const;
  if (sent["seen"] !== seen(closure)) return current(c, o, closure, stale);

  const { courtUses } = c.var.store;
  const log = { actor: staffActor(c, o), detail };
  const result = await courtUses.move(o.tenant.id, closure, { ...to, note }, log);
  if (result === "changed") return saved();
  const latest = await courtUses.closure(o.tenant.id, closure.id);
  if (!latest) return goneFrom(c, o, dateOf(closure.startAt));
  if (result === "stale") return current(c, o, latest, stale);
  const again = await open(c, o, latest, sent);
  return again ? page(c, o, latest, again, sent, { errors: errorOn("start", TAKEN), status: 400 }) : c.notFound();
}

closures.get(
  `${CLOSURE}/edit`,
  onClosure((c, o, closure) => {
    const moved = movedTo(c);
    return current(c, o, closure, moved ? { moved, folded: true } : {});
  }, toTable),
);

closures.post(
  `${CLOSURE}/edit`,
  onClosure(async (c, o, closure) => {
    const sent = await sentValues(c);
    const entry = await open(c, o, closure, sent);
    if (!entry) return c.notFound();
    return sent["do"] === "save" ? save(c, o, closure, entry, sent) : page(c, o, closure, entry, sent);
  }, toTable),
);
