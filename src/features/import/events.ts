// 先のイベントの取り込み（docs/booking-staff.md「取り込み」）。予約・休業と同じところは uses.ts、表に無いことをまとめて決める画面は
// event-common.ts、日時とコートの確かめ方は src/domain/import-events.ts、内容の決まりは、作る画面と同じ src/http/event-form.ts
import { priceLines } from "../../domain/court-rate.ts";
import { toCsv } from "../../domain/csv.ts";
import { contentChange, countError, deadlineText, EVENT_TYPE_IDS, EVENT_TYPES } from "../../domain/event.ts";
import { signsOf } from "../../domain/event-signs.ts";
import { isAccepting } from "../../domain/event-status.ts";
import {
  courtSets,
  EVENT_COLUMNS,
  eventChecker,
  guessEventColumns,
  hasEventHeadings,
  headingOf,
  plainCount,
  plainFee,
  readClose,
} from "../../domain/import-events.ts";
import { periodText } from "../../domain/schedule.ts";
import { staffActor } from "../../http/actor.ts";
import type { C } from "../../http/context.ts";
import { EVENT_CHOICES, readContent, readType } from "../../http/event-form.ts";
import { errorOn, type FieldError } from "../../http/fields.ts";
import { readPrices } from "../../http/forms.ts";
import { courtName, eventCourts } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { COMMON, COMMON_OF, kept, type Payment, readPayment, signsIn } from "./event-common.ts";
import { lineError, nameKey, reasonOf, type Sent, sentRows, type SheetOf } from "./sheet.ts";
import {
  type Checked,
  choicesOf,
  type Column,
  courtError,
  enterUses,
  partOf,
  periodOf,
  readTimes,
  sortUses,
  tableClash,
  TIME_COLUMNS,
  timeProblem,
  type Use,
  type UseRow,
} from "./uses.ts";
import type { Words } from "./views.ts";

type Written = (typeof EVENT_COLUMNS)[number]["id"];
const ITEMS = [...EVENT_COLUMNS.map(({ id }) => id), "courtId", "typeId", "closeHours"] as const;
/** closeHours は、選んだ締め切り。空なら、表に書いてあるもの（deadline）を読む */
type Row = UseRow & Record<(typeof ITEMS)[number], string>;
type Store = C["var"]["store"]["importEvents"];
type Entry = Parameters<Store["add"]>[2][number];
type Own = Awaited<ReturnType<Store["look"]>>["own"][number];

const WORDS: Words = {
  title: "イベントを取り込む",
  unit: "件",
  one: "イベント",
  about: "イベント",
  table: "イベントの表",
  row: "イベント",
  hint: "エクセルなどの表で、見出しの行から最後の行までを選んでコピーし、下の欄に貼り付けてください。日付と時刻が要ります。1 行が、1 つのイベントになります。今日から 1 年先までの、これから始まるイベントが入ります。",
  nothing: "取り込むイベントがありません。",
  fixing: "入れないものは、そのままでかまいません。",
  consent: false,
};
const TYPES = EVENT_TYPE_IDS.map((id) => ({ id, name: EVENT_TYPES[id].label }));

// ---------- 読む ----------

const rowsOf = (sent: Sent) => {
  const isFirst = sent["rows"] === undefined;
  return sentRows(sent, ITEMS, (n, of): Row => {
    /** 表に列が無ければ、まとめて決めたもの。確認の画面からは、行に入っている */
    const own = (column: keyof typeof COMMON_OF) =>
      isFirst && !sent[column] ? (sent[COMMON_OF[column]] ?? "") : of(column);
    const [court, type, deadline] = [of("court"), of("type"), of("deadline")];
    const common = deadline.trim() ? "" : (sent["closeHours"] ?? "");
    return {
      n,
      date: of("date"),
      start: of("start"),
      end: of("end"),
      court,
      type,
      title: own("title"),
      note: own("note"),
      max: own("max"),
      min: own("min"),
      fee: of("fee"),
      memberFee: of("memberFee"),
      deadline,
      courtId: of("courtId") || (sent[nameKey("court", court)] ?? ""),
      typeId: of("typeId") || (sent[nameKey("type", type)] ?? ""),
      closeHours: isFirst ? common : of("closeHours"),
    };
  });
};

