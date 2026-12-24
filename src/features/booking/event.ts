// イベントに申し込む画面（entry.ts）と、キャンセル待ちに登録する画面（wait.ts）で、いっしょに使うもの
import { countsOf, entryKinds, isKindGone } from "../../domain/entry.ts";
import type { Counts } from "../../domain/event-price.ts";
import type { C } from "../../http/context.ts";
import { askedCounts, type entryPath, eventEntryPath } from "../../http/entry.ts";
import type { Event } from "../../http/events.ts";
import { type Facility, onFacility } from "../../http/facility.ts";
import { type Applicant, applicantOf } from "./confirm.ts";

/** 開いたイベントと、選んだ人数 */
export type Opened = { facility: Facility; event: Event; counts: Counts };

export const findEvent = (c: C, { tenantId }: Facility) =>
  c.var.store.events.find(tenantId, c.req.param("eventId") ?? "");
/** もう申し込んでいれば、その申し込み */
export const entered = (c: C, { facility, event }: Opened, who: Applicant) =>
  c.var.store.ownBookings.entered(facility.tenantId, event.id, who);

/** URL のイベントを開いて、run に進む。無いイベントは 404。pathOf は、この画面の URL（本人を確かめた後に戻る） */
export const onEvent = (pathOf: typeof entryPath, run: (c: C, o: Opened, who: Applicant) => Promise<Response>) =>
  onFacility(async (c, facility) => {
    const event = await findEvent(c, facility);
    if (!event) return c.notFound();
    const kinds = entryKinds(event, facility.kinds);
    const asked = askedCounts(c);
    // 頼まれた人数のまま戻すと、そこで、選び直すように知らせる（features/facility/entry.ts）
    if (isKindGone(event, kinds, asked)) return pickAgain(c, { facility, event, counts: asked });
    const counts = countsOf(event, kinds, asked);
    const who = await applicantOf(c, facility, pathOf(facility, event, counts));
    return who instanceof Response ? who : run(c, { facility, event, counts }, who);
  });

/** 人数を選ぶ所に戻す。error は、そこで出す知らせ（features/facility/events.ts の LOST） */
export const pickAgain = (c: C, { facility, event, counts }: Opened, error?: "taken" | "closed" | "opened") =>
  c.redirect(eventEntryPath(facility, event, counts, error ? { error } : {}));
