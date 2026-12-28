// 文を入れる欄の長さ。ブラウザの maxlength は、絵文字を 2 文字と数え、長い貼り付けを黙って切るので、文の欄には付けない。
// 長さは、送ったときに、絵文字も 1 文字と数えて確かめる（src/http/forms.ts）。ブラウザで打てることは、同じ部品のお客さんのメモの欄で確かめる（e2e/25-customers.mjs）
import assert from "node:assert/strict";
import { test } from "node:test";
import { entryOf, opened } from "./entries.ts";
import { create, make } from "./events.ts";
import { addMember, rows, screen, signedInAdmin, type Tab } from "./flows.ts";
import { FRIDAY, book, h, names, opened as openedLedger, send, TOP } from "./ledger.ts";
import { put } from "./messages.ts";
import { BOOK } from "./reserve.ts";
import { tenantRoutes } from "./routes.ts";

/** maxlength を付けてよい欄。数字・決まった形の値と、サーバーも同じ数え方で切る、さがす文字（q） */
const FIXED = /^(slug|city|point|phone|q|capacity|minimum|price-.+|(court|event)-\d-(before|percent))$/;
/** 画面の欄の id と、そのうち maxlength の付いた、文の欄 */
async function fieldsOf(tab: Tab, paths: string[]) {
  const pages = await Promise.all(paths.map((path) => tab.get(path)));
  const tags = pages.flatMap(({ text }) => names(text, /(<(?:input|textarea) [^>]*>)/g));
  const idsOf = (list: string[]) => list.flatMap((tag) => names(tag, / id="([^"]*)"/g));
  const limited = idsOf(tags.filter((tag) => tag.includes(" maxlength=")));
  return { all: new Set(idsOf(tags)), wrong: limited.filter((id) => !FIXED.test(id)) };
}

test("スタッフの画面の、文を入れる欄には、maxlength を付けない", async (t) => {
  const { app, tab } = await openedLedger(t, "owner");
  const booking = await book(tab);
  await send(tab, { do: "close", court: "B", note: "清掃" });
  const event = await make(tab, { start: String(h(12)), end: String(h(14)) });
  put(app, event, "c1");
  const [closure] = rows(app, "courtUse", "id", "bookingId", "eventId").filter(([, b, e]) => b === null && e === null);
  const customer = String(rows(app, "customer", "id")[0]?.[0]);
  const { all, wrong } = await fieldsOf(tab, [
    ...(await tenantRoutes("t1")).filter(({ method }) => method === "GET").map(({ path }) => path),
    "/staff/account",
    `${TOP}/schedule/new?date=${FRIDAY}&court=A&start=${h(10)}`,
    `${booking}/edit`,
    `${TOP}/closures/${String(closure?.[0])}/edit`,
    `${TOP}/customers/${customer}/edit`,
    `${TOP}/customers/${customer}/note`,
    `${TOP}/settings/courts/A`,
    `${event}/edit`,
    `${event}/entries/new?customer=new`,
    `${event}/message`,
  ]);
  assert.deepEqual(wrong, []);
  // 確かめたい欄のある画面が、開けている
  for (const id of ["memo", "note", "teamName", "name", "about", "address", "access", "caution", "kind-general-note"])
    assert.ok(all.has(id), id);
  for (const id of ["subject", "body"]) assert.ok(all.has(id), id);
});

test("お客さんが予約する画面と、イベントに申し込む画面の、名前とチーム名の欄にも、maxlength を付けない", async (t) => {
  const { tab, id } = await opened(t);
  const { all, wrong } = await fieldsOf(tab, [BOOK, entryOf(id)]);
  assert.deepEqual([wrong, all.has("name"), all.has("teamName")], [[], true, true]);
});

test("管理画面の、施設の名前と理由の欄にも、maxlength を付けない。絵文字も 30 文字まで入り、超えたら、入れた文を残して知らせる", async (t) => {
  const { app, tab } = await signedInAdmin(t);
  addMember(app);
  const { all, wrong } = await fieldsOf(tab, ["/admin/tenants", "/admin/members/u1"]);
  assert.deepEqual([wrong, all.has("name"), all.has("reason"), all.has("suspendReason")], [[], true, true, true]);

  const name = "😀".repeat(30);
  await tab.post("/admin/tenants", { name });
  assert.equal(rows(app, "tenant", "name").filter(([saved]) => saved === name).length, 1);
  for (const [path, id, label] of [
    ["/admin/tenants", "name", "施設名"],
    ["/admin/members/u1/suspend", "suspendReason", "理由"],
  ] as const) {
    const long = `${name}😀`;
    const refused = await tab.post(path, { [id]: long });
    assert.deepEqual(screen(refused).errors, { [id]: `${label}は30文字以内で入力してください。` });
    assert.ok(refused.text.includes(`value="${long}"`), path);
    // 1 文字に、記号をいくつも重ねた文
    const piled = await tab.post(path, { [id]: `あ${"\u0301".repeat(200_000)}` });
    assert.deepEqual(screen(piled).errors, { [id]: `${label}は30文字以内で入力してください。` });
  }
  assert.equal(rows(app, "tenant", "id").length, 1);
});

test("絵文字も 1 文字と数えて、上限まで保存する。1 文字でも多ければ、欄のそばで知らせ、入れた文を残す", async (t) => {
  const { app, tab } = await openedLedger(t);
  const full = { name: "😀".repeat(30), about: "😀".repeat(1000) };
  await make(tab, full);
  assert.deepEqual(rows(app, "event", "name", "about"), [[full.name, full.about]]);
  const memo = "😀".repeat(200);
  await book(tab, { court: "A", memo });
  assert.deepEqual(rows(app, "booking", "memo"), [[memo]]);

  for (const over of [1, 5000, 200_000]) {
    const about = full.about + "あ".repeat(over);
    const refused = await create(tab, { start: String(h(12)), end: String(h(14)), about });
    assert.deepEqual(screen(refused).errors, { about: "説明は1000文字以内で入力してください。" });
    assert.ok(refused.text.includes(`>${about}</textarea>`), "入れた文を残す");
  }
  assert.equal(rows(app, "event", "id").length, 1);
});

test("改行（送るときは CRLF になる）も、全角の文字も、1 文字と数える", async (t) => {
  const { app, tab } = await openedLedger(t);
  const saved = `${"Ａ\n".repeat(499)}おわ`;
  const about = saved.replaceAll("\n", "\r\n");
  await make(tab, { about });
  assert.deepEqual([saved.length, rows(app, "event", "about")], [1000, [[saved]]]);
  const refused = await create(tab, { start: String(h(12)), end: String(h(14)), about: `${about}り` });
  assert.deepEqual(screen(refused).errors, { about: "説明は1000文字以内で入力してください。" });
});
