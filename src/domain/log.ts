/** 診断ログに残してよいイベントと、その項目。宛先・本文・URL・例外の詳細などを入れる項目は作らない（docs/security.md） */
export type LogEvent =
  | { event: "http.failed"; http_status: number }
  // 情報を消したお客さん・スタッフ・サービス管理者の人数と、招待の数。erase_counted は、消さずに数えただけのとき（設定 AUTO_ERASE が
  // count）の、消えるはずの数
  | { event: `${"customer" | "invitation" | "staff" | "admin"}.${"erased" | "erase_counted"}`; people: number }
  // 使っていない会員の、予告した人数・消した人数と、count のときの、予告するはずの人数
  | { event: "member.noticed" | "member.erased" | "member.notice_counted"; people: number }
  | {
      event:
        | "config.invalid"
        | "cleanup.failed"
        | "court_day.record_failed"
        | "customer.erase_failed"
        | "staff.erase_failed"
        | "member.sweep_failed"
        | "notification.retry"
        | "notification.dispatch_failed"
        | "notification.enqueue_failed"
        | "notification.send_failed"
        | "notification.push_failed"
        | "push.read_failed"
        | "push.leave_failed"
        | "code.send_failed"
        | "code.reset_failed"
        | "metrics.write_failed"
        | "audit.write_failed"
        | "device.touch_failed"
        | "turns.link_failed"
        | "line.revoke_failed"
        | "signup.finish_failed"
        | "signup.complete_failed"
        | "signup.leave_failed"
        | "icon.read_failed"
        | "icon.convert_failed"
        | "icon.download_failed"
        | "icon.preview_failed"
        | "icon.publish_failed"
        | "icon.delete_failed";
    };

export type Emit = (event: LogEvent) => void;
