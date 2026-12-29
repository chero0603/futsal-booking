// イベントの名簿（docs/booking.md「イベントの申し込み」）。申し込んだ人を受け付け、申し込みを取り消す
import { Hono } from "hono";
import { customerCode, customerText, isActive } from "../../domain/booking.ts";
import { canceledMail } from "../../domain/booking-mail.ts";
import { yen } from "../../domain/court-rate.ts";
import { countsText } from "../../domain/entry.ts";
import { audienceOf } from "../../domain/event-message.ts";
import { canChange, isAccepting } from "../../domain/event-status.ts";
import { periodParts } from "../../domain/schedule.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { type Event, openedNotice } from "../../http/events.ts";
import { sentValues } from "../../http/forms.ts";
import {
  cancelFees,
  chosenFee,
  eventLink,
  FEE_CHANGED,
  onStaffEvent,
  sentVisit,
  stateOf,
  visitButtons,
} from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { whenText } from "../../http/views/whole.ts";
import { messagePath } from "./message.ts";
import { dayOf } from "./series.ts";
import { cancelEntryBody } from "./views.ts";

export const roster = new Hono<AppEnv>();

/** 申し込みを足す画面（new-entry.ts） */
export const newEntryPath = (o: OpenedFacility, { id }: Pick<Event, "id">) => `${eventLink(o, id)}/entries/new`;

const ENTRY = "/staff/t/:id/events/:eventId/entries/:entryId";
type Entry = NonNullable<Awaited<ReturnType<C["var"]["store"]["entries"]["find"]>>>;

/** 名簿に出すもの。取り消した申し込みは、後ろに並ぶ */
const rosterOf = (o: OpenedFacility, event: Event, entries: Entry[], now: Date) =>
  entries.map((entry) => {
    const path = `${eventLink(o, event.id)}/entries/${entry.id}`;
    return {
      id: entry.id,
      name: customerText(entry.name),
      caution: entry.caution,
      phone: entry.phone,
      people: countsText(event, o.facility.kinds, entry.counts),
      price: yen(entry.price),
      code: customerCode(entry),
      state: stateOf(entry),
      action: `${path}/visit`,
      visits: visitButtons(entry, now),
      cancel: isActive(entry.status) ? `${path}/cancel` : null,
    };
  });

/** 名簿の下に出す、キャンセル待ちの人（登録した順） */
const waitersOf = async (c: C, o: OpenedFacility, event: Event) =>
  (await c.var.store.waits.ofEvent(o.tenant.id, event.id)).map(({ name, phone, counts }) => ({
    name,
    phone,
    people: countsText(event, o.facility.kinds, counts),
  }));

/**
 * 中止を、メールで知らせられなかった人（情報を消した人は除く）。毎週まとめて作ったものなら、一緒に中止したほかの回の分も、1 人 1 行にまとめ、
 * 回の日付も書く
 */
async function callsOf(c: C, o: OpenedFacility, event: Event, entries: Entry[]) {
  const peopleText = (counts: Entry["counts"]) => countsText(event, o.facility.kinds, counts);
  if (!event.seriesId || !event.canceledAt)
    return entries
      .filter(({ unreached, name }) => unreached && name)
      .map(({ name, phone, counts }) => ({ name, phone, people: peopleText(counts) }));
  const found = await c.var.store.eventSeries.calls(o.tenant.id, event.seriesId, event.canceledAt);
  const byCustomer = Map.groupBy(found, ({ customerId }) => customerId);
  return [...byCustomer.values()].flatMap((list) =>
    list.slice(0, 1).map(({ name, phone }) => ({
      name,
      phone,
      people: list.map((entry) => `${dayOf(entry)} ${peopleText(entry.counts)}`).join("、"),
    })),
  );
}

/** 申し込んだ人と、待っている人。お客さんの名前と電話番号が入るので、施設の中の人（domain/tenant.ts の isInsider）にだけ見せる */
export async function peopleOf(c: C, o: OpenedFacility, event: Event, now: Date) {
  const entries = await c.var.store.entries.ofEvent(o.tenant.id, event.id);
  const { mailed, unmailed } = audienceOf(entries);
  return {
    add: canChange(event, now) ? newEntryPath(o, event) : null,
    message: mailed + unmailed.length ? messagePath(o, event) : null,
    calls: await callsOf(c, o, event, entries),
    roster: rosterOf(o, event, entries, now),
    waiters: await waitersOf(c, o, event),
    waitNote: isAccepting(event, now)
      ? "空きが出ると、全員にメールが届きます。先に申し込んだ人から入ります。"
      : "申し込みの締め切りを過ぎたので、キャンセル待ちは終わりました。",
  };
}

