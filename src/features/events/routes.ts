// スタッフが、イベントを見る・直す・中止する（docs/booking-staff.md「イベント」）。外部スタッフは、見るだけ。作る・複製する所は new.ts、1 週間分を
// まとめて複製する所は week.ts
import { Hono } from "hono";
import { eventCanceledMail } from "../../domain/booking-mail.ts";
import { priceLines } from "../../domain/court-rate.ts";
import { contentChange, countError, EVENT_TYPES, type EventContent } from "../../domain/event.ts";
import { canChange, canMove, countText, isAccepting, isDecided, statusText } from "../../domain/event-status.ts";
import { signsOf } from "../../domain/event-signs.ts";
import { timeOf } from "../../domain/jst.ts";
import { periodParts, placeText } from "../../domain/schedule.ts";
import { isInsider } from "../../domain/tenant.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { type Event, factsOf, lastTime, placeOf, waitingText } from "../../http/events.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { checkForm, pageOf, sentValues } from "../../http/forms.ts";
import { eventLink, movedTo, onOpenEvent, onViewedEvent, opened, shownKinds, viewed } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { confirmBody } from "../../http/views/pages.ts";
import { whenText } from "../../http/views/whole.ts";
import { CHOICES, contentForm, contentValues, errorList, type Values } from "./forms.ts";
import { endedBody, eventsBody } from "./list-views.ts";
import { newEntry } from "./new-entry.ts";
import { newEvent } from "./new.ts";
import { type Placed, placeChoices, placeValues, readMove, refusalsOf } from "./place.ts";
import { openedOf, peopleOf, roster } from "./roster.ts";
import { editBody, eventBody } from "./views.ts";
import { weekCopy } from "./week.ts";

export const events = new Hono<AppEnv>();
// week のパスは、1 つのイベント（EVENT）のパスの形にも当たるので、先に置く
events.route("/", weekCopy);
events.route("/", newEvent);
events.route("/", newEntry);
events.route("/", roster);

const PATH = "/staff/t/:id/events";
const DONE_NOTICES = new Map([
  ["created", "イベントを作りました。"],
  ["weekly", "毎週のイベントを作りました。1 回ずつ直したり、中止したりできます。"],
  ["saved", "保存しました。"],
  ["canceled", "イベントを中止しました。コートは空きました。"],
  ["entry-canceled", "申し込みを取り消しました。"],
  ["entry-added", "申し込みを足しました。"],
  ["entry-exists", "この人の申し込みは、もう入っています。"],
]);
const noticeOf = (c: C) => DONE_NOTICES.get(c.req.query("done") ?? "") ?? null;

function rowOf(o: OpenedFacility, event: Event, now: Date) {
  const { id, name, minimum, showName } = event;
  const href = eventLink(o, id);
  return {
    id,
    href,
    copy: isInsider(o.role) ? `${href}/copy` : null,
    ...periodParts(event),
    name,
    place: placeOf(event),
    count: `${countText(event)}${minimum === null ? "" : `（最少 ${minimum}）`}`,
    status: statusText(event, now),
    waiting: waitingText(event, now),
    hidden: !showName,
  };
}

events.get(
  PATH,
  viewed(async (c, o) => {
    const now = new Date();
    const found = await c.var.store.events.between(o.tenant.id, now, lastTime(now));
    const top = `/staff/t/${o.tenant.id}`;
    const body = eventsBody({
      links: isInsider(o.role)
        ? { create: `${top}/events/recent`, week: `${top}/events/week`, ended: `${top}/events/ended` }
        : null,
      ledger: `${top}/schedule`,
      notice: noticeOf(c),
      rows: found.map((event) => rowOf(o, event, now)),
    });
    return render(c, "イベント", body, { frame: tenantFrame(c, o), wide: true });
  }),
);

/** 終わったイベント（EVENT のルートより前に置く） */
events.get(
  `${PATH}/ended`,
  opened(async (c, o) => {
    const now = new Date();
    const page = pageOf(c);
    const { entries, hasNext } = await c.var.store.events.ended(o.tenant.id, now, page);
    const list = `/staff/t/${o.tenant.id}/events`;
    const body = endedBody({
      rows: entries.map((event) => rowOf(o, event, now)),
      newer: page > 1 ? `${list}/ended?page=${page - 1}` : null,
      older: hasNext ? `${list}/ended?page=${page + 1}` : null,
      back: list,
    });
    return render(c, "終わったイベント", body, { frame: tenantFrame(c, o), wide: true });
  }),
);

