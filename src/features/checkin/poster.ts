// 施設の設定の「受付の QR」: 入口や受付に貼る紙と、QR の作り直し（docs/booking.md「店頭の QR での受付」）
import { Hono } from "hono";
import { actorOf } from "../../http/actor.ts";
import type { AppEnv } from "../../http/context.ts";
import { finish, managed, SETTINGS, settingsPage } from "../../http/settings.ts";
import { qrOf } from "./qr.ts";
import { posterContent, renewContent } from "./views.ts";

export const poster = new Hono<AppEnv>();

const TAB = "/checkin";
const RENEW = `${SETTINGS}${TAB}/renew`;

poster.get(
  SETTINGS + TAB,
  managed(async (c, o) => {
    const { slug, publishedAt } = o.facility;
    const key = publishedAt ? await c.var.store.checkins.key(o.tenant.id) : null;
    const content = posterContent({
      facility: o.tenant.name,
      qr: key && slug ? qrOf(`${c.env.config.baseUrl}/f/${slug}/in/${key}`) : null,
      renew: `${o.base}${TAB}/renew`,
    });
    return settingsPage(c, o, TAB, content, []);
  }),
);

poster.get(
  RENEW,
  managed((c, o) => {
    const back = o.base + TAB;
    return settingsPage(c, o, TAB, renewContent({ action: `${back}/renew`, back }), []);
  }),
);

poster.post(
  RENEW,
  managed(async (c, o) => {
    await c.var.store.checkins.renewKey(o.tenant.id, actorOf(c, "staff", o.userId));
    return finish(c, o, TAB, "renewedQr");
  }),
);
