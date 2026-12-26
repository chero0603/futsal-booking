// イベントに申し込む画面（entry.ts）と、キャンセル待ちに登録する画面（wait.ts）で、いっしょに使うもの。どちらも、人数を「−」「＋」で
// 選び、名前と電話番号を確かめて送る 1 つの画面で、人数は URL に持つ（JavaScript が無くても選べ、本人を確かめた後も同じ人数で戻れる）
import { choicesOf, countsOf, entryKinds, isKindGone, peopleError } from "../../domain/entry.ts";
import { EVENT_TYPES } from "../../domain/event.ts";
import { type Counts, isUniform, peopleOf } from "../../domain/event-price.ts";
import { maskPhone } from "../../domain/phone.ts";
import { periodParts } from "../../domain/schedule.ts";
import type { C } from "../../http/context.ts";
import { askedCounts, type entryPath, eventPath } from "../../http/entry.ts";
import type { Event } from "../../http/events.ts";
import { type Facility, onFacility } from "../../http/facility.ts";
import { checkValues } from "../../http/forms.ts";
import { type Applicant, applicantOf, contactForm, contactOf, type Filled } from "./confirm.ts";
import type { PeopleRow } from "./views.ts";

/**
 * 開いたイベントと、選んだ人数。isGone は、選んだ後で施設が隠した種類があったか。そのときの counts は、残った種類だけの人数で、asked は、
 * 頼まれたとおりの人数
 */
export type Opened = { facility: Facility; event: Event; counts: Counts; asked: Counts; isGone: boolean };
type PathOf = typeof entryPath;

/** 選んでいた種類が、選べなくなったときの知らせ */
const KIND_GONE = "選んでいた料金の種類では、申し込めなくなりました。まだ申し込んでいません。選び直してください。";

export const findEvent = (c: C, { tenantId }: Facility) =>
  c.var.store.events.find(tenantId, c.req.param("eventId") ?? "");
/** もう申し込んでいれば、その申し込み */
export const entered = (c: C, { facility, event }: Opened, who: Applicant) =>
  c.var.store.ownBookings.entered(facility.tenantId, event.id, who);

/** イベントのページに戻す。error は、そこで出す知らせ（features/facility/events.ts の LOST） */
export const toEvent = (
  c: C,
  { facility, event }: Pick<Opened, "facility" | "event">,
  error?: "taken" | "closed" | "opened",
) => c.redirect(`${eventPath(facility, event)}${error ? `?error=${error}` : ""}`);

/**
 * URL のイベントを開いて、run に進む。無いイベントは 404、料金の準備中は、イベントのページで知らせる。pathOf は、この画面の URL
 * （本人を確かめた後に戻る）
 */
export const onEvent = (pathOf: PathOf, run: (c: C, o: Opened, who: Applicant) => Promise<Response>) =>
  onFacility(async (c, facility) => {
    const event = await findEvent(c, facility);
    if (!event) return c.notFound();
    const kinds = entryKinds(event, facility.kinds);
    if (!kinds.length) return toEvent(c, { facility, event });
    const sent = askedCounts(c);
    const isGone = isKindGone(event, kinds, sent);
    const counts = countsOf(event, kinds, sent);
    // 隠れた種類は、本人を確かめた後にも知らせられるように、頼まれたまま戻す
    const asked = isGone ? sent : counts;
    const who = await applicantOf(c, facility, pathOf(facility, event, asked));
    return who instanceof Response ? who : run(c, { facility, event, counts, asked, isGone }, who);
  });

// ---------- 画面 ----------

/**
 * 1 つの種類の「−」「＋」の行き先。残りが減って、いまの人数では申し込めないときは、「−」を 1 回押せば申し込める人数にする（ほかの種類が
 * 多くて、それでも申し込めなければ、1 人ずつ減らす）
 */
function stepsOf(event: Event, counts: Counts, { id, options }: ReturnType<typeof choicesOf>[number]) {
  const now = counts[id] ?? 0;
  const open = options.flatMap(({ counts: next }) => (next ? [{ count: next[id] ?? 0, next }] : []));
  const fewer = open.filter(({ count }) => count < now).reverse();
  return {
    less: fewer.find(({ next }) => !peopleError(event, next)) ?? fewer[0],
    more: open.find(({ count }) => count > now),
  };
}

/** 人数の行。料金の種類で金額が違えば、種類ごと。大会は 1 チームずつなので、種類を選ぶだけ。showPrice は、料金も出すか */
function peopleRows(o: Opened, event: Event, pathOf: PathOf, showPrice: boolean): PeopleRow[] {
  const { facility, counts } = o;
  const { unit } = EVENT_TYPES[event.type];
  const choices = choicesOf(event, entryKinds(event, facility.kinds), counts);
  if (event.type === "tournament") {
    const options = choices.flatMap(({ options }) => options);
    const kinds = options.flatMap(({ label, note = "", counts: next, current }) =>
      next ? [{ label, note: showPrice ? note : "", href: pathOf(facility, event, next), current }] : [],
    );
    return [{ text: `1${unit}`, note: "", steps: null, kinds }];
  }
  return choices.map((choice) => {
    // 種類を分けないときは、種類の名前を出さない
    const kind = isUniform(event.prices) ? "" : choice.label;
    const { less, more } = stepsOf(event, counts, choice);
    const step = (name: string, to: typeof less, none: string) => ({
      id: `${name}-${choice.id}`,
      label: to ? `${kind && `${kind}を`}${to.count}${unit}にする` : none,
      href: to ? pathOf(facility, event, to.next) : null,
    });
    return {
      text: `${kind && `${kind} `}${counts[choice.id] ?? 0}${unit}`,
      note: showPrice ? choice.note : "",
      steps: [step("less", less, "これより減らせません"), step("more", more, "これより増やせません")],
      kinds: [],
    };
  });
}

/** 前に入れた名前と電話番号。そのまま使えるときだけ、たたんで見せる（電話番号は伏せる）。使えなければ null で、欄を開いて出す */
function knownOf({ values }: Filled) {
  const v = checkValues(contactForm, values);
  return v.ok ? { name: v.data.name, phone: maskPhone(v.data.phone) } : null;
}

/** 申し込む画面と、待つ画面に、同じように出すもの。event は、残りの数え方が違うので、画面ごとに渡す（待つときは、定員まで選べる） */
export function askOf(
  o: Opened,
  who: Applicant,
  v: { event: Event; pathOf: PathOf; showPrice: boolean },
  filled: Filled,
) {
  const { facility, counts, isGone } = o;
  const { event, pathOf, showPrice } = v;
  return {
    ...contactOf(facility, who, pathOf(facility, event, counts), {
      ...filled,
      notice: isGone ? KIND_GONE : (filled.notice ?? null),
    }),
    known: who.member ? null : knownOf(filled),
    name: event.name,
    when: periodParts(event),
    facility: facility.name,
    courts: event.courts,
    people: peopleRows(o, event, pathOf, showPrice),
    refusal: peopleError(event, counts),
    back: eventPath(facility, event),
  };
}
/** 選んだ人数の合計（例: 3人） */
export const totalPeople = ({ event, counts }: Opened) => `${peopleOf(counts)}${EVENT_TYPES[event.type].unit}`;
