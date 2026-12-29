// 現在地を調べる順番と、画面に渡す前の丸め。スマホの機能を呼ぶのは location.ts
import type { Place } from "./bridge.ts";
import { within } from "./within.ts";

/** 位置を待つ長さ。許可を聞いている間は、数えない（ブラウザの現在地と同じ） */
const WAIT_MS = 10_000;
/**
 * これより前に調べた位置は、もう離れているかもしれないので、使わない。これより新しい位置があれば、調べ直さずに使う。「おおよその位置情報」だけの
 * アプリには、Android が、新しい位置を 10 分に 1 回しか渡さず、待っても無駄になるため
 */
export const MAX_AGE_MS = 10 * 60_000;

/**
 * allow は、スマホの許可を求める。find は、スマホが調べた位置と、調べた時刻（at）を返す（分からなければ null）。約 1km の粗さ（小数第 2 位）に
 * 丸めてから返し、丸める前の位置は、画面にもサーバーにも渡さない
 */
export async function takePlace({
  allow,
  find,
}: {
  allow: () => Promise<boolean>;
  find: () => Promise<(Place & { at: number }) | null>;
}): Promise<Place | "denied" | "unknown"> {
  try {
    if (!(await allow())) return "denied";
    const found = await within(WAIT_MS, find());
    if (!found || Date.now() - found.at > MAX_AGE_MS) return "unknown";
    return { latitude: rough(found.latitude), longitude: rough(found.longitude) };
  } catch {
    return "unknown";
  }
}

const rough = (degrees: number) => Number(degrees.toFixed(2));
