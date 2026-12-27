// ストア用のアプリに入れるもの。人が eas.json と assets/ に用意する（docs/app.md「ストア用のアプリを作る」）
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readServer } from "./src/server.ts";

/** 見た目。logo は、背景の無い、絵だけの画像。起動画面と Android のアイコンでは、color の上に置く */
type Look = { icon: string; logo: string; color: string };
export type Identity = { name: string; id: string; look?: Look };

/** 開発用のアプリの、仮のもの */
export const DRAFT: Identity = { name: "フットサル予約", id: "com.example.futsalbooking.poc" };

const ICON = "assets/icon.png";
const LOGO = "assets/logo.png";
/** iPhone と Android のどちらでも使える ID。- は Android で、_ は iPhone で使えない */
const ID = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/i;

const isServer = (value: string) => {
  try {
    return readServer(value, false) !== "";
  } catch {
    return false;
  }
};

/**
 * 1024x1024 の PNG か。hasClear なら、透過を入れられる形かも見る（本当に透けているかは見ない）。
 * PNG は、幅と高さを 16 バイト目から、色の種類を 25 バイト目に書く。種類の 0 と 2 は、透過を入れられない
 */
function isImage(path: string, hasClear = false) {
  if (!existsSync(path)) return false;
  const png = readFileSync(path);
  if (png.length < 26 || png.toString("latin1", 1, 4) !== "PNG") return false;
  const [width, height, color] = [png.readUInt32BE(16), png.readUInt32BE(20), png.readUInt8(25)];
  return width === 1024 && height === 1024 && !(hasClear && (color === 0 || color === 2));
}

/** 用意したものを読む。足りないか、仮のままのものがあれば、作るのを止めて、用意するものをすべて知らせる。root は app/ の場所 */
export function readStore(env: Record<string, string | undefined>, root: string): Identity {
  const {
    STORE_APP_NAME = "",
    STORE_APP_ID: id = "",
    STORE_COLOR: color = "",
    EXPO_PUBLIC_SERVER_URL: server = "",
  } = env;
  const name = STORE_APP_NAME.trim();
  const checks: [boolean, string][] = [
    [name !== "" && name !== DRAFT.name, "STORE_APP_NAME: アプリの正式な名前（開発用と同じ名前は使えない）"],
    [
      ID.test(id) && !/^com\.example\b/i.test(id),
      "STORE_APP_ID: アプリの正式な ID（英字で始まる英数字を、2 つ以上「.」でつなぐ。- と _ と、com.example は使えない）",
    ],
    [/^#[0-9a-f]{6}$/i.test(color), "STORE_COLOR: 起動画面と、Android のアイコンの、背景の色（#ffffff の形）"],
    [isServer(server), "EXPO_PUBLIC_SERVER_URL: 本番のサーバーの https のアドレス"],
    [isImage(join(root, ICON)), `app/${ICON}: アイコンの画像（1024x1024 の PNG）`],
    [
      isImage(join(root, LOGO), true),
      `app/${LOGO}: 起動画面と Android のアイコンに置く絵（1024x1024 の、背景が透過の PNG）`,
    ],
  ];
  const lacks = checks.flatMap(([isReady, what]) => (isReady ? [] : [what]));
  if (lacks.length > 0)
    throw new Error(`ストア用のアプリを作るには、次のものを用意してください（docs/app.md）。\n${lacks.join("\n")}`);
  return { name, id, look: { icon: `./${ICON}`, logo: `./${LOGO}`, color } };
}
