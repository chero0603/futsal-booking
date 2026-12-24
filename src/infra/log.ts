import type { Emit, LogEvent } from "../domain/log.ts";

type Phase = "http" | "cron" | "background";
export type Logger = {
  emit: Emit;
  /** 応答の後に続く処理のログ（operation_id は同じ） */
  background: () => Logger;
  /** 応答が 5xx なら、http.failed を残す */
  finish: (status: number) => void;
};

/** 503 の原因として、先に記録しているイベント（あれば、http.failed を重ねない） */
const RECORDED: LogEvent["event"][] = ["icon.read_failed", "icon.convert_failed", "icon.delete_failed"];

/** 1 つの処理（HTTP か cron）の診断ログ。同じイベントは 1 回だけ残す */
export function createLogger(phase: Phase, write = (line: string): void => console.error(line)): Logger {
  const operationId = crypto.randomUUID();
  function scope(current: Phase): Logger {
    const seen = new Set<LogEvent["event"]>();
    const emit: Emit = (input) => {
      if (seen.has(input.event)) return;
      seen.add(input.event);
      // 決めた項目だけを選んで写す（input にほかの項目が付いていても、出さない）
      const line = JSON.stringify({
        timestamp: new Date().toISOString(),
        operation_id: operationId,
        severity: "ERROR",
        service: "futsal-booking",
        phase: current,
        event: input.event,
        http_status: input.event === "http.failed" ? input.http_status : undefined,
      });
      try {
        write(line);
      } catch {
        // 診断の障害を業務処理へ伝えず、再帰的にも記録しない。
      }
    };
    return {
      emit,
      background: () => scope("background"),
      finish: (status) => {
        const isRecorded = status === 503 && RECORDED.some((event) => seen.has(event));
        if (status >= 500 && !isRecorded) emit({ event: "http.failed", http_status: status });
      },
    };
  }
  return scope(phase);
}
