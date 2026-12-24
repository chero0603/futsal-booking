export type LogEvent =
  | { event: "http.failed"; http_status: number }
  | {
      event:
        | "config.invalid"
        | "cleanup.failed"
        | "notification.retry"
        | "notification.dispatch_failed"
        | "notification.enqueue_failed"
        | "notification.send_failed"
        | "code.send_failed"
        | "metrics.write_failed"
        | "audit.write_failed"
        | "signup.finish_failed"
        | "signup.complete_failed"
        | "icon.read_failed"
        | "icon.convert_failed"
        | "icon.download_failed"
        | "icon.preview_failed"
        | "icon.publish_failed"
        | "icon.delete_failed";
    };

export type Emit = (event: LogEvent) => void;

/** 記録してよいイベントと、障害を追うときの処理名。ここに無いイベントは出力しない */
export const logOperations = {
  "http.failed": "unknown",
  "config.invalid": "config.load",
  "cleanup.failed": "cleanup",
  "notification.retry": "notification.send",
  "notification.dispatch_failed": "notification.dispatch",
  "notification.enqueue_failed": "notification.enqueue",
  "notification.send_failed": "notification.send",
  "code.send_failed": "code.send",
  "metrics.write_failed": "metrics.write",
  "audit.write_failed": "audit.write",
  "signup.finish_failed": "signup.finish",
  "signup.complete_failed": "signup.complete",
  "icon.read_failed": "icon.read",
  "icon.convert_failed": "icon.convert",
  "icon.download_failed": "icon.download",
  "icon.preview_failed": "icon.preview",
  "icon.publish_failed": "icon.publish",
  "icon.delete_failed": "icon.delete",
} satisfies Record<LogEvent["event"], string>;

export const isLogEvent = (event: string): event is LogEvent["event"] => Object.hasOwn(logOperations, event);

/** HTTP の状態コードとして正しい値だけを残す（それ以外は記録しない） */
export const httpStatus = (value: number) =>
  Number.isInteger(value) && value >= 100 && value <= 599 ? value : undefined;
