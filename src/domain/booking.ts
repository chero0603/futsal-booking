// 予約の規則（docs/booking.md「予約」「ネットの予約」）
import type { ActorType } from "./audit.ts";
import { type CancelFee, feeAt, feeText, sortFees } from "./cancel-fee.ts";
import { DAY_END, quote, type RateKind, yen } from "./court-rate.ts";
import type { BookingRules } from "./facility.ts";
import { timeOf } from "./jst.ts";
import { busyOn, type CourtUse, meets, type Period, placeText, schedule, startTimes, TIMES } from "./schedule.ts";

/** 予約の状態。arrived は受付済み、noShow は来なかった（visit.ts） */
export const BOOKING_STATUSES = ["booked", "arrived", "noShow", "canceled"] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

/** 取り消した側（お客さんか、施設か） */
export type Canceler = "customer" | "staff";
/**
 * 予約と申し込みの入口（どこから入ったか）と、取り消した側。どちらも、操作した人の種類で決まり、後で集計に使う
 * （docs/booking-staff.md「数字」）。スタッフの取り消しでは、スタッフが画面で選んだ側を残す
 */
export const sourceOf = (actor: ActorType) => (actor === "staff" ? "staff" : "online");
export const cancelerOf = (actor: ActorType): Canceler => (actor === "staff" ? "staff" : "customer");

/** 直すことも取り消すこともできる予約か。来なかった予約は、受付の前に戻してから */
export const isActive = (status: BookingStatus) => status === "booked" || status === "arrived";

/** 受付番号（8 桁の数字）を作る。イベントの申し込みだけを 9 で始めて、コートの予約と重ならないようにする */
export const newCode = (type: "court" | "event") =>
  Array.from(crypto.getRandomValues(new Uint8Array(8)), (n, i) => {
    if (i) return n % 10;
    return type === "event" ? 9 : n % 9;
  }).join("");

/** 受付番号を、読み上げやすく 4 桁ずつに分ける */
export const codeText = (code: string) => `${code.slice(0, 4)} ${code.slice(4)}`;

/**
 * スタッフの画面に出す、お客さんの名前。退会などで情報を消したお客さんの予約は、だれのものか分からない形で残り、名前が空になる
 * （docs/data-retention.md「退会」）。honorific は、名前に付ける敬称
 */
export const customerText = (name: string, honorific = "") => (name ? `${name}${honorific}` : "情報を消したお客さん");
/** スタッフの画面に出す、受付番号。情報を消したお客さんのものは、番号も消してあるので null */
export const customerCode = ({ name, code }: { name: string; code: string }) => (name ? codeText(code) : null);

/** 予約のうち、スタッフが直せる所。court と kind は、画面に出す名前 */
export type BookingContent = Period & { court: string; kind: string; price: number; teamName: string; memo: string };

/** 直した所を、操作の記録に残す文。チーム名とメモは、お客さんのことが入るので、変えたことだけを残す */
export function changeText(before: BookingContent, after: BookingContent) {
  const change = (label: string, from: string, to: string) => (from === to ? [] : [`${label}${from} → ${to}`]);
  return [
    ...change("", placeText(before.court, before), placeText(after.court, after)),
    ...change("種類 ", before.kind, after.kind),
    ...change("料金 ", yen(before.price), yen(after.price)),
    ...(before.teamName === after.teamName ? [] : ["チーム名"]),
    ...(before.memo === after.memo ? [] : ["メモ"]),
  ].join("、");
}

// ---------- 枠を選ぶ（お客さんの画面と、台帳（ledger.ts）で使う） ----------

/** はじめに選んでおく長さの上限（分） */
const USUAL_LENGTH = 120;

type Court = Parameters<typeof schedule>[0]["courts"][number];
type Span = { start: number; end: number };
/** 借りる時間（0 時からの分）と、借りる人のメンバーの期限（court-rate.ts の isMember） */
type MemberSpan = Span & { memberUntil: string | null };
/** 選んだ時間と、料金の種類 */
export type Asked = MemberSpan & { kind: string };
/** 枠を選ぶ 1 日。courts は、貸しているコート（料金は、種類 kinds のものだけ）。uses は、その日のふさがり */
export type BookingDay = {
  date: string;
  courts: Court[];
  kinds: RateKind[];
  uses: CourtUse[];
  rules: Omit<BookingRules, "showTeam" | "showEvent">;
  now: Date;
};

