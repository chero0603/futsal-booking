// 予約とイベントの申し込みのメールの文（docs/booking.md「予約」「イベントの申し込み」「キャンセル待ち」）。リンクは入れない
import type { AppConfig } from "../config.ts";
import { type BookingContent, codeText } from "./booking.ts";
import { type CancelFee, chargeText, feeAt, feeText, sortFees } from "./cancel-fee.ts";
import { clock, yen } from "./court-rate.ts";
import { EVENT_TYPES, type EventType } from "./event.ts";
import { dateOf, minutesOf } from "./jst.ts";
import { FOOTER, type Mail } from "./mail.ts";
import { dayText, type Period, periodText } from "./schedule.ts";

/** 施設の名前と、電話番号（決めていなければ空） */
type Facility = { facility: string; phone: string };
/** 何の予約か。コートの名前か、申し込んだイベントの名前と人数（例: エンジョイ個サル（2人）） */
type What = { court: string } | { event: string };
export type BookingMail = Facility & { to: string } & What;
type Booked = Period & { code: string };

const summary = (what: What, booked: Booked) =>
  `日時：${periodText(booked)}\n${"event" in what ? `イベント：${what.event}` : `コート：${what.court}`}\n` +
  `受付番号：${codeText(booked.code)}\n`;
const toPay = (price: number) => `料金：${yen(price)}（当日、施設でお支払いください）\n`;
const contact = ({ phone }: Pick<Facility, "phone">) => (phone ? `施設（電話 ${phone}）` : "施設");
const howToCancel = (appName: string, v: BookingMail) =>
  `取り消すときは、${appName}を開いて、「予約の一覧」を選んでください。開始の時刻まで取り消せます。\n` +
  `${"event" in v ? "人数" : "日時"}を変えたい場合と、心当たりがない場合は、${contact(v)}へご連絡ください。`;

/**
 * 本文。メールにリンクは入れない（FOOTER にもそう書いている）ので、施設やお客さんが書いた名前などに入っていても、開けない形にする。
 * URL は除き、「example.jp」や「Mr.」のような点の後ろには空白を入れる（名前は、読めるまま残す）
 */
const body = (appName: string, text: string) =>
  text.replace(/[!-~]*:\/\/[!-~]*/g, "（リンクは省略）").replace(/\.(?=\p{L})/gu, ". ") + FOOTER(appName);

/** 予約の確認。毎週の予約は、1 通にまとめる。予約したときの料金と、キャンセル料の段を知らせる */
export const bookedMail = (
  { appName }: AppConfig,
  v: BookingMail,
  bookings: (Booked & { price: number })[],
  fees: CancelFee[],
): Mail => ({
  to: v.to,
  subject: `【${appName}】予約を受け付けました`,
  text: body(
    appName,
    `${v.facility}で、次の予約を受け付けました。\n\n` +
      bookings.map((booked) => `${summary(v, booked)}${toPay(booked.price)}\n`).join("") +
      `キャンセル料：${sortFees(fees).map(feeText).join("、") || "かかりません"}\n\n` +
      howToCancel(appName, v),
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
  { appName }: AppConfig,
  v: BookingMail & { access: string },
  booked: Booked & { price: number; fees: CancelFee[] },
  now: Date,
): Mail => ({
  to: v.to,
  subject: `【${appName}】明日の予約のお知らせ（${timeText(booked.startAt)}から）`,
  text: body(
    appName,
    `明日、${v.facility}の予約があります。\n\n` +
      summary(v, booked) +
      (v.access ? `行き方：${v.access}\n` : "") +
      `\nいま（${timeText(now)}）取り消した場合のキャンセル料：${chargeText(feeAt(booked, now)) ?? "かかりません"}\n\n` +
      howToCancel(appName, v),
  ),
});

/** 施設が予約を直したときの知らせ。お客さんに知らせる所（メモのほか）が変わっていなければ null */
export function changedMail(
  { appName }: AppConfig,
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
    subject: `【${appName}】予約の内容が変わりました`,
    text: body(
      appName,
      `${v.facility}が、次の予約の内容を変えました。\n\n` +
        `変わった所\n${changes.join("")}\n` +
        `いまの予約\n${summary(after, { ...after, code })}${toPay(after.price)}\n` +
        `ご不明な点は、${contact(v)}へご連絡ください。`,
    ),
  };
}

/** 予約を取り消したときの知らせ。by は、施設が取り消したか、本人が取り消したか */
export const canceledMail = (
  { appName }: AppConfig,
  v: BookingMail,
  booked: Booked,
  { fee, by }: { fee: number; by: "facility" | "customer" },
): Mail => ({
  to: v.to,
  subject: `【${appName}】予約を取り消しました`,
  text: body(
    appName,
    `${v.facility}${by === "customer" ? "の" : "が"}、次の予約を取り消しました。\n\n` +
      `${summary(v, booked)}キャンセル料：${fee ? `${yen(fee)}（施設でお支払いください）` : "かかりません"}\n\n` +
      `${by === "customer" ? "心当たりがない場合" : "ご不明な点"}は、${contact(v)}へご連絡ください。`,
  ),
});

// ---------- イベントの、申し込んでいるか待っている全員への知らせ。だれに送っても同じ文にする ----------

/** 全員に送るメール。宛先は、送信待ちに入れるときに決まる（src/infra/db/mail-outbox.ts） */
export type Notice = Pick<Mail, "subject" | "text">;
type EventMail = Facility & { event: string };
const eventLines = ({ event }: EventMail, period: Period) => `日時：${periodText(period)}\nイベント：${event}\n`;

const ENDED = {
  entered: "申し込みは、取り消しになりました。キャンセル料は、かかりません。",
  waiting: "キャンセル待ちは、終わりました。料金も、キャンセル料もかかりません。",
};
/** 施設がイベントを中止したとき。to は、申し込んでいる人か、待っている人 */
export const eventCanceledMail = (
  { appName }: AppConfig,
  v: EventMail,
  period: Period,
  to: keyof typeof ENDED,
): Notice => ({
  subject: `【${appName}】イベントが中止になりました`,
  text: body(
    appName,
    `${v.facility}が、次のイベントを中止しました。\n\n${eventLines(v, period)}\n${ENDED[to]}\n` +
      `ご不明な点は、${contact(v)}へご連絡ください。`,
  ),
});

/** 空きが出たときのメールで、空いた人数を書く所。送信待ちに入れるときに、そのときの残りに置き換える（src/infra/db/events.ts） */
export const LEFT = "{残り}";
/** 空きが出たとき */
export const openedMail = ({ appName }: AppConfig, v: EventMail, event: Period & { type: EventType }): Notice => ({
  subject: `【${appName}】イベントに空きが出ました`,
  text: body(
    appName,
    `${v.facility}の、次のイベントに空きが出ました。キャンセル待ちに登録している全員に、送っています。\n\n` +
      `${eventLines(v, event)}空いた人数：${LEFT}${EVENT_TYPES[event.type].unit}\n\n` +
      `申し込みは、先着順です。申し込むときと、待つのをやめるときは、${appName}を開いて、「予約の一覧」を選んでください。\n` +
      `ご不明な点は、${contact(v)}へご連絡ください。`,
  ),
});
