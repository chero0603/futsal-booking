// 「数字」と、週のまとめのメールのテストの補助（test/stats-db.test.ts・test/stats-screens.test.ts・test/mail-outbox.test.ts）
import type { DatabaseSync } from "node:sqlite";
import type { MockTimers } from "node:test";
import { addDays, timeOf } from "../src/domain/jst.ts";
import type { Mail } from "../src/domain/mail.ts";
import { weeklyMailStore } from "../src/infra/db/weekly-mails.ts";
import { createLogger } from "../src/infra/log.ts";
import { dispatch } from "../src/infra/notification-outbox.ts";
import { enqueueWeeklyMails } from "../src/infra/weekly-mails.ts";
import { facilityDb, h, span } from "./booking.ts";
import { appConfig, mailOnly } from "./helpers.ts";

/** 先週の月曜と、その前の週の月曜 */
export const MONDAY = "2026-12-14";
export const BEFORE = "2026-12-07";
export const PICKUP = "エンジョイ個サル";

type Hours = [number, number][];
type Status = "booked" | "arrived" | "noShow" | "canceled";
type Meeting = { name?: string; capacity?: number; canceled?: boolean; entries?: [string, number, Use?][] };
/** canceled は、取り消した時刻（世界時）と、取り消した側。無ければ、記録を残し始める前の取り消し */
export type Use = {
  status?: Status;
  price?: number;
  fee?: number | null;
  source?: string;
  createdAt?: string;
  canceled?: [at: string, by: "customer" | "staff"];
};

/**
 * DB に、営業時間の控え・お客さん・予約・イベント・休業を、そのまま置く。施設は t1（コート A・B・C・AB）と t2（コート Z）。同じ DB に 2 つ作る
 * ときは、ID が重ならないように prefix を分ける
 */
