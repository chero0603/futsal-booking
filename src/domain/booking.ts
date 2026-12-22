// 予約の規則（docs/booking.md「予約」）

/** 予約の状態 */
export const BOOKING_STATUSES = ["booked", "canceled"] as const;

/** 受付番号（8 桁の数字）を作る */
export const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => n % 10).join("");

/** 受付番号を、読み上げやすく 4 桁ずつに分ける */
export const codeText = (code: string) => `${code.slice(0, 4)} ${code.slice(4)}`;
