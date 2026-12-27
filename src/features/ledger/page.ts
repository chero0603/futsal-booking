// 台帳の画面（docs/booking-staff.md「台帳」）。1 週間か 1 日の表と、選んだものの欄（panel）を並べる
import { html } from "hono/html";
import { customerText } from "../../domain/booking.ts";
import { DAY_END, yen } from "../../domain/court-rate.ts";
import { canMove, countText } from "../../domain/event-status.ts";
import { addDays, dateOf, minutesOf, timeOf } from "../../domain/jst.ts";
import { dropsOn, ledgerCourts, staffRules } from "../../domain/ledger.ts";
import { dayText, fullDate, periodParts, schedule, WEEK, weekOf } from "../../domain/schedule.ts";
import { isInsider, isManager } from "../../domain/tenant.ts";
import type { C } from "../../http/context.ts";
import { type Booking, courtName, eventLink, isVisible, shownKinds } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { boardOf, dayId } from "../../http/schedule.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import type { Html } from "../../http/views/layout.ts";
import { canceledView, glanceBody, ledgerBody, type Table } from "./views.ts";

export const kindName = (o: OpenedFacility, id: string) => o.facility.kinds.find((kind) => kind.id === id)?.name ?? "";

const DONE_NOTICES = new Map([
  ["booked", "予約を入れました。"],
  ["weekly", "毎週の予約を入れました。1 回ずつ直したり、取り消したりできます。"],
  ["changed", "予約を直しました。受付番号は変わりません。"],
  ["changed-mailed", "予約を直しました。受付番号は変わりません。お客さんにメールで知らせました。"],
  ["team-changed", "ほかの人が、チーム名を先に直しました。いまの内容を確かめて、もう一度押してください。"],
  ["closed", "休業を入れました。"],
  ["weekly-closed", "毎週の休業を入れました。1 回ずつ直したり、やめたりできます。"],
  ["moved", "休業を直しました。"],
  ["reopened", "休業をやめました。"],
]);
/** 終わった操作を知らせる文 */
export const noticeOf = (c: C) => DONE_NOTICES.get(c.req.query("done") ?? "") ?? null;

/** 1 日の表を見ているか */
const isDayView = (c: C) => c.req.query("view") === "day";

/** 台帳の中のリンク。1 日の表を見ているときは、移った先でも 1 日の表を出す。date を渡すと、表のその日の所へ移る */
export function linkTo(c: C, o: OpenedFacility, path: string, query: Record<string, string> = {}, date?: string) {
  const params = new URLSearchParams({ ...query, ...(isDayView(c) ? { view: "day" } : {}) }).toString();
  return `/staff/t/${o.tenant.id}${path}${params && `?${params}`}${date ? `#${dayId(date)}` : ""}`;
}

type Picked = {
  /** 選んだ予約か休業の ID */
  id?: string;
  /** これから入れる時間。parts は、使う面 */
  time?: { parts: string[]; start: number; end: number } | null;
};

type Store = C["var"]["store"];
type Use = Awaited<ReturnType<Store["courtUses"]["ledger"]>>[number];
/** 外部スタッフに見せる、ふさがり。お客さんの表と同じもので、お客さんの名前・表に出さないチーム名・休業の理由を、はじめから読まない */
type GlanceUse = Awaited<ReturnType<Store["courtUses"]["between"]>>[number];
type Event = Awaited<ReturnType<Store["events"]["between"]>>[number];
/**
 * イベントのマスに出すもの。台帳の欄ではなく、イベントの画面を開く。開くのと同時にほかのスタッフが作ったイベントは、読んだものに
 * 入っていないことがあるので、「イベント」とだけ出す
 */
function eventCell(o: OpenedFacility, eventId: string, event: Event | undefined) {
  const [text, note] = event ? [event.name, countText(event)] : ["イベント", ""];
  return { text, note, href: eventLink(o, eventId), event: true };
}
/** イベントのマスを、つかんで動かすためのもの。court は、使うのが 1 面のときだけ渡す（画面を開く URL で渡せるコートは、1 つだけのため） */
function eventGrip(event: Event | undefined, now: Date) {
  const [court, ...others] = event?.courtIds ?? [];
  const copyOnly = !event || !canMove(event, now);
  return court && !others.length ? { copyOnly, court } : { copyOnly };
}
/** 外部スタッフの表の、予約か休業のマスに出すもの。押しても、何も開かない */
const glanceCell = ({ closed, teamName }: GlanceUse) => ({ text: closed ? "休業" : teamName || "予約済み" });
/** ふさがっているマスに出すもの。event は、イベントのマスなら、そのイベント、picked は、選んだ予約か休業の ID */
function takenCell(
  c: C,
  o: OpenedFacility,
  use: Use,
  { date, event, picked, now }: { date: string; event: Event | undefined; picked: string | undefined; now: Date },
) {
  // 表の端で切れていても、ほんとうの時間を渡す
  const span = { start: minutesOf(date, use.startAt), end: minutesOf(date, use.endAt) };
  if (use.eventId !== null) return { ...eventCell(o, use.eventId, event), ...eventGrip(event, now), span };
  const { bookingId, placedOn: court } = use;
  return bookingId
    ? {
        text: customerText(use.name),
        note: use.teamName,
        href: linkTo(c, o, `/bookings/${bookingId}`, {}, date),
        current: bookingId === picked,
        span,
        court,
      }
    : {
        text: "休業",
        note: use.note,
        href: linkTo(c, o, `/closures/${use.id}`, {}, date),
        current: use.id === picked,
        span,
        court,
      };
}

/**
 * date の日の表の下に出す、取り消した予約。無ければ何も出さない。外部スタッフには、「今日」と同じく、名前・キャンセル料・予約の ID を
 * 渡さない。picked は、選んだ予約の ID
 */
