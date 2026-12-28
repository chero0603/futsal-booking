// 毎週まとめて作ったイベント（まとまり）を、「この回から後」だけまとめて直すか中止するときの決まり（docs/booking-staff.md「イベント」）
import {
  closeText,
  contentChange,
  countError,
  EVENT_TYPES,
  type EventContent,
  type EventType,
  LABELS,
} from "./event.ts";
import { LEVELS } from "./event-signs.ts";
import { canChange, isAccepting, isDecided } from "./event-status.ts";
import { sha256 } from "./hash.ts";
import { dateOf, timeOf } from "./jst.ts";
import { lentChecker } from "./ledger.ts";
import { type CourtUse, type Period, periodParts, whenOf } from "./schedule.ts";

/** まとまりの 1 回。前の回と、終わった回と、中止した回も入る。version は、直した回数で変わる版 */
type Week = Period & { id: string; canceledAt: Date | null; version: number };

/** 何回めかと、全部の回の数と、前と次の回（無ければ undefined）。weeks は、始まる順の、まとまりのすべての回 */
export function positionOf<T extends Pick<Week, "id">>(weeks: T[], id: string) {
  const at = weeks.findIndex((week) => week.id === id);
  return { number: at + 1, total: weeks.length, previous: weeks[at - 1], next: weeks[at + 1] };
}
/** この回と、その後の、まだ変えられる回。終わった回と、中止した回は入らない */
export const weeksAfter = <T extends Week>(weeks: T[], { startAt }: Pick<Week, "startAt">, now: Date) =>
  weeks.filter((week) => week.startAt >= startAt && canChange(week, now));

// ---------- まとめて直す ----------

/** 直す前か後の、1 回の中身。courts は、使う面の名前 */
type Content = EventContent & Period & { type: EventType; courtIds: string[]; courts: string[] };
/**
 * 直す回。entered は申し込みのある人数、hasEntries は、申し込みが 1 件でも入ったか（取り消したものも）、entrants は、申し込んでいる人を並べた文字
 * （src/infra/db/events.ts の ENTRANTS）
 */
type Target = Content & { id: string; version: number; entered: number; hasEntries: boolean; entrants: string };

const isSameSet = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));
const hoursOf = (v: Period) => periodParts(v).hours;
const amount = ({ type }: Pick<Content, "type">, count: number) => `${count}${EVENT_TYPES[type].unit}`;

/** 内容の欄の値を、画面に出す文。説明は長いので、書かない（空） */
function valueText(key: keyof EventContent, v: Content) {
  if (key === "name") return v.name;
  if (key === "about") return "";
  if (key === "level") return v.level ? LEVELS[v.level] : "決めない";
  if (key === "closeHours") return closeText(v.closeHours);
  if (key === "showName") return v.showName ? "出す" : "出さない";
  if (key === "capacity" || key === "minimum") return v[key] === null ? "なし" : amount(v, v[key]);
  return v[key] ? "あり" : "なし";
}
/** 後の回に写す項目 1 つ */
type Item = { label: string; isSame: (a: Content, b: Content) => boolean; textOf: (v: Content) => string };
/** 時間とコートは、別々に写す。コートは、並べ直した後だと、同じ面でも保存した順が違うので、面の集まりで比べる */
const ITEMS: Item[] = [
  { label: "時間", isSame: (a, b) => hoursOf(a) === hoursOf(b), textOf: hoursOf },
  { label: "コート", isSame: (a, b) => isSameSet(a.courtIds, b.courtIds), textOf: ({ courts }) => courts.join("・") },
  ...LABELS.map(([key, label]) => ({
    label,
    isSame: (a: Content, b: Content) => a[key] === b[key],
    textOf: (v: Content) => valueText(key, v),
  })),
];
const changedItems = (before: Content, after: Content) => ITEMS.filter((item) => !item.isSame(before, after));

/** この回で変えた所の、名前と、前と後の値（説明は、名前だけ） */
export const changesOf = (before: Content, after: Content) =>
  changedItems(before, after).map(({ label, textOf }) => ({ label, from: textOf(before), to: textOf(after) }));

