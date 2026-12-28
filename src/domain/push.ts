// スマホの通知で知らせる内容（docs/booking.md「スマホの通知」）
import { type Period, periodText } from "./schedule.ts";

/** 予約の一覧。どの知らせも、ほかに開く画面が無ければ、ここを開く */
export const RESERVATIONS = "/reservations";
/** path は、押すと開く画面 */
export type PushMessage = { title: string; body: string; path: string };

/**
 * title は、何のお知らせか。name は、コートかイベントの名前。通知は、外の会社（Expo と、Google か Apple）を通り、ロックした画面にも出るので、
 * お客さんの名前や、人数・料金・受付番号などは入れない
 */
export const pushMessage = (
  title: string,
  { facility, name }: { facility: string; name: string },
  period: Period,
  path = RESERVATIONS,
): PushMessage => ({ title, body: `${facility}・${name}\n${periodText(period)}`, path });
