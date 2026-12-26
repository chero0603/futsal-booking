// 検索サイトに渡す、公開している施設のページの一覧。ホームからは、場所を選ばないと施設に進めず、Cookie を使わない検索サイトは
// 場所を選べないので、別に渡す。だれにも同じものを渡し、審査用の施設（docs/rules.md「ストアの審査用のログイン」）は入れない
import { Hono } from "hono";
import { html, raw } from "hono/html";
import type { AppEnv } from "../../http/context.ts";

export const sitemap = new Hono<AppEnv>();

sitemap.get("/robots.txt", (c) => c.text(`User-agent: *\nDisallow:\nSitemap: ${c.env.config.baseUrl}/sitemap.xml\n`));

sitemap.get("/sitemap.xml", async (c) => {
  const facilities = await c.var.store.facilities.listPublic(null);
  const pages = facilities.flatMap(({ slug }) => [`/f/${slug}`, `/f/${slug}/events`]);
  const body = html`${raw('<?xml version="1.0" encoding="UTF-8"?>')}
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map((page) => html`<url><loc>${c.env.config.baseUrl}${page}</loc></url>\n`)}</urlset>`;
  return c.body(String(await body), 200, { "Content-Type": "application/xml; charset=utf-8" });
});