// ---------- 1 つのイベント ----------

const EVENT = `${PATH}/:eventId`;

/** イベントの内容。外部スタッフには、直す・複製する・中止するボタンと、申し込んだ人と待っている人を出さない */
events.get(
  EVENT,
  onViewedEvent(async (c, o, event) => {
    const { id, type, name, about, prices, showName } = event;
    const { slug, publishedAt } = o.facility;
    const now = new Date();
    const shown = showName ? "出す" : "出さない（下のアドレスを知っている人だけが開けます）";
    const inside = isInsider(o.role);
    const body = eventBody({
      name,
      status: statusText(event, now),
      notice: noticeOf(c),
      signs: signsOf(event),
      facts: [...factsOf(event, now), { label: "スケジュール表とイベントの一覧", value: shown }],
      unit: `1 ${EVENT_TYPES[type].unit}`,
      prices: priceLines(prices, shownKinds(o)),
      about,
      publicUrl: publishedAt ? `${c.env.config.baseUrl}/f/${slug}/events/${id}` : null,
      path: inside ? eventLink(o, id) : null,
      canChange: canChange(event, now),
      people: inside ? await peopleOf(c, o, event, now) : null,
      back: `/staff/t/${o.tenant.id}/events`,
    });
    return render(c, name, body, { frame: tenantFrame(c, o) });
  }),
);

const savedLink = (o: OpenedFacility, event: Event) => `${eventLink(o, event.id)}?done=saved`;
const STALE = "見ている間に、内容か申し込みが変わりました。いまの内容を出したので、もう一度直してください。";

type Outcome = { values?: Values; errors?: FieldError[]; notice?: string; status?: 200 | 400 };
function editPage(c: C, o: OpenedFacility, event: Event, v: Outcome) {
  const body = editBody({
    action: `${eventLink(o, event.id)}/edit`,
    back: eventLink(o, event.id),
    when: whenText(periodParts(event)),
    place: placeOf(event),
    choices: canMove(event, new Date()) ? placeChoices(o, event) : null,
    version: String(event.version),
    notice: v.notice ?? null,
    values: v.values ?? { ...contentValues(event), ...placeValues(event) },
    errors: v.errors ?? [],
    ...CHOICES,
  });
  return render(c, "イベントを直す", body, { frame: tenantFrame(c, o), form: true, status: v.status ?? 400 });
}

/** 台帳でつかんで動かしたなら、動かした先を欄に入れて開く。そこに変えられなければ（過ぎた時刻など）、開いたときから知らせる */
events.get(
  `${EVENT}/edit`,
  onOpenEvent((c, o, event) => {
    const now = new Date();
    const values = { ...contentValues(event), ...placeValues(event, canMove(event, now) ? movedTo(c) : undefined) };
    const move = readMove(o, event, values, now);
    return editPage(c, o, event, { values, errors: move && !move.ok ? move.errors : [], status: 200 });
  }),
);

/** 確かめた内容（data）と、動かす先（move。日時もコートも元のままなら null）を保存する。sent は、送られたままの値 */
async function save(c: C, o: OpenedFacility, event: Event, data: EventContent, move: Placed | null, sent: Values) {
  const now = new Date();
  const { events: store } = c.var.store;
  const to = move && {
    startAt: timeOf(move.when.date, move.when.start),
    endAt: timeOf(move.when.date, move.when.end),
    courtIds: move.chosen.map((court) => court.id),
    courts: move.chosen.map((court) => court.name),
  };
  const after = { ...event, ...data, ...to };
  // 空くのは、定員を増やしたときと、空きを残して締め切った後で、締め切りを延ばしたとき
  const isOpened = after.capacity > event.capacity || !isAccepting(event, now);
  const opened = isOpened ? openedOf(c, o, after, now) : null;
  const log = { actor: staffActor(c, o), detail: contentChange(event, after) };

  const refusals = async () => (move ? refusalsOf(c, o, move, [move.when.date], event) : []);
  const refused = await refusals();
  const result = refused.length ? "taken" : await store.change(o.tenant.id, event, after, log, opened, now);
  if (result === "changed") {
    c.var.sendQueuedMails();
    return c.redirect(savedLink(o, event));
  }
  if (result === "stale") {
    // 読んでから書き込むまでに、ほかの人が直したか、申し込みが入った
    const latest = await store.find(o.tenant.id, event.id);
    return latest ? editPage(c, o, latest, { notice: STALE }) : c.notFound();
  }
  // 空きを確かめた後に、ほかの人が入れたなら、もう一度確かめて、ふさがっている所を出す
  const latest = refused.length ? refused : await refusals();
  const errors = errorOn("courts", `コートに入れられないので、直していません。${latest.join("")}`);
  return editPage(c, o, event, { values: sent, errors });
}

