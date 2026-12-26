// アイコン（線だけの絵。色を使わない）。見た目は sign-css.ts。意味は、必ず文字も添えて伝え、アイコンは読み上げない
import { html } from "hono/html";
import type { Html } from "./layout.ts";

/** 24 × 24 の中に描く線 */
const PATHS = {
  // メニュー
  ball: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM12 8l3.8 2.8-1.5 4.4h-4.6L8.2 10.8zM12 3v5M20.5 9.5l-4.7 1.3M17.3 19.3l-3-4.1M6.7 19.3l3-4.1M3.5 9.5l4.7 1.3",
  court: "M2.5 5h19v14h-19zM12 5v14M12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5zM2.5 9h3v6h-3M21.5 9h-3v6h3",
  booked: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M9 15l2 2 4-4",
  me: "M12 12a4 4 0 1 0 0-8a4 4 0 0 0 0 8zM4 21c0-4.5 3-7 8-7s8 2.5 8 7",
  // イベントの種類（個人参加は ball）
  school: "M12 5l10 5-10 5L2 10zM6 12.5V17c3 2.5 9 2.5 12 0v-4.5",
  tournament: "M8 4h8v6a4 4 0 0 1-8 0zM8 6H4.5c0 3 1.5 4.5 3.5 4.5M16 6h3.5c0 3-1.5 4.5-3.5 4.5M12 14v5M8 20h8",
  // イベントのレベル（first は若葉の形、middle と expert は棒グラフ）と印（1 人でもOK は me、ボールは ball）
  first: "M4 3l8 7 8-7v11l-8 7.5-8-7.5zM12 10v11.5",
  middle: "M3 15h4v6H3zM10 9.5h4V21h-4zM17 21h4",
  expert: "M3 15h4v6H3zM10 9.5h4V21h-4zM17 3h4v18h-4z",
  bib: "M8 3c1 3.5 7 3.5 8 0l3.5 1.5v5L17 12v9H7v-9L4.5 9.5v-5z",
  shoes: "M3 7v9.5c0 1 .7 1.5 1.7 1.5h15c1 0 1.8-.7 1.8-1.7 0-2-1.5-3-3.5-3.3l-4.5-1L10 7 7.5 8.5zM3 15h18",
  // いつ・どこ・いくら・何人
  clock: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM12 7v5l3.5 2",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
  sun: "M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8zM12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M5 5l1.7 1.7M17.3 17.3L19 19M19 5l-1.7 1.7M6.7 17.3L5 19",
  moon: "M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z",
  pin: "M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21zM12 12a2.5 2.5 0 1 0 0-5a2.5 2.5 0 0 0 0 5z",
  map: "M9 4L3 6.5V20l6-2.5 6 2.5 6-2.5V4l-6 2.5zM9 4v13.5M15 6.5V20",
  yen: "M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM8.5 7.5L12 12l3.5-4.5M12 12v5M9 12.5h6M9 15h6",
  people:
    "M9 11a3.5 3.5 0 1 0 0-7a3.5 3.5 0 0 0 0 7zM2.5 20c0-4 2.5-6.5 6.5-6.5s6.5 2.5 6.5 6.5M16 4.5a3.5 3.5 0 0 1 0 6M18 14c2.3.8 3.5 3 3.5 6",
  home: "M3.5 11.5L12 4l8.5 7.5M6 9.5V20h12V9.5M10 20v-6h4v6",
  // いまの状態と、すること
  check: "M5 12.5l4.5 4.5L19 7.5",
  bell: "M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 21h4",
  share: "M12 15V4M8 7.5l4-4 4 4M7 11H5v9h14v-9h-2",
  qr: "M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2.5v2.5H14zM20 14v2.5M17.5 20H20v-1M14 20h.5",
  past: "M12 7v5l3 2M4 12a8 8 0 1 0 2.5-5.8M4 4v4h4",
  search: "M11 18a7 7 0 1 0 0-14a7 7 0 0 0 0 14zM16 16l5 5",
  list: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  close: "M6 6l12 12M18 6L6 18",
  left: "M15 5l-7 7 7 7",
  right: "M9 5l7 7-7 7",
  down: "M5 9l7 7 7-7",
  minus: "M5 12h14",
  plus: "M5 12h14M12 5v14",
};
export type IconName = keyof typeof PATHS;

export const icon = (name: IconName): Html =>
  html`<svg class="sign" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[name]}"/></svg>`;
