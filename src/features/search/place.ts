// 場所を選ぶ画面（docs/booking.md「場所を選ぶ」）: 選び方を選ぶ（/place）、名前を入れる（/place/name）、一覧から選ぶ（/place/list）。
// 1 画面で 1 つだけ聞く。どの画面からも /place に送り、種類と日にちはそのままで、元の画面（ホームかコート）に戻る
import { Hono } from "hono";
import { z } from "zod";
import { areaOf, inArea, PREFECTURES, prefectureOf, searchAreas, searchFacilities } from "../../domain/area.ts";
import { readRoughPoint } from "../../domain/place.ts";
import { arrivalOf } from "../../http/checkin.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { publicFacilities } from "../../http/facility.ts";
import { field, readForm } from "../../http/forms.ts";
import { inApp } from "../../http/in-app.ts";
import { chooseArea, chooseHere } from "../../http/place.ts";
import { render } from "../../http/render.ts";
import { chosenOf, courtPath, homePath, placePath, placeValues } from "./chosen.ts";
import { citiesBody, MAX_CARDS, MAX_TEXT, placeBody, placeNameBody, prefecturesBody, type Way } from "./views.ts";
import { chosenSpots, type Facility, knownPlaces, type Spot, spotAt, spotOf } from "./where.ts";

export const place = new Hono<AppEnv>();

/** area は、地域か施設（where.ts の Spot の value） */
const placeForm = z.object({ area: field, here: field });

/** 開いた元の画面と、そこで選んでいたもの */
function openedFrom(c: C) {
  const { type, date } = chosenOf(c);
  const from = (["court"] as const).find((v) => v === c.req.query("from"));
  return { chosen: { type, date, from }, back: from ? courtPath(date) : homePath({ type, date }) };
}

const wayTo = ({ value, name }: Spot, icon: Way["icon"], note: string): Way => ({ icon, label: name, note, value });

async function placePage(c: C, error?: string) {
  const { chosen, back } = openedFrom(c);
  const { now, home, before } = await knownPlaces(c, await publicFacilities(c));
  const body = placeBody({
    // 場所が分からなければ、ホームの代わりに出る画面なので、受付の入口もここに出す
    arrival: now ? null : await arrivalOf(c),
    error,
    now,
    back,
    action: placePath(chosen),
    ways: [
      ...(home ? [wayTo(home, "home", "お住まいの地域")] : []),
      ...(before ? [wayTo(before, "past", "前にさがした場所")] : []),
      {
        icon: "search",
        label: "名前を入れる",
        note: "駅・市区町村・施設の名前",
        href: placePath(chosen, "name"),
      },
      { icon: "list", label: "都道府県から選ぶ", note: "一覧から順に選びます", href: placePath(chosen, "list") },
    ],
    app: inApp(c),
  });
  return render(c, "場所を選ぶ", body, { location: true, status: error ? 400 : 200 });
}

place.get("/place", (c) => placePage(c));

place.post("/place", async (c) => {
  const { area, here } = await readForm(c, placeForm);
  const facilities = await publicFacilities(c);
  const spot = spotOf(area, facilities);
  if (spot) {
    const before = await chosenSpots(c, facilities);
    chooseArea(
      c,
      spot.value,
      before.map(({ value }) => value),
    );
  } else if (readRoughPoint(here)) await chooseHere(c, here);
  else return placePage(c, "場所を選べませんでした。もう一度選んでください。");
  return c.redirect(openedFrom(c).back);
});

/** 地域と、そこにある施設の数 */
const counted = (areas: { code: string; name: string }[], facilities: Facility[]) =>
  areas.map(({ code, name }) => ({ code, name, count: inArea(code, facilities).length }));

/** 名前が text の地域と、名前か行き方に text が入っている施設。同じ名前の市を見分けられるように、都道府県を添える */
function foundBy(text: string, facilities: Facility[]): Way[] {
  const areas = searchAreas(text).map((area): Way => {
    const count = `施設 ${inArea(area.code, facilities).length}件`;
    const [label, note] =
      "prefecture" in area
        ? [area.label.slice(area.prefecture.name.length), `${area.prefecture.name}・${count}`]
        : [area.name, count];
    return { icon: "pin", label, note, value: area.code };
  });
  const named = searchFacilities(text, facilities).slice(0, MAX_CARDS);
  return [
    ...areas,
    ...named.flatMap((facility) => {
      const spot = spotAt(facility);
      return spot ? [wayTo(spot, "court", `施設・${facility.access || (areaOf(facility.city)?.label ?? "")}`)] : [];
    }),
  ];
}

place.get("/place/name", async (c) => {
  const { chosen } = openedFrom(c);
  const text = z.string().catch("").parse(c.req.query("q")).trim().slice(0, MAX_TEXT);
  const body = placeNameBody({
    back: placePath(chosen),
    action: placePath(chosen),
    values: placeValues(chosen),
    text,
    found: text ? foundBy(text, await publicFacilities(c)) : [],
    list: placePath(chosen, "list"),
  });
  return render(c, "場所を名前でさがす", body);
});

place.get("/place/list", async (c) => {
  const { chosen } = openedFrom(c);
  const facilities = await publicFacilities(c);
  const prefecture = prefectureOf(c.req.query("pref"));
  if (!prefecture) {
    const prefectures = counted(PREFECTURES, facilities).map((area) => ({
      ...area,
      href: placePath(chosen, "list", area.code),
    }));
    return render(c, "都道府県を選ぶ", prefecturesBody({ back: placePath(chosen), prefectures }));
  }
  const body = citiesBody({
    back: placePath(chosen, "list"),
    action: placePath(chosen),
    prefecture,
    cities: counted(prefecture.cities, facilities),
  });
  return render(c, `${prefecture.name}の市区町村を選ぶ`, body);
});
