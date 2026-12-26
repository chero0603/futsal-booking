// 場所を選ぶ画面（docs/booking.md「場所を選ぶ」）。ホームとコートの画面の、場所の名前から開く。選ぶと、種類と日にちはそのままで、
// 元の画面に戻る
import { Hono } from "hono";
import { z } from "zod";
import { areaOf, inArea, PREFECTURES, prefectureOf, searchAreas, searchFacilities } from "../../domain/area.ts";
import { readRoughPoint } from "../../domain/place.ts";
import { arrivalOf } from "../../http/checkin.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { field, readForm } from "../../http/forms.ts";
import { chooseArea, chooseHere } from "../../http/place.ts";
import { render } from "../../http/render.ts";
import { chosenOf, courtPath, homePath, placePath, placeValues } from "./chosen.ts";
import { MAX_CARDS, MAX_TEXT, placeBody } from "./views.ts";
import { type Facility, whereOf } from "./where.ts";

export const place = new Hono<AppEnv>();

const placeForm = z.object({ area: field, here: field });

/** 開いた元の画面と、そこで選んでいたもの */
function openedFrom(c: C) {
  const { type, date } = chosenOf(c);
  const from = (["court"] as const).find((v) => v === c.req.query("from"));
  return { chosen: { type, date, from }, back: from ? courtPath(date) : homePath({ type, date }) };
}

/** 選べる地域と、そこにある施設の数 */
const counted = (areas: { code: string; name: string }[], facilities: Facility[]) =>
  areas.map(({ code, name }) => ({ code, name, count: inArea(code, facilities).length }));

/** 名前が text の地域と、名前か行き方に text が入っている施設。施設を選ぶと、その市区町村の近くになる */
function foundBy(text: string, facilities: Facility[]) {
  const areas = searchAreas(text).map(({ code, label }) => ({ code, name: label }));
  return {
    text,
    areas: counted(areas, facilities),
    facilities: searchFacilities(text, facilities)
      .slice(0, MAX_CARDS)
      .map(({ name, city, access }) => ({ code: city, name, note: access || (areaOf(city)?.label ?? "") })),
  };
}

async function placePage(c: C, error?: string) {
  const { chosen, back } = openedFrom(c);
  const text = z.string().catch("").parse(c.req.query("q")).trim().slice(0, MAX_TEXT);
  const prefecture = prefectureOf(c.req.query("pref"));
  const facilities = await c.var.store.facilities.listPublic();
  const now = await whereOf(c);
  const body = placeBody({
    // 場所が分からなければ、ホームの代わりに出る画面なので、受付の入口もここに出す
    arrival: now ? null : await arrivalOf(c),
    error,
    now,
    back,
    action: placePath(chosen),
    values: placeValues(chosen),
    found: text ? foundBy(text, facilities) : null,
    prefecture: prefecture && { ...prefecture, cities: counted(prefecture.cities, facilities) },
    prefectures: counted(PREFECTURES, facilities).map((area) => ({
      ...area,
      href: placePath(chosen, area.code),
    })),
  });
  return render(c, "場所を選ぶ", body, { location: true, status: error ? 400 : 200 });
}

place.get("/place", (c) => placePage(c));

place.post("/place", async (c) => {
  const { area, here } = await readForm(c, placeForm);
  if (areaOf(area)) chooseArea(c, area);
  else if (readRoughPoint(here)) await chooseHere(c, here);
  else return placePage(c, "場所を選べませんでした。もう一度選んでください。");
  return c.redirect(openedFrom(c).back);
});
