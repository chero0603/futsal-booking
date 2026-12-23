// 予約の内容の HTML（features/booking と features/reservations で、いっしょに使う）
import { html } from "hono/html";

/** 日時と、place（施設とコート）の見出し */
export const bookedHead = ({ day, hours, place }: { day: string; hours: string; place: string }) =>
  html`<h2>${day} <span class="keep">${hours}</span></h2>
<p>${place}</p>`;

/** 施設への連絡先（例: 施設（電話 03-0000-0000））。電話番号が無ければ「施設」 */
export const facilityContact = ({ phone, tel }: { phone: string; tel: string }) =>
  html`施設${phone ? html`（電話 <a class="keep" href="tel:${tel}">${phone}</a>）` : ""}`;
