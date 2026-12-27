// イベントを作る・複製する（docs/booking-staff.md「イベント」）。毎週くり返すこともできる。複製は、もとの内容を入れた作る欄を開くだけで、
// 作る経路は同じ。複製するイベントは、前のイベントの一覧（recent）からも選べる。使えるのは、代表者・管理者・担当者
import { Hono } from "hono";
import { z } from "zod";
import { bareName } from "../../domain/customer.ts";
import { countError, EVENT_TYPE_IDS, EVENT_TYPES, MAX_RECENT } from "../../domain/event.ts";
import { addDays, dateOf, timeOf } from "../../domain/jst.ts";
import { copyDate, LEDGER_DAYS, weeksFrom } from "../../domain/ledger.ts";
import { periodParts, periodText, placeText } from "../../domain/schedule.ts";
import { isManager } from "../../domain/tenant.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { type Event, placeOf } from "../../http/events.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { checkValues, field, readPrices, sentValues } from "../../http/forms.ts";
import { courtName, eventLink, movedTo, onStaffEvent, opened, shownKinds } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { CHOICES, contentValues, errorList, isGone, limitForm, typeForm, type Values, WEEKS } from "./forms.ts";
import { placeChoices, placeValues, readPlace, refusalsOf } from "./place.ts";
import { recentBody } from "./list-views.ts";
import { MAX_NAME, newBody, noCourtBody } from "./views.ts";

export const newEvent = new Hono<AppEnv>();

const PATH = "/staff/t/:id/events/new";
const SAME = "同じ内容で、もう入っています。ほかの日時かコートを選んでください。";
const listOf = (o: OpenedFacility) => `/staff/t/${o.tenant.id}/events`;

/** 作る欄。values の from は、複製するもとのイベントの ID（やめると、そこに戻る）。lead は、はじめから入れてある値の案内 */
function newPage(
  c: C,
  o: OpenedFacility,
  values: Values,
  errors: FieldError[] = [],
  status: 200 | 400 = 200,
  lead: string | null = null,
) {
  const choices = placeChoices(o);
  const settings = isManager(o.role) ? `/staff/t/${o.tenant.id}/settings/courts` : null;
  const body = choices.times.length
    ? newBody({
        ...choices,
        action: `${listOf(o)}/new`,
        back: values["from"] ? eventLink(o, values["from"]) : listOf(o),
        again: values["from"] ? `${listOf(o)}/recent` : null,
        lead,
        values,
        errors,
        types: EVENT_TYPE_IDS.map((id) => ({ value: id, label: EVENT_TYPES[id].label })),
        weeks: WEEKS.map((count) => ({ value: String(count), label: count > 1 ? `${count} 回` : "しない" })),
        ...CHOICES,
        kinds: shownKinds(o),
      })
    : noCourtBody(settings);
  return render(c, "イベントを作る", body, { frame: tenantFrame(c, o), wide: true, form: true, status });
}

/** 送られた値を、すべて確かめる。誤りは、画面の順（newBody）に並べる */
function readNew(o: OpenedFacility, sent: Values, now: Date) {
  const kinds = shownKinds(o);
  const what = checkValues(typeForm, sent);
  const placed = readPlace(o, sent, now);
  const limit = checkValues(limitForm, sent);
  const { prices, errors: priceErrors } = readPrices(kinds, sent);
  const priceFields = kinds.flatMap(({ id }) => [`price-${id}-visitor`, `price-${id}-member`]);
  const whatErrors = what.ok ? [] : what.errors;
  const placeErrors = placed.ok ? [] : placed.errors;
  const errors: FieldError[] = [
    ...(sent["from"] ? [...placeErrors, ...whatErrors] : [...whatErrors, ...placeErrors]),
    ...(limit.ok ? [] : limit.errors),
    ...(what.ok && limit.ok ? errorList(countError(what.data.type, limit.data, 0)) : []),
    ...(isGone(sent, "price-", priceFields)
      ? errorOn(priceFields[0] ?? "", "料金を入れた種類に、使えなくなったものがあります。確かめてください。")
      : priceErrors),
  ];
  return what.ok && placed.ok && limit.ok && !errors.length
    ? ({ ok: true, event: { ...what.data, ...limit.data, prices }, placed } as const)
    : ({ ok: false, errors } as const);
}
type New = Extract<ReturnType<typeof readNew>, { ok: true }>;

