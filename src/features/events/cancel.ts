// スタッフが、イベントを中止する（docs/booking-staff.md「イベント」）。毎週まとめて作ったものは、この回だけか、この回から後をまとめて中止できる
import { Hono } from "hono";
import { eventCanceledMail, eventCanceledMails } from "../../domain/booking-mail.ts";
import { canceledText, cancelSeenOf, isCanceledAs } from "../../domain/event-series.ts";
import { canChange, countText, isAccepting, isDecided } from "../../domain/event-status.ts";
import { periodParts, placeText } from "../../domain/schedule.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { type Event, placeOf, waitingText } from "../../http/events.ts";
import { sentValues } from "../../http/forms.ts";
import { eventLink, onOpenEvent, onStaffEvent } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { confirmBody } from "../../http/views/pages.ts";
import { dotted, whenText } from "../../http/views/whole.ts";
import { cancelAfterBody } from "./series-views.ts";
import { laterOf, titleOf, weeksOf } from "./series.ts";

export const cancelEvent = new Hono<AppEnv>();
const CANCEL = "/staff/t/:id/events/:eventId/cancel";

const DECIDED = "開催決定と出している回です";
/** もう一度押してもらう、ボタンの名前も書く */
const changedText = (button: string) =>
  `見ている間に、内容か日時が変わったか、開催が決まりました。確かめて、もう一度「${button}」を押してください。`;
/** 中止を確かめる画面で見せたもの。申し込みが入って開催が決まっても、版は変わらないので、決まったかも入れる */
const shownOf = (event: Event) => `${event.version}${isDecided(event) ? "-decided" : ""}`;

/** この回だけを中止する前に確かめる。isChanged は、見せたものから変わったので、出し直すか */
async function cancelPage(c: C, o: OpenedFacility, event: Event, isChanged = false) {
  const path = eventLink(o, event.id);
  const now = new Date();
  const later = await laterOf(c, o, event, now);
  const entries = await c.var.store.entries.ofEvent(o.tenant.id, event.id);
  const unreachable = entries.filter(({ status, email, name }) => status !== "canceled" && email === null && name);
  const button = later ? "この回だけを中止する" : "中止する";
  const body = confirmBody({
    heading: `「${event.name}」を中止しますか？`,
    notice: isChanged ? changedText(button) : null,
    lines: [
      ...(later ? ["中止するのは、この回だけです。"] : []),
      whenText(periodParts(event)),
      placeOf(event),
      ...(isDecided(event) ? [`${DECIDED}。`] : []),
      `中止すると、申し込んだ全員${waitingText(event, now) && "と、待っている全員"}にメールが届き、キャンセル料は 0円になります。`,
      ...(unreachable.length
        ? [
            `メールアドレスの無い ${unreachable.length} 件には、届きません。中止した後の画面に、電話番号の一覧を出します。`,
          ]
        : []),
      "コートが空き、お客さんのページに「中止」と出ます。元には戻せません。",
    ],
    action: `${path}/cancel`,
    button,
    version: shownOf(event),
    danger: true,
    other: later && {
      href: `${path}/cancel?scope=after`,
      label: `この回から後の ${later.length} 回を、まとめて中止する`,
    },
    back: path,
  });
  return render(c, "イベントを中止する", body, { frame: tenantFrame(c, o), status: isChanged ? 400 : 200 });
}

/**
 * 見せたもののままなら中止する。ほかの人が先に直したか（日時かコートも変えられる）、「開催決定」と見せないうちに開催が決まったら、いまの
 * 内容を確かめ直してもらう
 */
async function cancelOne(c: C, o: OpenedFacility, event: Event, version: string | undefined) {
  if (version !== shownOf(event)) return cancelPage(c, o, event, true);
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
    if (latest && !latest.canceledAt) return cancelPage(c, o, latest, true);
  }
  return c.redirect(`${eventLink(o, event.id)}?done=canceled`);
}

// ---------- 「この回から後」をまとめて中止する ----------

const CHANGED =
  "見ている間に、中止する回の内容か、申し込みが変わりました。いまの内容を確かめて、もう一度押してください。";

const cancelingOf = (c: C, o: OpenedFacility, event: Event, now: Date) =>
  c.var.store.eventSeries.after(o.tenant.id, event.seriesId ?? "", event.startAt, now);
type Weeks = Awaited<ReturnType<typeof cancelingOf>>;

