// お客さんの画面を、スマホのアプリ（iPhone・Android）の中で開いているか
import { APP_UA } from "../domain/ua.ts";
import type { C } from "./context.ts";

/**
 * アプリのときだけ変えるところは、どれもこれで決める。だれでもアプリと名乗れるので、見た目・ログイン方法・アプリへの知らせ・
 * チーム名を表に出すか・ログアウトの後の行き先の出し分けにだけ使い、権限の判断には使わない（docs/security.md）。施設のスタッフと
 * サービス管理者の画面は、アプリの中では使わないので、名乗っても変えない
 */
export const inApp = ({ req }: Pick<C, "req">) =>
  APP_UA.test(req.header("user-agent") ?? "") && !/^\/(staff|admin)(\/|$)/.test(req.path);

/** スマホの通知を受け取れるアプリか。iPhone のアプリも受け取れるのは、Apple の開発者登録をしてから（docs/app.md） */
export const canPush = (c: Pick<C, "req">) => inApp(c) && /Android/.test(c.req.header("user-agent") ?? "");