/** 比べるための、作るときに決めるもの（日時とコートのほか）のすべて */
const contentOf = (event: New["event"]) => JSON.stringify([event.type, contentValues(event), event.prices]);
type Times = Parameters<C["var"]["store"]["events"]["add"]>[1]["times"];
/**
 * 中身がすべて同じイベントが、もうすべての日にあれば（二重に送られた）、その 1 つめ。どこかを直して送り直したものは、先のイベントとは
 * 別のものとする（直したことが、黙って消えないように）
 */
async function sameEvent(c: C, o: OpenedFacility, { event, placed }: New, times: Times) {
  const courts = placed.chosen.map(({ name }) => name).join();
  const isSame = (e: Event, { startAt, endAt }: Times[number]) =>
    contentOf(e) === contentOf(event) &&
    e.startAt.getTime() === startAt.getTime() &&
    e.endAt.getTime() === endAt.getTime() &&
    e.courts.join() === courts;
  const found = await Promise.all(
    times.map(async (time) => {
      const events = await c.var.store.events.between(o.tenant.id, time.startAt, time.endAt);
      return events.find((e) => isSame(e, time));
    }),
  );
  return found.every(Boolean) ? found[0] : undefined;
}

/** 「数字」の画面から、曜日と時間を選んで開いたら、その日時を入れておく。日時の欄は下にあるので、入れたことを、上に書く */
newEvent.get(
  PATH,
  opened((c, o) => {
    const usual = {
      type: "pickup",
      level: "",
      start: String(19 * 60),
      end: String(21 * 60),
      weeks: "1",
      closeHours: "1",
      showName: o.facility.showEvent ? "1" : "",
    };
    const asked = movedTo(c);
    if (!asked) return newPage(c, o, usual);
    const { date, start, end } = asked;
    const values = { ...usual, date, start, end };
    // コートは、これから選ぶので、無いことを誤りにしない
    const placed = readPlace(o, values, new Date());
    const errors = placed.ok ? [] : placed.errors.filter((error) => error.field !== "courts");
    if (errors.length) return newPage(c, o, values, errors);
    const period = periodText({ startAt: timeOf(date, Number(start)), endAt: timeOf(date, Number(end)) });
    return newPage(c, o, values, [], 200, `日付と時間に、${period} を入れてあります。`);
  }),
);

// ---------- 前のイベントから作る ----------

const searchForm = z.object({ q: field.transform((v) => v.trim().slice(0, MAX_NAME)) });

/** 何を出しているか。count は、見つかった数 */
function leadOf(text: string, count: number) {
  const isCut = count > MAX_RECENT;
  if (text) {
    if (!count) return `「${text}」が入っているイベントは、この 1 年にはありません。`;
    return isCut
      ? `「${text}」が入っているイベントを、${MAX_RECENT} 件まで出しています。もっと長い文字でさがしてください。`
      : `「${text}」が入っているイベントです。`;
  }
  return isCut
    ? `新しい順に、${MAX_RECENT} 件まで出しています。ほかのイベントは、名前でさがしてください。`
    : "新しい順です。同じ内容のイベントは、1 つにまとめて、いちばん後の日を出しています。";
}