events.post(
  `${EVENT}/edit`,
  onOpenEvent(async (c, o, event) => {
    const now = new Date();
    const v = await checkForm(c, contentForm);
    const { sent } = v;
    const move = readMove(o, event, sent, now);
    // 変わった所が無い（二重に送られたときも、2 回めはここに来る）
    if (v.ok && !move && !contentChange(event, { ...event, ...v.data })) return c.redirect(savedLink(o, event));
    // ほかの人が先に直したか、申し込みが入って動かせなくなっていたら、入力の誤りより先に知らせる（誤りを直してもう一度送ると、その人の
    // 直しを消してしまうため）
    const isStale = sent["version"] !== String(event.version) || (move && !canMove(event, now));
    if (isStale) return editPage(c, o, event, { notice: STALE });
    const errors = [
      ...(move && !move.ok ? move.errors : []),
      ...(v.ok ? errorList(countError(event.type, v.data, event.entered)) : v.errors),
    ];
    if (!v.ok || (move && !move.ok) || errors.length) return editPage(c, o, event, { values: sent, errors });
    return save(c, o, event, v.data, move, sent);
  }),
);

const CHANGED =
  "見ている間に、内容か日時が変わったか、開催が決まりました。確かめて、もう一度「中止する」を押してください。";
/** 中止を確かめる画面で見せたもの。申し込みが入って開催が決まっても、版は変わらないので、決まったかも入れる */
const shownOf = (event: Event) => `${event.version}${isDecided(event) ? "-decided" : ""}`;
async function cancelPage(c: C, o: OpenedFacility, event: Event, notice: string | null = null) {
  const path = eventLink(o, event.id);
  const entries = await c.var.store.entries.ofEvent(o.tenant.id, event.id);
  const unreachable = entries.filter(({ status, email, name }) => status !== "canceled" && email === null && name);
  const body = confirmBody({
    heading: `「${event.name}」を中止しますか？`,
    notice,
    lines: [
      whenText(periodParts(event)),
      placeOf(event),
      ...(isDecided(event) ? ["開催決定と出している回です。"] : []),
      `中止すると、申し込んだ全員${waitingText(event, new Date()) && "と、待っている全員"}にメールが届き、キャンセル料は 0円になります。`,
      ...(unreachable.length
        ? [
            `メールアドレスの無い ${unreachable.length} 件には、届きません。中止した後の画面に、電話番号の一覧を出します。`,
          ]
        : []),
      "コートが空き、お客さんのページに「中止」と出ます。元には戻せません。",
    ],
    action: `${path}/cancel`,
    button: "中止する",
    version: shownOf(event),
    danger: true,
    back: path,
  });
  return render(c, "イベントを中止する", body, { frame: tenantFrame(c, o), status: notice ? 400 : 200 });
}
events.get(
  `${EVENT}/cancel`,
  onOpenEvent((c, o, event) => cancelPage(c, o, event)),
);

/**
 * 見せたもののままなら中止する。ほかの人が先に直したか（日時かコートも変えられる）、「開催決定」と見せないうちに開催が決まったら、いまの
 * 内容を確かめ直してもらう
 */
events.post(
  `${EVENT}/cancel`,
  onOpenEvent(async (c, o, event) => {
    if ((await sentValues(c))["version"] !== shownOf(event)) return cancelPage(c, o, event, CHANGED);
    const { events: store } = c.var.store;
    const log = { actor: staffActor(c, o), detail: placeText(event.courts.join("・"), event) };
    const place = { facility: o.tenant.name, phone: o.facility.phone, event: event.name };
    const noticeTo = (to: "entered" | "waiting") => eventCanceledMail(c.env.config, place, event, to);
    const now = new Date();
    const notices = { entered: noticeTo("entered"), waiting: isAccepting(event, now) ? noticeTo("waiting") : null };
    if (await store.cancel(o.tenant.id, event, log, notices, now)) c.var.sendQueuedMails();
    else {
      // 読んでから書き込むまでに、ほかの人が直したか、開催が決まったか、中止した
      const latest = await store.find(o.tenant.id, event.id);
      if (latest && !latest.canceledAt) return cancelPage(c, o, latest, CHANGED);
    }
    return c.redirect(`${eventLink(o, event.id)}?done=canceled`);
  }),
);
