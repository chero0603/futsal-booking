// イベントの申し込みの規則（src/domain/entry.ts）。決まりは docs/booking.md「イベントの申し込み」
import assert from "node:assert/strict";
import { z } from "zod";
import {
  checkEntry,
  checkWait,
  choicesOf,
  countsOf,
  countsText,
  entryKinds,
  entryOffer,
  forWaiting,
  isKindGone,
  memberNote,
  openingOf,
  peopleError,
  peopleFields,
} from "../src/domain/entry.ts";
import { at, FRIDAY, h, TODAY } from "./courts.ts";
import { decision as test } from "./decision.ts";
import { shaped } from "./helpers.ts";

type Event = Parameters<typeof checkEntry>[0];
const GENERAL = { id: "general", name: "一般" };
const STUDENT = { id: "student", name: "学生" };
const KINDS = [GENERAL, STUDENT];
/** 金曜 19〜21 時の個人参加。定員は 15 人、締め切りは開始の 1 時間前。一般と学生で、料金が違う */
const event = (over: Partial<Event> = {}): Event => ({
  type: "pickup",
  prices: { general: { visitor: 1500, member: 1300 }, student: { visitor: 1000, member: 700 } },
  startAt: at(FRIDAY, h(19)),
  endAt: at(FRIDAY, h(21)),
  courts: ["Aコート", "Bコート"],
  closeHours: 1,
  capacity: 15,
  entered: 0,
  canceledAt: null,
  ...over,
});
const SAME = { general: { visitor: 1500, member: 1300 }, student: { visitor: 1500, member: 1300 } };
const NOW = at(TODAY, h(12));

test("選べるのは、料金のある種類だけ。どれも同じ料金なら、種類を分けない", () => {
  const ids = (prices: Event["prices"]) => entryKinds({ prices }, KINDS).map(({ id }) => id);
  const { prices } = event();
  assert.deepEqual(entryKinds({ prices }, KINDS), [
    { ...GENERAL, price: { visitor: 1500, member: 1300 } },
    { ...STUDENT, price: { visitor: 1000, member: 700 } },
  ]);
  assert.deepEqual(ids({ student: { visitor: 1000, member: 1000 } }), ["student"]);
  assert.deepEqual(ids(SAME), ["general"]);
  assert.deepEqual(ids({ other: { visitor: 1, member: 1 } }), []);
  // 隠した種類の料金が違えば、残った種類が 1 つでも、名前を出す
  assert.deepEqual(choices(event(), { student: 1 }, [STUDENT])[0]?.[0], "学生 1人 1,000円");
});

test("人数を頼まれていなければ、はじめの種類を 1 人にする。0 人と頼まれたら、そのまま", () => {
  assert.deepEqual(countsOf(event(), KINDS, {}), { general: 1 });
  assert.deepEqual(countsOf(event(), KINDS, { other: 3 }), { general: 1 });
  assert.deepEqual(countsOf(event(), KINDS, { general: 0 }), { general: 0 });
  assert.deepEqual(countsOf(event(), KINDS, { student: 2, other: 3 }), { student: 2 });
  assert.deepEqual(countsOf(event(), KINDS, { general: 1, student: 2 }), { general: 1, student: 2 });
  assert.deepEqual(countsOf(event(), [STUDENT], { general: 2 }), { student: 1 });
  for (const prices of [event().prices, SAME]) assert.deepEqual(countsOf({ prices }, [], { general: 1 }), {});
});

test("どの種類も同じ料金なら、合わせた人数を、いま出しているはじめの種類のものにする", () => {
  const same = { prices: SAME };
  assert.deepEqual(countsOf(same, [GENERAL], { general: 2 }), { general: 2 });
  assert.deepEqual(countsOf(same, [STUDENT], { general: 2 }), { student: 2 });
  assert.deepEqual(countsOf(same, [STUDENT], { general: 2, student: 1, other: 4 }), { student: 3 });
  assert.deepEqual(countsOf(same, [STUDENT], { general: 0 }), { student: 0 });
  for (const asked of [{}, { other: 4 }]) assert.deepEqual(countsOf(same, [STUDENT], asked), { student: 1 });
});

test("選んだ種類が、後から隠されたかが分かる。どの種類も同じ料金なら、1 つでも残っていれば、隠されていない", () => {
  assert.equal(isKindGone(event(), KINDS, { general: 1, student: 2 }), false);
  assert.equal(isKindGone(event(), [STUDENT], { student: 2 }), false);
  assert.equal(isKindGone(event(), [STUDENT], { general: 1, student: 2 }), true);
  assert.equal(isKindGone(event(), [STUDENT], { general: 0, student: 2 }), false);
  assert.equal(isKindGone({ prices: SAME }, [STUDENT], { general: 2 }), false);
  assert.equal(isKindGone({ prices: SAME }, [], { general: 2 }), true);
});

