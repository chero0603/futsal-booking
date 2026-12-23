// お客さんが施設をさがす画面（docs/booking.md「施設をさがす」）: はじめの画面、地域の画面、文字でさがした結果。ログインは要らない
import { Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import {
  areaOf,
  around,
  type City,
  cityNear,
  estimatedPrefecture,
  inArea,
  PREFECTURES,
  type Prefecture,
  searchAreas,
  searchFacilities,
} from "../../domain/area.ts";
import { readRoughPoint } from "../../domain/place.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { cookieOptions } from "../../http/cookies.ts";
import { visitorOf } from "../../http/facility.ts";
import { field, readForm } from "../../http/forms.ts";
import { render } from "../../http/render.ts";
import { getSession } from "../../http/session.ts";
import { cardsFor, type Facility, type When, whenOf } from "./open-times.ts";
import { cityBody, foundBody, homeBody, MAX_TEXT, nearBody, prefectureBody } from "./views.ts";

export const search = new Hono<AppEnv>();

/** この端末で最後に見た地域。入れるのは、都道府県か市区町村の番号だけ */
const SEEN = "area";
const YEAR = 365 * 24 * 60 * 60;

const areaPath = ({ code }: { code: string }) => `/area/${code}`;
/** 地域へのリンクと、その地域にある施設の数 */
const counted = (when: When, areas: { code: string; name: string }[], facilities: Facility[]) =>
  areas.map(({ code, name }) => ({
    href: when.link(areaPath({ code })),
    name,
    count: inArea(code, facilities).length,
  }));

// ---------- はじめの画面 ----------

/** ログイン中の会員の、お住まいの地域。登録していないか、会員でなければ undefined */
const homeOf = async (c: C) => areaOf((await getSession(c))?.user.homeArea ?? "");

/**
 * はじめに出す地域と、何から決めたか。お住まいの地域、前に見た地域、接続元からの推定の順に決める（推定したものは、どこにも残さない）。
 * other は、お住まいの地域を出すときの、それと違う、前に見た地域
 */
function firstArea(c: C, home: Prefecture | City | undefined) {
  const seen = areaOf(getCookie(c, SEEN) ?? "");
  if (home)
    return {
      area: home,
      reason: "お住まいの地域から出しています。",
      other: seen?.code === home.code ? undefined : seen,
    };
  if (seen) return { area: seen, reason: "前に見た地域です。" };
  const estimated = estimatedPrefecture(c.req.raw.cf);
  return estimated && { area: estimated, reason: "いまの接続元から推定した都道府県です。" };
}

/** はじめの画面に出す施設の数 */
const FIRST = 3;
/** はじめの画面に出す、地域の見出しと施設、続きへのリンク */
async function preview(c: C, when: When, area: Prefecture | City, facilities: Facility[]) {
  const href = when.link(areaPath(area));
  if ("cities" in area) {
    const found = inArea(area.code, facilities);
    const first = found.slice(0, FIRST);
    const card = await cardsFor(c, when, first);
    const label = found.length ? `${area.name}の ${found.length}件をすべて見る` : `${area.name}の市区町村を選ぶ`;
    return { title: `${area.name}の施設`, cards: first.map((facility) => card({ facility })), more: { href, label } };
  }
  const { here, near, nearest } = around(area, facilities);
  const first = [...here, ...near.map((v) => v.facility)].slice(0, FIRST);
  const card = await cardsFor(c, when, nearest ? [nearest.facility] : first);
  return {
    title: `${area.name}の近く`,
    cards: nearest ? [card(nearest)] : first.map((facility) => card({ facility })),
    more: { href, label: "近い順に、もっと見る" },
  };
}

/** 会員が前に予約した施設へのリンク */
async function visitedOf(c: C, when: When) {
  const who = await visitorOf(c);
  if (!who?.userId) return [];
  const visited = await c.var.store.ownBookings.facilities(who);
  return visited.map(({ name, slug }) => ({ label: name, href: when.table(`/f/${slug}`) }));
}

search.get("/", async (c) => {
  const when = whenOf(c);
  const facilities = await c.var.store.facilities.listPublic();
  const home = await homeOf(c);
  const first = firstArea(c, home);
  const saved = home && c.req.query("done") === "home-area";
  const body = homeBody({
    when: when.view,
    notice: saved ? `お住まいの地域を「${home.label}」にしました。` : null,
    visited: await visitedOf(c, when),
    first: first && {
      ...(await preview(c, when, first.area, facilities)),
      reason: first.reason,
      seen: first.other && { href: when.link(areaPath(first.other)), name: first.other.label },
    },
    prefectures: counted(when, PREFECTURES, facilities),
  });
  return render(c, "施設をさがす", body, { wide: true, location: true });
});

/** 市区町村を、お住まいの地域にするボタン（送り先は src/features/mypage/area.ts）。ログイン中の会員にだけ出す */
async function homeButton(c: C, when: When, city: City | undefined) {
  const s = await getSession(c);
  if (!s || !city) return undefined;
  const { code, name } = city;
  return { action: when.link("/mypage/area"), code, name, registered: s.user.homeArea === code };
}

// ---------- 地域の画面 ----------

search.get("/area/:code", async (c) => {
  const code = c.req.param("code");
  const area = areaOf(code);
  if (!area) return c.notFound();
  setCookie(c, SEEN, code, cookieOptions(c.env.config, YEAR));
  const when = whenOf(c);
  const facilities = await c.var.store.facilities.listPublic();
  const title = `${area.name}の施設`;
  if ("cities" in area) {
    const found = inArea(code, facilities);
    const card = await cardsFor(c, when, found);
    const body = prefectureBody({
      when: when.view,
      name: area.name,
      cities: counted(when, area.cities, facilities),
      cards: found.map((facility) => card({ facility })),
    });
    return render(c, title, body, { wide: true });
  }
  const { here, near, nearest } = around(area, facilities);
  const others = (nearest ? [nearest] : near).map((v) => v.facility);
  const card = await cardsFor(c, when, [...here, ...others]);
  const body = cityBody({
    when: when.view,
    name: area.name,
    prefecture: { href: when.link(areaPath(area.prefecture)), name: area.prefecture.name },
    here: here.map((facility) => card({ facility })),
    near: near.map(({ facility }) => card({ facility })),
    nearest: nearest && card(nearest),
    home: await homeButton(c, when, area),
  });
  return render(c, title, body, { wide: true });
});

// ---------- 現在地からさがす ----------

/** 現在地（約 1km の粗さ）を、暗号化して、この端末に 30 分だけ置く。サーバーには残さない */
const HERE = "here";
const HALF_HOUR = 30 * 60;
const hereForm = z.object({ here: field });

search.post("/near", async (c) => {
  const { link } = whenOf(c);
  const { here } = await readForm(c, hereForm);
  if (!readRoughPoint(here)) return c.redirect(link("/"));
  await c.var.cookies.set(c, HERE, here, cookieOptions(c.env.config, HALF_HOUR));
  return c.redirect(link("/near"));
});

search.get("/near", async (c) => {
  const when = whenOf(c);
  const here = readRoughPoint((await c.var.cookies.get(c, HERE)) ?? "");
  if (!here) return c.redirect(when.link("/"));
  const { near, nearest } = around(here, await c.var.store.facilities.listPublic());
  const shown = nearest ? [nearest] : near;
  const card = await cardsFor(
    c,
    when,
    shown.map((v) => v.facility),
  );
  const city = cityNear(here);
  const body = nearBody({
    when: when.view,
    city: city?.name,
    near: near.map(card),
    nearest: nearest && card(nearest),
    home: await homeButton(c, when, city),
  });
  return render(c, "現在地の近く", body, { wide: true });
});

// ---------- 文字でさがす ----------

search.get("/search", async (c) => {
  const text = z.string().catch("").parse(c.req.query("q")).trim().slice(0, MAX_TEXT);
  const when = whenOf(c, `/search?${new URLSearchParams({ q: text })}`);
  if (!text) return c.redirect(when.link("/"));
  const { exact, areas } = searchAreas(text);
  const [area, ...others] = areas;
  const facilities = await c.var.store.facilities.listPublic();
  const found = searchFacilities(text, facilities);
  // 駅や施設の名前が、離れた地域と同じことがある（「三田」など）。その地域の外にも当たれば、移らずに、どちらも出す
  if (exact && area && !others.length && inArea(area.code, found).length === found.length)
    return c.redirect(when.link(areaPath(area)));
  const card = await cardsFor(c, when, found);
  const body = foundBody({
    when: when.view,
    text,
    areas: counted(
      when,
      areas.map(({ code, label }) => ({ code, name: label })),
      facilities,
    ),
    cards: found.map((facility) => card({ facility })),
    prefectures: counted(when, PREFECTURES, facilities),
  });
  return render(c, "さがした結果", body, { wide: true });
});
