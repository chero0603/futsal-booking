// 使われていない人の情報を、いつ、どれだけ消すか（決まりは docs/data-retention.md「会員でないお客さん」「スタッフとサービス管理者」）
import { addDays, dateOf, monthsBefore, timeOf } from "./jst.ts";

/** 会員でないお客さんの情報を、最後の利用から残す月数 */
export const CUSTOMER_MONTHS = 6;
/** 前もって施設に知らせる日数（一覧の「30 日以内に消える」） */
const NOTICE_DAYS = 30;

/** 登録なしで予約する人に、確かめる画面と確認のメールで知らせる文 */
export const GUEST_NOTE = `お名前と連絡先は、最後の利用から ${CUSTOMER_MONTHS} か月で消します。`;
/** 施設のスタッフに、お客さんの画面と取り込みの画面で知らせる文。会員かどうかを知らせないように、どのお客さんの画面にも同じものを出す */
export const ERASE_NOTE = `会員でないお客さんの情報は、最後の利用か登録から ${CUSTOMER_MONTHS} か月で、自動で消えます。予約の記録は、だれのものか分からない形で残ります。`;

/** 消す人の境目。最後の利用も、登録した日も、直した日も until より前で、メンバーの期限の日が day より前の人を消す */
export type EraseLine = { until: Date; day: string };
/** today に消すお客さんの境目（6 か月前の日の、日本時間の 0 時） */
export function eraseLine(today: string): EraseLine {
  const day = monthsBefore(today, CUSTOMER_MONTHS);
  return { until: timeOf(day, 0), day };
}
/** today から 30 日以内に消えるお客さんの境目 */
export const noticeLine = (today: string) => eraseLine(addDays(today, NOTICE_DAYS));

/**
 * 1 晩に消す人数と、書く行の数の上限。行でも止めるのは、予約の多い人が続いても、D1 の無料プランの上限（1 日に 10 万行）を、ほかの書き込みの
 * ために残すため
 */
export const ERASED = { people: 200, rows: 8000 };
/** 1 つの文で消す人数と、その人たちの予約と申し込みの数の上限。書いた行の数は、文が終わるまで分からないので、1 つの文を大きくしすぎない */
const STEP = { people: 25, uses: 500 };

/** 消す人 people（この順に消す。uses は、予約と申し込みの数）を、1 つの文で消す分ずつに分ける。1 人で uses の上限を超える人は、1 人だけにする */
export function eraseSteps(people: { id: string; uses: number }[]) {
  const steps: { ids: string[]; uses: number }[] = [];
  for (const { id, uses } of people) {
    const last = steps.at(-1);
    if (last && last.ids.length < STEP.people && last.uses + uses <= STEP.uses) {
      last.ids.push(id);
      last.uses += uses;
    } else steps.push({ ids: [id], uses });
  }
  return steps.map(({ ids }) => ids);
}

/** 外れたスタッフ・使えない招待・停止した管理者の情報を残す月数。操作の記録に名前を出す間（AUDIT_LOG_DAYS）より、短くしない */
const STAFF_MONTHS = 12;
/** 夜の処理の時刻 now と、消すスタッフ・招待・管理者の境目（1 年前の日の、日本時間の 0 時） */
export type StaffLine = { until: Date; now: Date };
export const staffLine = (now: Date): StaffLine => ({ until: timeOf(monthsBefore(dateOf(now), STAFF_MONTHS), 0), now });
/**
 * 招待・スタッフ・管理者のそれぞれを、1 晩に消す数の上限。スタッフを 1 人消すたびに、その人が送った招待を探して、すべての招待を読むので、D1 の
 * 無料プランの上限（1 日に読む 500 万行）に近づかないように、お客さんより少なくする
 */
export const STAFF_ERASED = 50;
