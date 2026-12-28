// 「今日」の画面の一番上に出す、公開するまでの一覧（docs/booking-staff.md「公開するまでの一覧」）。済んだかは、いまのデータから決める。
// 出すのは、公開していない施設の、代表者と管理者にだけ（ほかの人と、公開した施設では、D1 を読まない）
import { Hono } from "hono";
import { offered } from "../../domain/court-rate.ts";
import { IMPORT_KINDS } from "../../domain/import.ts";
import { isOptional, setupOf, type SetupStep } from "../../domain/setup.ts";
import { isManager } from "../../domain/tenant.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { sentValues } from "../../http/forms.ts";
import { shownKinds } from "../../http/ledger.ts";
import { managed } from "../../http/settings.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import type { Html } from "../../http/views/layout.ts";
import { setupList } from "./setup-views.ts";

const HIDE_COURTS = "貸さないコートは、「コートと料金」で隠してください。";
const OR_UNUSED = "移すものが無いか、手で入れるなら「使わない」を選びます。";
/** 作業の名前と、開く画面（施設の画面からのパス）と、「次はこれ」に出す説明とボタンの文 */
const STEPS: Record<SetupStep, { name: string; path: string; about: string; label: string }> = {
  guide: {
    name: "施設の案内",
    path: "/settings",
    about: "公開ページのアドレス・住所・電話番号などを入れます。",
    label: "施設の案内を入れる",
  },
  courts: {
    name: "コートと料金",
    path: "/settings/courts",
    about: "貸すコートと、時間ごとの料金を入れます。料金の無いコートは、予約できません。",
    label: "コートと料金を入れる",
  },
  customers: {
    name: "お客さん",
    path: "/import/customers",
    about: `名簿の表を、まとめて取り込めます。${OR_UNUSED}`,
    label: "お客さんの名簿を取り込む",
  },
  closures: {
    name: "休業",
    path: "/import/closures",
    about: `先の休業を、まとめて取り込めます。${OR_UNUSED}`,
    label: "休業を取り込む",
  },
  bookings: {
    name: "先の予約",
    path: "/import/bookings",
    about: `もう受けている先の予約を、まとめて取り込めます。入れ忘れると、同じ時間に、ほかの予約が入ります。${OR_UNUSED}`,
    label: "先の予約を取り込む",
  },
  events: {
    name: "イベント",
    path: "/import/events",
    about: `先のイベントを、まとめて作れます。${OR_UNUSED}`,
    label: "イベントを取り込む",
  },
  poster: {
    name: "受付の QR",
    path: "/settings/checkin",
    about: "お客さんが自分で受付するための QR を、印刷して貼ります。使わなければ「使わない」を選びます。",
    label: "受付の QR を開く",
  },
};

/** 出しているのに、出している種類の料金が無いコート */
const unpricedOf = (o: OpenedFacility) =>
  o.facility.courts.filter((court) => !court.hidden && !offered(court.rates, shownKinds(o)).length);

/** 「次はこれ」に出すもの。料金の無いコートがあれば、はじめの 1 面の、料金の画面へ */
function nextOf(id: SetupStep, unpriced: ReturnType<typeof unpricedOf>) {
  const { name, path, about, label } = STEPS[id];
  const [court] = unpriced;
  if (id !== "courts" || !court) return { id, name, path, about, label };
  const which = unpriced.length > 1 ? `${court.name}など、${unpriced.length} 面` : court.name;
  return {
    id,
    name,
    path: `${path}/${court.id}/rates`,
    about: `${which}の料金が、まだありません。${HIDE_COURTS}`,
    label: `${court.name}の料金を入れる`,
  };
}

/** 残りの作業の一覧。出さないなら null */
export async function setupFor(c: C, o: OpenedFacility): Promise<Html | null> {
  const { slug, courts, publishedAt } = o.facility;
  if (publishedAt || !isManager(o.role)) return null;
  const found = await c.var.store.setup.find(o.tenant.id);
  if (!found) return null;
  const unpriced = unpricedOf(o);
  const done = new Set<SetupStep>(found.imported);
  if (slug) done.add("guide");
  if (courts.some((court) => !court.hidden) && !unpriced.length) done.add("courts");
  if (found.hasPoster) done.add("poster");
  const { steps, next, left } = setupOf({ done, unused: found.unused });
  return setupList({
    top: `/staff/t/${o.tenant.id}`,
    left,
    next: next && { ...nextOf(next, unpriced), isOptional: isOptional(next) },
    isMoving: steps.some(({ id, state }) => state === "left" && IMPORT_KINDS.some((kind) => kind === id)),
    steps: steps.map(({ id, state }) => ({ id, state, name: STEPS[id].name, path: STEPS[id].path })),
  });
}

export const setup = new Hono<AppEnv>();

/**
 * 作業を「使わない」にするか（unused）、戻す（used）。選べない作業なら、何もしない。「使わない」にしたら、次の作業の出る一番上へ、戻したら、
 * 押した行へ移る
 */
setup.post(
  "/staff/t/:id/setup",
  managed(async (c, o) => {
    const { unused, used } = await sentValues(c);
    const step = unused ?? used ?? "";
    const top = `/staff/t/${o.tenant.id}`;
    if (!isOptional(step)) return c.redirect(top);
    const isUnused = unused !== undefined;
    await c.var.store.setup.choose(o.tenant.id, step, isUnused);
    return c.redirect(isUnused ? top : `${top}#s-${step}`);
  }),
);
