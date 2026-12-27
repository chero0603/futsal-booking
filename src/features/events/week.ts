// 1 週間分のイベントと休業を、ほかの週にまとめて複製し、その回ごとに取り消す（docs/booking-staff.md「イベント」）。週を選ぶ → 作る回を
// 確かめる → 作る、の順に進む。確かめている間の回は、画面の欄で持ち回る（week-rows.ts）。1 度に出しきれない週は、作った後に、同じ複製の
// 続きとして確かめる（propose）。使えるのは、代表者・管理者・担当者
import { Hono } from "hono";
import { z } from "zod";
import { addDays, dateOf } from "../../domain/jst.ts";
import { fullDate, longDate, WEEK, weekdayText } from "../../domain/schedule.ts";
import { formatJst } from "../../domain/ua.ts";
import { MAX_COPIES, mondayOf, targetWeeks } from "../../domain/week-copy.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { errorOn, type FieldError, pageError } from "../../http/fields.ts";
import { sentValues } from "../../http/forms.ts";
import { askedDate, isVisible, opened } from "../../http/ledger.ts";
import { doneNotice, render } from "../../http/render.ts";
import { dayId } from "../../http/schedule.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import type { Html } from "../../http/views/layout.ts";
import type { Values } from "./forms.ts";
import { placeFor } from "./place.ts";
import {
  add,
  check,
  type Checked,
  type Found,
  newPlan,
  type Plan,
  readPlan,
  readSource,
  weeksIn,
} from "./week-rows.ts";
import { checkBody, runBody, weekBody } from "./week-views.ts";

export const weekCopy = new Hono<AppEnv>();

const PATH = "/staff/t/:id/events/week";
const listOf = (o: OpenedFacility) => `/staff/t/${o.tenant.id}/events`;
const topOf = (o: OpenedFacility) => `${listOf(o)}/week`;
/** 残りの週（rest）の、確かめる画面 */
const restOf = (o: OpenedFacility, { from, run, rest }: Plan) =>
  `${topOf(o)}?from=${from}&to=${rest.join(",")}&run=${run}`;
/** 作り終えた後に進む先。done は、知らせる文のコード。残りの週があれば、続けて確かめる */
const doneAt = (o: OpenedFacility, plan: Plan, done: "created" | "known") =>
  plan.rest.length ? `${restOf(o, plan)}&done=${done}` : `${topOf(o)}/${plan.run}?done=${done}`;
const page = (c: C, o: OpenedFacility, title: string, body: Html, status: 200 | 400 = 200) =>
  render(c, title, body, { frame: tenantFrame(c, o), form: true, status });

/** 週（月曜から日曜）の書き方 */
const weekText = (monday: string) => `${fullDate(monday)}〜${fullDate(addDays(monday, WEEK - 1))}`;
type Counts = { events: number; closures: number };
/** イベントと休業の数。無いほうは書かない */
const amountOf = ({ events, closures }: Counts, joint = "・") =>
  [events && `イベント ${events} 回`, closures && `休業 ${closures} 回`].filter(Boolean).join(joint);
const countIn = (list: { kind: "event" | "closure" }[]): Counts => ({
  events: list.filter(({ kind }) => kind === "event").length,
  closures: list.filter(({ kind }) => kind === "closure").length,
});
const bookingsOf = (o: OpenedFacility, { from, bookings }: Found["source"], week: string) => ({
  week,
  count: bookings,
  ledger: `/staff/t/${o.tenant.id}/schedule?date=${from}`,
});

// ---------- 週を選ぶ ----------

/** 送られた日付の入る週の月曜。日付でないか、見られない週なら今週 */
function askedWeek(sent: string | undefined) {
  const [week, today] = [mondayOf(askedDate(sent)), dateOf(new Date())];
  return isVisible(week, today) ? week : mondayOf(today);
}

/** 作る週の欄の名前 */
const weekField = (monday: string) => `to-${monday}`;
type Outcome = { sent?: Values; errors?: FieldError[]; notice?: string };

