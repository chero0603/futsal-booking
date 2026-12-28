// Expo への頼み方（src/infra/push.ts）のうち、断られた返事の受け取り方。だれのスマホに、何を、何回送るかと、送れなかったときのメールと
// ログは test/push-db.test.ts
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import { sendPush } from "../src/infra/push.ts";

const TOKEN = `ExponentPushToken[${"x".repeat(22)}]`;
const send = () =>
  sendPush(
    { transport: "expo", accessToken: undefined },
    { title: "予約を取り消しました", body: "うみ・Aコート", path: "/reservations" },
    [TOKEN],
    60,
  );

/** 手元のサーバーを動かして、そのアドレスを返す */
async function serve(t: TestContext, answer: RequestListener) {
  const server = createServer(answer).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const { port } = z.object({ port: z.number() }).parse(server.address());
  return `http://127.0.0.1:${port}/`;
}

test("Expo がほかのアドレスへの転送を返しても、そこへは送らず、断られたことにする。返事の中身が、送れたときと同じ形でも同じ", async (t) => {
  let asked = 0;
  let leaked = 0;
  const other = await serve(t, (_, res) => {
    leaked++;
    res.end('{"data":[{"status":"ok"}]}');
  });
  let status = 307;
  const expo = await serve(t, (_, res) => {
    asked++;
    res.writeHead(status, { location: other }).end('{"data":[{"status":"ok"}]}');
  });
  // Expo のアドレスの代わりに、手元のサーバーにつなぐ。転送を追うかは、ほんとうの fetch に任せる
  const real = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (_: string, init: RequestInit) => real(expo, init));
  for (status of [301, 302, 307, 308]) assert.deepEqual(await send(), { gone: [], isRefused: true }, String(status));
  assert.deepEqual([asked, leaked], [4, 0]);
});