test("人数の文は、種類ごとに書く。どれも同じ料金なら、合わせた人数だけにする。大会はチームで数える", () => {
  assert.equal(countsText(event(), KINDS, { general: 1, student: 2 }), "一般 1人・学生 2人");
  assert.equal(countsText(event(), KINDS, { general: 0, student: 2 }), "学生 2人");
  assert.equal(countsText(event({ prices: SAME }), KINDS, { general: 3 }), "3人");
  assert.equal(countsText(event({ type: "tournament" }), KINDS, { student: 1 }), "学生 1チーム");
  assert.equal(countsText(event({ type: "tournament", prices: SAME }), KINDS, { general: 1 }), "1チーム");
});

const CHOICES = z.array(
  z.object({
    label: z.string(),
    note: z.string(),
    options: z.array(
      z.object({ label: z.string(), counts: z.record(z.string(), z.number()).nullable(), current: z.boolean() }),
    ),
  }),
);
/** 選択肢を文にする。選んであるものには ＊、選べないものには × を付ける */
const choices = (v: Event, counts: Record<string, number>, kinds = KINDS) =>
  shaped(CHOICES, choicesOf(v, entryKinds(v, kinds), counts)).map(({ label, note, options }) => [
    `${label} ${note}`.trim(),
    ...options.map((option) => `${option.current ? "＊" : option.counts ? "" : "×"}${option.label}`),
  ]);

test("人数は、種類を合わせて 5 人まで選べる。残りが少なければ、そこまで", () => {
  assert.deepEqual(choices(event(), { general: 2 }), [
    ["一般 1人 1,500円", "0人", "1人", "＊2人", "3人", "4人", "5人"],
    ["学生 1人 1,000円", "＊0人", "1人", "2人", "3人", "×4人", "×5人"],
  ]);
  assert.deepEqual(choices(event({ entered: 12 }), { general: 1, student: 1 }), [
    ["一般 1人 1,500円", "0人", "＊1人", "2人", "×3人", "×4人", "×5人"],
    ["学生 1人 1,000円", "0人", "＊1人", "2人", "×3人", "×4人", "×5人"],
  ]);
});

test("種類が 1 つなら、1 人から選ぶ。どれも同じ料金なら「人数」と書く", () => {
  assert.deepEqual(choices(event({ prices: SAME }), { general: 1 }), [
    ["人数 1人 1,500円", "＊1人", "2人", "3人", "4人", "5人"],
  ]);
  assert.deepEqual(choices(event(), { student: 5 }, [STUDENT]), [
    ["学生 1人 1,000円", "1人", "2人", "3人", "4人", "＊5人"],
  ]);
});

test("選んだ後の人数は、ほかの種類の人数を保つ", () => {
  const [general] = shaped(CHOICES, choicesOf(event(), entryKinds(event(), KINDS), { general: 1, student: 2 }));
  assert.equal(general?.id, "general");
  assert.deepEqual(
    general.options.map(({ counts }) => counts),
    [
      { general: 0, student: 2 },
      { general: 1, student: 2 },
      { general: 2, student: 2 },
      { general: 3, student: 2 },
      null,
      null,
    ],
  );
});

test("選んだ後に残りが減って、申し込めない人数になっていても、減らすほうは選べる", () => {
  const counts = (chosen: Record<string, number>) =>
    shaped(CHOICES, choicesOf(event({ entered: 13 }), entryKinds(event(), KINDS), chosen)).map(({ options }) =>
      options.map((option) => option.counts),
    );
  assert.deepEqual(counts({ general: 2, student: 2 }), [
    [{ general: 0, student: 2 }, { general: 1, student: 2 }, null, null, null, null],
    [{ general: 2, student: 0 }, { general: 2, student: 1 }, null, null, null, null],
  ]);
  assert.deepEqual(counts({ general: 3 }), [
    [{ general: 0 }, { general: 1 }, { general: 2 }, null, null, null],
    [null, null, null, null, null, null],
  ]);
});

