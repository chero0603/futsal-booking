// 受付の QR の絵（src/features/checkin/qr.ts）。小さな読み取り器（test/qr.ts）で読み戻して、正しいアドレスになることを確かめる
import assert from "node:assert/strict";
import { test } from "node:test";
import { qrOf } from "../src/features/checkin/qr.ts";
import { umi } from "./reserve.ts";
import { addStaff, OWNER, staffTab } from "./flows.ts";
import { cellsOf, readQr } from "./qr.ts";

const KEY = "0123456789abcdef0123";
const read = ({ size, path }: ReturnType<typeof qrOf>) => readQr(cellsOf(size, path));

test("QR を読み戻すと、正しいアドレスになる。余白は 4 マス、誤り訂正は M", () => {
  // 施設の名前（アドレス）は 40 文字まで。長さが変わると、QR の大きさ（版）とマスクが変わる
  const versions = new Set<number>();
  for (let length = 3; length <= 40; length += 1)
    for (const base of ["https://a.jp", "https://yoyaku.futsal-booking.example.com"]) {
      const address = `${base}/f/${"minato-futsal-".repeat(3).slice(0, length)}/in/${KEY}`;
      const { version, ...qr } = read(qrOf(address));
      assert.deepEqual(qr, { text: address, margin: 4, level: "M" });
      versions.add(version);
    }
  assert.deepEqual(
    [...versions].sort((a, b) => a - b),
    [3, 4, 5, 6, 7],
  );
});

test("読み取り器は、1 マスでも違えば、読めないと知らせる", () => {
  const { size, path } = qrOf(`https://a.jp/f/umi/in/${KEY}`);
  const cells = path.split(/(?<=z)/);
  const broken = [...cells.slice(0, 300), ...cells.slice(301)].join("");
  assert.throws(() => readQr(cellsOf(size, broken)), /誤り訂正の符号が合わない|形式の情報が食い違う/);
});

test("設定の「受付の QR」の紙の QR は、いまの合い言葉の、受付の画面のアドレス。CSP で止まる書き方をしない", async (t) => {
  const app = umi(t);
  addStaff(app, "s1", OWNER, "t1", "owner");
  const tab = await staffTab(app, OWNER);
  /** 紙の QR のアドレスのパス */
  const scan = async () => {
    const { text } = await tab.get("/staff/t/t1/settings/checkin");
    const [svg = "", size = "", path = ""] =
      /<svg viewBox="0 0 (\d+) \1" role="img" aria-label="受付の QR"[^>]*><path d="([^"]*)"\/><\/svg>/.exec(text) ?? [];
    assert.doesNotMatch(svg, /style=|<style|<image|href/);
    const address = readQr(cellsOf(Number(size), path)).text;
    const { baseUrl } = app.bindings.config;
    assert.ok(address.startsWith(`${baseUrl}/`), address);
    return address.slice(baseUrl.length);
  };
  const keyOf = () =>
    String(app.db.prepare(`SELECT "checkinKey" FROM "facility" WHERE "tenantId" = 't1'`).get()?.["checkinKey"]);
  const first = await scan();
  assert.equal(first, `/f/umi/in/${keyOf()}`);
  await tab.post("/staff/t/t1/settings/checkin/renew");
  const renewed = await scan();
  assert.equal(renewed, `/f/umi/in/${keyOf()}`);
  assert.notEqual(renewed, first);
  assert.equal((await app.browser().get(first)).status, 404);
  assert.match((await app.browser().get(renewed)).location ?? "", /^\/login\?next=/);
});