const NO_FEE = "料金を入力してください。無料なら、0 にしてください。";
const NO_DEADLINE =
  "申し込みの締め切りを、一覧から選んでください。どの行も同じなら、列を合わせる画面で「この表には無い」にすると、1 回で選べます。";
/** 行の料金。まとめて決めてあれば、どの行も同じ */
function readRowPrices({ n, fee, memberFee }: Row, { isByTable, pays, prices }: Payment) {
  if (!isByTable) return { prices, errors: [] };
  if (!fee.trim()) return { prices: {}, errors: lineError(n, "fee", NO_FEE) };
  const kind = { id: "row", name: pays.map(({ name }) => name).join("・") };
  const sent = { "price-row-visitor": plainFee(fee), "price-row-member": plainFee(memberFee) };
  const { prices: read, errors } = readPrices([kind], sent);
  const price = read[kind.id];
  return {
    prices: price ? Object.fromEntries(pays.map(({ id }) => [id, price])) : {},
    errors: errors.flatMap(({ field, message }) =>
      lineError(n, field === "price-row-visitor" ? "fee" : "memberFee", message),
    ),
  };
}
/** 内容の欄（event-form.ts）の誤りを出す、行の欄 */
const COLUMN_OF: Record<string, string> = {
  ...Object.fromEntries(Object.entries(COMMON_OF).map(([column, id]) => [id, column])),
  closeHours: "closeHours",
};

type Signs = ReturnType<typeof signsIn>;
/** 種類・名前・説明・定員・最少の開催人数・締め切りを読む。signs は、まとめて決めたもの。startAt は、読めていなければ null */
function readRow(row: Row, startAt: Date | null, signs: Signs) {
  const { n, title, note, max, min, deadline } = row;
  const hours = row.closeHours || readClose(deadline, startAt);
  // 日時で書いた締め切りは、始まりが読めるまで、確かめられない
  const isUnread = hours === undefined || (hours === null && !deadline.trim());
  const { content, errors } = readContent({
    name: title,
    about: note,
    capacity: plainCount(max),
    minimum: plainCount(min),
    closeHours: String(hours ?? 0),
  });
  const type = readType(row.typeId);
  const count = "value" in type && !errors.length ? countError(type.value, content, 0) : null;
  const wrong: FieldError[] = [
    ...("value" in type ? [] : errorOn("typeId", "種類を選んでください。")),
    ...[...errors, ...(count ? [count] : [])].map((error) => ({ ...error, field: COLUMN_OF[error.field ?? ""] ?? "" })),
    ...errorOn("closeHours", isUnread ? NO_DEADLINE : null),
  ];
  return {
    type: "value" in type ? type.value : null,
    content: { ...content, ...signs },
    errors: wrong.flatMap(({ field, message }) => lineError(n, field ?? "", message)),
  };
}

/** 選べる面（1 面のコートと、その組み合わせ）を、選んだときの値から引く */
const placesOf = (o: OpenedFacility) =>
  new Map(courtSets(eventCourts(o).courts).map(({ id, name, on }) => [id, { on, where: name }]));