test("大会は 1 チームずつなので、料金の種類だけを選ぶ。種類が 1 つなら、選ぶものは無い", () => {
  const cup = event({ type: "tournament", capacity: 8 });
  assert.deepEqual(choicesOf(cup, entryKinds(cup, KINDS), { student: 1 }), [
    {
      id: "kind",
      label: "料金の種類",
      note: "",
      options: [
        { label: "一般", note: "1,500円", counts: { general: 1 }, current: false },
        { label: "学生", note: "1,000円", counts: { student: 1 }, current: true },
      ],
    },
  ]);
  assert.deepEqual(choicesOf(cup, entryKinds(cup, [GENERAL]), { general: 1 }), []);
});

const FIELDS = z.array(
  z.object({
    id: z.string(),
    label: z.string(),
    note: z.string(),
    choices: z.array(z.object({ value: z.string(), label: z.string() })),
  }),
);

test("スタッフが足す画面では、人数を、種類ごとに 5 人までの欄で選ぶ。大会は、料金の種類だけを選ぶ", () => {
  const fields = (over: Partial<Event>, kinds = KINDS) => {
    const v = event(over);
    return shaped(FIELDS, peopleFields(v, entryKinds(v, kinds))).map(
      ({ id, label, note, choices }) =>
        `${id} ${label} ${note} ${choices.map((c) => `${c.value}=${c.label}`).join(",")}`,
    );
  };
  const upToFive = "1=1人,2=2人,3=3人,4=4人,5=5人";
  for (const type of ["pickup", "school"] as const)
    assert.deepEqual(fields({ type }), [
      `n-general 一般 1人 1,500円 0=0人,${upToFive}`,
      `n-student 学生 1人 1,000円 0=0人,${upToFive}`,
    ]);
  // 残りが少なくても、欄は変えない（足りなければ、押したときに知らせる）
  assert.deepEqual(fields({ entered: 14 }, [STUDENT]), [`n-student 学生 1人 1,000円 ${upToFive}`]);
  assert.deepEqual(fields({ prices: SAME }), [`n-general 人数 1人 1,500円 ${upToFive}`]);
  assert.deepEqual(fields({ type: "tournament" }), [
    "kind 料金の種類  general=一般（1,500円）,student=学生（1,000円）",
  ]);
});

test("申し込めない人数には、そのわけを出す", () => {
  const error = (counts: Record<string, number>, over: Partial<Event> = {}) => peopleError(event(over), counts);
  assert.equal(error({ general: 3, student: 2 }), null);
  assert.equal(error({ general: 0 }), "人数を選んでください。");
  assert.equal(error({ general: 3, student: 3 }), "いま申し込めるのは、5人までです。人数を選び直してください。");
  assert.equal(error({ general: 2 }, { entered: 13 }), null);
  assert.equal(error({ general: 2 }, { entered: 14 }), "いま申し込めるのは、1人までです。人数を選び直してください。");
  const cup = { type: "tournament", capacity: 8 } as const;
  assert.equal(error({ general: 1 }, cup), null);
  assert.equal(error({ general: 2 }, cup), "いま申し込めるのは、1チームまでです。人数を選び直してください。");
});

const FRIDAY_NIGHT = "2026年12月25日（金） 19:00〜21:00";
const FEES = [
  { unit: "hour", before: 3, percent: 100 },
  { unit: "day", before: 3, percent: 50 },
] as const;
const offer = (counts: Record<string, number>, memberUntil: string | null = null) =>
  entryOffer(event(), { counts, memberUntil }, [...FEES], NOW);

test("料金と、いま取り消すときのキャンセル料を出す。開催日にメンバーなら、1 人分だけ安くなる", () => {
  assert.deepEqual(offer({ general: 2, student: 1 }), {
    price: 4000,
    cancel: { fee: 2000, percent: 50 },
    terms: `${FRIDAY_NIGHT}、Aコート・Bコート、4,000円、いま取り消すと 2,000円、3日前から 50%、開始の3時間前から 100%`,
  });
  assert.equal(offer({ general: 2, student: 1 }, FRIDAY).price, 3700);
  assert.equal(offer({ general: 2, student: 1 }, "2026-12-24").price, 4000, "期限が、開催日の前の日まで");
});

test("メンバーには期限と、安くなるのが 1 人分だけであることを、本人を確かめていない人には、メンバーならいくらかを知らせる", () => {
  const note = (
    counts: Record<string, number>,
    until: string | null | undefined,
    prices: Event["prices"] = event().prices,
  ) => memberNote(event({ prices }), counts, until);
  assert.equal(note({ general: 2 }, undefined), "施設のメンバーは 2,800円。");
  assert.equal(note({ general: 2 }, null), "", "メンバーでない");
  assert.equal(note({ general: 1 }, "2027-03-31"), "メンバーの料金です（期限は2027年3月31日）。");
  assert.equal(
    note({ general: 1, student: 1 }, FRIDAY),
    "メンバーの料金です（期限は2026年12月25日）。安くなるのは、本人の 1 人分だけです。",
  );
  const expired = "メンバーの期限（2026年12月24日）より後の日なので、ビジターの料金です。";
  assert.equal(note({ general: 2 }, "2026-12-24"), expired);
  // メンバーの料金がビジターと同じなら、安くなるとは書かない
  const same = { general: { visitor: 1500, member: 1500 } };
  assert.equal(note({ general: 2 }, undefined, same), "");
  assert.equal(note({ general: 2 }, FRIDAY, same), "メンバーの料金です（期限は2026年12月25日）。");
});