/** この施設のイベントが空くことを、待っている全員に知らせる文 */
export const openedOf = (c: C, { tenant, facility }: OpenedFacility, event: Event, now: Date) => {
  const slug = facility.publishedAt && facility.slug;
  return openedNotice(c, { name: tenant.name, phone: facility.phone, slug }, event, now);
};

/** URL の申し込みを開いて、run に進む。ほかの施設やイベントの申し込みと、無い申し込みは 404 */
const onEntry = (run: (c: C, o: OpenedFacility, v: { event: Event; entry: Entry }) => Response | Promise<Response>) =>
  onStaffEvent(async (c, o, event) => {
    const entry = await c.var.store.entries.find(o.tenant.id, event.id, c.req.param("entryId") ?? "");
    return entry ? run(c, o, { event, entry }) : c.notFound();
  });

/** 名簿の、申し込みの行へのリンク */
export const rowLink = (o: OpenedFacility, { eventId, id }: Pick<Entry, "eventId" | "id">, done = "") =>
  `${eventLink(o, eventId)}${done && `?done=${done}`}#e-${id}`;

/** 受付の操作。いまの状態からできないものは、何もせずに、いまの状態を見せる */
roster.post(
  `${ENTRY}/visit`,
  onEntry(async (c, o, { entry }) => {
    const after = await sentVisit(c, entry);
    if (after) await c.var.store.entries.visit(o.tenant.id, entry, after, staffActor(c, o));
    return c.redirect(rowLink(o, entry));
  }),
);

/** 取り消す前に、取り消した側とキャンセル料を選ぶ。もう取り消したか、来なかった申し込みなら、名簿を見せる */
function cancelPage(c: C, o: OpenedFacility, { event, entry }: { event: Event; entry: Entry }, error?: string) {
  if (!isActive(entry.status)) return c.redirect(rowLink(o, entry));
  const body = cancelEntryBody({
    name: customerText(entry.name, " 様"),
    event: event.name,
    when: whenText(periodParts(event)),
    people: countsText(event, o.facility.kinds, entry.counts),
    price: yen(entry.price),
    error: error ?? null,
    action: `${eventLink(o, event.id)}/entries/${entry.id}/cancel`,
    ...cancelFees(entry),
    mailed: entry.email !== null,
    back: rowLink(o, entry),
  });
  return render(c, "申し込みを取り消す", body, { frame: tenantFrame(c, o), status: error ? 400 : 200 });
}

roster.get(
  `${ENTRY}/cancel`,
  onEntry((c, o, v) => cancelPage(c, o, v)),
);

/** 見ていた内容のままなら取り消す。ほかの人が先に変えていたら、いまの内容を出し直す。sent は、押したボタンの値 */
async function cancel(
  c: C,
  o: OpenedFacility,
  { event, entry }: { event: Event; entry: Entry },
  sent: string | undefined,
): Promise<Response> {
  // もう取り消した申し込み（二重に送られたとき）と、来なかった申し込みは、そのまま見せる
  if (!isActive(entry.status)) return c.redirect(rowLink(o, entry));
  const chosen = chosenFee(entry, sent);
  if (!chosen) return cancelPage(c, o, { event, entry }, FEE_CHANGED);

  const { fee, detail, canceledBy } = chosen;
  const what = { event: event.name, entered: `${event.name}（${countsText(event, o.facility.kinds, entry.counts)}）` };
  const place = { facility: o.tenant.name, phone: o.facility.phone, ...what };
  const mail = entry.email
    ? canceledMail(c.env.config, { ...place, to: entry.email }, entry, { fee, by: "facility" })
    : null;
  const log = { actor: staffActor(c, o), detail, canceledBy };
  const opened = openedOf(c, o, event, new Date());
  const { entries } = c.var.store;
  if (await entries.cancel(o.tenant.id, entry, fee, log, mail, opened)) {
    c.var.sendQueuedMails();
    return c.redirect(rowLink(o, entry, "entry-canceled"));
  }
  // 読んでから書き込むまでに、ほかの人が変えた
  const latest = await entries.find(o.tenant.id, event.id, entry.id);
  return latest ? cancel(c, o, { event, entry: latest }, sent) : c.notFound();
}
roster.post(
  `${ENTRY}/cancel`,
  onEntry(async (c, o, v) => cancel(c, o, v, (await sentValues(c))["fee"])),
);
