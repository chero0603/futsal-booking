// 予約とイベントの申し込みのメールの文（docs/booking.md「予約」「イベントの申し込み」「キャンセル待ち」）。リンクは入れない
import type { AppConfig } from "../config.ts";
import { type BookingContent, codeText } from "./booking.ts";
import { type CancelFee, chargeText, feeAt, feeText, sortFees } from "./cancel-fee.ts";
import { clock, yen } from "./court-rate.ts";
import { EVENT_TYPES, type EventType } from "./event.ts";
import { dateOf, minutesOf } from "./jst.ts";
import { framed, type Mail, unlinked } from "./mail.ts";
import { pushMessage, RESERVATIONS } from "./push.ts";
import { GUEST_NOTE } from "./retention.ts";
import { dayText, type Period, periodText } from "./schedule.ts";

/** 施設の名前と、電話番号（決めていなければ空） */
type Facility = { facility: string; phone: string };
/** 何の予約か。コートの名前か、申し込んだイベントの名前。entered は、人数も付けたもの（例: エンジョイ個サル（2人）） */
type What = { court: string } | { event: string; entered: string };
type BookingMail = Facility & { to: string } & What;
type Booked = Period & { code: string };

const summary = (what: What, booked: Booked) =>
  `日時：${periodText(booked)}\n${"event" in what ? `イベント：${what.entered}` : `コート：${what.court}`}\n` +
  `受付番号：${codeText(booked.code)}\n`;
const toPay = (price: number) => `料金：${yen(price)}（当日、施設でお支払いください）\n`;
const contact = ({ phone }: Pick<Facility, "phone">) => (phone ? `施設（電話 ${phone}）` : "施設");
const howToCancel = ({ appName }: AppConfig, v: BookingMail) =>
  `取り消すときは、${appName}を開いて、「予約」を選んでください。開始の時刻まで取り消せます。\n` +
  `${"event" in v ? "人数" : "日時"}を変えたい場合と、心当たりがない場合は、${contact(v)}へご連絡ください。`;

/** 件名と本文。施設やお客さんが書いた名前などに、リンクが入っていても、開けない形にする */
const notice = (config: AppConfig, subject: string, text: string): Notice => framed(config, subject, unlinked(text));

/** スマホの通知でも知らせるもの（docs/booking.md「スマホの通知」）。何のお知らせか（title）は、件名にも通知にも、同じ言葉で書く */
const pushed = (
  config: AppConfig,
  title: string,
  text: string,
  v: { facility: string } & ({ court: string } | { event: string }),
  period: Period,
  path?: string,
): Notice => ({
  ...notice(config, title, text),
  push: pushMessage(title, { facility: v.facility, name: "event" in v ? v.event : v.court }, period, path),
});

/**
 * 予約の確認。毎週の予約は、1 通にまとめる。予約したときの料金と、キャンセル料の段を知らせる。isGuest は、本人が登録なしで予約したか（情報を
 * 消す時期も知らせる）。スタッフが入れた予約では、会員かどうかを確かめないので、渡さない
 */
export const bookedMail = (
  config: AppConfig,
  v: BookingMail & { isGuest?: boolean },
  bookings: (Booked & { price: number })[],
  fees: CancelFee[],
): Mail => ({
  to: v.to,
  ...notice(
    config,
    "予約を受け付けました",
    `${v.facility}で、次の予約を受け付けました。\n\n` +
      bookings.map((booked) => `${summary(v, booked)}${toPay(booked.price)}\n`).join("") +
      `キャンセル料：${sortFees(fees).map(feeText).join("、") || "かかりません"}\n\n` +
      howToCancel(config, v) +
      (v.isGuest ? `\n\n${GUEST_NOTE}` : ""),
  ),
});

/** 日付と時刻（例: 12月24日 18:00）。秒は切り捨てる */
function timeText(at: Date) {
  const date = dateOf(at);
  return `${dayText(date)} ${clock(Math.floor(minutesOf(date, at)))}`;
}