const check = (
  over: Partial<Event> = {},
  v: { counts?: Record<string, number>; ahead?: number; shown?: string } = {},
) =>
  checkEntry(
    event(over),
    { counts: v.counts ?? { general: 1 }, memberUntil: null },
    { fees: [], ahead: v.ahead ?? 0, shown: v.shown },
    NOW,
  );

test("見せた日時・コート・料金・キャンセル料と同じなら確定でき、どれかが違えば見せ直す", () => {
  const terms = `${FRIDAY_NIGHT}、Aコート・Bコート、1,500円、いま取り消すと 0円`;
  const cancel = { fee: 0, percent: 0 };
  assert.deepEqual(check({}, { shown: terms }), { result: "ok", price: 1500, cancel, terms });
  assert.deepEqual(check({}, { shown: terms.replace("1,500円", "1,000円") }), {
    result: "changed",
    price: 1500,
    cancel,
    terms,
  });
  for (const over of [{ startAt: at(FRIDAY, h(18)) }, { endAt: at(FRIDAY, h(22)) }, { courts: ["Aコート"] }])
    assert.equal(check(over, { shown: terms }).result, "changed", "日時かコートが変わったとき");
  assert.equal(check().result, "changed", "はじめて開いたとき");
});

test("中止・締め切りの後・満員・残りが足りない・先の予約が上限のときは、申し込めない", () => {
  assert.deepEqual(check({ canceledAt: NOW }), { result: "canceled" });
  assert.deepEqual(check({ startAt: at(TODAY, h(12, 59)) }), { result: "closed" });
  assert.deepEqual(check({ entered: 15 }), { result: "full" });
  assert.deepEqual(check({ entered: 14 }, { counts: { general: 2 } }), { result: "short" });
  assert.deepEqual(check({}, { counts: { general: 0 } }), { result: "short" });
  assert.deepEqual(check({}, { ahead: 10 }), { result: "limit" });
  assert.equal(check({}, { ahead: 9 }).result, "changed");
  assert.deepEqual(check({ entered: 14 }, { counts: { general: 2 }, ahead: 10 }), { result: "short" });
});

test("待つ人数は、いまの残りを見ずに、1 件で申し込める人数まで選べる。定員がそれより少なければ、定員まで", () => {
  const waiting = (over: Partial<Event>) => choices(forWaiting(event({ prices: SAME, ...over })), { general: 2 });
  assert.deepEqual(waiting({ entered: 15 }), [["人数 1人 1,500円", "1人", "＊2人", "3人", "4人", "5人"]]);
  assert.deepEqual(waiting({ entered: 3, capacity: 3 }), [["人数 1人 1,500円", "1人", "＊2人", "3人", "×4人", "×5人"]]);
});

test("待てるのは、満員のときだけ。空きがあれば申し込めるので待てず、中止と締め切りの後は、もう待てない", () => {
  const wait = (over: Partial<Event>, counts: Record<string, number> = { general: 1 }) =>
    checkWait(event({ entered: 15, ...over }), counts, NOW);
  assert.equal(wait({}), "ok");
  assert.equal(wait({}, { general: 3, student: 2 }), "ok");
  assert.equal(wait({}, { general: 3, student: 3 }), "short");
  assert.equal(wait({}, { general: 0 }), "short");
  assert.equal(wait({ entered: 14 }), "open");
  assert.equal(wait({ startAt: at(TODAY, h(12, 59)) }), "closed");
  assert.equal(wait({ canceledAt: NOW }), "canceled");
});

test("待っている人が、いま申し込めるかは、空きが、待っている人数に足りるかで決まる", () => {
  const opening = (entered: number, people: number) => openingOf(event({ entered }), people);
  assert.equal(opening(15, 1), "none");
  assert.equal(opening(14, 2), "some");
  assert.equal(opening(14, 1), "all");
  assert.equal(opening(13, 2), "all");
  assert.equal(opening(13, 1), "all");
});