/**
 * コートを、その時間だけ借りるときの、種類ごとの料金。長さが受け方に合わないか、途中がふさがっていれば、1 つも無い。busy は、
 * コートのふさがり（busyOn。時刻を替えながら呼ぶので、1 回だけ数えて渡す）
 */
function pricesOf(
  { date, kinds, rules }: BookingDay,
  court: Court,
  busy: Span[],
  { start, end, memberUntil }: MemberSpan,
) {
  const length = end - start;
  const fits = length % rules.step === 0 && rules.minMinutes <= length && length <= rules.maxMinutes;
  if (!fits || meets(busy, { start, end })) return [];
  return kinds.flatMap(({ id }) => {
    const price = quote(court.rates, { date, start, end, kind: id, memberUntil });
    return price === null ? [] : [{ id, price }];
  });
}

/** start から借りられる、おわりの時刻と、そのときの種類ごとの料金 */
function endsOf(day: BookingDay, court: Court, start: number, memberUntil: string | null) {
  const busy = busyOn(court, day.date, day.uses);
  return [...TIMES, DAY_END].flatMap((end) => {
    const [first, ...others] = pricesOf(day, court, busy, { start, end, memberUntil });
    return first ? [{ end, first, prices: [first, ...others] }] : [];
  });
}

/** コートを、start から end まで借りられるか */
export const isOpen = (day: BookingDay, court: Court, span: Span) =>
  startTimes([court], day.date, day).includes(span.start) &&
  pricesOf(day, court, busyOn(court, day.date, day.uses), { ...span, memberUntil: null }).length > 0;

/**
 * コートを借りるときの、選べる時間・コート・種類と料金。asked は、頼まれた時間と種類。はじまりが使えなければ、その次に
 * 空いている時刻にする。おわりは、頼まれた時刻（無ければ、はじまりの 2 時間後）までで、いちばん遅い時刻（そこまでに 1 つも
 * 無ければ、いちばん早い時刻）にする。種類の料金が無ければ、ある種類にする。その日に、もう空きが無ければ null
 */
export function slotOf(day: BookingDay, court: Court, asked: Asked) {
  const starts = startTimes([court], day.date, day);
  const start = starts.find((at) => at >= asked.start) ?? starts.at(-1) ?? DAY_END;
  const ends = endsOf(day, court, start, asked.memberUntil);
  const wish = asked.end > start ? asked.end : start + USUAL_LENGTH;
  const picked = ends.filter(({ end }) => end <= wish).at(-1) ?? ends[0];
  if (!picked) return null;
  const { end, first, prices } = picked;
  const chosen = prices.find(({ id }) => id === asked.kind) ?? first;
  return {
    start,
    end,
    starts,
    ends: ends.map((option) => option.end),
    /** ほかのコートも、同じ時間に借りられるか */
    courts: day.courts.map((other) => ({ id: other.id, name: other.name, free: isOpen(day, other, { start, end }) })),
    kinds: day.kinds.map(({ id, name }) => ({ id, name, price: prices.find((v) => v.id === id)?.price ?? null })),
    kind: chosen.id,
    price: chosen.price,
  };
}

// ---------- ネットの予約 ----------

/** 1 人が、1 つの施設に持てる、先の予約の数。コートの予約と、イベントの申し込みを合わせて数える */
export const MAX_AHEAD = 10;

/**
 * お客さんが、表の ○ を押して選ぶときの枠（slotOf）。選べるはじまりは、頼まれた時刻の入る ○ の中だけにする。
 * 頼まれた時刻から借りられなければ null
 */
export function pressedSlot(day: BookingDay, court: Court, asked: Asked) {
  const slot = slotOf(day, court, asked);
  if (slot?.start !== asked.start) return null;
  const pressed = schedule({ ...day, from: day.date, days: 1 })
    .days.flatMap(({ lines }) => lines)
    .filter(({ courtId }) => courtId === court.id || court.parts?.includes(courtId))
    .flatMap(({ cells }) => cells)
    .filter(({ start, end }) => start <= asked.start && asked.start < end);
  return { ...slot, starts: slot.starts.filter((at) => pressed.some(({ start, end }) => start <= at && at < end)) };
}

