import assert from "node:assert/strict";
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
