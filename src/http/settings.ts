// 施設の設定の画面の入口と外枠（タブ、公開の状態、操作の結果の知らせ）。使えるのは代表者と管理者だけ（docs/booking.md）。
// 設定のどの画面と操作も、managed を通す
import { isManager } from "../domain/tenant.ts";
import type { C } from "./context.ts";
import type { FieldError } from "./fields.ts";
import { render } from "./render.ts";
import { openTenant, tenantFrame } from "./staff.ts";
import type { Html } from "./views/layout.ts";
import { settingsBody, type TabPath } from "./views/settings.ts";

export const SETTINGS = "/staff/t/:id/settings";
const DONE_NOTICES = new Map(
  Object.entries({
    saved: "保存しました。",
    added: "コートを足しました。",
    hidden: "コートを隠しました。お客さんの画面には出ません。",
    shown: "コートをまた出しました。",
    rateAdded: "料金を足しました。",
    rateRemoved: "料金を消しました。",
    copied: "料金を写しました。",
    published: "公開しました。下のアドレスで、お客さんが見られます。",
    unpublished: "公開をやめました。",
    failed: "操作できませんでした。今の状態を確かめて、もう一度お試しください。",
    last: "公開しているあいだは、最後のコートを隠せません。先に、公開をやめてください。",
  }),
);

/** 代表者か管理者として開いた施設と、その設定 */
async function open(c: C) {
  const o = await openTenant(c, { allowed: isManager });
  if (o instanceof Response) return o;
  const facility = await c.var.store.facilities.find(o.tenant.id);
  return facility ? { ...o, facility, base: `/staff/t/${o.tenant.id}/settings` } : c.notFound();
}
export type OpenedSettings = Exclude<Awaited<ReturnType<typeof open>>, Response>;

/** 代表者か管理者のときだけ、run に進む */
export const managed =
  (run: (c: C, o: OpenedSettings) => Response | Promise<Response>) =>
  async (c: C): Promise<Response> => {
    const o = await open(c);
    return o instanceof Response ? o : run(c, o);
  };

/** URL の courtId のコート。ほかの施設のコートと、無いコートは undefined */
export const courtOf = (c: C, o: OpenedSettings) =>
  o.facility.courts.find((court) => court.id === c.req.param("courtId"));

/** 設定の画面。tab は、選ばれているように見せるタブ */
export const settingsPage = (c: C, o: OpenedSettings, tab: TabPath, content: Html, errors: FieldError[]) => {
  const { facility } = o;
  const done = c.req.query("done") ?? "";
  const missing: { path: TabPath; label: string }[] = [];
  if (!facility.slug) missing.push({ path: "", label: "施設の案内（アドレス・住所・電話番号）" });
  if (facility.courts.every((court) => court.hidden)) missing.push({ path: "/courts", label: "コート（1 面から）" });
  const body = settingsBody({
    base: o.base,
    tab,
    notice: errors.length ? null : (DONE_NOTICES.get(done) ?? null),
    failed: done === "failed" || done === "last",
    publicUrl: facility.publishedAt ? `${c.env.config.baseUrl}/f/${facility.slug}` : null,
    missing,
    content,
  });
  return render(c, "設定", body, { frame: tenantFrame(c, o), form: true, status: errors.length ? 400 : 200 });
};

/** 操作のあと、結果の知らせ（done）を出す画面（設定の画面からのパス）へ移る */
export const finish = (c: C, o: OpenedSettings, path: string, done: string) =>
  c.redirect(`${o.base}${path}?done=${done}`);
