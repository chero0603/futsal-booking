// 公開するまでの一覧（docs/booking-staff.md「公開するまでの一覧」）: 残りの作業の順と、次の作業の決め方。済んだかは、いまのデータから、
// 画面の側（features/today/setup.ts）が決める。公開は、いつも最後の残りなので、ここの作業には入れない

/** 「使わない」を選べる作業 */
const OPTIONAL_STEPS = ["customers", "closures", "bookings", "events", "poster"] as const;
const SETUP_STEPS = ["guide", "courts", ...OPTIONAL_STEPS] as const;
export type OptionalStep = (typeof OPTIONAL_STEPS)[number];
export type SetupStep = (typeof SETUP_STEPS)[number];
/** 済み・使わない・残り */
export type StepState = "done" | "unused" | "left";

export const isOptional = (step: string): step is OptionalStep => OPTIONAL_STEPS.some((id) => id === step);

/**
 * 作業ごとの状態と、次の作業（上から最初の残り。無ければ null で、残りは公開だけ）と、残りの数（公開も数える）。unused は、「使わない」と決めた
 * 作業。その後で取り込めば、済みにする
 */
export function setupOf({ done, unused }: { done: ReadonlySet<SetupStep>; unused: string[] }) {
  const stateOf = (id: SetupStep): StepState => {
    if (done.has(id)) return "done";
    return isOptional(id) && unused.includes(id) ? "unused" : "left";
  };
  const steps = SETUP_STEPS.map((id) => ({ id, state: stateOf(id) }));
  const left = steps.filter(({ state }) => state === "left");
  return { steps, next: left[0]?.id ?? null, left: left.length + 1 };
}