/** 複製するイベントを選ぶ。出すのは、前の 1 年と、これからのイベント。1 つも無ければ、選ぶものが無いので、空の欄へ進む */
newEvent.get(
  "/staff/t/:id/events/recent",
  opened(async (c, o) => {
    const { q: text } = searchForm.parse(c.req.query());
    const since = timeOf(addDays(dateOf(new Date()), -LEDGER_DAYS), 0);
    const found = await c.var.store.events.recent(o.tenant.id, bareName(text), since);
    const list = listOf(o);
    if (!found.length && !text) return c.redirect(`${list}/new`);
    const body = recentBody({
      base: `${list}/recent`,
      fresh: `${list}/new`,
      ended: `${list}/ended`,
      back: list,
      text,
      lead: leadOf(text, found.length),
      cards: found.slice(0, MAX_RECENT).map(({ courtIds, ...event }) => ({
        href: `${eventLink(o, event.id)}/copy`,
        name: event.name,
        ...periodParts(event),
        place: placeOf({ ...event, courts: courtIds.map((id) => courtName(o, id)) }),
      })),
    });
    return render(c, "前のイベントから作る", body, { frame: tenantFrame(c, o), wide: true });
  }),
);

/** もとのイベントを、作る欄の値にする。日時は、1 週間後の同じ時間か、台帳でつかんで動かした先（moved） */
function copied(event: Event, moved: ReturnType<typeof movedTo>, now: Date): Values {
  const { id, type, startAt, prices } = event;
  return {
    from: id,
    type,
    ...contentValues(event),
    ...placeValues(event, moved ?? { date: copyDate(dateOf(startAt), dateOf(now)) }),
    weeks: "1",
    ...Object.fromEntries(
      Object.entries(prices).flatMap(([kind, { visitor, member }]) => [
        [`price-${kind}-visitor`, String(visitor)],
        [`price-${kind}-member`, String(member)],
      ]),
    ),
  };
}

/** もとのまま作れない所（隠したコート、過ぎた時刻など）は、開いたときから知らせる */
newEvent.get(
  "/staff/t/:id/events/:eventId/copy",
  onStaffEvent((c, o, event) => {
    const now = new Date();
    const values = copied(event, movedTo(c), now);
    const v = readNew(o, values, now);
    return newPage(c, o, values, v.ok ? [] : v.errors);
  }),
);

newEvent.post(
  PATH,
  opened(async (c, o) => {
    const now = new Date();
    const sent = await sentValues(c);
    const v = readNew(o, sent, now);
    if (!v.ok) return newPage(c, o, sent, v.errors, 400);

    const { when, chosen } = v.placed;
    const { date, start, end, weeks } = when;
    const dates = weeksFrom(date, now).slice(0, weeks);
    const names = chosen.map(({ name }) => name).join("・");
    const times = dates.map((day) => {
      const span = { startAt: timeOf(day, start), endAt: timeOf(day, end) };
      return { ...span, detail: placeText(names, span) };
    });
    const show = (id: string) =>
      c.redirect(weeks > 1 ? `${listOf(o)}?done=weekly` : `${eventLink(o, id)}?done=created`);

    const refused = await refusalsOf(c, o, v.placed, dates);
    const id = refused.length
      ? null
      : await c.var.store.events.add(
          o.tenant.id,
          { ...v.event, courtIds: chosen.map((court) => court.id), times },
          staffActor(c, o),
        );
    if (id) return show(id);
    const same = await sameEvent(c, o, v, times);
    // 複製（from）なら、もとのイベントか、毎週くり返したほかの回かもしれないので、作ったものとしては見せない
    if (same) return sent["from"] ? newPage(c, o, sent, errorOn("courts", SAME), 400) : show(same.id);
    // 空きを確かめた後に、ほかの人が入れたなら、もう一度確かめて、ふさがった日を出す
    const latest = refused.length ? refused : await refusalsOf(c, o, v.placed, dates);
    const lead =
      weeks > 1 ? "入れられない日があるので、1 つも作っていません。" : "コートに入れられないので、作っていません。";
    return newPage(c, o, sent, errorOn("courts", lead + latest.join("")), 400);
  }),
);
