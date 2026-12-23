// お客さんが施設をさがす画面（docs/booking.md「施設をさがす」）: はじめの画面、地域の画面、文字でさがした結果。ログインは要らない
import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import {
  around,
  type City,
  cityNear,
  cityOf,
  estimatedPrefecture,
  inArea,
  PREFECTURES,
  type Prefecture,
  prefectureOf,
  searchAreas,
  searchFacilities,
} from "../../domain/area.ts";
import { distanceText, readRoughPoint } from "../../domain/place.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { cookieOptions } from "../../http/cookies.ts";
import { field, readForm } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { cityBody, foundBody, homeBody, MAX_TEXT, nearBody, prefectureBody } from "./views.ts";

export const search = new Hono<AppEnv>();

/** この端末で最後に見た地域。入れるのは、都道府県か市区町村の番号だけ */
const SEEN = "area";
const YEAR = 365 * 24 * 60 * 60;

type Facility = Awaited<ReturnType<C["var"]["store"]["facilities"]["listPublic"]>>[number];
/** 施設の札 */
const card = ({ slug, name, city, access }: Facility, distance = "") => ({
  href: `/f/${slug}`,
  name,
  place: cityOf(city)?.label ?? "",
  access,
  distance,
});
const cards = (facilities: Facility[]) => facilities.map((facility) => card(facility));
/** 距離つきの札 */
const placed = ({ facility, km }: { facility: Facility; km: number }) => card(facility, distanceText(km));

const areaPath = ({ code }: { code: string }) => `/area/${code}`;
/** 地域へのリンクと、その地域にある施設の数 */
const counted = (areas: { code: string; name: string }[], facilities: Facility[]) =>
  areas.map(({ code, name }) => ({ href: areaPath({ code }), name, count: inArea(code, facilities).length }));

// ---------- はじめの画面 ----------

/** はじめに出す地域と、何から決めたか。前に見た地域が無ければ、接続元から推定する（推定したものは、どこにも残さない） */
function firstArea(c: C) {
  const seen = getCookie(c, SEEN) ?? "";
  const area = cityOf(seen) ?? prefectureOf(seen);
  if (area) return { area, reason: "前に見た地域です。" };
  const estimated = estimatedPrefecture(c.req.raw.cf);
  return estimated && { area: estimated, reason: "いまの接続元から推定した都道府県です。" };
}

/** はじめの画面に出す施設の数 */
const FIRST = 3;
/** はじめの画面に出す、地域の見出しと施設、続きへのリンク */
function preview(area: Prefecture | City, facilities: Facility[]) {
  const href = areaPath(area);
  if ("cities" in area) {
    const found = inArea(area.code, facilities);
    const label = found.length ? `${area.name}の ${found.length}件をすべて見る` : `${area.name}の市区町村を選ぶ`;
    return { title: `${area.name}の施設`, cards: cards(found.slice(0, FIRST)), more: { href, label } };
  }
  const { here, near, nearest } = around(area, facilities);
  return {
    title: `${area.name}の近く`,
    cards: nearest ? [placed(nearest)] : cards([...here, ...near.map((v) => v.facility)].slice(0, FIRST)),
    more: { href, label: "近い順に、もっと見る" },
  };
}

search.get("/", async (c) => {
  const facilities = await c.var.store.facilities.listPublic();
  const first = firstArea(c);
  const body = homeBody({
    first: first && { ...preview(first.area, facilities), reason: first.reason },
    prefectures: counted(PREFECTURES, facilities),
  });
  return render(c, "施設をさがす", body, { wide: true, location: true });
});

// ---------- 地域の画面 ----------

search.get("/area/:code", async (c) => {
  const code = c.req.param("code");
  const area = cityOf(code) ?? prefectureOf(code);
  if (!area) return c.notFound();
  setCookie(c, SEEN, code, cookieOptions(c.env.config, YEAR));
  const facilities = await c.var.store.facilities.listPublic();
  const title = `${area.name}の施設`;
  if ("cities" in area) {
    const found = cards(inArea(code, facilities));
    const body = prefectureBody({ name: area.name, cities: counted(area.cities, facilities), cards: found });
    return render(c, title, body, { wide: true });
  }
  const { here, near, nearest } = around(area, facilities);
  const body = cityBody({
    name: area.name,
    prefecture: { href: areaPath(area.prefecture), name: area.prefecture.name },
    here: cards(here),
    near: cards(near.map((v) => v.facility)),
    nearest: nearest && placed(nearest),
  });
  return render(c, title, body, { wide: true });
});

// ---------- 現在地からさがす ----------

/** 現在地（約 1km の粗さ）を、暗号化して、この端末に 30 分だけ置く。サーバーには残さない */
const HERE = "here";
const HALF_HOUR = 30 * 60;
const hereForm = z.object({ here: field });

search.post("/near", async (c) => {
  const { here } = await readForm(c, hereForm);
  if (!readRoughPoint(here)) return c.redirect("/");
  await c.var.cookies.set(c, HERE, here, cookieOptions(c.env.config, HALF_HOUR));
  return c.redirect("/near");
});

search.get("/near", async (c) => {
  const here = readRoughPoint((await c.var.cookies.get(c, HERE)) ?? "");
  if (!here) return c.redirect("/");
  const { near, nearest } = around(here, await c.var.store.facilities.listPublic());
  const body = nearBody({
    city: cityNear(here)?.name,
    near: near.map(placed),
    nearest: nearest && placed(nearest),
  });
  return render(c, "現在地の近く", body, { wide: true });
});

// ---------- 文字でさがす ----------

search.get("/search", async (c) => {
  const text = z.string().catch("").parse(c.req.query("q")).trim().slice(0, MAX_TEXT);
  if (!text) return c.redirect("/");
  const { exact, areas } = searchAreas(text);
  const [area, ...others] = areas;
  const facilities = await c.var.store.facilities.listPublic();
  const found = searchFacilities(text, facilities);
  // 駅や施設の名前が、離れた地域と同じことがある（「三田」など）。その地域の外にも当たれば、移らずに、どちらも出す
  if (exact && area && !others.length && inArea(area.code, found).length === found.length)
    return c.redirect(areaPath(area));
  const body = foundBody({
    text,
    areas: counted(
      areas.map(({ code, label }) => ({ code, name: label })),
      facilities,
    ),
    cards: cards(found),
    prefectures: counted(PREFECTURES, facilities),
  });
  return render(c, "さがした結果", body, { wide: true });
});
