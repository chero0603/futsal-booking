// メニューの「その他」と、そこから開く「使い方」（docs/booking-staff.md「メニュー」）。毎日は使わない画面は、メニューに足さずに、ここに並べる
import { Hono } from "hono";
import { isInsider, isManager } from "../../domain/tenant.ts";
import type { AppEnv } from "../../http/context.ts";
import { STAFF_ACCOUNT } from "../../http/frame.ts";
import { viewed } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { tenantFrame } from "../../http/staff.ts";
import { helpBody, moreBody } from "./views.ts";

export const more = new Hono<AppEnv>();

more.get(
  "/staff/t/:id/more",
  viewed((c, o) => {
    const top = `/staff/t/${o.tenant.id}`;
    const numbers = {
      href: `${top}/stats`,
      label: "数字",
      about: "混み具合・はじめての人・来なかった割合",
    };
    const settings = {
      href: `${top}/settings`,
      label: "設定",
      about: "施設の案内・コートと料金・スタッフ・操作の記録",
    };
    const importing = {
      href: `${top}/import/customers`,
      label: "まとめて取り込む",
      about: "お客さんの名簿・先の予約・休業・イベントを、表から入れる",
    };
    const body = moreBody([
      ...(isInsider(o.role) ? [numbers] : []),
      ...(isManager(o.role) ? [settings, importing] : []),
      { href: `${top}/help`, label: "使い方", about: "毎日の作業のしかた" },
      { ...STAFF_ACCOUNT, about: "施設の切り替え・自分の名前・パスキー・ログアウト" },
    ]);
    return render(c, "その他", body, { frame: tenantFrame(c, o) });
  }),
);

more.get(
  "/staff/t/:id/help",
  viewed((c, o) => {
    const body = helpBody({
      isInside: isInsider(o.role),
      isManager: isManager(o.role),
      back: `/staff/t/${o.tenant.id}/more`,
    });
    return render(c, "使い方", body, { frame: tenantFrame(c, o) });
  }),
);
