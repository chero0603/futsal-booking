// スタッフが、イベントを見る・直す・中止する（docs/booking.md「イベント」）。外部スタッフは、見るだけ。作る所は new.ts
import { Hono } from "hono";
import { eventCanceledMail } from "../../domain/booking-mail.ts";
import { priceLines } from "../../domain/court-rate.ts";
import { contentChange, countError, EVENT_TYPES } from "../../domain/event.ts";
import { canChange, countText, isAccepting, statusText } from "../../domain/event-status.ts";
import { periodParts, periodText, placeText } from "../../domain/schedule.ts";
import { isInsider } from "../../domain/tenant.ts";
import { actorOf } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { type Event, factsOf, lastTime, placeOf, waitingText } from "../../http/events.ts";
import type { FieldError } from "../../http/fields.ts";
import { checkForm } from "../../http/forms.ts";
import { eventLink, onStaffEvent, onViewedEvent, shownKinds, viewed } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { confirmBody } from "../../http/views/pages.ts";
import { contentForm, DEADLINES, errorList } from "./forms.ts";
import { newEvent } from "./new.ts";
import { openedOf, peopleOf, roster } from "./roster.ts";
import { editBody, eventBody, eventsBody } from "./views.ts";

export const events = new Hono<AppEnv>();
events.route("/", newEvent);
events.route("/", roster);

const PATH = "/staff/t/:id/events";
const DONE_NOTICES = new Map([
  ["created", "イベントを作りました。"],
  ["weekly", "毎週のイベントを作りました。1 回ずつ直したり、中止したりできます。"],
  ["saved", "保存しました。"],
  ["canceled", "イベントを中止しました。コートは空きました。"],
  ["entry-canceled", "申し込みを取り消しました。"],
]);
const noticeOf = (c: C) => DONE_NOTICES.get(c.req.query("done") ?? "") ?? null;

function rowOf(o: OpenedFacility, event: Event, now: Date) {
  const { id, name, minimum, showName } = event;
  return {
    href: eventLink(o, id),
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
      create: isInsider(o.role) ? `${top}/events/new` : null,
      ledger: `${top}/schedule`,
      notice: noticeOf(c),
      rows: found.map((event) => rowOf(o, event, now)),
    });
    return render(c, "イベント", body, { frame: tenantFrame(c, o), wide: true });
  }),
);

// ---------- 1 つのイベント ----------

const EVENT = `${PATH}/:eventId`;

/** 直すか、中止する。中止したイベントと、終わったイベントなら、何もせずに、その内容を見せる */
const onOpenEvent = (run: (c: C, o: OpenedFacility, event: Event) => Response | Promise<Response>) =>
  onStaffEvent((c, o, event) => (canChange(event, new Date()) ? run(c, o, event) : c.redirect(eventLink(o, event.id))));

/** イベントの内容。外部スタッフには、直すボタンと中止するボタンと、申し込んだ人と待っている人を出さない */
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
      facts: [...factsOf(event, now), { label: "スケジュール表とイベントの一覧", value: shown }],
      unit: `1 ${EVENT_TYPES[type].unit}`,
      prices: priceLines(prices, shownKinds(o)),
      about,
      publicUrl: publishedAt ? `${c.env.config.baseUrl}/f/${slug}/events/${id}` : null,
      path: inside && canChange(event, now) ? eventLink(o, id) : null,
      people: inside ? await peopleOf(c, o, event, now) : null,
      back: `/staff/t/${o.tenant.id}/events`,
    });
    return render(c, name, body, { frame: tenantFrame(c, o) });
  }),
);

const STALE = "見ている間に、内容か申し込みが変わりました。いまの内容を出したので、もう一度直してください。";

