// 施設の設定の「操作の記録」: 代表者と管理者が、自分の施設で、だれが・いつ・何をしたかを見る。サービス管理者が施設に行った操作は
// 「運営」とだけ出し、お客さんの操作は出さない。何を残し、どう見せるかは src/domain/audit.ts
import { Hono } from "hono";
import { shownActor, shownTarget } from "../../domain/audit.ts";
import { formatJst } from "../../domain/ua.ts";
import type { AppEnv } from "../../http/context.ts";
import { pageOf } from "../../http/forms.ts";
import { managed, settingsPage } from "../../http/settings.ts";
import { tenantLogContent } from "./views.ts";

export const tenantLog = new Hono<AppEnv>();

tenantLog.get(
  "/staff/t/:id/log",
  managed(async (c, o) => {
    const page = pageOf(c);
    const { entries, hasNext } = await c.var.store.auditLog.ofTenant(o.tenant.id, page);
    const top = `/staff/t/${o.tenant.id}`;
    const rows = entries.map((e) => {
      const { text, path } = shownTarget(e.targetType, e.targetId, e.target, e.role, e.isGone);
      return {
        at: formatJst(new Date(e.createdAt)),
        actor: shownActor(e.actorType, e.actor),
        action: e.action,
        target: { text, href: path && top + path },
        detail: e.detail,
        device: e.device,
      };
    });
    return settingsPage(c, o, "/log", tenantLogContent({ path: `${top}/log`, rows, page, hasNext }), []);
  }),
);
