// 配信するファイル（CSS と、自前のブラウザ用 JavaScript と、LINE・Google のロゴ）
import { Hono } from "hono";
import appScript from "../client/app.client.js";
import confirmedScript from "../client/confirmed.client.js";
import entryScript from "../client/entry.client.js";
import fieldRulesScript from "../client/field-rules.client.js";
import formScript from "../client/form.client.js";
import iconRulesScript from "../client/icon-rules.client.js";
import iconScript from "../client/icon.client.js";
import importRulesScript from "../client/import-rules.client.js";
import importScript from "../client/import.client.js";
import ledgerDragScript from "../client/ledger-drag.client.js";
import ledgerScript from "../client/ledger.client.js";
import locationScript from "../client/location.client.js";
import openedScript from "../client/opened.client.js";
import passkeyScript from "../client/passkey.client.js";
import resendScript from "../client/resend.client.js";
import scheduleScript from "../client/schedule.client.js";
import shareScript from "../client/share.client.js";
import { sha256 } from "../domain/hash.ts";
import { CUSTOMERS_CSV } from "../domain/import.ts";
import google from "./logos/google.png";
import line from "./logos/line.png";
import { CSS } from "./views/css.ts";

export const assets = new Hono();

/**
 * /assets/<名前> で配信する中身。入力欄の検査（form.js）は field-rules.js の規則を、アイコンの切り抜き（icon.js）は icon-rules.js の規則を、
 * 表の取り込み（import.js）は import-rules.js の規則を使う
 */
const SOURCES = {
  "app.css": CSS,
  "app.js": appScript,
  "opened.js": openedScript,
  "confirmed.js": confirmedScript,
  "resend.js": resendScript,
  "entry.js": entryScript,
  "form.js": formScript,
  "field-rules.js": fieldRulesScript,
  "icon.js": iconScript,
  "icon-rules.js": iconRulesScript,
  "import.js": importScript,
  "import-rules.js": importRulesScript,
  "ledger.js": ledgerScript,
  "ledger-drag.js": ledgerDragScript,
  "location.js": locationScript,
  "passkey.js": passkeyScript,
  "schedule.js": scheduleScript,
  "share.js": shareScript,
};

/**
 * 画面が読み込む URL。中身ごとに決まる版（v）を付けるので、デプロイの前のものがブラウザに残っていても、画面と同じ版が動く。版の無い URL も
 * 配信する（配ってあるアプリが、サーバーに届くかを確かめる。app/src/server.ts）
 */
export const assetUrl = async (name: keyof typeof SOURCES) => `/assets/${name}?v=${await sha256(SOURCES[name])}`;

for (const [name, source] of Object.entries(SOURCES)) {
  const type = name.endsWith(".css") ? "text/css" : "text/javascript";
  assets.get(`/assets/${name}`, async (c) => {
    const version = c.req.query("v");
    // デプロイの入れ替わりの間は、違う版の画面から求められることがある。その版の URL で、いまの中身が 1 時間残らないようにする
    const isOther = version !== undefined && version !== (await sha256(source));
    const cache = isOther ? "no-store" : "public, max-age=3600";
    return c.body(source, 200, { "content-type": `${type}; charset=utf-8`, "cache-control": cache });
  });
}

/** LINE・Google のボタンのロゴ（views/social.ts）。出どころと使う条件は logos/README.md */
for (const [name, logo] of Object.entries({ line, google }))
  assets.get(`/assets/${name}.png`, (c) =>
    c.body(logo, 200, { "content-type": "image/png", "cache-control": "public, max-age=3600" }),
  );

/** お客さんの名簿のひな形（src/features/import） */
assets.get("/assets/customers.csv", (c) => c.body(CUSTOMERS_CSV, 200, { "content-type": "text/csv; charset=utf-8" }));