/** もとの週 from（月曜）と、作る週を選ぶ。sent は、選んであった週。はじめは、いちばん近い週に印を付ける */
async function weekPage(c: C, o: OpenedFacility, from: string, { sent, errors = [], notice }: Outcome = {}) {
  const today = dateOf(new Date());
  const [source, runs] = await Promise.all([readSource(c, o, from), c.var.store.weekCopies.list(o.tenant.id)]);
  const at = (days: number) => {
    const week = addDays(from, days);
    return isVisible(week, today) ? `${topOf(o)}?from=${week}` : null;
  };
  const body = weekBody({
    action: topOf(o),
    notice: notice ?? null,
    errors,
    from,
    period: `${longDate(from)}（${weekdayText(from)}）〜${fullDate(addDays(from, WEEK - 1))}`,
    isNow: from === mondayOf(today),
    previous: at(-WEEK),
    next: at(WEEK),
    amount: amountOf(countIn(source.items)) || null,
    canceled: source.canceled,
    bookings: bookingsOf(o, source, "この週"),
    weeks: targetWeeks(from, today).map((week, i) => ({
      id: weekField(week),
      label: weekText(week),
      checked: sent ? Boolean(sent[weekField(week)]) : i === 0,
    })),
    runs: runs.map((run) => ({
      href: `${topOf(o)}/${run.id}`,
      label: formatJst(run.createdAt),
      text: run.canceled ? "取り消し済み" : amountOf(run) || "残っている回はありません",
    })),
    back: listOf(o),
  });
  return page(c, o, "1 週間分を複製する", body, errors.length || notice ? 400 : 200);
}

weekCopy.get(
  PATH,
  opened((c, o) => {
    const from = askedWeek(c.req.query("from"));
    const run = z.uuid().safeParse(c.req.query("run")).data;
    const weeks = weeksIn(from, c.req.query("to"));
    if (!run || !weeks.length) return weekPage(c, o, from);
    const { notice } = doneNotice(c, REST_NOTICES);
    return propose(c, o, from, weeks, run, notice ? info(notice) : null);
  }),
);

/** 送られた回を読めないか、回の番号が、ほかの施設か取り込みのものなら、週から選び直してもらう */
const unread = (c: C, o: OpenedFacility, from: string | undefined) =>
  weekPage(c, o, askedWeek(from), { notice: "作る回を読み取れませんでした。もう一度、週を選んでください。" });

/** 選んだ週に並べて、確かめる画面へ進む */
function begin(c: C, o: OpenedFacility, sent: Values) {
  const from = askedWeek(sent["from"]);
  const weeks = targetWeeks(from, dateOf(new Date())).filter((week) => sent[weekField(week)]);
  return weeks.length
    ? propose(c, o, from, weeks, crypto.randomUUID())
    : weekPage(c, o, from, { sent, errors: errorOn("to", "作る週を、1 つ以上選んでください。") });
}

/** もとの週 from の予定を、週 weeks に並べて、確かめる画面を出す。入りきらない週は、その後に続ける。run は回の番号 */
async function propose(c: C, o: OpenedFacility, from: string, weeks: string[], run: string, notice: Notice = null) {
  const source = await readSource(c, o, from);
  const { length } = source.items;
  const sent = Object.fromEntries(weeks.map((week) => [weekField(week), "1"]));
  if (length > MAX_COPIES) return weekPage(c, o, from, { sent, errors: errorOn("to", tooMany(length)) });
  const plan = newPlan(source, weeks, run);
  const found = await check(c, o, plan);
  if (found.run?.canceled) return c.redirect(`${topOf(o)}/${run}`);
  if (found.entries.length) return checkPage(c, o, plan, found, notice);
  return found.run ? c.redirect(doneAt(o, plan, "known")) : weekPage(c, o, from, { sent });
}
const tooMany = (count: number) =>
  `この週には、イベントと休業が ${count} 回あります。まとめて複製できるのは、1 週に ${MAX_COPIES} 回までです。イベントの画面か台帳の「複製する」から、1 つずつ作ってください。`;

// ---------- 作る回を確かめる ----------

