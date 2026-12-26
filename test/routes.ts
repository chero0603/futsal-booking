// アプリのルート（src/features の各 routes.ts）を集める。ルートを足すと、総当たりで確かめるテストにも自動で入る
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { z } from "zod";
// *.client.js を文字列として読み込めるようにする
import "./app.ts";

const FEATURES = fileURLToPath(new URL("../src/features", import.meta.url));

/** 公開している経路の、メソッドとパスの型（":id" など） */
export async function codeRoutes(): Promise<{ method: string; path: string }[]> {
  const routes: { method: string; path: string }[] = [];
  for (const name of readdirSync(FEATURES)) {
    const feature: unknown = await import(`../src/features/${name}/routes.ts`);
    for (const value of Object.values(z.record(z.string(), z.unknown()).parse({ ...Object(feature) })))
      if (value instanceof Hono) routes.push(...value.routes);
  }
  return routes;
}

/** 施設 id の画面と操作のすべて。施設の ID のほかは、無い ID を入れる */
export const tenantRoutes = async (id: string) =>
  (await codeRoutes())
    .filter(({ path }) => /^\/staff\/t\/:id(\/|$)/.test(path))
    .map(({ method, path }) => ({
      method,
      path: path
        .replace(":id", id)
        .replaceAll(/:\w+\{(\w+)[^}]*\}/g, "$1")
        .replaceAll(/:\w+/g, "none"),
    }));

/** お客さんの画面のすべて（JSON・画像・カレンダーのファイルと、検索サイトに渡すものは除く）。アドレスに入る値は values から入れ、無ければ、無い ID にする */
export const customerScreens = async (values: Record<string, string>) =>
  (await codeRoutes())
    .filter(
      ({ method, path }) => method === "GET" && !/^\/(staff|admin|api|icons)(\/|$)|\.(ics|txt|xml)$|\/icon$/.test(path),
    )
    .map(({ path }) => path.replaceAll(/:(\w+)(\{[^}]*\})?/g, (_, name: string) => values[name] ?? "none"));
