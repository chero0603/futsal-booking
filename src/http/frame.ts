// 画面の枠: 左上の名前と、共通のメニュー（PC では上、スマホでは下に出る）。行き先の画面ができたら、ここにリンクを足す
import type { C } from "./context.ts";
import { getSession } from "./session.ts";
import type { Page } from "./views/layout.ts";

export type Frame = Required<Pick<Page, "home" | "menu">>;

/** メニューのリンクに、いま開いている画面の印を付ける。リンクの先より下の階層の画面は、いちばん近いリンクに付ける */
export function menuOf(c: C, links: { href: string; label: string }[]): Frame["menu"] {
  const above = links.map((link) => link.href).filter((href) => `${c.req.path}/`.startsWith(`${href}/`));
  const nearest = above.sort((a, b) => b.length - a.length)[0];
  return links.map((link) => ({ ...link, current: link.href === nearest }));
}

/** 会員の画面の枠 */
const memberFrame = async (c: C): Promise<Frame> => ({
  home: { name: c.env.config.appName, href: "/" },
  menu: menuOf(c, [
    (await getSession(c)) ? { href: "/mypage", label: "マイページ" } : { href: "/", label: "ログイン" },
  ]),
});

/**
 * 枠を指定しない画面の枠。スタッフには、事業者を選ぶ画面へのメニューを出す（事業者ごとの画面の枠は features/staff/tenant.ts）。
 * スタッフのログインの画面と、サービス管理者の画面は、名前だけにする
 */
export async function defaultFrame(c: C): Promise<Frame> {
  const under = (top: string) => `${c.req.path}/`.startsWith(`${top}/`);
  const top = ["/staff", "/admin"].find(under);
  if (!top) return memberFrame(c);
  const chooses = top === "/staff" && !under("/staff/login");
  return {
    home: { name: c.env.config.appName, href: top },
    menu: chooses ? menuOf(c, [{ href: "/staff", label: "切り替え" }]) : [],
  };
}
