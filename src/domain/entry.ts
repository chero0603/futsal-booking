// イベントの申し込みと、キャンセル待ちの規則（docs/booking.md「イベントの申し込み」「キャンセル待ち」）。料金の計算は
// event-price.ts
import { MAX_AHEAD, termsOf } from "./booking.ts";
import { type CancelFee, feeAt } from "./cancel-fee.ts";
import { type CourtRate, isMember, type RateKind, yen } from "./court-rate.ts";
import { memberText } from "./customer.ts";
import { EVENT_TYPES, type EventType } from "./event.ts";
import { type Counts, entryPrice, isUniform, peopleOf } from "./event-price.ts";
import { leftOf, stateOf } from "./event-status.ts";
import { dateOf } from "./jst.ts";
import { periodText } from "./schedule.ts";

/** 1 件で申し込める人数。大会は、1 チームずつ申し込む */
const MAX_PEOPLE: Record<EventType, number> = { pickup: 5, tournament: 1, school: 5 };

type Kind = Pick<RateKind, "id" | "name">;
type Event = Parameters<typeof stateOf>[0] & { endAt: Date; courts: string[]; prices: CourtRate["prices"] };

// ---------- 人数を選ぶ ----------

/** 選べる料金の種類と、その料金。どれも同じ料金なら、分けずに、はじめの 1 つだけにする */
export function entryKinds<K extends Kind>({ prices }: Pick<Event, "prices">, kinds: K[]) {
  const priced = kinds.flatMap((kind) => {
    const price = prices[kind.id];
    return price ? [{ ...kind, price }] : [];
  });
  return isUniform(prices) ? priced.slice(0, 1) : priced;
}

/** 料金のある種類の人数を合わせて、種類 id のものにする。1 つも頼まれていなければ空 */
function merged(prices: Event["prices"], asked: Counts, id: string): Counts {
  const known = Object.entries(asked).filter(([kind]) => prices[kind]);
  return known.length ? { [id]: peopleOf(Object.fromEntries(known)) } : {};
}

/**
 * 頼まれた人数 asked のうち、選べる種類 kinds のもの。1 つも無ければ、はじめの種類を 1 人にする。どの種類も同じ料金なら、種類は
 * 聞いていないので、合わせた人数にする（人数を選んだ後で、施設がはじめの種類を隠しても、同じ人数のままにする）
 */
export function countsOf({ prices }: Pick<Event, "prices">, kinds: Pick<Kind, "id">[], asked: Counts): Counts {
  const [first] = kinds;
  if (!first) return {};
  const wanted = isUniform(prices) ? merged(prices, asked, first.id) : asked;
  const counts: Counts = {};
  for (const { id } of kinds) {
    const count = wanted[id];
    if (count !== undefined) counts[id] = count;
  }
  return Object.keys(counts).length ? counts : { [first.id]: 1 };
}

/** 頼まれた人数に、いまは選べない種類（施設が後から隠したもの）のものがあるか。どの種類も同じ料金なら、選べるものが 1 つでもあれば無い */
export const isKindGone = ({ prices }: Pick<Event, "prices">, kinds: Pick<Kind, "id">[], asked: Counts) =>
  Object.entries(asked).some(([id, count]) => count > 0 && !kinds.some((kind) => kind.id === id || isUniform(prices)));

/** 人数の文（例: 2人、一般 1人・学生 1人）。kinds は、名前を引くもの */
export function countsText({ type, prices }: Pick<Event, "type" | "prices">, kinds: Kind[], counts: Counts) {
  const { unit } = EVENT_TYPES[type];
  if (isUniform(prices)) return `${peopleOf(counts)}${unit}`;
  return kinds.flatMap(({ id, name }) => (counts[id] ? [`${name} ${counts[id]}${unit}`] : [])).join("・");
}

/** 1 件で申し込める、いまの上限 */
const mostOf = (event: Event) => Math.min(MAX_PEOPLE[event.type], leftOf(event));

/** 選択肢の組。note は、1 人の料金。counts は、選んだ後の人数で、選べなければ null */
type Choices = {
  id: string;
  label: string;
  note: string;
  options: { label: string; note?: string; counts: Counts | null; current: boolean }[];
};
/** 人数の選択肢。大会は 1 チームずつなので、料金の種類だけを選ぶ（1 つしか無ければ、選ぶものは無い） */
export function choicesOf(event: Event, kinds: ReturnType<typeof entryKinds>, counts: Counts): Choices[] {
  const { type, prices } = event;
  if (type === "tournament") {
    const options = kinds.map(({ id, name, price }) => ({
      label: name,
      note: yen(price.visitor),
      counts: { [id]: 1 },
      current: counts[id] === 1,
    }));
    return options.length > 1 ? [{ id: "kind", label: "料金の種類", note: "", options }] : [];
  }
  const numbers = Array.from({ length: MAX_PEOPLE[type] + 1 }, (_, i) => i);
  return kinds.map(({ id, name, price }) => ({
    id,
    label: isUniform(prices) ? "人数" : name,
    note: `1人 ${yen(price.visitor)}`,
    options: numbers.slice(kinds.length > 1 ? 0 : 1).map((count) => {
      const next = { ...counts, [id]: count };
      return {
        label: `${count}人`,
        // 選んだ後に残りが減って、上限を超えていても、減らすほうは選べる（どの種類も選べなくならないように）
        counts: peopleOf(next) <= mostOf(event) || count < (counts[id] ?? 0) ? next : null,
        current: (counts[id] ?? 0) === count,
      };
    }),
  }));
}