type Notice = Parameters<typeof checkBody>[0]["notice"];
/** 確かめた回（found）を、入れられない回と、作る回に分けて出す */
function checkPage(
  c: C,
  o: OpenedFacility,
  plan: Plan,
  found: Found,
  notice: Notice = null,
  errors: FieldError[] = [],
) {
  const { from, run, rest } = plan;
  const { source, made, entries } = found;
  const { surfaces, times } = placeFor(o);
  const [bad, good] = [entries.filter((v) => v.problem), entries.filter((v) => !v.problem)];
  const chosen = good.filter(({ mark }) => mark !== "off");
  const amount = amountOf(countIn(chosen.map(({ row }) => row)));
  const off = good.length - chosen.length;
  const isUsable = (id: string) => surfaces.some((court) => court.id === id);
  const body = checkBody({
    action: topOf(o),
    notice,
    errors,
    lines: [
      `作る回 ${chosen.length} 回${amount && `（${amount}）`}・入れられない回 ${bad.length} 回`,
      made ? `まだ ${entries.length} 回は、作っていません。` : "まだ、何も作っていません。",
      ...(rest[0]
        ? [
            `回が多いので、選んだ週を分けて出しています。残りの ${rest.length} 週（${fullDate(rest[0])}から）は、この後に確かめます。`,
          ]
        : []),
    ],
    hidden: { from, run, rest: rest.join(","), rows: JSON.stringify(entries.map(({ row }) => row)) },
    choices: {
      times,
      courts: o.facility.courts
        .filter(({ parts }) => !parts)
        .map(({ id, name }) => ({ id, name, isUsable: isUsable(id) })),
    },
    bad,
    badText: `${bad.length} 回`,
    goodText: `${chosen.length} 回${off ? `。ほかに、外した回が ${off} 回` : ""}`,
    weeks: [...Map.groupBy(good, ({ row }) => mondayOf(row.date))].map(([week, list]) => ({
      label: weekText(week),
      entries: list,
    })),
    bookings: bookingsOf(o, source, `もとの週（${weekText(from)}）`),
    rest: rest.length ? restOf(o, plan) : null,
    left: made ? `${topOf(o)}/${run}` : null,
    back: `${topOf(o)}?from=${from}`,
  });
  const isRefused = errors.length || notice?.kind === "error";
  return page(c, o, "作る回を確かめる", body, isRefused ? 400 : 200);
}

const info = (text: string): Notice => ({ text, kind: "info" });
const failed = (text: string): Notice => ({ text, kind: "error" });
const CHANGED = "直した回があります。確かめて、もう一度「選んだ回を作る」を押してください。";
const LOST = "確かめた後に入れられなくなったので";

/** 直した内容で確かめ直す。入れられるようになった回は、下の一覧に移って見えなくなるので、数を知らせる */
function recheck(c: C, o: OpenedFacility, plan: Plan, found: Found) {
  const { length } = found.entries.filter(({ mark, changed, problem }) => mark === "none" && changed && !problem);
  return checkPage(c, o, plan, found, length ? info(`直した ${length} 回は、作る回に入りました。`) : null);
}

/** 選んだ回を作る。作れなかった回だけが残れば、その回だけの画面を出す */
async function create(c: C, o: OpenedFacility, plan: Plan, found: Found) {
  if (found.entries.some(({ changed }) => changed)) return checkPage(c, o, plan, found, failed(CHANGED));
  const isChosen = ({ mark }: { mark: Checked["mark"] }) => mark === "on";
  const count = plan.entries.filter(isChosen).length;
  if (!count && found.entries.length)
    return checkPage(c, o, plan, found, null, pageError("作る回を、1 つ以上選んでください。"));

  const ready = found.chosen.filter(({ problem }) => !problem);
  const added = await add(c, o, plan.run, ready, staffActor(c, o));
  const left = found.chosen.filter(({ row }) => !added.has(String(row.n)));
  const isKept = found.known.some((v) => !isChosen(v) || !v.isAsSent);
  const done = c.redirect(doneAt(o, plan, isKept ? "known" : "created"));
  if (!left.length) return done;
  // 確かめてから入れるまでに埋まったか、同じ送信が先に届いて入れたか、取り消された。いまの理由を付け直す
  const rest = { ...plan, entries: left };
  const again = await check(c, o, rest);
  if (ready.length && !again.run) return unread(c, o, plan.from);
  if (again.run?.canceled) return c.redirect(`${topOf(o)}/${plan.run}`);
  if (!again.entries.length) return done;
  const made = count - again.entries.length;
  const text = made
    ? `${made} 回作りました。${again.entries.length} 回は、${LOST}、作っていません。`
    : `${LOST}、1 回も作っていません。`;
  const next = again.entries.some(({ problem }) => problem?.canFix)
    ? "理由を見て、時間かコートを変えると、作れます。"
    : "理由を確かめてください。";
  return checkPage(c, o, rest, again, failed(text + next));
}

