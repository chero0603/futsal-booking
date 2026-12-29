import { AUDIT_LOG_DAYS } from "../../domain/audit.ts";
import { memberLine } from "../../domain/retention.ts";
import { forgetIds } from "./retention.ts";
import { settleNotices } from "./unused-members.ts";

/** 期限（expiresAt）が切れたら消すテーブル */
const EXPIRING = [
  "session",
  "verification",
  "adminSession",
  "adminVerification",
  "staffSession",
  "staffVerification",
  // 期限までに送れなかったメールと、操作（ログイン方法・パスキーの変更）が失敗して、送らずに残った通知
  "mailOutbox",
];

/** 1日1回の掃除（wrangler.jsonc の triggers.crons）。期限切れの記録と、残る操作の記録から、もういない人の番号を消す */
export async function cleanup(db: D1Database, at = new Date()) {
  const now = at.getTime();
  const iso = (ms: number) => new Date(ms).toISOString();
  await db.batch([
    ...settleNotices(db, memberLine(at)),
    ...EXPIRING.map((table) => db.prepare(`DELETE FROM "${table}" WHERE "expiresAt" < ?`).bind(iso(now))),
    db.prepare('DELETE FROM "auditLog" WHERE "createdAt" < ?').bind(iso(now - AUDIT_LOG_DAYS * 864e5)),
    ...forgetIds(db, new Date(now - 864e5)),
    db.prepare('DELETE FROM "throttle" WHERE "lastAt" < ?').bind(now - 2 * 864e5),
    db.prepare('DELETE FROM "rateLimit" WHERE "lastRequest" < ?').bind(now - 864e5),
    // 端末の Cookie の有効期限（400日）を過ぎた記録
    db.prepare('DELETE FROM "knownDevice" WHERE "lastSeenAt" < ?').bind(iso(now - 400 * 864e5)),
  ]);
}
