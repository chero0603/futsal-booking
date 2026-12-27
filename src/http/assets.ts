// 配信するファイル（CSS と、自前のブラウザ用 JavaScript）
import { Hono } from "hono";
import appScript from "../client/app.client.js";
import confirmedScript from "../client/confirmed.client.js";
import entryScript from "../client/entry.client.js";
import fieldRulesScript from "../client/field-rules.client.js";
import formScript from "../client/form.client.js";
import iconRulesScript from "../client/icon-rules.client.js";
import iconScript from "../client/icon.client.js";
import ledgerDragScript from "../client/ledger-drag.client.js";
import ledgerScript from "../client/ledger.client.js";
import locationScript from "../client/location.client.js";
import openedScript from "../client/opened.client.js";
import passkeyScript from "../client/passkey.client.js";
import resendScript from "../client/resend.client.js";
import scheduleScript from "../client/schedule.client.js";
import shareScript from "../client/share.client.js";
import { CSS } from "./views/css.ts";

export const assets = new Hono();

const JS = "text/javascript; charset=utf-8";
// 入力欄の検査（form.js）は field-rules.js の規則を、アイコンの切り抜き（icon.js）は icon-rules.js の規則を使う
for (const [path, type, source] of [
  ["/assets/app.css", "text/css; charset=utf-8", CSS],
  ["/assets/app.js", JS, appScript],
  ["/assets/opened.js", JS, openedScript],
  ["/assets/confirmed.js", JS, confirmedScript],
  ["/assets/resend.js", JS, resendScript],
  ["/assets/entry.js", JS, entryScript],
  ["/assets/form.js", JS, formScript],
  ["/assets/field-rules.js", JS, fieldRulesScript],
  ["/assets/icon.js", JS, iconScript],
  ["/assets/icon-rules.js", JS, iconRulesScript],
  ["/assets/ledger.js", JS, ledgerScript],
  ["/assets/ledger-drag.js", JS, ledgerDragScript],
  ["/assets/location.js", JS, locationScript],
  ["/assets/passkey.js", JS, passkeyScript],
  ["/assets/schedule.js", JS, scheduleScript],
  ["/assets/share.js", JS, shareScript],
] as const) {
  assets.get(path, (c) => c.body(source, 200, { "content-type": type, "cache-control": "public, max-age=3600" }));
}
