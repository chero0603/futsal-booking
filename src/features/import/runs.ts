// 取り込んだ回の、種類ごとの文と取り消し方（docs/booking-staff.md「取り込み」）。画面は routes.ts
import type { Actor } from "../../domain/audit.ts";
import type { ImportKind } from "../../domain/import.ts";
import type { C } from "../../http/context.ts";

type Store = C["var"]["store"];
type RunKind = {
  /** 入った数（「これまでの取り込み」に出す） */
  countText: (count: number) => string;
  /** 取り消す前に出す文。count は入った数、gone は取り消す数、kept は残すものの文（keptText） */
  before: (count: number, gone: number, kept: string) => string[];
  /** 残すものの文。verb は「残します」か「残しました」 */
  keptText: (kept: number, verb: string) => string;
  /** 取り消した後に、残ったものが無いときの文 */
  none: string;
  cancel: (store: Store, tenantId: string, id: string, actor: Actor) => Promise<void>;
};

const NO_RETURN = "元には戻せません。";
export const RUN_KINDS: Record<ImportKind, RunKind> = {
  customers: {
    countText: (count) => `${count} 人`,
    before: (count, gone, kept) => [
      `この回で入ったのは、${count} 人です。取り消すと、${gone} 人を消します。${kept}${NO_RETURN}`,
      "この後に、ほかの表も取り込んでいると、その表で「もう登録されている人」としてとばした人も、この回で入っていれば消えます。取り消した後に、その表をもう一度取り込んでください。",
    ],
    keptText: (kept, verb) => `取り込んだ後に直した人と、予約か申し込みなどのある人の ${kept} 人は、${verb}。`,
    none: "この回で入った人は、もういません。",
    cancel: (store, ...run) => store.imports.cancel(...run),
  },
  bookings: {
    countText: (count) => `予約 ${count} 件`,
    before: (count, gone, kept) => [
      `この回で入った予約は、${count} 件です。取り消すと、${gone} 件を取り消して、枠を空けます。キャンセル料は 0 円で、お客さんにメールは送りません。${kept}${NO_RETURN}`,
      "取り消した予約は、台帳の「取り消した予約」と、お客さんの予約の一覧に残ります。いっしょに足したお客さんも、残ります。",
    ],
    keptText: (kept, verb) => `取り込んだ後に直した予約と、受付をした予約の ${kept} 件は、${verb}。`,
    none: "この回で入った予約は、もうありません。",
    cancel: (store, ...run) => store.importUses.cancelBookings(...run),
  },
  closures: {
    countText: (count) => `休業 ${count} 面`,
    before: (count, gone, kept) => [
      `この回で入った休業は、コート 1 面ごとに数えて、${count} 面です。取り消すと、${gone} 面の休業をやめて、枠を空けます。${kept}${NO_RETURN}`,
    ],
    keptText: (kept, verb) => `取り込んだ後に直した ${kept} 面は、${verb}。`,
    none: "この回で入った休業は、もうありません。",
    cancel: (store, ...run) => store.importUses.cancelClosures(...run),
  },
  events: {
    countText: (count) => `イベント ${count} 件`,
    before: (count, gone, kept) => [
      `この回で入ったイベントは、${count} 件です。取り消すと、${gone} 件を消して、コートを空けます。お客さんにメールは送りません。${kept}${NO_RETURN}`,
    ],
    keptText: (kept, verb) =>
      `申し込み（取り消したものも）かキャンセル待ちが入ったイベント・取り込んだ後に直したイベント・もう終わったイベントの ${kept} 件は、${verb}。`,
    none: "この回で入ったイベントは、もうありません。",
    cancel: (store, ...run) => store.importEvents.cancel(...run),
  },
};

/** 回の画面のパス。まだ 1 つも届いていない回でも、種類が分かるように付ける（お客さんなら付けない） */
export const runPath = (tenantId: string, kind: ImportKind, id: string) =>
  `/staff/t/${tenantId}/import/runs/${id}${kind === "customers" ? "" : `?kind=${kind}`}`;
