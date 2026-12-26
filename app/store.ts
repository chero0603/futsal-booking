// ストア用のアプリに入れるもの。人が eas.json と assets/ に用意する（docs/app.md「ストア用のアプリを作る」）
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readServer } from "./src/server.ts";

export type Identity = { name: string; id: string; icon?: string };

/** 開発用のアプリの、仮のもの */
export const DRAFT: Identity = { name: "フットサル予約", id: "com.example.futsalbooking.poc" };

const ICON = "assets/icon.png";
/** iPhone と Android のどちらでも使える ID。- は Android で、_ は iPhone で使えない */
const ID = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/i;

const isServer = (value: string) => {
  try {
    return readServer(value, false) !== "";
  } catch {
    return false;
  }
};

/** 用意したものを読む。足りないか、仮のままのものがあれば、作るのを止めて、用意するものをすべて知らせる。root は app/ の場所 */
export function readStore(env: Record<string, string | undefined>, root: string): Identity {
  const { STORE_APP_NAME = "", STORE_APP_ID: id = "", EXPO_PUBLIC_SERVER_URL: server = "" } = env;
  const name = STORE_APP_NAME.trim();
  const checks: [boolean, string][] = [
    [name !== "" && name !== DRAFT.name, "STORE_APP_NAME: アプリの正式な名前（開発用と同じ名前は使えない）"],
    [
      ID.test(id) && !/^com\.example\b/i.test(id),
      "STORE_APP_ID: アプリの正式な ID（英字で始まる英数字を、2 つ以上「.」でつなぐ。- と _ と、com.example は使えない）",
    ],
    [isServer(server), "EXPO_PUBLIC_SERVER_URL: 本番のサーバーの https のアドレス"],
    [existsSync(join(root, ICON)), `app/${ICON}: アイコンの画像（1024x1024 の PNG）`],
  ];
  const lacks = checks.flatMap(([isReady, what]) => (isReady ? [] : [what]));
  if (lacks.length > 0)
    throw new Error(`ストア用のアプリを作るには、次のものを用意してください（docs/app.md）。\n${lacks.join("\n")}`);
  return { name, id, icon: `./${ICON}` };
}
