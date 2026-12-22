// 台帳の画面（docs/booking.md「台帳」）。1 週間か 1 日の表と、選んだものの欄（panel）を並べる
import { z } from "zod";
import { DAY_END } from "../../domain/court-rate.ts";
import { addDays, dateOf, timeOf } from "../../domain/jst.ts";
import { LEDGER_DAYS, ledgerCourts, staffRules } from "../../domain/ledger.ts";
import { dayText, fullDate, schedule, WEEK, weekOf } from "../../domain/schedule.ts";
import { isManager } from "../../domain/tenant.ts";
import type { C } from "../../http/context.ts";
import { render } from "../../http/render.ts";
import { boardOf, dayId } from "../../http/schedule.ts";
import { type OpenedFacility, openFacility, tenantFrame } from "../../http/staff.ts";
import type { Html } from "../../http/views/layout.ts";
import { ledgerBody } from "./views.ts";

/** 施設を開いて、run に進む。どの役割でも使える */
export const opened =
  (run: (c: C, o: OpenedFacility) => Response | Promise<Response>) =>
  async (c: C): Promise<Response> => {
    const o = await openFacility(c);
    return o instanceof Response ? o : run(c, o);
  };

export type Booking = NonNullable<Awaited<ReturnType<C["var"]["store"]["bookings"]["find"]>>>;

/** URL の予約を開いて、run に進む。ほかの施設の予約と、無い予約は 404 */
export const onBooking = (run: (c: C, o: OpenedFacility, booking: Booking) => Response | Promise<Response>) =>
  opened(async (c, o) => {
    const booking = await c.var.store.bookings.find(o.tenant.id, c.req.param("bookingId") ?? "");
    return booking ? run(c, o, booking) : c.notFound();
  });

/** 隠していない料金の種類 */
export const shownKinds = (o: OpenedFacility) => o.facility.kinds.filter((kind) => !kind.hidden);
/** コートと、料金の種類の名前 */
export const courtName = (o: OpenedFacility, id: string) =>
  o.facility.courts.find((court) => court.id === id)?.name ?? "";
export const kindName = (o: OpenedFacility, id: string) => o.facility.kinds.find((kind) => kind.id === id)?.name ?? "";

/** 1 日の表を見ているか */
const isDayView = (c: C) => c.req.query("view") === "day";

/** 台帳の中のリンク。1 日の表を見ているときは、移った先でも 1 日の表を出す。date を渡すと、表のその日の所へ移る */
export function linkTo(c: C, o: OpenedFacility, path: string, query: Record<string, string> = {}, date?: string) {
  const params = new URLSearchParams({ ...query, ...(isDayView(c) ? { view: "day" } : {}) }).toString();
  return `/staff/t/${o.tenant.id}${path}${params && `?${params}`}${date ? `#${dayId(date)}` : ""}`;
}

/** 台帳で見られる日か。今日の前と後の、どちらも 1 年まで */
const isVisible = (date: string, today: string) =>
  addDays(today, -LEDGER_DAYS) <= date && date <= addDays(today, LEDGER_DAYS);
/** 送られた日付。日付でないか、見られない日なら今日 */
export function askedDate(sent: string | undefined) {
  const today = dateOf(new Date());
  const date = z.iso.date().catch(today).parse(sent);
  return isVisible(date, today) ? date : today;
}

type Picked = {
  /** 選んだ予約か休業の ID */
  id?: string;
  /** これから入れる時間。parts は、使う面 */
  time?: { parts: string[]; start: number; end: number } | null;
};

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
  const uses = await c.var.store.courtUses.ledger(o.tenant.id, timeOf(from, 0), timeOf(from, days * DAY_END));
  const kinds = shownKinds(o);
  const courts = ledgerCourts(o.facility.courts, kinds, uses);
  const { id, time } = v.picked ?? {};
  const board = boardOf(
    schedule({ courts, uses, from, days, ...staffRules(o.facility.step, now) }),
    (cell, { date, courtId }) => {
      if ("from" in cell) {
        const start = String(cell.from);
        const isPicked = time?.parts.includes(courtId) && cell.start < time.end && time.start < cell.end;
        return {
          text: "",
          href: linkTo(c, o, "/schedule/new", { court: cell.courtId, date, start }, date),
          current: date === v.date && isPicked === true,
        };
      }
      const { bookingId, name, teamName, note } = cell.use;
      return bookingId
        ? {
            text: name,
            note: teamName,
            href: linkTo(c, o, `/bookings/${bookingId}`, {}, date),
            current: bookingId === id,
          }
        : { text: "休業", note, href: linkTo(c, o, `/closures/${cell.use.id}`, {}, date), current: cell.use.id === id };
    },
  );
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
    settings: isManager(o.role) ? `${top}/settings/courts` : null,
    notice: v.notice ?? null,
    panel: v.panel ?? null,
  });
  return render(c, "台帳", body, {
    frame: tenantFrame(c, o, `${top}/schedule`),
    wide: true,
    form: true,
    ledger: true,
    status: v.status,
  });
}