/**
 * コートに入れられるかを見分けるもの。courts は台帳のコート（ledger.ts の ledgerCourts。つなげて貸すコートも入る）、all は施設のコートの
 * すべて（使えないコートの名前を引く）、uses は、後の回を動かす先のふさがり
 */
type Hall = {
  courts: Parameters<typeof lentChecker>[0];
  all: { id: string; name: string }[];
  uses: (Pick<CourtUse, "courtId" | "startAt" | "endAt"> & { eventId: string | null })[];
  step: number;
};
type Place = Period & { courtIds: string[] };

/**
 * 時間とコートを変えられない理由（変えられるなら null）を返す関数を作る。take は、動かすと決めた回の、動かした先も、ふさがっていると数える
 * （同じ日に 2 回あると、同じ所に動くため）
 */
function placeChecker({ courts, all, uses, step }: Hall) {
  const isLent = lentChecker(courts);
  const busy = [...uses];
  const reasonFor = ({ id, hasEntries }: Target, { startAt, endAt, courtIds }: Place) => {
    if (hasEntries) return "申し込みが入ったことがあるので";
    const namesOf = (isBad: (courtId: string) => boolean) =>
      all.flatMap((court) => (courtIds.includes(court.id) && isBad(court.id) ? [court.name] : [])).join("・");
    const gone = namesOf((courtId) => !courts.some((court) => court.id === courtId));
    if (gone) return `${gone}は、いま使えないので`;
    const others = busy.filter((use) => use.eventId !== id && use.startAt < endAt && startAt < use.endAt);
    const taken = namesOf((courtId) => others.some((use) => use.courtId === courtId));
    if (taken) return `${taken}がふさがっているので`;
    const when = whenOf({ startAt, endAt });
    const isOffStep = when.start % step !== 0 || when.end % step !== 0;
    const closed = namesOf((courtId) => isOffStep || !isLent({ id: courtId, parts: null }, when));
    return closed ? `${closed}の営業時間の外なので` : null;
  };
  return {
    refusalOf: (week: Target, place: Place) => {
      const reason = reasonFor(week, place);
      return reason && `${reason}、時間とコートは変わりません。`;
    },
    take: (id: string, { startAt, endAt, courtIds }: Place) => {
      busy.push(...courtIds.map((courtId) => ({ courtId, startAt, endAt, eventId: id })));
    },
  };
}

type Limit = Pick<EventContent, "capacity" | "minimum">;
/** 定員と最少の開催人数を変えられない理由。変えられるなら null */
function limitRefusal(week: Target, { capacity, minimum }: Limit) {
  const error = countError(week.type, { capacity, minimum }, week.entered);
  if (!error) return null;
  return error.field === "capacity"
    ? `もう ${amount(week, week.entered)}の申し込みがあるので、定員と最少の開催人数は変わりません（いまの定員 ${amount(week, week.capacity)}）。`
    : `定員（${amount(week, capacity)}）より、最少の開催人数（${amount(week, minimum ?? 0)}）が多くなるので、定員と最少の開催人数は変わりません。`;
}

/** 変える所の、いまの値が、この回（event）と違うときの文。後の回だけを先に直してあったことに、保存する前に気づけるようにする */
function nowText(items: Item[], event: Content, week: Content, after: Content) {
  const differs = items.filter((item) => !item.isSame(week, event) && !item.isSame(week, after));
  const shown = differs.flatMap(({ label, textOf }) => (textOf(week) ? [`${label} ${textOf(week)}`] : []));
  return [
    ...(shown.length ? [`いまは ${shown.join("・")}`] : []),
    ...(shown.length < differs.length ? ["説明は、この回と違います"] : []),
  ].join("。");
}

type Edited<W> = { event: Content & { id: string }; to: Content; weeks: W[] };
/**
 * この回（event）で変えた時間とコートを、後の回に写した先（weeks の順）。日付は、回ごとのまま。コートは、この回で変えていなければ、回ごとの
 * ものを残す（後の回だけ、別のコートにしてあることがある）
 */
