// 画面の枠: 左上の名前と、共通のメニュー（PC では上、スマホでは下に出る）。行き先の画面ができたら、ここにリンクを足す
import type { C } from "./context.ts";
import { inApp } from "./in-app.ts";
import { getSession, RESERVATIONS } from "./session.ts";
import type { Page } from "./views/layout.ts";

export type Frame = NonNullable<Page["frame"]>;

/** 共通のメニューの 1 つ */
type MenuItem = Omit<Frame["menu"][number], "current">;

/** お客さんの、近くのイベントに参加する画面（ホーム） */
const JOIN: MenuItem = { href: "/", label: "参加する", icon: "ball" };
/** お客さんの、コートを借りる画面 */
const COURT: MenuItem = { href: "/court", label: "コート", icon: "court" };
/** お客さんの、予約の一覧。会員でない人も、メールの確認コードで開ける */
const BOOKED: MenuItem = { href: RESERVATIONS, label: "予約", icon: "booked" };
const MYPAGE: MenuItem = { href: "/mypage", label: "マイページ", icon: "me" };
const LOGIN: MenuItem = { href: "/login", label: "ログイン", icon: "me" };

/** お客さんのどの画面を、メニューのどれの中とするか。施設のページは、イベントなら「参加する」、予約した後なら「予約」、ほかは「コート」 */
function menuPath(c: C) {
  const { path } = c.req;
  if (path === "/days") return JOIN.href;
  if (path === "/place") return c.req.query("from") === "court" ? COURT.href : JOIN.href;
  const [, top, , page] = path.split("/");
  if (top !== "f") return path;
  if (page === "booked") return BOOKED.href;
  return page === "events" ? JOIN.href : COURT.href;
}

/** スタッフのアカウントの画面（施設の切り替え・パスキー・ログアウト） */
export const STAFF_ACCOUNT = { href: "/staff/account", label: "アカウント" };

/** メニューのリンクに、いま開いている画面（path）の印を付ける。リンクの先より下の階層の画面は、いちばん近いリンクに付ける */
export function menuOf(c: C, links: MenuItem[], path = c.req.path): Frame["menu"] {
  const above = links.map((link) => link.href).filter((href) => `${path}/`.startsWith(`${href}/`));
  const nearest = above.sort((a, b) => b.length - a.length)[0];
  return links.map((link) => ({ ...link, current: link.href === nearest }));
}

/**
 * 枠を指定しない画面の枠。会員の画面と、施設を選ぶ前のスタッフの画面には、それぞれのメニューを出し
 * （施設ごとの画面の枠は http/staff.ts）、サービス管理者の画面は名前だけにする。アプリの中では、アプリのタブが代わりになるので出さない
 */
export async function defaultFrame(c: C): Promise<Frame | null> {
  if (inApp(c)) return null;
  const under = (top: string) => `${c.req.path}/`.startsWith(`${top}/`);
  const named = (href: string, ...links: MenuItem[]): Frame => ({
    home: { name: c.env.config.appName, href },
    menu: menuOf(c, links),
  });
  if (under("/admin")) return named("/admin");
  if (under("/staff/login")) return named("/staff", { href: "/staff/login", label: "ログイン" });
  if (under("/staff")) return { ...named("/staff"), menu: menuOf(c, [STAFF_ACCOUNT], STAFF_ACCOUNT.href) };
  const mine = (await getSession(c)) ? MYPAGE : LOGIN;
  return { ...named("/"), menu: menuOf(c, [JOIN, COURT, BOOKED, mine], menuPath(c)) };
}
