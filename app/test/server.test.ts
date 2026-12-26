// つなぎ先の設定の読み取り（docs/app.md「つなぎ先」）
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { isReachable, readServer } from "../src/server.ts";

test("つなぎ先は、設定に書いたアドレスになる。終わりの / は、あってもなくてもよい", () => {
  assert.equal(readServer("https://booking.example.com", false), "https://booking.example.com");
  assert.equal(readServer("https://booking.example.com/", false), "https://booking.example.com");
  assert.equal(readServer("http://192.0.2.10:8787", true), "http://192.0.2.10:8787");
});

test("PC の名前は、大文字で書いてもつながる（画面のアドレスでは、小文字になる）", () => {
  assert.equal(readServer("http://My-Mac.local:8787", true), "http://my-mac.local:8787");
});

test("設定が無ければ、開発用のアプリは、USB でつないだ PC（localhost:8787）につなぐ", () => {
  assert.equal(readServer(undefined, true), "http://localhost:8787");
  assert.equal(readServer("", true), "http://localhost:8787");
});

test("暗号化しない http は、開発用のアプリだけで使える", () => {
  assert.throws(() => readServer("http://booking.example.com", false), /EXPO_PUBLIC_SERVER_URL/);
  assert.throws(() => readServer(undefined, false), /EXPO_PUBLIC_SERVER_URL/);
});

test("アドレスでないものと、パスや利用者の名前の付いたものは断る", () => {
  for (const value of [
    "booking.example.com",
    "ftp://booking.example.com",
    "https://booking.example.com/staff",
    "https://booking.example.com/?a=1",
    "https://user@booking.example.com",
  ])
    assert.throws(() => readServer(value, true), /EXPO_PUBLIC_SERVER_URL/, value);
});

test("サーバーに届くかは、返事があったかで決める。誤りの返事でも、届いている", async () => {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.writeHead(asked.length === 1 ? 200 : 500).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = `http://127.0.0.1:${address.port}`;
  assert.deepEqual([await isReachable(url), await isReachable(url)], [true, true]);
  assert.deepEqual(asked, ["HEAD /assets/app.js", "HEAD /assets/app.js"]);
  server.closeAllConnections();
  server.close();
  await once(server, "close");
  assert.equal(await isReachable(url), false);
});
