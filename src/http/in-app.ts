// お客さんの画面を、スマホのアプリ（iPhone・Android）の中で開いているかと、どのタブで開いているか
import { APP_UA } from "../domain/ua.ts";
import type { C } from "./context.ts";
import { RESERVATIONS } from "./session.ts";

/**
 * アプリのときだけ変えるところは、どれもこれで決める。だれでもアプリと名乗れるので、見た目・ログイン方法・アプリへの知らせ・
 * チーム名を表に出すか・戻る先の画面の出し分けにだけ使い、権限の判断には使わない（docs/security.md）。施設のスタッフと
 * サービス管理者の画面は、アプリの中では使わないので、名乗っても変えない
 */
export const inApp = ({ req }: Pick<C, "req">) =>
  APP_UA.test(req.header("user-agent") ?? "") && !/^\/(staff|admin)(\/|$)/.test(req.path);

/** アプリのタブの、はじめの画面 */
const TAB_HOMES = ["/", "/court", RESERVATIONS, "/mypage"];
/**
 * アプリで開いているタブの、はじめの画面。ほかのタブの画面が出ないように、戻る先に使う。どのタブかは、User-Agent の最後に付いている
 * （app/src/server.ts の appName）。ブラウザと、付けない前のアプリなら undefined
 */
export function tabHome(c: Pick<C, "req">) {
  const agent = c.req.header("user-agent") ?? "";
  return inApp(c) ? TAB_HOMES.find((path) => agent.endsWith(` (${path})`)) : undefined;
}

/** 無いページや、断った画面などの、行き止まりから戻るリンク。はじめの画面そのものが開けなかったときは、開き直すリンクだと分かるようにする */
export function topLink(c: Pick<C, "req">) {
  const href = tabHome(c) ?? "/";
  return { href, link: c.req.path === href ? "もう一度開く" : "トップへ" };
}
