// 予約のメールの文（docs/booking.md「予約」）。リンクは入れない
import type { AppConfig } from "../config.ts";
import { codeText } from "./booking.ts";
import { type CancelFee, feeText, sortFees } from "./cancel-fee.ts";
import { yen } from "./court-rate.ts";
import { FOOTER, type Mail } from "./mail.ts";
import { periodText } from "./schedule.ts";

/** メールに書く予約。facility は施設の名前、phone は施設の電話番号（決めていなければ空） */
export type BookingMail = {
  to: string;
  facility: string;
  phone: string;
  court: string;
  startAt: Date;
  endAt: Date;
  code: string;
};

const summary = (v: BookingMail) => `日時：${periodText(v)}\nコート：${v.court}\n受付番号：${codeText(v.code)}\n`;
const contact = ({ phone }: BookingMail) => (phone ? `施設（電話 ${phone}）` : "施設");

/**
 * 本文。メールにリンクは入れない（FOOTER にもそう書いている）ので、施設やお客さんが書いた名前などに入っていても、開けない形にする。
 * URL は除き、「example.jp」や「Mr.」のような点の後ろには空白を入れる（名前は、読めるまま残す）
 */
const body = (appName: string, text: string) =>
  text.replace(/[!-~]*:\/\/[!-~]*/g, "（リンクは省略）").replace(/\.(?=\p{L})/gu, ". ") + FOOTER(appName);

/** 予約の確認。予約したときの料金と、キャンセル料の段を知らせる */
export const bookedMail = (
  { appName }: AppConfig,
  v: BookingMail,
  { price, fees }: { price: number; fees: CancelFee[] },
): Mail => ({
  to: v.to,
  subject: `【${appName}】予約を受け付けました`,
  text: body(
    appName,
    `${v.facility}で、次の予約を受け付けました。\n\n` +
      `${summary(v)}料金：${yen(price)}（当日、施設でお支払いください）\n` +
      `キャンセル料：${sortFees(fees).map(feeText).join("、") || "かかりません"}\n\n` +
      `変更や取り消しと、心当たりがない場合は、${contact(v)}へご連絡ください。`,
  ),
});

/** 施設が予約を取り消したときの知らせ */
export const canceledMail = ({ appName }: AppConfig, v: BookingMail, fee: number): Mail => ({
  to: v.to,
  subject: `【${appName}】予約を取り消しました`,
  text: body(
    appName,
    `${v.facility}が、次の予約を取り消しました。\n\n` +
      `${summary(v)}キャンセル料：${fee ? `${yen(fee)}（施設でお支払いください）` : "かかりません"}\n\n` +
      `ご不明な点は、${contact(v)}へご連絡ください。`,
  ),
});
