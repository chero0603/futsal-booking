// ストアの審査用のログイン（docs/rules.md）を使う設定と、その操作（login.test.ts・booking-screens.test.ts など）
import type { TestContext } from "node:test";
import type { App } from "./app.ts";
import { addMember, signIn, type Tab, TARO } from "./flows.ts";

/** 審査用のアドレスとコード（仮の値） */
export const REVIEW = { email: "store-review@example.jp", code: "01234567890123456789" };
/** 審査用のログインを使う設定 */
export const REVIEW_ON = { config: { reviewLogin: true }, secrets: { review: REVIEW } };

/** アプリが待つ所（setTimeout）を、待たずに進める。返すのは、待つはずだった時間（ミリ秒） */
export function skipWaits(t: TestContext) {
  const waits: number[] = [];
  const later = globalThis.setTimeout;
  t.mock.method(globalThis, "setTimeout", (run: () => void, ms = 0) => {
    waits.push(ms);
    return later(run, 0);
  });
  return waits;
}

/** 審査用のコードでログインする（会員がいなければ、新規登録の画面へ進む）。戻り先があれば、next に「?next=…」を渡す */
export async function signInAsReviewer(tab: Tab, next = "") {
  await tab.post(`/login/email${next}`, { email: REVIEW.email });
  return tab.post(`/login/email/verify${next}`, { otp: REVIEW.code });
}
/**
 * 施設「うみ」のあるアプリに、審査用のコードで確かめた人（reviewer）と、ふつうのコードで確かめた人（other）を置く。isMember なら、どちらも
 * 会員。そうでなければ、会員登録をせずに確かめた人
 */
export async function visitors(app: App, isMember: boolean) {
  if (isMember) {
    addMember(app);
    addMember(app, { id: "r1", email: REVIEW.email, phoneNumber: null });
  }
  const [reviewer, other] = [app.browser(), app.browser()];
  const next = `?${new URLSearchParams({ next: "/f/umi/book" })}`;
  await signInAsReviewer(reviewer, next);
  await signIn(app, other, TARO, next);
  return { reviewer, other };
}
/** 本人の確かめ方。どちらでも、審査用の人の決まりは同じ */
export const VISITORS = [
  ["会員", true],
  ["会員登録をしない人", false],
] as const;
/** 施設 id を、審査用にする */
export const forReview = ({ db }: Pick<App, "db">, id = "t1", review = true) =>
  db.prepare('UPDATE "facility" SET "review" = ? WHERE "tenantId" = ?').run(Number(review), id);
