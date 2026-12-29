// 先の予約の取り込み（docs/booking-staff.md「取り込み」）。休業と同じところは uses.ts、お客さんの読み方は people.ts
import { html } from "hono/html";
import { customerText } from "../../domain/booking.ts";
import { MAX_TOTAL, quote, yen } from "../../domain/court-rate.ts";
import { toCsv } from "../../domain/csv.ts";
import {
  BOOKING_COLUMNS,
  bookingRefusal,
  guessBookingColumns,
  guestLinker,
  guestMark,
  hasUseHeadings,
  readAmount,
  tieFinder,
} from "../../domain/import.ts";
import { ERASE_NOTE } from "../../domain/retention.ts";
import { type Period, periodText } from "../../domain/schedule.ts";
import { staffActor } from "../../http/actor.ts";
import type { C } from "../../http/context.ts";
import { errorOn } from "../../http/fields.ts";
import { USE_RULES } from "../../http/forms.ts";
import { courtName } from "../../http/ledger.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import { checkField, groupField } from "../../http/views/fields.ts";
import type { Html } from "../../http/views/layout.ts";
import { contactColumns, isLost, isRestored, NEAR_NOTE, readContact, seenIn, seenOf, sharing } from "./people.ts";
import { lineError, nameKey, reasonOf, type Sent, sentRows, type SheetOf } from "./sheet.ts";
import {
  type Checked,
  choicesOf,
  type Column,
  courtError,
  enterUses,
  partOf,
  periodOf,
  placeOf,
  readTimes,
  sortUses,
  tableClash,
  TIME_COLUMNS,
  timeProblem,
  type Use,
  type UseRow,
  writtenOf,
} from "./uses.ts";
import type { Words } from "./views.ts";

/** 書き出す CSV に入れる項目。画面で持ち回る行（ITEMS）には、選んだコートと種類の ID を足す */
const WRITTEN = [
  "date",
  "start",
  "end",
  "court",
  "name",
  "phone",
  "email",
  "teamName",
  "kind",
  "price",
  "memo",
] as const;
const ITEMS = [...WRITTEN, "courtId", "kindId"] as const;
type Row = UseRow & Record<(typeof ITEMS)[number], string>;
type Store = C["var"]["store"]["importUses"];
type Look = Awaited<ReturnType<Store["lookBookings"]>>;
type Own = Look["own"][number];
type Booking = Parameters<Store["addBookings"]>[2][number];
/**
 * amount は、表に書いてあった金額。無ければ null で、いまの料金表の金額にする。それと、結ぶお客さん（customerId・who・known・tie）は、入れる
 * 行が決まってから入れる（linked）
 */
type Entry = Booking & { amount: number | null };

const WORDS: Words = {
  title: "先の予約を取り込む",
  unit: "件",
  one: "予約",
  about: "予約",
  table: "予約の表",
  row: "予約",
  intro: "お客さんの名簿も移すときは、先に取り込んでください。メンバーの予約が、メンバーの料金で入ります。",
  hint: "エクセルなどの表で、見出しの行から最後の行までを選んでコピーし、下の欄に貼り付けてください。日付・時刻・お客さんの名前と、電話番号かメールアドレスが要ります。今日から 1 年先までの予約が入ります。取り消した予約の行は、先に除いてください。",
  nothing: "取り込む予約がありません。",
  fixing: "入れないものは、そのままでかまいません。",
  consent: true,
  erased: ERASE_NOTE,
};

const rowsOf = (sent: Sent) =>
  sentRows(sent, ITEMS, (n, of): Row => {
    const [court, kind] = [of("court"), of("kind")];
    return {
      n,
      date: of("date"),
      start: of("start"),
      end: of("end"),
      court,
      kind,
      price: of("price"),
      memo: of("memo"),
      name: of("name"),
      phone: of("phone"),
      email: of("email"),
      teamName: of("teamName"),
      courtId: of("courtId") || (sent[nameKey("court", court)] ?? ""),
      kindId: of("kindId") || (sent[nameKey("kind", kind)] ?? ""),
    };
  });

