// 施設の設定の「受付の QR」: 入口や受付に貼る紙と、QR の作り直し（docs/booking-staff.md「店頭の QR での受付」）
import { Hono } from "hono";
import { staffActor } from "../../http/actor.ts";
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
    const { checkins, setup } = c.var.store;
    const key = slug ? await checkins.key(o.tenant.id) : null;
    // 公開した後でも覚える（公開をやめたときに、もう貼ってある紙を、残りの作業に出さないため）
    if (key && slug) await setup.openPoster(o.tenant.id, slug, key);
    const content = posterContent({
      facility: o.tenant.name,
      qr: key && slug ? qrOf(`${c.env.config.baseUrl}/f/${slug}/in/${key}`) : null,
      isPublished: Boolean(publishedAt),
      renew: `${o.base}${TAB}/renew`,
      guide: o.base,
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
    await c.var.store.checkins.renewKey(o.tenant.id, staffActor(c, o));
    return finish(c, o, TAB, "renewedQr");
  }),
);
