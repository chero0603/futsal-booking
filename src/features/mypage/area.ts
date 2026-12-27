// お住まいの地域の登録・変更・消去（docs/rules.md「お住まいの地域」）。マイページから開く。会員登録を終えた直後にも、1 回だけはさむ。
// 登録すると、ホームとコートの画面（src/features/search）は、その地域の近くから始まる
import { Hono } from "hono";
import { z } from "zod";
import { areaOf, PREFECTURES, prefectureOf } from "../../domain/area.ts";
import type { AppEnv, C, Session } from "../../http/context.ts";
import { field, readForm } from "../../http/forms.ts";
import { inApp } from "../../http/in-app.ts";
import { isOtherMember, switchedNotice, switchedTo } from "../../http/opened-by.ts";
import { forgetPlace } from "../../http/place.ts";
import { render } from "../../http/render.ts";
import { getSession, nextOf, toLogin, withNext } from "../../http/session.ts";
import { areaBody } from "./views.ts";

export const homeArea = new Hono<AppEnv>();

const PATH = "/mypage/area";
/** 画面を開いた会員と、ログイン中の会員が違ったときに、見せ直す画面 */
const SWITCHED = switchedTo(PATH);
const areaForm = z.object({ area: field });

/** 会員登録を終えて、この画面に来たときの done（src/features/signup）。マイページの案内（routes.ts の NOTICES）にも、そのまま渡す */
const JOINED = ["registered", "registered-icon-failed"] as const;
/** 会員登録を終えた直後なら、この画面を開く URL に付けるものと、この後に進む画面（もともと行くはずだった画面）。ほかは null */
function joinedOf(c: C) {
  const done = JOINED.find((code) => code === c.req.query("done"));
  const next = nextOf(c);
  return done ? { query: { done }, next, to: next ?? `/mypage?done=${done}` } : null;
}

function areaPage(c: C, { user }: Session, error?: string) {
  const joined = joinedOf(c);
  const link = (query: Record<string, string> = {}) => withNext(PATH, joined?.next, { ...joined?.query, ...query });
  const home = areaOf(user.homeArea ?? "");
  const prefecture = prefectureOf(c.req.query("pref"));
  const cleared = c.req.query("done") === "cleared" ? "お住まいの地域を消しました。" : null;
  const body = areaBody({
    error: error ?? switchedNotice(c),
    member: user.id,
    notice: joined ? "会員になりました。" : cleared,
    home: home?.label,
    later: joined?.to,
    action: link(),
    prefectures: PREFECTURES.map(({ code, name }) => ({
      label: name,
      href: link({ pref: code }),
      current: home?.code.slice(0, 2) === code,
    })),
    prefecture: prefecture && {
      code: prefecture.code,
      name: prefecture.name,
      cities: prefecture.cities.map(({ code, name }) => ({ code, name, current: home?.code === code })),
    },
  });
  return render(c, "お住まいの地域", body, { status: error ? 400 : 200 });
}

homeArea.get(PATH, async (c) => {
  const s = await getSession(c);
  return s ? areaPage(c, s) : toLogin(c);
});

homeArea.post(PATH, async (c) => {
  const s = await getSession(c);
  if (!s) return toLogin(c);
  if (await isOtherMember(c)) return c.redirect(SWITCHED);
  const area = areaOf((await readForm(c, areaForm)).area);
  if (!area) return areaPage(c, s, "地域を登録できませんでした。もう一度選んでください。");
  await c.var.store.users.saveHomeArea(s.user.id, area.code);
  forgetPlace(c); // 前に選んだ場所より、登録した地域を先に出す
  // アプリでは、ホームは別のタブなので、マイページに戻る
  const saved = `${inApp(c) ? "/mypage" : "/"}?done=home-area`;
  return c.redirect(joinedOf(c)?.to ?? saved);
});

homeArea.post(`${PATH}/delete`, async (c) => {
  const s = await getSession(c);
  if (!s) return toLogin(c);
  if (await isOtherMember(c)) return c.redirect(SWITCHED);
  await c.var.store.users.saveHomeArea(s.user.id, null);
  return c.redirect(`${PATH}?done=cleared`);
});