type Places = ReturnType<typeof placesOf>;
/** 1 行を確かめる関数を作る */
function checker(o: OpenedFacility, places: Places, now: Date, sent: Sent) {
  const [payment, signs] = [readPayment(o, sent), signsIn(sent)];
  const refusal = eventChecker(eventCourts(o).courts, { step: o.facility.step, now });
  return (row: Row): Checked<Row, Entry> => {
    const { n } = row;
    const { span, refusal: unread, isOver } = readTimes(row, false, now);
    const place = places.get(row.courtId);
    const time = timeProblem(n, unread ?? (span && place ? refusal(place.on, span) : null));
    const period = span && periodOf(span);
    const { type, content, errors: wrong } = readRow(row, period?.startAt ?? null, signs);
    const { prices, errors: unpaid } = readRowPrices(row, payment);
    const errors = [...time.errors, ...courtError(n, place), ...wrong, ...unpaid];
    if (!period || !place || !type || errors.length) return { row, span, isOver, errors, shows: time.shows, use: null };
    const entry = { ...content, ...period, n, type, courtIds: place.on, prices };
    return { row, span, isOver, errors, shows: [], use: { entry, ...place } };
  };
}

type Prices = Entry["prices"];
const isSamePrices = (a: Prices, b: Prices) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every(
    (id) => a[id]?.visitor === b[id]?.visitor && a[id]?.member === b[id]?.member,
  );
/** 入っているイベントが、送られた内容と同じか。中止してあれば、違うとする */
const isSame = ({ entry }: Use<Entry>, [own]: Own[]) =>
  own !== undefined &&
  !own.canceled &&
  own.type === entry.type &&
  isSamePrices(own.prices, entry.prices) &&
  !contentChange({ ...own, courts: own.courtIds }, { ...entry, courts: entry.courtIds });

// ---------- 出す ----------

/** 入る（入った）イベントの、一覧の文。後から変えられない種類と料金も、押す前に確かめられるように出す */
function lineOf(o: OpenedFacility, v: Omit<Entry, "n">) {
  const { label, unit } = EVENT_TYPES[v.type];
  const prices = priceLines(v.prices, o.facility.kinds).map(
    ({ kind, visitor, member }) => `${kind} ${visitor}${member === visitor ? "" : `（メンバー ${member}）`}`,
  );
  return [
    periodText(v),
    v.courtIds.map((id) => courtName(o, id)).join("・"),
    label,
    v.name,
    `定員 ${v.capacity}${unit}`,
    prices.join("・"),
    `締め切り ${deadlineText(v)}`,
  ].join("　");
}

const PUBLIC_NOTE = "イベントの名前・説明・料金は、お客さんに見えます。";
const ENTRY_NOTE =
  "もう受けている申し込みは、入りません。取り込んだ後に、イベントの画面の「申し込みを足す」から入れてください。";
/** 押す前に知らせること。レベルと印は、後の画面に欄が無いので、ここで見せる */
function notesOf(o: OpenedFacility, signs: Signs) {
  const isOpen = signs.showName && o.facility.publishedAt;
  const labels = signsOf(signs).map(({ label }) => label);
  return [
    ...(labels.length ? [`どのイベントにも：${labels.join("・")}`] : []),
    PUBLIC_NOTE + (isOpen ? "取り込むと、すぐに申し込めます。" : ""),
    ENTRY_NOTE,
  ].map((text) => ({ id: "", text }));
}

const columnsOf = (places: Places): Column[] => [
  ...TIME_COLUMNS,
  {
    id: "courtId",
    label: "コート",
    written: "court",
    choices: choicesOf([...places].map(([id, { where }]) => ({ id, name: where }))),
  },
  { id: "typeId", label: "種類", written: "type", choices: choicesOf(TYPES) },
  { id: "title", label: "イベントの名前" },
  { id: "note", label: "説明", isLong: true },
  { id: "max", label: "定員" },
  { id: "min", label: "最少の開催人数" },
  { id: "fee", label: "料金" },
  { id: "memberFee", label: "メンバーの料金" },
  {
    id: "closeHours",
    label: "申し込みの締め切り",
    written: "deadline",
    choices: [{ value: "", label: "選んでください" }, ...EVENT_CHOICES.deadlines],
  },
];

/**
 * 書き出す CSV に入れる列。料金をまとめて決めたときは、料金の列を入れない（空の列があると、直した CSV を取り込むときに選ばれて、どの行も
 * 「料金が無い」になる）
 */