/** 確かめる画面で見せる、金額とキャンセル料の段を 1 つの文にしたもの。確定するときに、変わっていないかを確かめる */
export const termsOf = (price: number, { fee }: { fee: number }, fees: CancelFee[]) =>
  [yen(price), `いま取り消すと ${yen(fee)}`, ...sortFees(fees).map(feeText)].join("、");

/**
 * 選んだ枠を、いま確定できるか。料金は、ここで計算し直す。taken は先に予約が入った、closed は受付の外か、貸していない時間、
 * full は先の予約（いま ahead 件）が上限に達している。cancel は、いま取り消すときのキャンセル料。terms（termsOf）が、確かめる画面で
 * 見せたもの（shown）と違えば changed で、見せ直してから確定してもらう
 */
export function checkBooking(
  day: BookingDay,
  court: Court,
  { kind, ...span }: Asked,
  { fees, ahead, shown }: { fees: CancelFee[]; ahead: number; shown?: string | undefined },
) {
  const busy = busyOn(court, day.date, day.uses);
  const offer = isOpen(day, court, span) && pricesOf(day, court, busy, span).find(({ id }) => id === kind);
  if (!offer && meets(busy, span)) return { result: "taken" } as const;
  if (!offer) return { result: "closed" } as const;
  if (ahead >= MAX_AHEAD) return { result: "full" } as const;
  const { price } = offer;
  const cancel = feeAt({ price, fees, startAt: timeOf(day.date, span.start) }, day.now);
  const terms = termsOf(price, cancel, fees);
  return { result: terms === shown ? "ok" : "changed", price, cancel, terms } as const;
}

/** 本人が、now に取り消せる予約か。開始の時刻まで取り消せる */
export const canCancel = ({ status, startAt }: { status: BookingStatus; startAt: Date }, now: Date) =>
  isActive(status) && now < startAt;

/**
 * 本人が、予約を now に取り消すとき。done は取り消し済み、closed はもう取り消せない。what は、コートか、申し込んだイベントの名前。
 * terms は、確かめる画面で見せる日時・what・規定のキャンセル料を 1 つの文にしたもの。見せたもの（shown）と違えば changed で、
 * 見せ直してから確定してもらう
 */
export function checkCancel(
  booking: Period & { what: string; price: number; fees: CancelFee[]; status: BookingStatus },
  now: Date,
  shown?: string,
) {
  if (booking.status === "canceled") return { result: "done" } as const;
  if (!canCancel(booking, now)) return { result: "closed" } as const;
  const charge = feeAt(booking, now);
  const terms = `${placeText(booking.what, booking)} ${yen(charge.fee)}`;
  return { result: terms === shown ? "ok" : "changed", charge, terms } as const;
}

/**
 * 会員が、now に退会するとき（docs/data-retention.md「退会」）。残っている予約（bookings）のうち、始まる前のものは取り消し（canceling。
 * charge は規定のキャンセル料、total はその合計）、使っている最中のもの（using）は取り消さない。terms は、確かめる画面で見せた内容で、
 * 見せたもの（shown）と違えば ok が false になり、見せ直してから確定してもらう
 */
export function checkLeave<T extends { id: string } & Parameters<typeof checkCancel>[0]>(
  bookings: T[],
  now: Date,
  shown?: string,
) {
  const checked = bookings.map((booking) => ({ booking, check: checkCancel(booking, now) }));
  const canceling = checked.flatMap(({ booking, check }) =>
    "charge" in check ? [{ booking, charge: check.charge }] : [],
  );
  const terms = checked
    .map(({ booking, check }) =>
      [booking.id, "terms" in check ? check.terms : `${placeText(booking.what, booking)} 取り消さない`].join(" "),
    )
    .join("、");
  return {
    ok: terms === shown,
    canceling,
    using: checked.flatMap(({ booking, check }) => ("charge" in check ? [] : [booking])),
    total: canceling.reduce((sum, { charge }) => sum + charge.fee, 0),
    terms,
  };
}
