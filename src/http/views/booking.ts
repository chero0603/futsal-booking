// お客さんが見る予約の画面で、いっしょに使う HTML（features/booking・features/reservations・features/checkin）
import { html } from "hono/html";
import { postButton } from "./layout.ts";

/** 日時と、place（施設とコート）の見出し */
export const bookedHead = ({ day, hours, place }: { day: string; hours: string; place: string }) =>
  html`<h2>${day} <span class="keep">${hours}</span></h2>
<p>${place}</p>`;

/** 電話をかけるリンクの行き先 */
export const telHref = (phone: string) => `tel:${phone.replaceAll("-", "")}`;

/** 施設への連絡先（例: 施設（電話 03-0000-0000））。電話番号が無ければ「施設」 */
export const facilityContact = (phone: string) =>
  html`施設${phone ? html`（電話 <a class="keep" href="${telHref(phone)}">${phone}</a>）` : ""}`;

/**
 * 会員でない人が、確かめた状態を終わらせるボタン（送り先は features/login）。共用の端末で、次の人に予約を見せないため。コートを借りる
 * 画面に出すなら、from を付ける（どのタブかを名乗らない前のアプリで、「コート」のタブのはじめの画面に戻す）
 */
export const endGuest = (from?: "court") => html`${postButton(
  `/logout${from ? `?from=${from}` : ""}`,
  "この端末での確認を終える",
  "btn btn-plain",
)}
<p class="hint">ほかの人も使う端末では、使い終わったら押してください。次の人に、あなたの名前や予約が見えなくなります。</p>`;