const writtenIn = (sent: Sent) => EVENT_COLUMNS.filter(({ id }) => sent["fee"] || (id !== "fee" && id !== "memberFee"));
/** 書き出す CSV に入れる、行の値。締め切りは、選んだものの文にする（取り込み直すときに、読めるように） */
const writtenOf = (row: Row, id: Written) => {
  const chosen = EVENT_CHOICES.deadlines.find(({ value }) => value === row.closeHours);
  return id === "deadline" && chosen ? chosen.label : row[id];
};

export const events: SheetOf<Row> = {
  path: "events",
  menu: "/more",
  lacks: (o) =>
    eventCourts(o).courts.some(({ rates }) => rates.length) ? null : "先に、コートと料金を足してください。",
  groupsOf: (o) => [
    { id: "court", label: "コート", choices: courtSets(eventCourts(o).courts) },
    { id: "type", label: "種類", choices: TYPES },
  ],
  words: WORDS,
  columns: EVENT_COLUMNS,
  guess: guessEventColumns,
  isHeading: hasEventHeadings,
  columnErrors: (sent) => [
    ...errorOn("date", sent["date"] ? null : "日付の列を選んでください。"),
    ...errorOn("fee", sent["memberFee"] && !sent["fee"] ? "料金の列も選んでください。" : null),
  ],
  common: COMMON,
  headings: (sent) => [...writtenIn(sent).map(headingOf), "理由"],
  rowsOf,
  nameIn: (row, id) => (id === "type" ? row.type : row.court),
  async partOf(c, o, { rows, sent, runs, done }) {
    const store = c.var.store.importEvents;
    const { id: tenantId } = o.tenant;
    const now = new Date();
    const places = placesOf(o);
    const checked = rows.map(checker(o, places, now, sent));
    const look = (list: Checked<Row, Entry>[]) =>
      store.look(
        tenantId,
        runs,
        list.map(({ row }) => row.n),
        list.flatMap(({ use, isOver }) => (use && !isOver ? [use.entry] : [])),
      );
    const clash = tableClash<Entry>(sent["seen"] ?? "", places, WORDS);
    const rules = { o, words: WORDS, runs, isSame, clash };
    const first = sortUses(checked, await look(checked), rules);
    const [run = ""] = runs;
    const sorted = done
      ? await enterUses(first, rules, {
          add: async (entries) => ({ added: await store.add(tenantId, run, entries, staffActor(c, o)) }),
          look,
          isCanceled: () => c.var.store.imports.isCanceled(tenantId, run),
        })
      : first;
    if (!sorted) return null;
    const part = partOf(sorted, {
      o,
      words: WORDS,
      done,
      columns: columnsOf(places),
      nameOf: ({ title }) => title,
      lineOf: ({ use, own }) => {
        const v = own ?? use?.entry;
        return v ? lineOf(o, v) : "";
      },
      more: (list) => [
        {
          id: "late",
          label: "締め切りを過ぎているので、ネットでは申し込めないイベント",
          count: list.filter(({ use, own }) => {
            const v = own ?? use?.entry;
            return v && !isAccepting({ ...v, entered: 0, canceledAt: null }, now);
          }).length,
        },
      ],
    });
    return {
      ...part,
      rows: toCsv(rows.map((row) => [row.n, ...ITEMS.map((id) => row[id])])),
      left: toCsv(
        sorted.bad.map(({ row, errors }) => [
          row.n,
          ...writtenIn(sent).map(({ id }) => writtenOf(row, id)),
          reasonOf(errors),
        ]),
      ),
      different: part.different.map(({ n, own }) => ({ n, href: `/staff/t/${tenantId}/events/${own.eventId}` })),
      notes: [
        ...notesOf(o, signsIn(sent)),
        { id: "late", text: "締め切りを過ぎているイベントは、入れても「受付終了」になります。" },
      ],
      options: kept(sent),
      back: { href: `/staff/t/${tenantId}/events`, label: "イベントの一覧を見る" },
    };
  },
};