const PRICE_ERROR = `料金は、0〜${MAX_TOTAL.toLocaleString("ja-JP")} の数字で入力してください。`;
type Place = ReturnType<typeof placeOf>;
/** お客さん・チーム名・料金・メモの欄を読む。amount は、書いてなければ null */
function readContent(row: Row) {
  const { n } = row;
  const { person, errors } = readContact(row);
  const { teamName: team, memo: note } = USE_RULES;
  const [teamName, memo, amount] = [team.normalize(row.teamName), note.normalize(row.memo), readAmount(row.price)];
  return {
    content: { ...person, email: person.email || null, teamName, memo, amount: amount ?? null, price: amount ?? 0 },
    errors: [
      ...errors,
      ...lineError(n, "teamName", team.problem(teamName)),
      ...lineError(n, "price", amount === undefined ? PRICE_ERROR : null),
      ...lineError(n, "memo", note.problem(memo)),
    ],
  };
}
/** 1 行を確かめる関数を作る */
const checker =
  ({ courts, kinds, ...limits }: Place) =>
  (row: Row): Checked<Row, Entry> => {
    const { n } = row;
    const { span, refusal: unread, isOver } = readTimes(row, false, limits.now);
    const court = courts.find(({ id }) => id === row.courtId);
    const kind = kinds.find(({ id }) => id === row.kindId);
    const refusal = span && court && kind && bookingRefusal(span, { ...limits, rates: court.rates, kind: kind.id });
    const time = timeProblem(n, unread ?? refusal ?? null);
    const { content, errors: lost } = readContent(row);
    const unnamed = [...courtError(n, court), ...lineError(n, "kindId", kind ? null : "料金の種類を選んでください。")];
    const errors = [...time.errors, ...unnamed, ...lost];
    // 料金の無い時間なら、料金の種類が違うのかもしれない
    const shows = [
      ...time.shows,
      ...(refusal?.field === "start" ? ["kindId"] : []),
      ...(isLost(content) ? ["email"] : []),
    ];
    if (!span || !court || !kind || errors.length) return { row, span, isOver, errors, shows, use: null };
    const place = { courtId: court.id, kind: kind.id, ...periodOf(span) };
    const guest = { guestMark: guestMark(content), customerId: null, who: n, known: null, tie: n };
    const entry = { ...content, ...place, ...guest };
    return { row, span, isOver, errors, shows, use: { entry, on: court.parts ?? [court.id], where: court.name } };
  };
type Guest = Pick<Entry, "n" | "name" | "phone" | "email">;
/** 表の前の分の行（seen）のうち、checked の行とアドレスが同じもの。アドレスごとに、いちばん上の 1 行 */
function guestsBefore(checked: Checked<Row, Entry>[], seen: string): Guest[] {
  const emails = new Set(checked.map(({ use }) => use?.entry.email));
  // 前の分は 450 行あることもあるので、最後の値（アドレス）だけを見て、要る行だけを読む
  const lines = seen.split("\n").filter((line) => emails.has(line.slice(line.lastIndexOf("\t") + 1)));
  const guests = new Map<string, Guest>();
  for (const guest of seenIn(lines)) if (!guests.has(guest.email)) guests.set(guest.email, guest);
  return [...guests.values()];
}
/** list から、bad の行を除く */
function without<V extends { row: Row }>(list: V[], bad: { row: Row }[]) {
  const lines = new Set(bad.map(({ row }) => row.n));
  return list.filter(({ row }) => !lines.has(row.n));
}
/**
 * もう入っている行と、これから入れる行（list。表の上から順に）を、お客さんと結ぶ。before は、前の分の行（guestsBefore）、customers は、
 * もう登録されている、同じ人。金額の書いていない行は、いまの料金表の、その人の金額にする。入れない行の人は足さないので、渡さない
 */
function linked(list: Checked<Row, Entry>[], before: Guest[], customers: Look["customers"], { courts }: Place) {
  const rates = new Map(courts.map((court) => [court.id, court.rates]));
  const link = guestLinker(new Map(customers.map((one) => [one.n, one])));
  for (const guest of before) link(guest);
  const uses = list.flatMap(({ span, use, ...v }) =>
    span && use && !v.isOver ? [{ ...v, span, use, person: link(use.entry) }] : [],
  );
  // 足す人のアドレスは、後の行で決まることがあるので、すべての行を結んでから読む
  const tieOf = tieFinder(uses.map(({ use }) => use.entry));
  return uses.map(({ person: { customerId, who, known, email, memberUntil }, ...v }) => {
    const own = v.use.entry;
    const price = own.amount ?? quote(rates.get(own.courtId) ?? [], { ...v.span, kind: own.kind, memberUntil }) ?? 0;
    const entry = { ...own, price, customerId, who, known, email: email ?? own.email, tie: tieOf(own) };
    return { ...v, use: { ...v.use, entry } };
  });
}
/**
 * 結んだ行（linked）のうち、同じアドレスの後の行を、同じ人と結ぶのに要るものを、表の次の分に渡す形にする。登録してあるアドレスなら、DB で
 * 分かるので要らない。取り込んだ後（done）は、足した人のアドレスも登録してある
 */