function canceledOn(c: C, o: OpenedFacility, canceled: Booking[], date: string, picked: string | undefined) {
  const list = canceled.filter(({ startAt }) => dateOf(startAt) === date);
  if (!list.length) return "";
  const openedOf = ({ id, name, cancelFee }: Booking) => ({
    id,
    name: customerText(name),
    fee: yen(cancelFee ?? 0),
    href: linkTo(c, o, `/bookings/${id}`, {}, date),
    current: id === picked,
  });
  return canceledView(
    "bookings",
    list.map((booking) => ({
      hours: periodParts(booking).hours,
      court: courtName(o, booking.courtId),
      opened: isInsider(o.role) ? openedOf(booking) : null,
    })),
  );
}

/**
 * date の日の表の下に出す、中止したイベント。無ければ何も出さない。終わったものは、イベントの一覧に出ないので、名簿とキャンセル料は
 * ここからたどる。中止すると、コートのふさがりは消えるので、コートはイベントの行から引く。外部スタッフには、取り消した予約と同じく、時刻と
 * コートだけを渡す
 */
function calledOffOn(o: OpenedFacility, events: Event[], date: string) {
  const list = events.filter(({ startAt }) => dateOf(startAt) === date);
  if (!list.length) return "";
  return canceledView(
    "events",
    list.map(({ id, name, courtIds, ...period }) => ({
      hours: periodParts(period).hours,
      court: courtIds.map((court) => courtName(o, court)).join("・"),
      opened: isInsider(o.role) ? { id, name, href: eventLink(o, id) } : null,
    })),
  );
}

/** date の入る 1 週間（か、その 1 日）の表と、panel（選んだものの欄）。panel が無ければ、使い方を出す。外部スタッフには、表だけを出す */
export async function ledgerPage(
  c: C,
  o: OpenedFacility,
  v: { date: string; panel?: Html; picked?: Picked; notice?: string | null; status?: 200 | 400 },
) {
  const now = new Date();
  const today = dateOf(now);
  const days = isDayView(c) ? 1 : WEEK;
  const from = isDayView(c) ? v.date : weekOf(v.date, today);
  const { bookings, courtUses, events: eventStore } = c.var.store;
  const period = [timeOf(from, 0), timeOf(from, days * DAY_END)] as const;
  const canEdit = isInsider(o.role);
  const usesIn: () => Promise<(Use | GlanceUse)[]> = () =>
    canEdit ? courtUses.ledger(o.tenant.id, ...period) : courtUses.between(o.tenant.id, ...period, null);
  const [uses, events, canceled] = await Promise.all([
    usesIn(),
    eventStore.between(o.tenant.id, ...period),
    bookings.canceled(o.tenant.id, ...period),
  ]);
  const kinds = shownKinds(o);
  const courts = ledgerCourts(o.facility.courts, kinds, uses);
  const { id, time } = v.picked ?? {};
  const calledOff = events.filter((event) => event.canceledAt !== null);
  const belowOf = (date: string) => html`${canceledOn(c, o, canceled, date, id)}${calledOffOn(o, calledOff, date)}`;
  const { step } = o.facility;
  const table = schedule({ courts, uses, from, days, ...staffRules(step, now) });
  const { days: shownDays, ...board } = boardOf(table, (cell, { date, courtId }) => {
    if ("from" in cell) {
      if (!canEdit) return { text: "" };
      const { start, end } = cell;
      const isPicked = time?.parts.includes(courtId) && start < time.end && time.start < end;
      return {
        text: "",
        href: linkTo(c, o, "/schedule/new", { court: cell.courtId, date, start: String(cell.from) }, date),
        current: date === v.date && isPicked === true,
        span: { start, end },
      };
    }
    const { use } = cell;
    const event = events.find((found) => found.id === use.eventId);
    if ("name" in use) return takenCell(c, o, use, { date, event, picked: id, now });
    return use.eventId === null ? glanceCell(use) : eventCell(o, use.eventId, event);
  });
  const drops = Object.fromEntries(table.days.map(({ date }) => [dayId(date), dropsOn(courts, date, today)]));
  const goTo = (date: string) => (isVisible(date, today) ? linkTo(c, o, "/schedule", { date }) : null);
  const top = `/staff/t/${o.tenant.id}`;
  const shown: Table = {
    period: days === 1 ? fullDate(from) : `${dayText(from)}〜${dayText(addDays(from, WEEK - 1))}`,
    unit: days === 1 ? "日" : "週",
    previous: goTo(addDays(from, -days)),
    next: goTo(addDays(from, days)),
    views: [
      { label: "週", href: `${top}/schedule?date=${v.date}`, current: days > 1 },
      { label: "日", href: `${top}/schedule?date=${v.date}&view=day`, current: days === 1 },
    ],
    board: {
      ...board,
      days: shownDays.map((day, i) => ({ ...day, below: belowOf(addDays(from, i)) })),
    },
  };
  const isShown = [uses, canceled, calledOff].some((list) => list.length) || courts.some((court) => court.rates.length);
  const ready = isShown ? shown : null;
  const body = canEdit
    ? ledgerBody({
        table: ready,
        scale: { start: table.start, end: table.end, step, drops: JSON.stringify(drops) },
        settings: isManager(o.role) ? `${top}/settings/courts` : null,
        notice: v.notice ?? null,
        panel: v.panel ?? null,
      })
    : glanceBody(ready);
  return render(c, "台帳", body, {
    frame: tenantFrame(c, o, `${top}/schedule`),
    wide: true,
    form: canEdit,
    ledger: canEdit,
    schedule: true,
    status: v.status,
  });
}
