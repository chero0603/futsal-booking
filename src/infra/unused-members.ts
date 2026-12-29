// 1 年使っていない会員に予告し、使われなければ消す（毎日の処理。決まりは docs/data-retention.md「1 年使っていない会員」）
import type { AppConfig } from "../config.ts";
import type { Emit } from "../domain/log.ts";
import { leaveNoticeMail, unusedErasedMail } from "../domain/mail.ts";
import { mailEnabled } from "../domain/member.ts";
import { memberLine } from "../domain/retention.ts";
import { countUnused, eraseUnused, noticeUnused } from "./db/unused-members.ts";

/**
 * now（毎日の処理の、決まった時刻）の分の、削除と予告。設定が count なら、予告する人を数えるだけで、何も変えない。メールを送らない設定の間は、
 * 予告できないので、消しもしない。診断ログに残すのは人数だけ（いなければ、何も残さない）。片方が失敗しても、もう片方は行い、失敗した分は、
 * 次の日にやり直す
 */
export async function sweepMembers(db: D1Database, config: AppConfig, now: Date, emit: Emit) {
  if (config.autoErase === "off" || !mailEnabled(config)) return;
  const line = memberLine(now);
  if (config.autoErase === "count") {
    const waiting = await countUnused(db, line);
    if (waiting) emit({ event: "member.notice_counted", people: waiting });
    return;
  }
  const failures: unknown[] = [];
  const attempt = async (event: "member.erased" | "member.noticed", work: Promise<number>) => {
    try {
      const people = await work;
      if (people) emit({ event, people });
    } catch (error) {
      failures.push(error);
    }
  };
  await attempt("member.erased", eraseUnused(db, line, unusedErasedMail(config)));
  await attempt("member.noticed", noticeUnused(db, line, leaveNoticeMail(config, line.eraseOn)));
  if (failures.length) throw failures[0];
}
