// 読み取った QR が、店頭の受付のものかを見分ける（docs/booking-staff.md「店頭の QR での受付」）

/** 受付の画面のパス（src/http/session.ts の isCheckin と同じ形） */
const CHECKIN = /^\/f\/[a-z0-9-]+\/in\/[0-9a-f]+$/;

/** つなぎ先の、受付の画面のアドレスか。アドレスとして読むと `..` やエンコードが直されるので、書いてある文字のまま比べる */
export const isCheckinQr = (text: string, server: string) =>
  text.startsWith(server) && CHECKIN.test(text.slice(server.length));