const guestsOf = (list: ReturnType<typeof linked>, done: boolean) =>
  seenOf(
    list.map(({ use }) => use.entry).filter(({ email, known }) => email && email !== known?.email && (known || !done)),
  );

/**
 * 入っている予約が、送られた内容と同じか。料金は、表に書いてあるときだけ、お客さんは、要約（guestMark）があるときだけ比べる。お客さんの情報を
 * 消すと、要約とチーム名とメモも消えるので（docs/security-staff.md）、どれも比べない。取り消してあれば、違うとする
 */
const isSame = ({ entry }: Use<Entry>, [own]: Own[]) =>
  own !== undefined &&
  own.status !== "canceled" &&
  +own.startAt === +entry.startAt &&
  +own.endAt === +entry.endAt &&
  own.price === (entry.amount ?? own.price) &&
  (own.guestMark === null || own.guestMark === entry.guestMark) &&
  own.courtId === entry.courtId &&
  own.kind === entry.kind &&
  (own.name === "" || (own.teamName === entry.teamName && own.memo === entry.memo));

/** 入る（入った）予約の、一覧の文 */
function lineOf(o: OpenedFacility, name: string, v: Period & Pick<Own, "courtId" | "kind" | "price" | "teamName">) {
  const kind = o.facility.kinds.find(({ id }) => id === v.kind)?.name;
  const who = `${name}${v.teamName && `（${v.teamName}）`}`;
  return [periodText(v), courtName(o, v.courtId), kind, yen(v.price), who].filter(Boolean).join("　");
}

/** 前の日のお知らせを送るか。はじめは送らない。結果の画面と、表の続きを確かめるときは、選んだものを引き継ぐ（data-keep） */
const remindField = (remind: boolean, done: boolean): Html =>
  done
    ? html`<input type="hidden" name="remind" value="${remind ? "1" : ""}" data-keep>`
    : groupField({
        id: "notice",
        label: "前の日のお知らせ",
        content: html`${checkField({
          id: "remind",
          label: "前の日の 18 時に、お知らせのメールを送る（メールアドレスのある人だけ）",
          checked: remind,
        })}<p class="hint">予約の確認のメールは、送りません。</p>`,
      });

const LACK = "先に、コートと料金を足してください。";
const TEAM_NOTE =
  "チーム名は、お客さんのスケジュール表に出ます。出さないときは、先に、設定の「予約の受け方」で変えてください。";
const PERSON_NOTE = "お客さんの一覧にいない人は、いっしょに足します。もういる人の名前と連絡先は、変わりません。";

const columnsOf = ({ courts, kinds }: Place): Column[] => [
  ...TIME_COLUMNS,
  { id: "courtId", label: "コート", written: "court", choices: choicesOf(courts) },
  { id: "kindId", label: "料金の種類", written: "kind", choices: choicesOf(kinds) },
  { id: "name", label: "名前" },
  { id: "phone", label: "電話番号" },
  { id: "email", label: "メールアドレス" },
  { id: "teamName", label: "チーム名" },
  { id: "price", label: "料金" },
  { id: "memo", label: "メモ", isLong: true },
];

/** いっしょに足すお客さんと同じ電話番号の人が、もういる予約の、数と一覧（people.ts の sharing） */
async function nearOf(c: C, tenantId: string, runs: string[], fresh: Checked<Row, Entry>[]) {
  const added = fresh.flatMap(({ use }) => (use && !use.entry.customerId ? [use.entry] : []));
  const near = await sharing(c, tenantId, runs, added);
  const texts = added.flatMap(({ n, name, phone }) =>
    near.has(n) ? [`${n} 行目　${name}　${phone}（${near.get(n)}）`] : [],
  );
  return {
    count: { id: "near", label: "いっしょに足すお客さんと同じ電話番号の人が、もういる予約", count: near.size },
    list: { id: "near", label: "同じ電話番号の人が、もういる予約を見る", texts },
  };
}

/** 直しが要る行の、書き出す CSV */
const leftOf = (bad: Checked<Row, Entry>[], columns: Column[]) =>
  toCsv(
    bad.map(({ row, errors }) => {
      const written = writtenOf(row, columns);
      return [row.n, ...WRITTEN.map((id) => written[id] ?? ""), reasonOf(errors)];
    }),
  );