type Outcome = { values?: Record<string, string>; errors?: FieldError[]; notice?: string };
function editPage(c: C, o: OpenedFacility, event: Event, v: Outcome = {}) {
  const { id, name, about, capacity, minimum, closeHours, showName, version } = event;
  const { errors = [], notice = null } = v;
  const current = {
    name,
    about,
    capacity: String(capacity),
    minimum: String(minimum ?? ""),
    closeHours: String(closeHours),
    showName: showName ? "1" : "",
  };
  const body = editBody({
    action: `${eventLink(o, id)}/edit`,
    back: eventLink(o, id),
    when: periodText(event),
    place: placeOf(event),
    version: String(version),
    notice,
    values: v.values ?? current,
    errors,
    deadlines: DEADLINES,
  });
  const status = errors.length || notice ? 400 : 200;
  return render(c, "イベントを直す", body, { frame: tenantFrame(c, o), form: true, status });
}

events.get(
  `${EVENT}/edit`,
  onOpenEvent((c, o, event) => editPage(c, o, event)),
);

events.post(
  `${EVENT}/edit`,
  onOpenEvent(async (c, o, event) => {
    const { id, type, entered, version } = event;
    const v = await checkForm(c, contentForm);
    const saved = `${eventLink(o, id)}?done=saved`;
    // 変わった所が無い（二重に送られたときも、2 回めはここに来る）
    if (v.ok && !contentChange(event, v.data)) return c.redirect(saved);
    // ほかの人が先に直していたら、入力の誤りより先に知らせる（誤りを直してもう一度送ると、その人の直しを消してしまうため）
    if (v.sent["version"] !== String(version)) return editPage(c, o, event, { notice: STALE });
    const errors = v.ok ? errorList(countError(type, v.data, entered)) : v.errors;
    if (!v.ok || errors.length) return editPage(c, o, event, { values: v.sent, errors });

    const now = new Date();
    const after = { ...event, ...v.data };
    // 空くのは、定員を増やしたときと、空きを残して締め切った後で、締め切りを延ばしたとき
    const isOpened = after.capacity > event.capacity || !isAccepting(event, now);
    const opened = isOpened ? openedOf(c, o, after, now) : null;
    const log = { actor: actorOf(c, "staff", o.userId), detail: contentChange(event, v.data) };
    if (await c.var.store.events.change(o.tenant.id, { id, version }, v.data, log, opened, now)) {
      c.var.sendQueuedMails();
      return c.redirect(saved);
    }
    // 読んでから書き込むまでに、ほかの人が直したか、申し込みが入った
    const latest = await c.var.store.events.find(o.tenant.id, id);
    return latest ? editPage(c, o, latest, { notice: STALE }) : c.notFound();
  }),
);

events.get(
  `${EVENT}/cancel`,
  onOpenEvent((c, o, event) => {
    const path = eventLink(o, event.id);
    const body = confirmBody({
      heading: `「${event.name}」を中止しますか？`,
      lines: [
        periodText(event),
        placeOf(event),
        `中止すると、申し込んだ全員${waitingText(event, new Date()) && "と、待っている全員"}にメールが届き、キャンセル料は 0円になります。`,
        "コートが空き、お客さんのページに「中止」と出ます。元には戻せません。",
      ],
      action: `${path}/cancel`,
      button: "中止する",
      danger: true,
      back: path,
    });
    return render(c, "イベントを中止する", body, { frame: tenantFrame(c, o) });
  }),
);

events.post(
  `${EVENT}/cancel`,
  onOpenEvent(async (c, o, event) => {
    const log = { actor: actorOf(c, "staff", o.userId), detail: placeText(event.courts.join("・"), event) };
    const place = { facility: o.tenant.name, phone: o.facility.phone, event: event.name };
    const noticeTo = (to: "entered" | "waiting") => eventCanceledMail(c.env.config, place, event, to);
    const now = new Date();
    const notices = { entered: noticeTo("entered"), waiting: isAccepting(event, now) ? noticeTo("waiting") : null };
    await c.var.store.events.cancel(o.tenant.id, event.id, log, notices, now);
    c.var.sendQueuedMails();
    return c.redirect(`${eventLink(o, event.id)}?done=canceled`);
  }),
);