export function seeder(db: DatabaseSync, prefix = "x") {
  const insert = (table: string, row: Record<string, string | number | null>) => {
    const names = Object.keys(row);
    db.prepare(
      `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
    ).run(...Object.values(row));
  };
  let last = 0;
  const newId = () => `${prefix}${++last}`;
  const tenantOf = (courtId: string) => (courtId === "Z" ? "t2" : "t1");
  const periodOf = (date: string, start: number, end: number) => {
    const { startAt, endAt } = span(start, end, date);
    return { startAt: startAt.toISOString(), endAt: endAt.toISOString() };
  };
  /** 予約か申し込みの、入れた時刻。決めなければ、使う日の 3 日前 */
  const madeAt = (date: string) => timeOf(addDays(date, -3), h(12)).toISOString();
  const what = ({ status = "arrived", price = 0, fee = null, source = "online", canceled }: Use) => ({
    status,
    price,
    cancelFee: fee,
    canceledAt: canceled?.[0] ?? null,
    canceledBy: canceled?.[1] ?? null,
    source,
    fees: "[]",
    code: newId(),
  });

  /** 控え。開いている時間帯（時）を、コートごとに */
  const day = (date: string, hours: Record<string, Hours>) => {
    for (const [courtId, spans] of Object.entries(hours))
      insert("courtDay", {
        tenantId: tenantOf(courtId),
        date,
        courtId,
        minutes: 0,
        hours: JSON.stringify(spans.map(([start, end]) => [h(start), h(end)])),
      });
  };
  const person = (id: string, { importId, tenantId = "t1" }: { importId?: string; tenantId?: string } = {}) => {
    insert("customer", { id, tenantId, name: id, phone: "", createdAt: "", importId: importId ?? null });
    return id;
  };
  /** 使う面のふさがり。取り消した予約のものは無い */
  const occupy = (on: string[], date: string, [start, end]: [number, number], of: Record<string, string>) => {
    for (const courtId of on)
      insert("courtUse", { id: newId(), tenantId: tenantOf(courtId), courtId, ...periodOf(date, start, end), ...of });
  };
  /** customer の予約。on は、使う面。ID を返す */
  const book = (customerId: string, on: string[], date: string, hours: [number, number], use: Use = {}) => {
    const id = newId();
    const [first = ""] = on;
    insert("booking", {
      id,
      tenantId: tenantOf(first),
      courtId: on.length > 1 ? "AB" : first,
      customerId,
      ...periodOf(date, ...hours),
      kind: "general",
      teamName: "",
      showName: 0,
      createdAt: use.createdAt ?? madeAt(date),
      ...what(use),
    });
    if (use.status !== "canceled") occupy(on, date, hours, { bookingId: id });
    return id;
  };
  /** イベント。name は、決めなければ、1 回ごとに違う名前。entries は、[お客さん, 人数, 申し込みの状態など]。ID を返す */
  const hold = (
    on: string[],
    date: string,
    hours: [number, number],
    { name, capacity = 10, canceled = false, entries = [] }: Meeting = {},
  ) => {
    const id = newId();
    const tenantId = tenantOf(on[0] ?? "");
    const base = { type: "pickup", name: name ?? id, about: "", prices: "{}", closeHours: 0, showName: 1 };
    const courtIds = JSON.stringify(on);
    const canceledAt = canceled ? madeAt(date) : null;
    insert("event", { id, tenantId, ...base, courtIds, ...periodOf(date, ...hours), capacity, canceledAt });
    if (!canceled) occupy(on, date, hours, { eventId: id });
    for (const [customerId, people, use = {}] of entries) {
      const createdAt = use.createdAt ?? madeAt(date);
      insert("eventEntry", {
        id: newId(),
        tenantId,
        eventId: id,
        customerId,
        counts: "{}",
        people,
        createdAt,
        ...what(use),
      });
    }
    return id;
  };
  const close = (on: string[], date: string, hours: [number, number]) => occupy(on, date, hours, { note: "" });
  return { insert, day, person, book, hold, close };
}

/** first から last までの、営業時間（10〜14 時の 1 面）を控える */
export function record(seed: ReturnType<typeof seeder>, first: string, last: string) {
  for (let date = first; date <= last; date = addDays(date, 1)) {
    seed.day(date, { A: [[10, 14]] });
    seed.insert("courtDayRun", { date });
  }
}
/**
 * 先週とその前の週の、手で数えた見本。1 週間の営業は 28 時間。
 * 先週: 予約 12 時間とイベント 2 時間、申し込み 7 人（定員 10）、来た 4 件（うち、はじめての人は 3 人）と来なかった 1 件、
 * 16,000 + 16,000 + 4,000（キャンセル料）+ 4,000 + 3,000 円。
 * 前の週: 予約 4 時間とイベント 3 時間、申し込み 7 人（定員 10）、来た 2 件（はじめての人は 1 人）、16,000 + 7,000 円
 */
export function sample(seed: ReturnType<typeof seeder>) {
  const [taro = "", jiro = "", saburo = "", shiro = "", goro = ""] = [
    "たろう",
    "じろう",
    "さぶろう",
    "しろう",
    "ごろう",
  ].map((name) => seed.person(name));
  const all: [number, number] = [h(10), h(14)];
  seed.book(taro, ["A"], BEFORE, all, { price: 16000 });
  seed.hold(["A"], addDays(BEFORE, 3), [h(10), h(13)], { name: PICKUP, entries: [[taro, 7, { price: 7000 }]] });
  seed.book(taro, ["A"], MONDAY, all, { price: 16000 });
  seed.book(jiro, ["A"], addDays(MONDAY, 1), all, { price: 16000 });
  seed.book(saburo, ["A"], addDays(MONDAY, 2), all, { status: "noShow", price: 8000, fee: 4000 });
  seed.hold(["A"], addDays(MONDAY, 3), [h(10), h(12)], {
    name: PICKUP,
    entries: [
      [shiro, 4, { price: 4000 }],
      [goro, 3, { price: 3000 }],
    ],
  });
}

const quiet = createLogger("cron", () => {});
/** 受け取ると決めた日（先週の水曜）と、まとめの届く月曜 */
const CHOSEN = timeOf("2026-12-16", h(12));
export const SENT_ON = "2026-12-21";

/**
 * 施設 t1 と t2 に、週のまとめを受け取る人（receive で足す）がいるところ。時計は timers で、cron の時刻に合わせる。1 分ごとの処理の、送ると
 * 入れるの順は、入口（src/index.ts）と同じ（test/http.test.ts が、入口から確かめる）
 */
export function weeklyDb(timers: Pick<MockTimers, "setTime">) {
  const facility = facilityDb();
  const { db, binding } = facility;
  const seed = seeder(db);
  const weeklyMails = weeklyMailStore(binding);
  const sent: Mail[] = [];
  /** 送り先に渡す直前に呼ぶ。投げると、送れなかったことになる */
  const mailer: { before: (mail: Mail) => Promise<void> | void } = { before: () => {} };
  const send = async (mail: Mail) => {
    await mailer.before(mail);
    sent.push(mail);
  };
  const at = (hour: number, minute = 0, date = SENT_ON) => {
    const now = timeOf(date, h(hour, minute));
    timers.setTime(now.getTime());
    return now;
  };
  let failures = 0;
  const deliver = (reminders = true, limit = 15) => dispatch(binding, mailOnly(send), quiet, { limit, reminders });
  const enqueue = (now: Date, rest = 15) =>
    enqueueWeeklyMails(binding, appConfig(), now, {
      rest,
      send: (limit) => deliver(true, limit),
      failed: () => failures++,
    });
  return {
    ...facility,
    seed,
    weeklyMails,
    sent,
    mailer,
    at,
    enqueue,
    deliver,
    /** 数えられずに、次の施設へ進んだ数 */
    failures: () => failures,
    /** 月曜（date を渡せばその日）の hour 時 minute 分の、1 分ごとの処理 */
    async cron(hour: number, minute = 0, date = SENT_ON) {
      const now = at(hour, minute, date);
      await enqueue(now, await deliver());
    },
    /** スタッフ userId を、施設に所属させる。所属の ID を返す */
    staff(userId: string, tenantId = "t1", role = "owner") {
      const [id, email] = [`${userId}-${tenantId}`, `${userId}@example.jp`];
      if (!db.prepare('SELECT 1 FROM "staffUser" WHERE "id" = ?').get(userId))
        seed.insert("staffUser", { id: userId, name: "", email, emailVerified: 1, createdAt: "", updatedAt: "" });
      seed.insert("tenantMember", { id, organizationId: tenantId, userId, role, createdAt: "" });
      return id;
    },
    /** staff と同じ人が、受け取ると決める */
    async receive(userId: string, tenantId = "t1", role = "owner") {
      const id = this.staff(userId, tenantId, role);
      await weeklyMails.start(tenantId, userId, CHOSEN);
      return id;
    },
    /** 届いた宛先（届いた順でなく、並べ替えたもの） */
    receivers: () => sent.map(({ to }) => to.replace("@example.jp", "")).sort((a, b) => a.localeCompare(b)),
    /** 送信待ちに残っている宛先 */
    waiting: () => facility.rows("mailOutbox", "to").map(([to]) => String(to).replace("@example.jp", "")),
  };
}