export const bookings: SheetOf<Row> = {
  path: "bookings",
  menu: "/more",
  lacks: (o) => (placeOf(o).courts.some(({ rates }) => rates.length) ? null : LACK),
  groupsOf: (o) => {
    const { courts, kinds } = placeOf(o);
    return [
      { id: "court", label: "コート", choices: courts },
      { id: "kind", label: "料金の種類", choices: kinds },
    ];
  },
  words: WORDS,
  columns: BOOKING_COLUMNS,
  guess: guessBookingColumns,
  isHeading: hasUseHeadings,
  columnErrors: (sent) => [
    ...errorOn("date", sent["date"] ? null : "日付の列を選んでください。"),
    ...contactColumns(sent),
  ],
  headings: () => [...BOOKING_COLUMNS.filter(({ id }) => id !== "givenName").map(({ label }) => label), "理由"],
  rowsOf,
  nameIn: (row, id) => (id === "kind" ? row.kind : row.court),
  async partOf(c, o, { rows, sent, runs, done }) {
    const store = c.var.store.importUses;
    const { id: tenantId } = o.tenant;
    const place = placeOf(o);
    const { showTeam, courtFees: fees } = o.facility;
    const look = (list: Checked<Row, Entry>[], before: Guest[] = []) =>
      store.lookBookings(
        tenantId,
        runs,
        list.map(({ row }) => row.n),
        list.flatMap(({ use, isOver }) => (use && !isOver ? [{ ...use.entry, courtIds: [use.entry.courtId] }] : [])),
        before,
      );
    const checked = rows.map(checker(place));
    const before = guestsBefore(checked, sent["seen"] ?? "");
    const found = await look(checked, before);
    const places = new Map(place.courts.map(({ id, parts, name }) => [id, { on: parts ?? [id], where: name }]));
    const rules = { o, words: WORDS, runs, isSame, clash: tableClash<Entry>(sent["seen"] ?? "", places, WORDS) };
    const read = sortUses(checked, found, rules);
    // 入らない行（bad）は、無かったものとして結び、people に入れない。取り込む間に bad が増えたら、結び直す（前に調べたお客さんのままで。その間に
    // 中身の変わった人の予約は、DB が断る）
    let people: ReturnType<typeof linked> = [];
    const relink = (bad: Checked<Row, Entry>[]) => {
      people = linked(without(checked, bad), before, found.customers, place);
      return people;
    };
    const known = new Set(found.own.map(({ n }) => n));
    const first = { ...read, fresh: relink(read.bad).filter(({ row }) => !known.has(row.n)) };
    const [run = ""] = runs;
    const remind = sent["remind"] === "1";
    const options = { fees, showTeam, noReminder: !remind };
    const sorted = done
      ? await enterUses(first, rules, {
          add: (entries) => store.addBookings(tenantId, run, entries, options, staffActor(c, o)),
          look,
          relink,
          isCanceled: () => c.var.store.imports.isCanceled(tenantId, run),
        })
      : first;
    if (!sorted) return null;
    const near = await nearOf(c, tenantId, runs, sorted.fresh);
    const columns = columnsOf(place);
    const part = partOf(sorted, {
      o,
      words: WORDS,
      done,
      columns,
      nameOf: ({ name }) => name,
      lineOf: ({ row, use, own }) => {
        const v = own ?? use?.entry;
        return v ? lineOf(o, own ? customerText(own.name) : (use?.entry.name ?? row.name), v) : "";
      },
      more: (list) => [
        {
          id: "restored",
          label: "電話番号の先頭の 0 を補った予約",
          count: list.filter(({ row, use }) => use && isRestored(row.phone, use.entry)).length,
        },
        {
          id: "team",
          label: "チーム名のある予約",
          count: showTeam ? list.filter(({ row }) => row.teamName).length : 0,
        },
        near.count,
      ],
    });
    const guests = guestsOf(people, done);
    return {
      ...part,
      seen: [part.seen, guests].join("\n"),
      known: guests,
      rows: toCsv(rows.map((row) => [row.n, ...ITEMS.map((id) => row[id])])),
      left: leftOf(sorted.bad, columns),
      different: part.different.map(({ n, own }) => ({ n, href: `/staff/t/${tenantId}/bookings/${own.id}` })),
      notes: [{ id: "", text: PERSON_NOTE }, NEAR_NOTE, ...(showTeam ? [{ id: "team", text: TEAM_NOTE }] : [])],
      lists: [near.list, ...part.lists],
      options: remindField(remind, done),
    };
  },
};