/**
 * 前の日のお知らせ（reminder.ts）。access は、施設の行き方（無ければ空）。キャンセル料は、読むころには変わっていることが
 * あるので、now に取り消した場合の金額だと分かるように書く
 */
export const remindMail = (
  config: AppConfig,
  v: BookingMail & { access: string },
  booked: Booked & { price: number; fees: CancelFee[] },
  now: Date,
): Mail => ({
  to: v.to,
  ...pushed(
    config,
    `明日の予約のお知らせ（${timeText(booked.startAt)}から）`,
    `明日、${v.facility}の予約があります。\n\n` +
      summary(v, booked) +
      (v.access ? `行き方：${v.access}\n` : "") +
      `\nいま（${timeText(now)}）取り消した場合のキャンセル料：${chargeText(feeAt(booked, now)) ?? "かかりません"}\n\n` +
      howToCancel(config, v),
    v,
    booked,
  ),
});

/** 施設が予約を直したときの知らせ。お客さんに知らせる所（メモのほか）が変わっていなければ null */
export function changedMail(
  config: AppConfig,
  v: BookingMail,
  code: string,
  before: BookingContent,
  after: BookingContent,
): Mail | null {
  const changes = [
    ["日時", periodText(before), periodText(after)],
    ["コート", before.court, after.court],
    ["料金の種類", before.kind, after.kind],
    ["料金", yen(before.price), yen(after.price)],
    ["チーム名", before.teamName || "なし", after.teamName || "なし"],
  ].flatMap(([label, from, to]) => (from === to ? [] : [`・${label}：${from} → ${to}\n`]));
  if (!changes.length) return null;
  return {
    to: v.to,
    ...pushed(
      config,
      "予約の内容が変わりました",
      `${v.facility}が、次の予約の内容を変えました。\n\n` +
        `変わった所\n${changes.join("")}\n` +
        `いまの予約\n${summary(after, { ...after, code })}${toPay(after.price)}\n` +
        `ご不明な点は、${contact(v)}へご連絡ください。`,
      { facility: v.facility, court: after.court },
      after,
    ),
  };
}

/** 予約を取り消したときの知らせ。by は、施設が取り消したか、本人が取り消したか。通知でも知らせるのは、施設が取り消したときだけ */
export function canceledMail(
  config: AppConfig,
  v: BookingMail,
  booked: Booked,
  { fee, by }: { fee: number; by: "facility" | "customer" },
): Mail {
  const title = "予約を取り消しました";
  const text =
    `${v.facility}${by === "customer" ? "の" : "が"}、次の予約を取り消しました。\n\n` +
    `${summary(v, booked)}キャンセル料：${fee ? `${yen(fee)}（施設でお支払いください）` : "かかりません"}\n\n` +
    `${by === "customer" ? "心当たりがない場合" : "ご不明な点"}は、${contact(v)}へご連絡ください。`;
  return { to: v.to, ...(by === "customer" ? notice(config, title, text) : pushed(config, title, text, v, booked)) };
}

// ---------- イベントの、申し込んでいるか待っている全員への知らせ。だれに送っても同じ文にする ----------

/** 全員に送るメール。宛先は、送信待ちに入れるときに決まる（src/infra/db/mail-outbox.ts） */
export type Notice = Omit<Mail, "to">;
type EventMail = Facility & { event: string };
const eventLines = ({ event }: EventMail, period: Period) => `日時：${periodText(period)}\nイベント：${event}\n`;

const CANCELED = "イベントが中止になりました";
const ENDED = {
  entered: "申し込みは、取り消しになりました。キャンセル料は、かかりません。",
  waiting: "キャンセル待ちは、終わりました。料金も、キャンセル料もかかりません。",
  /** いくつもの回のうちの、ある回に申し込んでいて、ほかの回で待っている人 */
  both: "申し込みは、取り消しになりました。キャンセル料は、かかりません。\nキャンセル待ちは、終わりました。",
};
/** 中止を知らせる本文。lines は、中止した回 */
const canceledLines = (v: Facility, lines: string, to: keyof typeof ENDED) =>
  `${v.facility}が、次のイベントを中止しました。\n\n${lines}\n${ENDED[to]}\n` +
  `ご不明な点は、${contact(v)}へご連絡ください。`;
