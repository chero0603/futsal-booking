// 施設の設定の画面の入口と外枠（タブ、公開の状態、操作の結果の知らせ）。使えるのは代表者と管理者だけ（docs/booking.md）。
// 設定のどの画面と操作も、managed を通す
import { isManager } from "../domain/tenant.ts";
import type { C } from "./context.ts";
import type { FieldError } from "./fields.ts";
import { render } from "./render.ts";
import { type OpenedFacility, openFacility, tenantFrame } from "./staff.ts";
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
    renewedQr: "QR を作り直しました。前の QR は、もう使えません。新しい紙を印刷して、貼り替えてください。",
    invited: "招待のメールを送りました。施設の画面のアドレスを、本人に直接伝えてください。",
    cancelled: "招待を取り消しました。",
    changed: "役割を変更しました。",
    renewed: "続けて使えるようにしました。",
    removed: "スタッフを解除しました。",
    refused:
      "操作できませんでした。今の状態を確かめて、もう一度お試しください。最後の代表者は、解除も役割の変更もできません。",
  }),
);
/** できなかったことを知らせるもの */
const FAILURES = ["failed", "refused", "last"];

/** 代表者か管理者として開いた施設。base は、設定の画面のパス */
export type OpenedSettings = OpenedFacility & { base: string };

/** 代表者か管理者のときだけ、run に進む。options は、openFacility と同じ */
export const managed =
  (
    run: (c: C, o: OpenedSettings) => Response | Promise<Response>,
    options?: { fresh?: true; own?: true; next: string },
  ) =>
  async (c: C): Promise<Response> => {
    const o = await openFacility(c, { ...options, allowed: isManager });
    return o instanceof Response ? o : run(c, { ...o, base: `/staff/t/${o.tenant.id}/settings` });
  };

export type Court = OpenedFacility["facility"]["courts"][number];
/** URL のコートを開いて、run に進む。ほかの施設のコートと、無いコートは 404 */
export const onCourt = (run: (c: C, o: OpenedSettings, court: Court) => Response | Promise<Response>) =>
  managed((c, o) => {
    const court = o.facility.courts.find(({ id }) => id === c.req.param("courtId"));
    return court ? run(c, o, court) : c.notFound();
  });

/** 設定の画面。tab は、選ばれているように見せるタブ */
export const settingsPage = (c: C, o: OpenedSettings, tab: TabPath, content: Html, errors: FieldError[]) => {
  const { facility } = o;
  const done = c.req.query("done") ?? "";
  const missing: { path: TabPath; label: string }[] = [];
  if (!facility.slug) missing.push({ path: "", label: "施設の案内（アドレス・市区町村・住所・電話番号）" });
  if (facility.courts.every((court) => court.hidden)) missing.push({ path: "/courts", label: "コート（1 面から）" });
  const body = settingsBody({
    base: o.base,
    tab,
    notice: errors.length ? null : (DONE_NOTICES.get(done) ?? null),
    failed: FAILURES.includes(done),
    publicUrl: facility.publishedAt ? `${c.env.config.baseUrl}/f/${facility.slug}` : null,
    missing,
    content,
  });
  const status = errors.length ? 400 : 200;
  // 位置情報を使うのは、施設の案内（tab が空）だけ
  return render(c, "設定", body, { frame: tenantFrame(c, o), form: true, location: !tab, status });
};

/** 操作のあと、結果の知らせ（done）を出す画面（設定の画面からのパス）へ移る */
export const finish = (c: C, o: OpenedSettings, path: string, done: string) =>
  c.redirect(`${o.base}${path}?done=${done}`);
