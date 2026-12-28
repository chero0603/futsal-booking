// スタッフが、イベントを見る（docs/booking-staff.md「イベント」）。外部スタッフが使えるのは、ここだけ。作る・複製する所は new.ts、直す所は edit.ts、
// 中止する所は cancel.ts、申し込んだ人に連絡する所は message.ts、1 週間分をまとめて複製する所は week.ts
import { Hono } from "hono";
import { priceLines } from "../../domain/court-rate.ts";
import { EVENT_TYPES } from "../../domain/event.ts";
import { canChange, countText, statusText } from "../../domain/event-status.ts";
import { signsOf } from "../../domain/event-signs.ts";
import { periodParts } from "../../domain/schedule.ts";
import { isInsider } from "../../domain/tenant.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { type Event, factsOf, lastTime, placeOf, waitingText } from "../../http/events.ts";
import { pageOf } from "../../http/forms.ts";
import { eventLink, onViewedEvent, opened, shownKinds, viewed } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { cancelEvent } from "./cancel.ts";
import { editEvent } from "./edit.ts";
import { endedBody, eventsBody } from "./list-views.ts";
import { eventMessage } from "./message.ts";
import { newEntry } from "./new-entry.ts";
import { newEvent } from "./new.ts";
import { peopleOf, roster } from "./roster.ts";
import { seriesNav } from "./series-views.ts";
import { navOf } from "./series.ts";
import { eventBody } from "./views.ts";
import { weekCopy } from "./week.ts";

export const events = new Hono<AppEnv>();
// week のパスは、1 つのイベント（EVENT）のパスの形にも当たるので、先に置く
events.route("/", weekCopy);
events.route("/", newEvent);
events.route("/", editEvent);
events.route("/", cancelEvent);
events.route("/", eventMessage);
events.route("/", newEntry);
events.route("/", roster);

const PATH = "/staff/t/:id/events";
const DONE_NOTICES = new Map([
  ["created", "イベントを作りました。"],
  ["weekly", "毎週のイベントを作りました。1 回ずつでも、ある回から後をまとめてでも、直したり、中止したりできます。"],
  ["saved", "保存しました。"],
  ["canceled", "イベントを中止しました。コートは空きました。"],
  ["series-saved", "この回から後を、まとめて直しました。"],
  [
    "series-partly",
    "この回から後を直しました。時間・コート・定員が変わらなかった回があります。下の「イベントの一覧に戻る」から、どの回の時間・コート・定員も確かめられます。",
  ],
  ["series-canceled", "この回から後を、まとめて中止しました。コートは空きました。"],
  [
    "series-stopped",
    "この回は、先に中止されたか、終わったので、後の回は変えていません。後の回を直すか中止するときは、「次の回」を開いてください。",
  ],
  ["message-stopped", "中止されたか、終わったので、連絡は送っていません。"],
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
    const series = await navOf(c, o, event);
    const body = eventBody({
      name,
      status: statusText(event, now),
      notice: noticeOf(c),
      series: series ? seriesNav(series) : "",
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
