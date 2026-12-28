/** 診断ログに残してよいイベントと、その項目。宛先・本文・URL・例外の詳細などを入れる項目は作らない（docs/security.md） */
export type LogEvent =
  | { event: "http.failed"; http_status: number }
  | {
      event:
        | "config.invalid"
        | "cleanup.failed"
        | "court_day.record_failed"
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