/** 施設がイベントを中止したとき。to は、申し込んでいる人か、待っている人 */
export const eventCanceledMail = (config: AppConfig, v: EventMail, period: Period, to: "entered" | "waiting") =>
  pushed(config, CANCELED, canceledLines(v, eventLines(v, period), to), v, period);

/**
 * 施設が、申し込んだ人にまとめて送る連絡（event-message.ts）。subject と body は、施設の人が書いた文。件名も書かれるので、件名のリンクも
 * 開けない形にする
 */
export const eventMessageMail = (
  config: AppConfig,
  v: EventMail,
  period: Period,
  { subject, body }: { subject: string; body: string },
) =>
  notice(
    config,
    unlinked(subject),
    `${v.facility}から、次のイベントに申し込んだ方への連絡です。\n\n${eventLines(v, period)}\n${body}\n\n` +
      `ご不明な点は、${contact(v)}へご連絡ください。`,
  );

/**
 * 全員に送り終える前に、イベントが中止されたとき、まだ送っていない連絡の、件名と本文の頭に書き足す文（src/infra/db/events.ts）。中止の知らせより
 * 後に届くので、「予定どおり開きます」のような連絡を、中止の取り消しと間違えないようにする
 */
export const BEFORE_CANCEL = {
  subject: "（中止になる前の連絡）",
  text: "このイベントは、中止になりました。次の文は、中止になる前に、施設が書いた連絡です。\n\n",
};

/**
 * いくつもの回をまとめて中止したときのメールと通知で、その人の回を書く所。人によって違うので、送信待ちに入れるときに、weeks の文に置き換える
 * （src/infra/db/events.ts）
 */
export const WEEKS = "{回}";
/**
 * 施設が、いくつもの回をまとめて中止したとき。1 人に 1 通で、回が 1 つの人の文は、eventCanceledMail と同じになる。weeks は、回ごとの文で、line は
 * 本文に、waitLine は、both の人の待っていた回の本文に、head は、いちばん早い回だけ、通知に書く
 */
export function eventCanceledMails(config: AppConfig, v: Facility, events: (Period & { name: string })[]) {
  const noticeTo = (to: keyof typeof ENDED): Notice => ({
    ...notice(config, CANCELED, canceledLines(v, WEEKS, to)),
    push: { title: CANCELED, body: WEEKS, path: RESERVATIONS },
  });
  const weeks = events.map(({ name, ...period }) => ({
    line: unlinked(eventLines({ ...v, event: name }, period)),
    waitLine: unlinked(eventLines({ ...v, event: `${name}（キャンセル待ち）` }, period)),
    head: pushMessage(CANCELED, { facility: v.facility, name }, period).body,
  }));
  return { notices: { entered: noticeTo("entered"), waiting: noticeTo("waiting"), both: noticeTo("both") }, weeks };
}

/** 空きが出たときのメールで、空いた人数を書く所。送信待ちに入れるときに、そのときの残りに置き換える（src/infra/db/events.ts） */
export const LEFT = "{残り}";
/** 空きが出たとき。path は、申し込むページ（通知を押すと開く） */
export const openedMail = (config: AppConfig, v: EventMail & { path: string }, event: Period & { type: EventType }) =>
  pushed(
    config,
    "イベントに空きが出ました",
    `${v.facility}の、次のイベントに空きが出ました。キャンセル待ちに登録している全員に、送っています。\n\n` +
      `${eventLines(v, event)}空いた人数：${LEFT}${EVENT_TYPES[event.type].unit}\n\n` +
      `申し込みは、先着順です。申し込むときと、待つのをやめるときは、${config.appName}を開いて、「予約」を選んでください。\n` +
      `ご不明な点は、${contact(v)}へご連絡ください。`,
    v,
    event,
    v.path,
  );