/** メールが届く人数と、中止した後にどうなるかの文 */
async function linesOf(c: C, o: OpenedFacility, weeks: Weeks, now: Date) {
  const sent = weeks.map((week) => ({ id: week.id, waits: isAccepting(week, now) }));
  const { mailed, unmailed } = await c.var.store.eventSeries.audience(o.tenant.id, sent);
  const who = weeks.some((week) => waitingText(week, now)) ? "申し込んだ人と待っている人の、合わせて" : "申し込んだ人";
  const mail = `中止すると、${who} ${mailed}人にメールが届きます。いくつの回に申し込んでいても、1 人に 1 通です。`;
  return [
    mailed ? mail : "メールが届く人は、いません。",
    ...(unmailed
      ? [`メールアドレスの無い ${unmailed}人には、届きません。中止した後の画面に、電話番号の一覧を出します。`]
      : []),
    ...(mailed || unmailed ? ["申し込みは取り消しになり、キャンセル料は 0円になります。"] : []),
    "前の回と、終わった回と、もう中止した回は、変わりません。",
    "コートが空き、お客さんのページに「中止」と出ます。元には戻せません。",
  ];
}

/** この回から後の weeks を中止する前に確かめる。後の回がもう無ければ、この回だけを中止する画面を見せる */
async function weeksPage(c: C, o: OpenedFacility, event: Event, v: { weeks: Weeks; now: Date; isChanged: boolean }) {
  const path = eventLink(o, event.id);
  if (v.weeks.length <= 1) return cancelPage(c, o, event, v.isChanged);
  const body = cancelAfterBody({
    action: `${path}/cancel`,
    only: `${path}/cancel`,
    back: path,
    notice: v.isChanged ? CHANGED : null,
    weeks: v.weeks.map((week) => {
      const waiting = waitingText(week, v.now);
      const state = [
        `申し込み ${countText(week)}`,
        ...(waiting ? [`キャンセル待ち ${waiting}`] : []),
        ...(isDecided(week) ? [DECIDED] : []),
      ];
      return { title: titleOf(week), notes: [week.name, dotted(state.join("・"))] };
    }),
    lines: await linesOf(c, o, v.weeks, v.now),
    seen: await cancelSeenOf(v.weeks, v.now),
  });
  return render(c, "イベントを中止する", body, { frame: tenantFrame(c, o), status: v.isChanged ? 400 : 200 });
}

/**
 * 見せた回（seen）のとおりなら、まとめて中止する。1 つでも違えば、1 つも中止せずに見せ直す。canWrite は、書けなかった後に、いまの内容を
 * 見せ直すだけのときに false
 */
async function cancelAfter(c: C, o: OpenedFacility, event: Event, seen: string, canWrite = true): Promise<Response> {
  const now = new Date();
  const doneLink = (done: string) => `${eventLink(o, event.id)}?done=${done}`;
  if (!canChange(event, now)) {
    const isDone = isCanceledAs(seen, await weeksOf(c, o, event));
    return c.redirect(doneLink(isDone ? "series-canceled" : "series-stopped"));
  }
  const weeks = await cancelingOf(c, o, event, now);
  const isAsSeen = canWrite && seen === (await cancelSeenOf(weeks, now));
  if (!isAsSeen) return weeksPage(c, o, event, { weeks, now, isChanged: true });

  const place = { facility: o.tenant.name, phone: o.facility.phone };
  const { notices, weeks: lines } = eventCanceledMails(c.env.config, place, weeks);
  const canceling = weeks.flatMap((week, i) => {
    const { id, version, decidedAt, entrants, waiters } = week;
    const text = lines[i];
    return text ? [{ id, version, decidedAt, entrants, waiters, waits: isAccepting(week, now), ...text }] : [];
  });
  const log = { actor: staffActor(c, o), detail: canceledText(weeks) };
  const { events: store } = c.var.store;
  if (await store.cancelAfter(o.tenant.id, event.id, canceling, log, notices, now)) {
    c.var.sendQueuedMails();
    return c.redirect(doneLink("series-canceled"));
  }
  const latest = await store.find(o.tenant.id, event.id);
  return latest ? cancelAfter(c, o, latest, seen, false) : c.notFound();
}

cancelEvent.get(
  CANCEL,
  onOpenEvent(async (c, o, event) => {
    if (!event.seriesId || c.req.query("scope") !== "after") return cancelPage(c, o, event);
    const now = new Date();
    return weeksPage(c, o, event, { weeks: await cancelingOf(c, o, event, now), now, isChanged: false });
  }),
);

cancelEvent.post(
  CANCEL,
  onStaffEvent(async (c, o, event) => {
    const { scope, seen = "", version } = await sentValues(c);
    if (event.seriesId && scope === "after") return cancelAfter(c, o, event, seen);
    return canChange(event, new Date()) ? cancelOne(c, o, event, version) : c.redirect(eventLink(o, event.id));
  }),
);
