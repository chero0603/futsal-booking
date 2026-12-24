// 予約のメールの文（docs/booking.md「予約」）。リンクは入れない
import type { AppConfig } from "../config.ts";
import { type BookingContent, codeText } from "./booking.ts";
import { type CancelFee, feeText, sortFees } from "./cancel-fee.ts";
import { yen } from "./court-rate.ts";
import { FOOTER, type Mail } from "./mail.ts";
import { type Period, periodText } from "./schedule.ts";

/** どこの予約か。facility は施設の名前、phone は施設の電話番号（決めていなければ空） */
export type BookingMail = { to: string; facility: string; phone: string; court: string };
type Booked = Period & { code: string };

const summary = (court: string, booked: Booked) =>
  `日時：${periodText(booked)}\nコート：${court}\n受付番号：${codeText(booked.code)}\n`;
const toPay = (price: number) => `料金：${yen(price)}（当日、施設でお支払いください）\n`;
const contact = ({ phone }: BookingMail) => (phone ? `施設（電話 ${phone}）` : "施設");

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
      bookings.map((booked) => `${summary(v.court, booked)}${toPay(booked.price)}\n`).join("") +
      `キャンセル料：${sortFees(fees).map(feeText).join("、") || "かかりません"}\n\n` +
      `取り消すときは、${appName}を開いて、「予約の一覧」を選んでください。開始の時刻まで取り消せます。\n` +
      `日時を変えたい場合と、心当たりがない場合は、${contact(v)}へご連絡ください。`,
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
        `いまの予約\n${summary(after.court, { ...after, code })}${toPay(after.price)}\n` +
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
      `${summary(v.court, booked)}キャンセル料：${fee ? `${yen(fee)}（施設でお支払いください）` : "かかりません"}\n\n` +
      `${by === "customer" ? "心当たりがない場合" : "ご不明な点"}は、${contact(v)}へご連絡ください。`,
  ),
});