export function placesAfter<W extends Content>({ event, to, weeks }: Edited<W>) {
  const { start, end } = whenOf(to);
  const isTimeChanged = hoursOf(event) !== hoursOf(to);
  const isCourtChanged = !isSameSet(event.courtIds, to.courtIds);
  return weeks.map((week) => {
    const date = dateOf(week.startAt);
    return {
      startAt: isTimeChanged ? timeOf(date, start) : week.startAt,
      endAt: isTimeChanged ? timeOf(date, end) : week.endAt,
      courtIds: isCourtChanged ? to.courtIds : week.courtIds,
      courts: isCourtChanged ? to.courts : week.courts,
    };
  });
}

/** 1 回を直した結果。kept は、元のままにする理由（変わるか、変える所でなければ null）、now は、nowText */
type Planned<W extends Target> = {
  week: W;
  after: W;
  isChanged: boolean;
  kept: { place: string | null; limit: string | null };
  now: string;
};
/**
 * この回（event）で変えた所だけを、後の回に写した結果。to は、この回を直した後（もう確かめてある）、weeks は、始まる順の、この回と後の回。
 * 日付は、回ごとのまま。入れられない回では、「時間とコート」か「定員と最少の開催人数」を、組ごとに元のままにする
 */
export function planAfter<W extends Target>(edited: Edited<W>, hall: Hall): Planned<W>[] {
  const { event, to, weeks } = edited;
  const items = changedItems(event, to);
  const places = placesAfter(edited);
  const { refusalOf, take } = placeChecker(hall);
  take(event.id, to);
  return weeks.map((week, i) => {
    const pick = <K extends keyof EventContent>(key: K) => (event[key] === to[key] ? week[key] : to[key]);
    const moved = places[i] ?? week;
    const isMoving = hoursOf(week) !== hoursOf(moved) || !isSameSet(week.courtIds, moved.courtIds);
    const limit = { capacity: pick("capacity"), minimum: pick("minimum") };
    const kept = { place: isMoving ? refusalOf(week, moved) : null, limit: limitRefusal(week, limit) };
    if (!kept.place) take(week.id, moved);
    const after = {
      ...week,
      name: pick("name"),
      about: pick("about"),
      level: pick("level"),
      alone: pick("alone"),
      ball: pick("ball"),
      bib: pick("bib"),
      shoes: pick("shoes"),
      closeHours: pick("closeHours"),
      showName: pick("showName"),
      ...(kept.limit ? {} : limit),
      ...(isMoving && !kept.place ? moved : {}),
    };
    const isChanged = changedItems(week, after).length > 0;
    return { week, after, isChanged, kept, now: nowText(items, event, week, after) };
  });
}

/** 長い中身を、画面で持ち回れる長さに縮めたもの。中身が違えば、違う文字になる */
const digest = async (value: unknown) => (await sha256(JSON.stringify(value))).slice(0, 16);
/** 回の内容と、日時と、使う面を縮めたもの */
const contentDigest = (v: Content) => digest([v.startAt, v.endAt, v.courtIds, ...LABELS.map(([key]) => v[key])]);

/**
 * 見せた結果を、送るときに持ち回る文字。回ごとの、見た版と、変わるかと、元のままの所があるかと、見せたもの（申し込み・理由・いまの値・
 * 空きのお知らせのメールが届く回（mailed）か）と、直した後の中身。版が同じなら、直す前の中身も同じ
 */
export async function seenOf<W extends Target>(plan: Planned<W>[], mailed: Planned<W>[]) {
  const shown = plan.map(async (planned) => {
    const { week, after, isChanged, kept, now } = planned;
    const marks = [isChanged, kept.place !== null || kept.limit !== null].map(Number);
    const state = await digest([week.entrants, week.hasEntries, kept, now, mailed.includes(planned)]);
    return [week.id, week.version, ...marks, state, await contentDigest(after)].join(":");
  });
  return (await Promise.all(shown)).join(",");
}
/**
 * 見せた結果（seen）のとおりに、もう保存してあるか（同じ送信が、2 回届いたとき）。してあれば、変わらない所が残ったか（partly）、すべて
 * 変わったか（saved）。してなければ null。版だけでは、ほかの人が、違う内容に直したときと見分けられないので、いまの中身（weeks）も比べる
 */
