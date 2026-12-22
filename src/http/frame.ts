// 画面の枠: 左上の名前と、共通のメニュー（PC では上、スマホでは下に出る）。行き先の画面ができたら、ここにリンクを足す
import type { C } from "./context.ts";
import { getSession } from "./session.ts";
import type { Page } from "./views/layout.ts";

export type Frame = Required<Pick<Page, "home" | "menu">>;

/** スタッフのアカウントの画面（施設の切り替え・パスキー・ログアウト） */
export const STAFF_ACCOUNT = { href: "/staff/account", label: "アカウント" };

/** メニューのリンクに、いま開いている画面（path）の印を付ける。リンクの先より下の階層の画面は、いちばん近いリンクに付ける */
export function menuOf(c: C, links: { href: string; label: string }[], path = c.req.path): Frame["menu"] {
  const above = links.map((link) => link.href).filter((href) => `${path}/`.startsWith(`${href}/`));
  const nearest = above.sort((a, b) => b.length - a.length)[0];
  return links.map((link) => ({ ...link, current: link.href === nearest }));
}

/**
 * 枠を指定しない画面の枠。会員の画面と、施設を選ぶ前のスタッフの画面には、それぞれのメニューを出し
 * （施設ごとの画面の枠は http/staff.ts）、サービス管理者の画面は名前だけにする
 */
export async function defaultFrame(c: C): Promise<Frame> {
  const under = (top: string) => `${c.req.path}/`.startsWith(`${top}/`);
  const named = (href: string, ...links: { href: string; label: string }[]): Frame => ({
    home: { name: c.env.config.appName, href },
    menu: menuOf(c, links),
  });
  if (under("/admin")) return named("/admin");
  if (under("/staff/login")) return named("/staff", { href: "/staff/login", label: "ログイン" });
  if (under("/staff")) return { ...named("/staff"), menu: menuOf(c, [STAFF_ACCOUNT], STAFF_ACCOUNT.href) };
  const signedIn = await getSession(c);
  return named("/", signedIn ? { href: "/mypage", label: "マイページ" } : { href: "/login", label: "ログイン" });
}
