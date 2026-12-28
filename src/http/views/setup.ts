// 公開するまでの一覧（docs/booking-staff.md「公開するまでの一覧」）に戻るリンク（HTML）。一覧から開く、設定と取り込みの画面に、公開するまで出す
import { html } from "hono/html";
import type { Html } from "./layout.ts";

/** top は、施設の画面のパス。戻ると、「今日」の一番上に、次の作業が出る。isDone は、いま 1 つ済ませたところか（次に押すボタンとして、目立たせる） */
export const setupLink = (top: string, isDone: boolean): Html =>
  html`<a class="btn${isDone ? "" : " btn-line"} setup-link" href="${top}">残りの作業の一覧に戻る</a>`;
