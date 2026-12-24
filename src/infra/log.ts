import { type Emit, httpStatus, isLogEvent, logOperations } from "../domain/log.ts";

type Phase = "http" | "cron" | "background";
type Write = (line: string) => void;
type Logger = {
  emit: Emit;
  background: () => Logger;
  finish: (status?: number) => void;
};

/** 503 の原因として、先に記録しているイベント（あれば、http.failed を重ねない） */
const RECORDED = ["icon.read_failed", "icon.convert_failed", "icon.delete_failed"];

function safely(action: () => void) {
  try {
    action();
  } catch {
    // 診断の障害を業務処理へ伝えず、再帰的にも記録しない。
  }
}

export function createLogger(
  phase: Phase,
  write: Write = (line) => console.error(line),
  clock = () => new Date(),
  id = () => crypto.randomUUID(),
): Logger {
  let operationId: string | undefined;
  safely(() => {
    operationId = id();
  });
  function scope(current: Phase): Logger {
    const seen = new Set<string>();
    let suppressed = 0;
    function output(event: string, operation: string, fields: object) {
      if (!operationId) return;
      const base = {
        schema_version: 1,
        timestamp: clock().toISOString(),
        operation_id: operationId,
        severity: "ERROR",
      };
      const line = JSON.stringify({ ...base, service: "futsal-booking", phase: current, event, operation, ...fields });
      write(new TextEncoder().encode(line).length <= 1024 ? line : JSON.stringify({ ...base, event: "log.oversize" }));
    }
    const emit: Emit = (input) =>
      safely(() => {
        const { event } = input;
        if (!isLogEvent(event)) return;
        if (seen.has(event) || seen.size >= 4) {
          suppressed = Math.min(65535, suppressed + 1);
          return;
        }
        seen.add(event);
        output(event, logOperations[event], {
          reason: "unexpected",
          http_status: input.event === "http.failed" ? httpStatus(input.http_status) : undefined,
        });
      });
    return {
      emit,
      background: () => scope("background"),
      finish: (code) => {
        if (
          code !== undefined &&
          code >= 500 &&
          !(code === 503 && RECORDED.some((event) => seen.has(event))) &&
          !seen.has("http.failed")
        )
          emit({ event: "http.failed", http_status: code });
        if (suppressed) safely(() => output("log.summary", "unknown", { suppressed }));
        suppressed = 0;
      },
    };
  }
  return scope(phase);
}

export type { Logger };