weekCopy.post(
  PATH,
  opened(async (c, o) => {
    const sent = await sentValues(c);
    if (sent["rows"] === undefined) return begin(c, o, sent);
    const plan = readPlan(o, sent);
    if (!plan) return unread(c, o, sent["from"]);
    const found = await check(c, o, plan);
    // 取り消した回には、もう入らない。すべて入っていれば、確かめるものが無い
    if (found.run?.canceled) return c.redirect(`${topOf(o)}/${plan.run}`);
    if (sent["do"] === "create") return create(c, o, plan, found);
    return found.entries.length ? recheck(c, o, plan, found) : c.redirect(doneAt(o, plan, "known"));
  }),
);

// ---------- 結果と、まとめての取り消し ----------

const RUN = `${PATH}/:runId`;
const DONE_NOTICES = new Map([
  ["created", "作りました。"],
  ["known", "もう作ってある回は、変えていません。直すか、やめるときは、その回を開いてください。"],
  ["canceled", "複製を取り消しました。"],
]);
/** 残りの週を、続けて確かめる画面に出す文 */
const REST_NOTICES = new Map([
  ["created", "作りました。続けて、残りの週を確かめてください。"],
  ["known", "もう作ってある回は、変えていません。続けて、残りの週を確かめてください。"],
]);
type Run = NonNullable<Awaited<ReturnType<C["var"]["store"]["weekCopies"]["find"]>>>;
/** 回を開いて、run に進む。無い回と、ほかの施設の回は 404 */
const onRun = (run: (c: C, o: OpenedFacility, found: Run) => Response | Promise<Response>) =>
  opened(async (c, o) => {
    const id = z.uuid().safeParse(c.req.param("runId")).data;
    const found = id && (await c.var.store.weekCopies.find(o.tenant.id, id));
    return found ? run(c, o, found) : c.notFound();
  });

const total = ({ events, closures }: Counts) => events + closures;
/** 残すものの文。verb は「残します」か「残っています」 */
const keptLines = (kept: Counts, verb: string) => [
  ...(total(kept)
    ? [`申し込みかキャンセル待ちが入った回・後で直した回・終わったイベントの ${total(kept)} 回は、${verb}。`]
    : []),
  ...(kept.closures ? ["休業は、直した面だけを残します。"] : []),
];

weekCopy.get(
  RUN,
  onRun((c, o, run) => {
    const { createdAt, canceled, kept, gone, firstAt } = run;
    const first = firstAt && dateOf(firstAt);
    // どの面も直していない休業だけを、回の数に入れる。1 面でも直してあれば、残すものに数える
    const whole = { ...gone, closures: run.closures - kept.closures };
    const inside = total(run)
      ? [
          `この複製で入っているのは、${amountOf(run, "と、")}です。`,
          ...(total(gone) ? [] : ["まとめて取り消せる回は、もうありません。やめるときは、その回を開いてください。"]),
        ]
      : ["この複製で入った回は、もうありません。"];
    const canceledLines = [
      "この複製は、取り消してあります。もう一度作るときは、週を選び直してください。",
      ...keptLines(run, "残っています").slice(0, 1),
    ];
    const target = amountOf(whole, "と、") || `${amountOf(gone)}の、直していない面`;
    const cancelLines = [
      `取り消すと、${target}が消えて、コートが空きます。${keptLines(kept, "残します").join("")}`,
      "お客さんにメールは送りません。元には戻せません。",
    ];
    const body = runBody({
      heading: "1 週間分の複製",
      notice: doneNotice(c, DONE_NOTICES).notice,
      lines: [`${formatJst(createdAt)} に複製しました。`, ...(canceled ? canceledLines : inside)],
      links: [
        ...(first
          ? [{ href: `/staff/t/${o.tenant.id}/schedule?date=${first}#${dayId(first)}`, label: "台帳で見る" }]
          : []),
        { href: listOf(o), label: "イベントの一覧に戻る" },
        { href: topOf(o), label: canceled ? "週を選び直す" : "ほかの週も複製する" },
      ],
      cancel: canceled || !total(gone) ? null : { lines: cancelLines, action: `${topOf(o)}/${run.id}` },
    });
    return page(c, o, "1 週間分の複製", body);
  }),
);

weekCopy.post(
  RUN,
  onRun(async (c, o, { id }) => {
    await c.var.store.weekCopies.cancel(o.tenant.id, id, staffActor(c, o));
    return c.redirect(`${topOf(o)}/${id}?done=canceled`);
  }),
);
