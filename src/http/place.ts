// お客さんが選んだ場所（docs/booking.md「場所を選ぶ」）。この端末の Cookie に置き、ホームとコートの画面（src/features/search）で使う。
// お住まいの地域を登録したら（src/features/mypage/area.ts）、そちらを先に出すように、忘れる
import { getCookie, setCookie } from "hono/cookie";
import { cookieOptions } from "../domain/session.ts";
import { clearCookie } from "./code-cookies.ts";
import type { C } from "./context.ts";

/** 選んだ地域と施設。新しい順に KEPT 個まで。中身は src/features/search/where.ts の Spot の value */
const AREA = "area";
const YEAR = 365 * 24 * 60 * 60;
/** 現在地（約 1km の粗さ）。暗号化して、この端末に 30 分だけ置く。サーバーには残さない */
const HERE = "here";
const HALF_HOUR = 30 * 60;

/** いまの場所と、お住まいの地域と、そのどちらとも違う「前にさがした場所」が残る数 */
const KEPT = 3;

/** 選んだもの。中身を使えるかは、読む側で確かめる。Cookie は利用者が書き換えられるので、置く数（KEPT）より後は読まない */
export const chosenPlace = async (c: C) => ({
  areas: (getCookie(c, AREA) ?? "").split(".", KEPT),
  here: (await c.var.cookies.get(c, HERE)) ?? "",
});

/** 地域か施設を選ぶ。before は、前に選んだもの（新しい順）。先に選んだ現在地は、忘れる */
export function chooseArea(c: C, area: string, before: string[]) {
  const kept = [area, ...before.filter((v) => v !== area)].slice(0, KEPT);
  setCookie(c, AREA, kept.join("."), cookieOptions(c.env.config, YEAR));
  clearCookie(c, HERE);
}

export const chooseHere = (c: C, here: string) =>
  c.var.cookies.set(c, HERE, here, cookieOptions(c.env.config, HALF_HOUR));

export function forgetPlace(c: C) {
  clearCookie(c, AREA);
  clearCookie(c, HERE);
}
