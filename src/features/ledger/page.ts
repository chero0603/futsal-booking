// 台帳の画面（docs/booking.md「台帳」）。1 週間か 1 日の表と、選んだものの欄（panel）を並べる
import { customerText } from "../../domain/booking.ts";
import { DAY_END } from "../../domain/court-rate.ts";
import { countText } from "../../domain/event-status.ts";
import { addDays, dateOf, minutesOf, timeOf } from "../../domain/jst.ts";
import { dropsOn, ledgerCourts, staffRules } from "../../domain/ledger.ts";
import { dayText, fullDate, schedule, WEEK, weekOf } from "../../domain/schedule.ts";
import { isManager } from "../../domain/tenant.ts";
import type { C } from "../../http/context.ts";
import { eventLink, isVisible, shownKinds } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { boardOf, dayId } from "../../http/schedule.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import type { Html } from "../../http/views/layout.ts";
import { ledgerBody } from "./views.ts";

export const kindName = (o: OpenedFacility, id: string) => o.facility.kinds.find((kind) => kind.id === id)?.name ?? "";

const DONE_NOTICES = new Map([
  ["booked", "予約を入れました。"],
  ["weekly", "毎週の予約を入れました。1 回ずつ直したり、取り消したりできます。"],
  ["changed", "予約を直しました。受付番号は変わりません。"],
  ["changed-mailed", "予約を直しました。受付番号は変わりません。お客さんにメールで知らせました。"],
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
type Event = Awaited<ReturnType<Store["events"]["between"]>>[number];
/** ふさがっているマスに出すもの。picked は、選んだ予約か休業の ID。イベントは、台帳の欄ではなく、イベントの画面を開く */
function takenCell(
  c: C,
  o: OpenedFacility,
  use: Use,
  v: { date: string; events: Event[]; picked: string | undefined },
) {
  const { date, picked } = v;
  // 表の端で切れていても、ほんとうの時間を渡す
  const span = { start: minutesOf(date, use.startAt), end: minutesOf(date, use.endAt) };
  const event = v.events.find(({ id }) => id === use.eventId);
  if (event) return { text: event.name, note: countText(event), href: eventLink(o, event.id), event: true, span };
  const { bookingId } = use;
  return bookingId
    ? {
        text: customerText(use.name),
        note: use.teamName,
        href: linkTo(c, o, `/bookings/${bookingId}`, {}, date),
        current: bookingId === picked,
        span,
      }
    : {
        text: "休業",
        note: use.note,
        href: linkTo(c, o, `/closures/${use.id}`, {}, date),
        current: use.id === picked,
        span,
      };
}

/** date の入る 1 週間（か、その 1 日）の表と、panel（選んだものの欄）。panel が無ければ、使い方を出す */
export async function ledgerPage(
  c: C,
  o: OpenedFacility,
  v: { date: string; panel?: Html; picked?: Picked; notice?: string | null; status?: 200 | 400 },
) {
  const now = new Date();
  const today = dateOf(now);
  const days = isDayView(c) ? 1 : WEEK;
  const from = isDayView(c) ? v.date : weekOf(v.date, today);
  const { courtUses, events: eventStore } = c.var.store;
  const period = [timeOf(from, 0), timeOf(from, days * DAY_END)] as const;
  const [uses, events] = await Promise.all([
    courtUses.ledger(o.tenant.id, ...period),
    eventStore.between(o.tenant.id, ...period),
  ]);
  const kinds = shownKinds(o);
  const courts = ledgerCourts(o.facility.courts, kinds, uses);
  const { id, time } = v.picked ?? {};
  const { step } = o.facility;
  const table = schedule({ courts, uses, from, days, ...staffRules(step, now) });
  const board = boardOf(table, (cell, { date, courtId }) => {
    if ("from" in cell) {
      const { start, end } = cell;
      const isPicked = time?.parts.includes(courtId) && start < time.end && time.start < end;
      return {
        text: "",
        href: linkTo(c, o, "/schedule/new", { court: cell.courtId, date, start: String(cell.from) }, date),
        current: date === v.date && isPicked === true,
        span: { start, end },
      };
    }
    return takenCell(c, o, cell.use, { date, events, picked: id });
  });
  const drops = Object.fromEntries(table.days.map(({ date }) => [dayId(date), dropsOn(courts, date, today)]));
  const goTo = (date: string) => (isVisible(date, today) ? linkTo(c, o, "/schedule", { date }) : null);
  const top = `/staff/t/${o.tenant.id}`;
  const body = ledgerBody({
    period: days === 1 ? fullDate(from) : `${dayText(from)}〜${dayText(addDays(from, WEEK - 1))}`,
    unit: days === 1 ? "日" : "週",
    previous: goTo(addDays(from, -days)),
    next: goTo(addDays(from, days)),
    views: [
      { label: "週", href: `${top}/schedule?date=${v.date}`, current: days > 1 },
      { label: "日", href: `${top}/schedule?date=${v.date}&view=day`, current: days === 1 },
    ],
    board: uses.length || courts.some((court) => court.rates.length) ? board : null,
    scale: { start: table.start, end: table.end, step, drops: JSON.stringify(drops) },
    settings: isManager(o.role) ? `${top}/settings/courts` : null,
    notice: v.notice ?? null,
    panel: v.panel ?? null,
  });
  return render(c, "台帳", body, {
    frame: tenantFrame(c, o, `${top}/schedule`),
    wide: true,
    form: true,
    ledger: true,
    schedule: true,
    status: v.status,
  });
}
