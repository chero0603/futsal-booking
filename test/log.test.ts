import assert from "node:assert/strict";
import { z } from "zod";
import { decision as test } from "./decision.ts";
import { createLogger } from "../src/infra/log.ts";
import { iconStore } from "../src/infra/icons.ts";
import { memoryR2, fakeImages } from "./icons.ts";

test("並行処理と子の分離、許可項目。同じイベントは 1 回だけ記録する", async () => {
  const lines: string[] = [];
  const write = (line: string) => {
    lines.push(line);
  };
  const a = createLogger("http", write);
  const b = createLogger("cron", write);
  const child = a.background();
  const event = { event: "http.failed", http_status: 500, secret: "秘密".repeat(1000) } satisfies {
    event: "http.failed";
    http_status: number;
    secret: string;
  };
  await Promise.all(
    [a, b, child].map(async (log) => {
      log.emit(event);
      await Promise.resolve();
      log.emit(event);
    }),
  );
  assert.equal(lines.length, 3);
  for (const line of lines) assert.doesNotMatch(line, /秘密|secret/);
  const ids = lines.map((line) => /"operation_id":"([^"]+)"/.exec(line)?.[1]);
  assert.ok(ids[0]);
  assert.notEqual(ids[0], ids[1]);
  assert.equal(ids[0], ids[2]);
  assert.match(lines[2] ?? "", /background/);
});

test("人数の付くイベント（情報を消したお客さん・スタッフ・招待・管理者と、予告して消した会員）は、INFO で、人数だけを出す。ほかは ERROR で、人数は出さない", () => {
  const lines: [string, boolean][] = [];
  const log = createLogger("cron", (line, isInfo) => lines.push([line, isInfo]));
  const erased = { event: "customer.erased", people: 12, ids: ["秘密"], name: "秘密" } satisfies {
    event: "customer.erased";
    people: number;
    ids: string[];
    name: string;
  };
  log.emit(erased);
  log.emit({ event: "customer.erase_counted", people: 3 });
  log.emit({ event: "customer.erase_failed" });
  for (const event of ["invitation.erased", "staff.erased", "admin.erase_counted"] as const)
    log.emit({ event, people: 1 });
  log.emit({ event: "staff.erase_failed" });
  for (const event of ["member.noticed", "member.erased", "member.notice_counted"] as const)
    log.emit({ event, people: 100 });
  log.emit({ event: "member.sweep_failed" });
  const shown = lines.map(([line, isInfo]) => {
    const { timestamp, operation_id: operationId, ...rest } = z.record(z.string(), z.unknown()).parse(JSON.parse(line));
    assert.ok(timestamp && operationId);
    return [rest, isInfo];
  });
  const base = { service: "futsal-booking", phase: "cron" };
  assert.deepEqual(shown, [
    [{ ...base, severity: "INFO", event: "customer.erased", people: 12 }, true],
    [{ ...base, severity: "INFO", event: "customer.erase_counted", people: 3 }, true],
    [{ ...base, severity: "ERROR", event: "customer.erase_failed" }, false],
    [{ ...base, severity: "INFO", event: "invitation.erased", people: 1 }, true],
    [{ ...base, severity: "INFO", event: "staff.erased", people: 1 }, true],
    [{ ...base, severity: "INFO", event: "admin.erase_counted", people: 1 }, true],
    [{ ...base, severity: "ERROR", event: "staff.erase_failed" }, false],
    [{ ...base, severity: "INFO", event: "member.noticed", people: 100 }, true],
    [{ ...base, severity: "INFO", event: "member.erased", people: 100 }, true],
    [{ ...base, severity: "INFO", event: "member.notice_counted", people: 100 }, true],
    [{ ...base, severity: "ERROR", event: "member.sweep_failed" }, false],
  ]);
});

test("失敗は console.error に、知らせは console.log に出す", ({ mock }) => {
  const [error, info] = [mock.method(console, "error", () => {}), mock.method(console, "log", () => {})];
  const log = createLogger("cron");
  log.emit({ event: "customer.erased", people: 1 });
  assert.deepEqual([error.mock.callCount(), info.mock.callCount()], [0, 1]);
  log.emit({ event: "cleanup.failed" });
  assert.deepEqual([error.mock.callCount(), info.mock.callCount()], [1, 1]);
});

test("出力障害でも継続する", () => {
  const log = createLogger("http", () => {
    throw Error("offline");
  });
  log.emit({ event: "config.invalid" });
  log.finish(500);
});

test("503 の原因に、画像の失敗を記録していれば、http.failed を重ねない", () => {
  for (const [status, events] of [
    [503, ["icon.delete_failed"]],
    [500, ["icon.delete_failed", "http.failed"]],
  ] as const) {
    const lines: string[] = [];
    const log = createLogger("http", (line) => lines.push(line));
    log.emit({ event: "icon.delete_failed" });
    log.finish(status);
    assert.deepEqual(
      lines.map((line) => /"event":"([^"]*)"/.exec(line)?.[1]),
      events,
    );
  }
});

test("応答だけの5xxも一度だけ記録する", () => {
  const lines: string[] = [];
  const write = (line: string) => lines.push(line);
  createLogger("http", write).finish(404);
  createLogger("http", write).finish(502);
  const log = createLogger("http", write);
  log.emit({ event: "http.failed", http_status: 500 });
  log.finish(500);
  assert.equal(lines.length, 2);
  assert.match(lines[0] ?? "", /"http_status":502/);
});
test("R2 で削除できない画像のキーは、ログに出さない（キーから画像が見られるため）", async () => {
  const r2 = memoryR2();
  r2.faults.delete = true;
  for (const draft of [false, true]) {
    const lines: string[] = [];
    const icons = iconStore(
      r2.binding,
      fakeImages().binding,
      createLogger("http", (line) => lines.push(line)),
    );
    const key = "d".repeat(43);
    assert.equal(await icons.remove(key, draft), false);
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? "", /"event":"icon\.delete_failed"/);
    assert.ok(!lines[0]?.includes(key));
  }
});
