import { assetUrl } from "./assets.ts";
import type { C } from "./context.ts";
import { defaultFrame, type Frame } from "./frame.ts";
import { CSP_FETCH, CSP_PASSKEY_TURNSTILE, CSP_SCRIPT, CSP_TURNSTILE } from "./headers.ts";
import { inApp } from "./in-app.ts";
import { appMarks, readerMark } from "./opened-by.ts";
import { getSession } from "./session.ts";
import { markForms, pageHtml, type Page } from "./views/layout.ts";
import { keepWhole } from "./views/whole.ts";

export const layout = async (page: Page) => pageHtml({ ...page, css: await assetUrl("app.css") });

/** 前の操作の結果（転送先に付けた ?done=）の知らせ。文の無い値なら出さない。failed は、できなかったか */
export function doneNotice(c: C, notices: Map<string, string>) {
  const done = c.req.query("done") ?? "";
  return { notice: notices.get(done) ?? null, failed: done === "failed" };
}

/** 画面で使うスクリプト（/assets/<files>.js）。並べた順に読み込む。fetches は、自分のサイトの API や画面を読むか */
const SCRIPTS = [
  // アプリへの知らせと頼み、アプリに知らせる、開いた画面。使うかは、画面によらず render が決める
  { use: "app", files: ["app"], fetches: false },
  { use: "opened", files: ["opened"], fetches: false },
  // 本人を確かめ終わった後の、コードを入れる画面
  { use: "confirmed", files: ["confirmed"], fetches: false },
  { use: "passkey", files: ["passkey"], fetches: true },
  // コードの再送ボタン
  { use: "resend", files: ["resend"], fetches: false },
  // イベントに申し込む画面と待つ画面の、人数の「−」「＋」
  { use: "entry", files: ["entry"], fetches: true },
  // 入力欄の検査
  { use: "form", files: ["field-rules", "form"], fetches: false },
  // アイコンの切り抜き
  { use: "icon", files: ["icon-rules", "icon"], fetches: false },
  // 名簿の取り込みの、ファイルの読み取りと、分けて送る動き
  { use: "import", files: ["import-rules", "import"], fetches: true },
  // 台帳の、予約を入れる・直す欄と、表をマウスでさわる操作
  { use: "ledger", files: ["ledger", "ledger-drag"], fetches: true },
  // 現在地を使うボタン（views/layout.ts の locateButton）。ほかの画面では、位置情報を使えない
  { use: "location", files: ["location"], fetches: false },
  // スケジュール表と「今日」を 1 分ごとに新しくする動きと、枠を選ぶ窓
  { use: "schedule", files: ["schedule"], fetches: true },
  // 予約の共有のボタン
  { use: "share", files: ["share"], fetches: false },
] as const;

/** 画面を返す。使うスクリプトに合わせて、CSP と、位置情報を使えるかを選ぶ */
export async function render(
  c: C,
  title: string,
  body: Page["body"],
  opts: { [use in (typeof SCRIPTS)[number]["use"]]?: boolean } & {
    turnstile?: boolean;
    /** 左上の名前と共通のメニュー（指定しなければ defaultFrame） */
    frame?: Frame;
    /** 表や一覧のように、幅を広く使う画面 */
    wide?: boolean;
    status?: 200 | 400 | 403 | 404 | 429 | 503 | undefined;
  } = {},
) {
  const app = inApp(c);
  // アプリでは共通のメニューを出さないので、ここで読む。フォームの無い画面を開いたときも、ログインの期限を延ばし、本人確認の前のログインを終わらせる
  const s = app ? await getSession(c) : null;
  // アプリは、知らせてきた画面を、アドレスだけで開き直すことがある（送った後の画面は、送り直さないと開けない）
  const isAnswer = app && c.req.method !== "GET";
  const uses = { ...opts, app, opened: app && !isAnswer };
  const used = SCRIPTS.filter(({ use }) => uses[use]);
  if (used.length) c.set("csp", used.some(({ fetches }) => fetches) ? CSP_FETCH : CSP_SCRIPT);
  if (opts.location) c.set("location", true);
  if (opts.turnstile) c.set("csp", opts.passkey ? CSP_PASSKEY_TURNSTILE : CSP_TURNSTILE);
  return c.html(
    layout({
      title,
      app: c.env.config.appName,
      frame: opts.frame ?? (await defaultFrame(c)),
      wide: opts.wide,
      body: keepWhole(await markForms(body, () => readerMark(c))),
      scripts: await Promise.all(used.flatMap(({ files }) => files.map((file) => assetUrl(`${file}.js`)))),
      turnstile: opts.turnstile,
      who: app ? await appMarks(c) : undefined,
      // 受け取れるのは、ログイン中の会員だけ
      isPushOn: app && !s ? false : c.get("isPushOn"),
      isAnswer,
    }),
    opts.status ?? 200,
  );
}