/**
 * 人数を、残りによらず選ぶ欄（スタッフが足す画面）。値は、種類ごとの人数。大会は 1 チームずつなので、料金の種類（kind）を選ぶ。note は、
 * 1 人の料金
 */
export function peopleFields({ type, prices }: Pick<Event, "type" | "prices">, kinds: ReturnType<typeof entryKinds>) {
  if (type === "tournament")
    return [
      {
        id: "kind",
        label: "料金の種類",
        note: "",
        choices: kinds.map(({ id, name, price }) => ({ value: id, label: `${name}（${yen(price.visitor)}）` })),
      },
    ];
  const numbers = Array.from({ length: MAX_PEOPLE[type] + 1 }, (_, i) => i).slice(kinds.length > 1 ? 0 : 1);
  return kinds.map(({ id, name, price }) => ({
    id: `n-${id}`,
    label: isUniform(prices) ? "人数" : name,
    note: `1人 ${yen(price.visitor)}`,
    choices: numbers.map((count) => ({ value: String(count), label: `${count}人` })),
  }));
}

/** 選んだ人数では申し込めない、そのわけ。申し込めれば null */
export function peopleError(event: Event, counts: Counts) {
  const people = peopleOf(counts);
  const most = mostOf(event);
  if (!people) return "人数を選んでください。";
  const { unit } = EVENT_TYPES[event.type];
  return people > most ? `いま申し込めるのは、${most}${unit}までです。人数を選び直してください。` : null;
}

/** メンバーの料金のこと。until は、本人の、施設のメンバーの期限（メンバーでなければ null、本人を確かめていなければ undefined） */
export function memberNote(
  { prices, startAt }: Pick<Event, "prices" | "startAt">,
  counts: Counts,
  until: string | null | undefined,
) {
  const date = dateOf(startAt);
  const price = entryPrice(prices, counts, true);
  const isCheaper = price < entryPrice(prices, counts, false);
  if (until === undefined) return isCheaper ? `施設のメンバーは ${yen(price)}。` : "";
  if (until === null) return "";
  const isPartly = isCheaper && isMember(until, date) && peopleOf(counts) > 1;
  return `${memberText(until, date)}${isPartly ? "安くなるのは、本人の 1 人分だけです。" : ""}`;
}

// ---------- 確かめて、確定する ----------

/** 選んだ人数と、申し込む本人のメンバーの期限（court-rate.ts の isMember） */
type Asked = { counts: Counts; memberUntil: string | null };

/** 申し込むときの料金と、いま取り消すときのキャンセル料。terms は、確かめる画面で見せる内容（日時・コートと、booking.ts の termsOf） */
export function entryOffer(event: Event, { counts, memberUntil }: Asked, fees: CancelFee[], now: Date) {
  const { prices, startAt } = event;
  const price = entryPrice(prices, counts, isMember(memberUntil, dateOf(startAt)));
  const cancel = feeAt({ price, fees, startAt }, now);
  return { price, cancel, terms: `${periodText(event)}、${event.courts.join("・")}、${termsOf(price, cancel, fees)}` };
}

/**
 * いま申し込めるか。申し込めなければ、そのわけ（中止・締め切りの後・満員は event-status.ts の stateOf と同じ、short は残りが
 * 足りない、limit は先の予約（いま ahead 件）が上限に達している）。料金は、ここで計算し直す。見せたもの（shown）と違えば
 * changed で、見せ直してから確定してもらう
 */
export function checkEntry(
  event: Event,
  asked: Asked,
  { fees, ahead, shown }: { fees: CancelFee[]; ahead: number; shown?: string | undefined },
  now: Date,
) {
  const state = stateOf(event, now);
  if (state !== "open") return { result: state } as const;
  if (peopleError(event, asked.counts)) return { result: "short" } as const;
  if (ahead >= MAX_AHEAD) return { result: "limit" } as const;
  const offer = entryOffer(event, asked, fees, now);
  return { result: offer.terms === shown ? "ok" : "changed", ...offer } as const;
}

// ---------- キャンセル待ち ----------

/** 待つ人数を選ぶときのイベント。いまの残りは見ないで、定員まで選べるようにする */
export const forWaiting = <E extends Event>(event: E): E => ({ ...event, entered: 0 });

/**
 * いま、キャンセル待ちに登録できるか（ok）。できなければ、そのわけ（open は空きがあって申し込める、canceled・closed は
 * event-status.ts の stateOf と同じ、short は選べない人数）
 */
export function checkWait(event: Event, counts: Counts, now: Date) {
  const state = stateOf(event, now);
  if (state !== "full") return state;
  return peopleError(forWaiting(event), counts) ? "short" : "ok";
}

/** 待っている人数 people で、いま申し込めるか（none は空きが無い、some は人数を減らせば申し込める） */
export function openingOf(event: Parameters<typeof leftOf>[0], people: number) {
  const left = leftOf(event);
  if (!left) return "none";
  return left < people ? "some" : "all";
}
