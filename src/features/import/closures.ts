// 休業の取り込み（docs/booking-staff.md「取り込み」）。予約と同じところは uses.ts
import { toCsv } from "../../domain/csv.ts";
import { CLOSURE_COLUMNS, closureChecker, guessClosureColumns, hasUseHeadings } from "../../domain/import.ts";
import { dateOf } from "../../domain/jst.ts";
import { periodText } from "../../domain/schedule.ts";
import { staffActor } from "../../http/actor.ts";
import type { C } from "../../http/context.ts";
import { errorOn } from "../../http/fields.ts";
import { USE_RULES } from "../../http/forms.ts";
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

const ITEMS = ["date", "start", "end", "court", "note", "courtId"] as const;
type Row = UseRow & { note: string };
type Store = C["var"]["store"]["importUses"];
type Closure = Parameters<Store["addClosures"]>[2][number];
type Own = Awaited<ReturnType<Store["lookClosures"]>>["own"][number];

const WORDS: Words = {
  title: "休業を取り込む",
  unit: "件",
  one: "休業",
  about: "休業",
  table: "休業の表",
  row: "休業",
  hint: "エクセルなどの表で、見出しの行から最後の行までを選んでコピーし、下の欄に貼り付けてください。日付が要ります。時刻が無ければ、1 日の休業になります。何日か続けて休むときは、1 日ずつ、行を分けてください。",
  nothing: "取り込む休業がありません。",
  fixing: "入れないものは、そのままでかまいません。",
  consent: false,
};

const rowsOf = (sent: Sent) =>
  sentRows(sent, ITEMS, (n, of): Row => {
    const court = of("court");
    return {
      n,
      date: of("date"),
      start: of("start"),
      end: of("end"),
      court,
      note: of("note"),
      courtId: of("courtId") || (sent[nameKey("court", court)] ?? ""),
    };
  });

type Place = ReturnType<typeof placeOf>;
type Courts = Place["courts"];
const surfacesOf = (courts: Courts) => [...new Set(courts.flatMap(({ id, parts }) => parts ?? [id]))];
/**
 * 「すべてのコート」。ID は、使う面をつないだもの。確かめた後にコートを隠すか足すと、同じ ID が無くなり、確かめたときと違う面では入らない
 * （イベントの courtSets と同じ）。面が 1 つでも、そのコートの ID と重ならないように「all」を付ける
 */
const allOf = (courts: Courts) => ({
  id: ["all", ...surfacesOf(courts).toSorted()].join("+"),
  name: "すべてのコート",
});
/** 選べるもの（コートの ID か ALL）ごとの、休むコート（targets）と、使う面 */
const targetsIn = ({ courts }: Place) =>
  new Map(
    [...courts.map((court) => ({ ...court, targets: [court] })), { ...allOf(courts), targets: courts }].map(
      ({ id, name, targets }) => [id, { targets, on: surfacesOf(targets), where: name }],
    ),
  );
/** 1 行を確かめる関数を作る */
function checker(place: Place, places: ReturnType<typeof targetsIn>) {
  const refusal = closureChecker(place.courts, place);
  return (row: Row): Checked<Row, Closure> => {
    const { n } = row;
    const { span, refusal: unread, isOver } = readTimes(row, true, place.now);
    const court = places.get(row.courtId);
    const time = timeProblem(n, unread ?? (span && court ? refusal(court.targets, span) : null));
    const note = USE_RULES.note.normalize(row.note);
    const errors = [...time.errors, ...courtError(n, court), ...lineError(n, "note", USE_RULES.note.problem(note))];
    if (!span || !court || errors.length) return { row, span, isOver, errors, shows: time.shows, use: null };
    const courtIds = court.targets.map(({ id }) => id);
    const entry = { n, courtIds, ...periodOf(span), note };
    return { row, span, isOver, errors, shows: [], use: { entry, on: court.on, where: court.where } };
  };
}
/** 入っている休業が、送られた内容と同じか。面ごとに直して、いくつかに分かれていれば、面の数が合わない */
const isSame = ({ entry, on }: Use<Closure>, [own]: Own[]) =>
  own?.note === entry.note &&
  +own.startAt === +entry.startAt &&
  +own.endAt === +entry.endAt &&
  own.courtIds.length === on.length &&
  own.courtIds.every((id) => on.includes(id));

const choicesIn = ({ courts }: Place) => [...courts, allOf(courts)];

export const closures: SheetOf<Row> = {
  path: "closures",
  menu: "/more",
  lacks: ({ facility }) => (facility.courts.some(({ hidden }) => !hidden) ? null : "先に、コートを足してください。"),
  groupsOf: (o) => [{ id: "court", label: "コート", choices: choicesIn(placeOf(o)) }],
  words: WORDS,
  columns: CLOSURE_COLUMNS,
  guess: guessClosureColumns,
  isHeading: hasUseHeadings,
  columnErrors: (sent) => errorOn("date", sent["date"] ? null : "日付の列を選んでください。"),
  // 休業の理由と取り違えないように、入らないわけの見出しは変える。直した表を、そのまま取り込めるように
  headings: () => [...CLOSURE_COLUMNS.map(({ label }) => label), "直すところ"],
  rowsOf,
  nameIn: ({ court }) => court,
  async partOf(c, o, { rows, sent, runs, done }) {
    const store = c.var.store.importUses;
    const { id: tenantId } = o.tenant;
    const place = placeOf(o);
    const places = targetsIn(place);
    const checked = rows.map(checker(place, places));
    const look = (list: Checked<Row, Closure>[]) =>
      store.lookClosures(
        tenantId,
        runs,
        list.map(({ row }) => row.n),
        list.flatMap(({ use, isOver }) => (use && !isOver ? [use.entry] : [])),
      );
    const clash = tableClash<Closure>(sent["seen"] ?? "", places, WORDS);
    const rules = { o, words: WORDS, runs, isSame, clash };
    const first = sortUses(checked, await look(checked), rules);
    const [run = ""] = runs;
    const sorted = done
      ? await enterUses(first, rules, {
          add: async (entries) => ({ added: await store.addClosures(tenantId, run, entries, staffActor(c, o)) }),
          look,
          isCanceled: () => c.var.store.imports.isCanceled(tenantId, run),
        })
      : first;
    if (!sorted) return null;
    const columns: Column[] = [
      ...TIME_COLUMNS,
      { id: "courtId", label: "コート", written: "court", choices: choicesOf(choicesIn(place)) },
      { id: "note", label: "理由" },
    ];
    const part = partOf(sorted, {
      o,
      words: WORDS,
      done,
      columns,
      more: () => [],
      nameOf: () => "",
      lineOf: ({ row, use, own }) => {
        const [period, where] = [own ?? use?.entry, use?.where ?? row.court];
        return [period && periodText(period), where, (own ?? use?.entry)?.note].filter(Boolean).join("　");
      },
    });
    return {
      ...part,
      rows: toCsv(rows.map((row) => [row.n, ...ITEMS.map((id) => row[id])])),
      left: toCsv(
        sorted.bad.map(({ row, errors }) => {
          const written = writtenOf(row, columns);
          return [row.n, ...CLOSURE_COLUMNS.map(({ id }) => written[id] ?? ""), reasonOf(errors)];
        }),
      ),
      // 日付は、開いている間にほかの人がやめたときに、その日の表へ移るため（ledger/page.ts の closureLink）
      different: part.different.map(({ n, own }) => ({
        n,
        href: `/staff/t/${tenantId}/closures/${own.id}?date=${dateOf(own.startAt)}`,
      })),
      notes: [],
      options: "",
    };
  },
};
