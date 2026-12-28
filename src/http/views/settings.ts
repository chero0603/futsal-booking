// 施設の設定の画面の外枠（HTML）
import { html } from "hono/html";
import { alert, type Html, postButton } from "./layout.ts";
import { setupLink } from "./setup.ts";

const TABS = [
  { path: "", label: "施設の案内" },
  { path: "/booking", label: "予約の受け方" },
  { path: "/courts", label: "コートと料金" },
  { path: "/cancel-fees", label: "キャンセル料" },
  { path: "/checkin", label: "受付の QR" },
  { path: "/staff", label: "スタッフ" },
  { path: "/log", label: "操作の記録" },
] as const;
export type TabPath = (typeof TABS)[number]["path"];

/** 設定の画面（base）の隣の画面のパス。path は、施設の画面からのパス */
const besideOf = (base: string, path: string) => base.replace(/\/settings$/, path);
/** タブの画面のパス。操作の記録だけは、設定の画面（base）の下ではなく、隣（/staff/t/:id/log）にある */
const tabUrl = (base: string, path: TabPath) => (path === "/log" ? besideOf(base, path) : `${base}${path}`);

/**
 * 設定の画面の外枠: タブ、知らせ、公開の状態。base は設定の画面のパス。
 * 公開の状態は、公開するまではどのタブにも出し（足りないものを案内し、残りの作業の一覧に戻れる）、公開した後は最初のタブだけに出す
 */
export const settingsBody = (v: {
  base: string;
  tab: TabPath;
  notice: string | null;
  failed: boolean;
  /** 公開しているページのアドレス。公開していなければ null */
  publicUrl: string | null;
  /** 公開する前に入れるもの */
  missing: { path: TabPath; label: string }[];
  content: Html;
}): Html => html`
<h1>設定</h1>
<nav class="tabs" aria-label="設定の種類">${TABS.map(
  (t) => html`<a href="${tabUrl(v.base, t.path)}"${t.path === v.tab ? html` aria-current="page"` : ""}>${t.label}</a>`,
)}</nav>
${alert(v.notice, v.failed ? "error" : "info")}
${v.publicUrl && v.tab ? "" : html`<section>${publishing(v)}</section>`}
${v.content}`;

const publishing = (v: Pick<Parameters<typeof settingsBody>[0], "base" | "publicUrl" | "missing">) =>
  v.publicUrl
    ? html`<h2>公開しています</h2>
<p><a href="${v.publicUrl}">${v.publicUrl}</a></p>
${postButton(`${v.base}/unpublish`, "公開をやめる", "btn btn-small")}`
    : html`<h2>まだ公開していません</h2>
${
  v.missing.length
    ? html`<p>公開する前に、次のものを入れてください。</p>
<ul>${v.missing.map((m) => html`<li><a href="${v.base}${m.path}">${m.label}</a></li>`)}</ul>
${setupLink(besideOf(v.base, ""))}`
    : html`<p>公開すると、お客さんが施設のページを開けるようになります。</p>
${setupLink(besideOf(v.base, ""))}
${postButton(`${v.base}/publish`, "公開する", "btn btn-line")}`
}`;
