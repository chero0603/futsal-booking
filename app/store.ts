// ストア用のアプリに入れるもの。人が eas.json と assets/ に用意する（docs/app.md「ストア用のアプリを作る」）
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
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
 * 1024x1024 の PNG で、透けた所の有無が hasClear のとおりか。同じ絵でも、書き出す道具によって透過の持ち方が違うので、画素の値で見る
 * （Expo も、同じ部品の pngjs で読む）
 */
function isImage(path: string, hasClear: boolean) {
  try {
    const { width, height, data } = PNG.sync.read(readFileSync(path));
    // data は、1 画素ごとに、赤・緑・青・透過の度合い（255 なら透けていない）を並べたもの
    const isClear = data.some((value, i) => i % 4 === 3 && value < 255);
    return width === 1024 && height === 1024 && isClear === hasClear;
  } catch {
    // ファイルが無いか、PNG として読めない
    return false;
  }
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
    [
      isImage(join(root, ICON), false),
      `app/${ICON}: アイコンの画像（1024x1024 の、背景まで塗った PNG。透けた所があると、iPhone では白くなる）`,
    ],
    [
      isImage(join(root, LOGO), true),
      `app/${LOGO}: 起動画面と Android のアイコンに置く絵（1024x1024 の、背景が透けた PNG）`,
    ],
  ];
  const lacks = checks.flatMap(([isReady, what]) => (isReady ? [] : [what]));
  if (lacks.length > 0)
    throw new Error(`ストア用のアプリを作るには、次のものを用意してください（docs/app.md）。\n${lacks.join("\n")}`);
  return { name, id, look: { icon: `./${ICON}`, logo: `./${LOGO}`, color } };
}
