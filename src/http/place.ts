// お客さんが選んだ場所（docs/booking.md「場所を選ぶ」）。この端末の Cookie に置き、ホームとコートの画面（src/features/search）で使う。
// お住まいの地域を登録したら（src/features/mypage/area.ts）、そちらを先に出すように、忘れる
import { getCookie, setCookie } from "hono/cookie";
import { cookieOptions } from "../domain/session.ts";
import { clearCookie } from "./code-cookies.ts";
import type { C } from "./context.ts";

/** 選んだ地域。入れるのは、都道府県か市区町村の番号だけ */
const AREA = "area";
const YEAR = 365 * 24 * 60 * 60;
/** 現在地（約 1km の粗さ）。暗号化して、この端末に 30 分だけ置く。サーバーには残さない */
const HERE = "here";
const HALF_HOUR = 30 * 60;

/** 選んだもの。無ければ空。中身を使えるかは、読む側で確かめる */
export const chosenPlace = async (c: C) => ({
  area: getCookie(c, AREA) ?? "",
  here: (await c.var.cookies.get(c, HERE)) ?? "",
});

/** 地域を選ぶ。先に選んだ現在地は、忘れる */
export function chooseArea(c: C, code: string) {
  setCookie(c, AREA, code, cookieOptions(c.env.config, YEAR));
  clearCookie(c, HERE);
}

export const chooseHere = (c: C, here: string) =>
  c.var.cookies.set(c, HERE, here, cookieOptions(c.env.config, HALF_HOUR));

export function forgetPlace(c: C) {
  clearCookie(c, AREA);
  clearCookie(c, HERE);
}