export async function savedAs(seen: string, weeks: (Content & Pick<Week, "id" | "version">)[]) {
  const states = weeks.map(async (week) => `${week.id}:${week.version}:${await contentDigest(week)}`);
  const current = new Set(await Promise.all(states));
  const shown = seen.split(",").map((text) => text.split(":"));
  const isSaved = shown.every(([id, version, isChanged, , , content]) =>
    current.has(`${id}:${Number(version) + Number(isChanged)}:${content}`),
  );
  if (!isSaved) return null;
  return shown.some(([, , , isKept]) => isKept === "1") ? "partly" : "saved";
}

/** 操作の記録に残す、回の数と期間（例: この回から後の 10 回（2027-01-08〜2027-03-12）） */
const rangeText = (weeks: Period[]) => {
  const dates = weeks.map(({ startAt }) => dateOf(startAt));
  return `この回から後の ${weeks.length} 回（${dates[0]}〜${dates.at(-1)}）`;
};
/** 使う面と時間（例: Bコート 19:00〜21:00） */
const spotOf = (v: Pick<Content, "courts"> & Period) => `${v.courts.join("・")} ${hoursOf(v)}`;
/** 使う面と時間が、ほかと違う回もあるので、文（text）が同じ回ごとに、日付を並べる（例: Bコート 19:00〜21:00（2027-01-01・2027-01-08）） */
const byText = (weeks: { text: string; startAt: Date }[]) =>
  [...Map.groupBy(weeks, ({ text }) => text)].map(
    ([text, same]) => `${text}（${same.map(({ startAt }) => dateOf(startAt)).join("・")}）`,
  );
/** まとめて直したことの記録。コートと時間の、回ごとの前と後と、ほかの直した所と、元のままの所がある回の数。名前と説明の中身は残さない */
export function changedText(plan: Planned<Target>[], event: Content, to: Content) {
  const keptIn = (part: "place" | "limit") => plan.filter(({ kept }) => kept[part]).length;
  const [place, limit] = [keptIn("place"), keptIn("limit")];
  const moves = plan.flatMap(({ week, after }) => {
    const [from, spot] = [spotOf(week), spotOf(after)];
    return from === spot ? [] : [{ text: `${from} → ${spot}`, startAt: week.startAt }];
  });
  const { startAt, endAt, courts } = event;
  const labels = contentChange(event, { ...to, startAt, endAt, courts });
  return [
    rangeText(plan.flatMap(({ week, isChanged }) => (isChanged ? [week] : []))),
    ...byText(moves),
    ...(labels ? [labels] : []),
    ...(place ? [`時間とコートが変わらない回 ${place}`] : []),
    ...(limit ? [`定員が変わらない回 ${limit}`] : []),
  ].join("、");
}

// ---------- まとめて中止する ----------

/** 中止する回 */
type Ending = Parameters<typeof isDecided>[0] &
  Parameters<typeof isAccepting>[0] & { id: string; version: number } & {
    entrants: string;
    waiters: string;
  };
/**
 * 見せた、中止する回（seenOf と同じ使い方）。申し込んでいる人（entrants）と待っている人（waiters）は、メールが届く人が変わるので、数でなく、だれか
 * で見分ける。待っている人は、知らせの届く、受付中の回の分だけ
 */
export async function cancelSeenOf(weeks: Ending[], now: Date) {
  const shown = weeks.map(async (week) => {
    const people = await digest([week.entrants, isAccepting(week, now) ? week.waiters : ""]);
    return [week.id, week.version, Number(isDecided(week)), people].join(":");
  });
  return (await Promise.all(shown)).join(",");
}
/** 見せた回（seen）を、もうすべて中止してあるか */
export const isCanceledAs = (seen: string, weeks: Pick<Week, "id" | "canceledAt">[]) =>
  seen.split(",").every((shown) => weeks.some((week) => week.canceledAt && week.id === shown.split(":")[0]));
/** まとめて中止したことの記録。コートと時間は、回ごとのもの */
export const canceledText = (weeks: (Pick<Content, "courts"> & Period)[]) =>
  [rangeText(weeks), ...byText(weeks.map((week) => ({ text: spotOf(week), startAt: week.startAt })))].join("、");
