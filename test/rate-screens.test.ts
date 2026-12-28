// 料金の設定の画面（src/features/rates）と、施設のページの料金表。計算は test/court-rate.test.ts、
// 決まりは docs/booking.md「料金と営業時間」
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import type { App } from "./app.ts";
import { addTenant, screen, signedInStaff, type Tab } from "./flows.ts";
import { joined } from "./ledger.ts";
import { rateStore } from "../src/infra/db/rates.ts";

const h = (hour: number, minute = 0) => hour * 60 + minute;
const TOP = "/staff/t/t1/settings";
/** コート A・B（ID も同じ）がある施設の、代表者の画面 */
async function withCourts(t: TestContext) {
  const { app, tab } = await signedInStaff(t);
  const add = app.db.prepare('INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES (?, ?, ?, ?)');
  add.run("a", "t1", "A", 1);
  add.run("b", "t1", "B", 2);
  return { app, tab };
}
const saved = ({ db }: App, court: string) =>
  db
    .prepare('SELECT "days", "start", "end", "prices" FROM "courtRate" WHERE "courtId" = ? ORDER BY "days", "start"')
    .all(court)
    .map((r) => [r["days"], r["start"], r["end"], r["prices"]].join(" "));
/** 料金を足す画面から送る値。days は曜日の番号の並び（例: 2345） */
const form = (days: string, start: number, end: number, visitor = "8000", member = "") => ({
  ...Object.fromEntries([...days.matchAll(/\d/g)].map(([day]) => [`day-${day}`, "1"])),
  start: String(start),
  end: String(end),
  "price-general-visitor": visitor,
  "price-general-member": member,
});

test("同じコートで、曜日と時間帯が重なる料金は保存できない。ほかのコートとは重なってよい", async (t) => {
  const { app, tab } = await withCourts(t);
  const path = `${TOP}/courts/a/rates`;
  assert.equal((await tab.post(path, form("2345", h(10), h(17), "8,000", "7000"))).location, `${path}?done=rateAdded`);
  const registered = [`[2,3,4,5] 600 1020 {"general":{"visitor":8000,"member":7000}}`];
  assert.deepEqual(saved(app, "a"), registered);
  for (const sent of [
    form("2345", h(10), h(17)),
    form("5", h(16, 45), h(18)),
    form("12", h(9), h(10, 15)),
    form("12345678", h(0), h(24)),
  ]) {
    const page = await tab.post(path, sent);
    assert.equal(page.status, 400);
    assert.match(page.text, /id="days-error">「火〜金 10:00〜17:00」の料金と重なっています。/);
    assert.equal(screen(page).values["price-general-visitor"], "8000", "入力は残す");
  }
  assert.deepEqual(saved(app, "a"), registered);
  for (const sent of [form("2345", h(17), h(23)), form("2345", h(9), h(10)), form("1678", h(10), h(17))])
    assert.equal((await tab.post(path, sent)).status, 302);
  assert.equal(saved(app, "a").length, 4);
  assert.equal((await tab.post(`${TOP}/courts/b/rates`, form("2345", h(10), h(17)))).status, 302);
  // 画面での確かめをすり抜けて同時に送られても、データベースに入るのは 1 つだけ
  const store = rateStore(app.bindings.DB);
  const rate = { days: [5, 8], start: h(16), end: h(18), prices: {} };
  assert.equal(await store.add("t1", "a", rate), false);
  assert.equal(await store.add("t2", "a", { ...rate, days: [8] }), false, "ほかの施設のコートには足せない");
  assert.equal(await store.add("t1", "a", { ...rate, days: [8], start: h(17) }), true);
});

test("時間帯は、はじまりを 0:00〜23:45、おわりを 0:15〜24:00 から、15 分ごとに選べる。はじめは 9:00〜23:00 になっている", async (t) => {
  const { tab } = await withCourts(t);
  const { text } = await tab.get(`${TOP}/courts/a/rates`);
  const options = (id: string) =>
    [...(text.split(`<select id="${id}"`)[1]?.split("</select>")[0] ?? "").matchAll(/<option (.*?)>(.*?)</g)].map(
      ([, value, label]) => `${value} ${label}`,
    );
  const [starts, ends] = [options("start"), options("end")];
  assert.deepEqual([starts.length, ends.length], [96, 96]);
  assert.deepEqual([starts[0], starts[1], starts[95]], ['value="0" 0:00', 'value="15" 0:15', 'value="1425" 23:45']);
  assert.deepEqual([ends[0], ends[1], ends[95]], ['value="15" 0:15', 'value="30" 0:30', 'value="1440" 24:00']);
  const chosen = (list: string[]) => list.filter((option) => option.includes(" selected"));
  assert.deepEqual([chosen(starts), chosen(ends)], [['value="540" selected 9:00'], ['value="1380" selected 23:00']]);
  assert.match(text, /\/settings\/courts" aria-current="page">コートと料金</);
});

test("曜日・時間帯・金額の誤りは、欄のそばに出して保存しない", async (t) => {
  const { app, tab } = await withCourts(t);
  const path = `${TOP}/courts/a/rates`;
  for (const [sent, errors] of [
    [form("", h(10), h(17)), { days: "曜日を、1 つ以上選んでください。" }],
    [form("1", h(17), h(17)), { end: "おわりは、はじまりより後にしてください。" }],
    [form("1", h(10), h(17, 10)), { end: "おわりは、はじまりより後にしてください。" }],
    [form("1", h(10), h(24, 15)), { end: "おわりは、はじまりより後にしてください。" }],
    [form("1", h(10), h(17), "", " "), { "price-general-visitor": "どれか 1 つの種類に、料金を入力してください。" }],
    [
      form("1", h(10), h(17), "", "7000"),
      { "price-general-visitor": "一般のビジターの料金を、0〜1,000,000 の数字で入力してください。" },
    ],
    [
      form("1", h(10), h(17), "-1"),
      { "price-general-visitor": "一般のビジターの料金を、0〜1,000,000 の数字で入力してください。" },
    ],
    [
      form("1", h(10), h(17), "8000", "1000001"),
      { "price-general-member": "一般のメンバーの料金は、1,000,000 以下にしてください。" },
    ],
  ] as const) {
    const page = await tab.post(path, sent);
    assert.equal(page.status, 400);
    const shown = Object.entries(screen(page).errors).filter(([, message]) => message);
    assert.deepEqual(Object.fromEntries(shown), errors);
  }
  assert.deepEqual(saved(app, "a"), []);
  // メンバーの欄が空なら、ビジターと同じ金額になる。0 円も、1 日の終わりの 24:00 も使える
  await tab.post(path, form("8", h(0), h(24), "０"));
  assert.deepEqual(saved(app, "a"), [`[8] 0 1440 {"general":{"visitor":0,"member":0}}`]);
});

test("料金は 1 つずつ消せる。ほかのコートと、ほかの施設の料金は消せない", async (t) => {
  const { app, tab } = await withCourts(t);
  addTenant(app, "t2", "やま");
  app.db
    .prepare('INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES (?, ?, ?, ?)')
    .run("c", "t2", "C", 1);
  const add = app.db.prepare(
    'INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices") VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  for (const [id, tenant, court] of [
    ["r1", "t1", "a"],
    ["r2", "t1", "b"],
    ["r3", "t2", "c"],
  ] as const)
    add.run(id, tenant, court, "[1]", h(10), h(12), "{}");
  const remove = async (court: string, id: string) =>
    (await tab.post(`${TOP}/courts/${court}/rates/${id}/delete`)).location;
  assert.equal(await remove("a", "r2"), `${TOP}/courts/a/rates?done=failed`);
  assert.equal(await remove("a", "r3"), `${TOP}/courts/a/rates?done=failed`);
  assert.equal(await remove("a", "r1"), `${TOP}/courts/a/rates?done=rateRemoved`);
  assert.deepEqual(screen(await tab.get(`${TOP}/courts/a/rates?done=rateRemoved`)).notices, [
    "info: 料金を消しました。",
  ]);
  assert.deepEqual([saved(app, "a").length, saved(app, "b").length, saved(app, "c").length], [0, 1, 1]);
  // ほかの施設のコートは、画面も操作も無いページと同じ
  assert.equal((await tab.get(`${TOP}/courts/c/rates`)).status, 404);
  assert.equal((await tab.post(`${TOP}/courts/c/rates/r3/delete`)).status, 404);
  assert.equal(
    (await tab.post(`${TOP}/courts/a/rates/copy`, { from: "c" })).location,
    `${TOP}/courts/a/rates?done=failed`,
  );
});

test("ほかのコートの料金を写すと、いまの料金と入れ替わる。もとのコートの料金は変わらない", async (t) => {
  const { app, tab } = await withCourts(t);
  const [a, b] = [`${TOP}/courts/a/rates`, `${TOP}/courts/b/rates`];
  assert.doesNotMatch((await tab.get(b)).text, /料金を写す/, "写せるコートが無ければ、欄を出さない");
  await tab.post(a, form("2345", h(10), h(17), "8000", "7000"));
  await tab.post(a, form("678", h(9), h(23), "14000"));
  const registered = saved(app, "a");
  assert.doesNotMatch((await tab.get(a)).text, /料金を写す/, "自分のコートからは写せない");
  assert.equal((await tab.post(b, form("1", h(10), h(12)))).status, 302);
  assert.match((await tab.get(b)).text, /いまの料金は消えて、選んだコートの料金に入れ替わります。/);
  assert.equal((await tab.post(`${b}/copy`, { from: "a" })).location, `${b}?done=copied`);
  assert.deepEqual(screen(await tab.get(`${b}?done=copied`)).notices, ["info: 料金を写しました。"]);
  assert.deepEqual(saved(app, "b"), registered);
  assert.deepEqual(saved(app, "a"), registered);
  // 自分自身と、料金の無いコートからは写さない（写すと、いまの料金が消えるだけになる）
  app.db
    .prepare('INSERT INTO "court" ("id", "tenantId", "name", "position") VALUES (?, ?, ?, ?)')
    .run("e", "t1", "E", 3);
  for (const from of ["b", "e", "none", ""])
    assert.equal((await tab.post(`${b}/copy`, { from })).location, `${b}?done=failed`, from);
  assert.deepEqual(saved(app, "b"), registered);
  // いまの料金が無いコートへも写せる
  const e = `${TOP}/courts/e/rates`;
  assert.equal((await tab.post(`${e}/copy`, { from: "a" })).location, `${e}?done=copied`);
  assert.deepEqual(saved(app, "e"), registered);
  // 確かめてから書き込むまでの一瞬に、もとの料金が消されても、同じ
  app.hook.before = (_, batch) => {
    if (batch?.[0]?.startsWith('DELETE FROM "courtRate"')) app.db.exec(`DELETE FROM "courtRate" WHERE "courtId" = 'a'`);
  };
  assert.equal((await tab.post(`${b}/copy`, { from: "a" })).location, `${b}?done=failed`);
  assert.deepEqual([saved(app, "a"), saved(app, "b")], [[], registered]);
});

test("コートの一覧で、借りられる料金の無いコートに印が付く。隠した種類の料金しか無いコートにも付く", async (t) => {
  const { app, tab } = await withCourts(t);
  const marked = async () =>
    [
      ...(await tab.get(`${TOP}/courts`)).text.matchAll(
        /<strong>([^<]*)<\/strong><span class="tag">料金がありません</g,
      ),
    ].map((m) => m[1]);
  assert.deepEqual(await marked(), ["A", "B"]);
  await tab.post(`${TOP}/courts/a/rates`, form("1", h(10), h(17)));
  assert.deepEqual(await marked(), ["B"]);
  app.db
    .prepare('UPDATE "facility" SET "kinds" = ? WHERE "tenantId" = ?')
    .run(JSON.stringify([{ id: "general", name: "一般", note: "", hidden: true }]), "t1");
  assert.deepEqual(await marked(), ["A", "B"]);
});

test("料金の画面に、定休日になる曜日と、祝日が休みになることが出る。隠した種類の金額しか無い曜日も、定休日になる", async (t) => {
  const { app, tab } = await withCourts(t);
  const path = `${TOP}/courts/a/rates`;
  const notes = async () =>
    [...(await tab.get(path)).text.matchAll(/<p>([^<]*(?:定休日|祝日|まだ)[^<]*)<\/p>/g)].map((m) => m[1]);
  const holidays = "「祝」の料金が無いので、祝日は休みになります。";
  assert.deepEqual(await notes(), ["まだ料金がありません。料金を入れるまで、このコートは借りられません。", holidays]);
  await tab.post(path, form("2345", h(10), h(17)));
  assert.deepEqual(await notes(), ["月・土・日は、料金が無いので定休日になります。", holidays]);
  await tab.post(path, form("167", h(10), h(17)));
  assert.deepEqual(await notes(), [holidays]);
  await tab.post(path, form("8", h(10), h(17)));
  assert.deepEqual(await notes(), []);
  // 学生だけの料金に変えてから、学生を隠す
  app.db.prepare('UPDATE "facility" SET "kinds" = ? WHERE "tenantId" = ?').run(
    JSON.stringify([
      { id: "general", name: "一般", note: "", hidden: false },
      { id: "s", name: "学生", note: "", hidden: true },
    ]),
    "t1",
  );
  app.db.prepare('UPDATE "courtRate" SET "prices" = ? WHERE "days" = ?').run('{"s":{"visitor":1,"member":1}}', "[8]");
  assert.deepEqual(await notes(), [holidays]);
  assert.match(joined((await tab.get(path)).text), /学生（隠しています）：ビジター 1円、メンバー 1円/);
  assert.doesNotMatch((await tab.get(path)).text, /price-s-visitor/, "隠した種類の欄は出さない");
  await tab.post(path, { ...form("1", h(17), h(18)), "price-s-visitor": "500" });
  const added = `[1] 1020 1080 {"general":{"visitor":8000,"member":8000}}`;
  assert.ok(saved(app, "a").includes(added), "隠した種類の金額は、送られても足さない");
  assert.deepEqual(screen(await tab.get(`${path}?done=rateAdded`)).notices, ["info: 料金を足しました。"]);
});

type Kinds = Record<string, { name: string; note?: string; hidden?: boolean }>;
/** 料金の種類の画面から送る値。種類ごとに、名前・注意書き・隠すか */
const kinds = (rows: Kinds): Record<string, string> =>
  Object.fromEntries(
    Object.entries(rows).flatMap(([id, { name, note = "", hidden = false }]) => [
      [`kind-${id}-name`, name],
      [`kind-${id}-note`, note],
      [`kind-${id}-hidden`, hidden ? "1" : ""],
    ]),
  );
/** 印の付いた「隠す」 */
const CHECKED = /<input type="checkbox" id="([^"]*)"[^>]* checked>/g;
/** 料金の種類の画面を開き、欄を直して保存する。直さない欄は、画面にあるままで送る。meanwhile は、開いてから保存するまでに行うこと */
async function saveKinds(tab: Tab, rows: Kinds, meanwhile = async () => {}) {
  const page = await tab.get(`${TOP}/kinds`);
  const sent: Record<string, string> = {};
  for (const [id, value = ""] of Object.entries(screen(page).values)) sent[id] = value;
  for (const [, id = ""] of page.text.matchAll(CHECKED)) sent[id] = "1";
  await meanwhile();
  return tab.post(`${TOP}/kinds`, { ...sent, ...kinds(rows) });
}
const kindsOf = ({ db }: App) =>
  z
    .array(z.object({ id: z.string(), name: z.string(), note: z.string(), hidden: z.boolean() }))
    .parse(JSON.parse(String(db.prepare('SELECT "kinds" FROM "facility" WHERE "tenantId" = ?').get("t1")?.["kinds"])));
const GENERAL = { id: "general", name: "一般", note: "", hidden: false };

test("料金の種類は、はじめは「一般」だけ。6 つまで足せて、名前と注意書きを直し、使わない種類を隠せる", async (t) => {
  const { app, tab } = await withCourts(t);
  const path = `${TOP}/kinds`;
  assert.deepEqual(kindsOf(app), [GENERAL]);
  const student = { name: "学生", note: "受付で学生証をお見せください" };
  assert.equal((await saveKinds(tab, { new: student })).location, `${path}?done=saved`);
  const id = kindsOf(app)[1]?.id ?? assert.fail("学生が無い");
  assert.deepEqual(kindsOf(app), [GENERAL, { id, ...student, hidden: false }]);
  assert.equal(screen(await tab.get(path)).values[`kind-${id}-note`], student.note);

  await saveKinds(tab, { general: { name: "大人" }, [id]: { name: "学生（平日）", hidden: true } });
  const edited = [
    { ...GENERAL, name: "大人" },
    { id, name: "学生（平日）", note: "", hidden: true },
  ];
  assert.deepEqual(kindsOf(app), edited);
  const shown = await tab.get(path);
  assert.equal(screen(shown).values["kind-general-name"], "大人");
  assert.deepEqual(
    [...shown.text.matchAll(CHECKED)].map((m) => m[1]),
    [`kind-${id}-hidden`],
  );
  // 新しい種類の欄が空白だけなら、足さない
  assert.equal((await saveKinds(tab, { new: { name: " ", note: " " } })).location, `${path}?done=saved`);
  assert.deepEqual(kindsOf(app), edited);
  assert.match((await tab.get(`${TOP}/courts`)).text, /<h2>料金の種類<\/h2>\s*<p>大人<\/p>/);

  for (const name of ["女性", "子ども", "シニア", "団体"]) await saveKinds(tab, { new: { name } });
  assert.equal(kindsOf(app).length, 6);
  assert.doesNotMatch((await tab.get(path)).text, /kind-new-name/);
  assert.equal((await saveKinds(tab, { new: { name: "七つ目" } })).location, `${path}?done=failed`);
  assert.equal(kindsOf(app).length, 6);
});

test("種類の画面を開いてから保存するまでに、ほかの人が変えていたら、保存しない（足した種類も、隠したことも、元に戻さない）", async (t) => {
  const { app, tab } = await withCourts(t);
  const path = `${TOP}/kinds`;
  const [saved, failed] = [`${path}?done=saved`, `${path}?done=failed`];
  const save = async (rows: Kinds, meanwhile?: () => Promise<void>) => (await saveKinds(tab, rows, meanwhile)).location;
  const shown = () => kindsOf(app).map((kind) => (kind.hidden ? `（${kind.name}）` : kind.name));
  const addStudent = async () => assert.equal(await save({ new: { name: "学生" } }), saved);
  assert.equal(await save({ new: { name: "シニア" } }, addStudent), failed);
  assert.deepEqual(shown(), ["一般", "学生"]);
  assert.deepEqual(screen(await tab.get(failed)).notices, [
    "error: 操作できませんでした。今の状態を確かめて、もう一度お試しください。",
  ]);
  const id = kindsOf(app)[1]?.id ?? assert.fail("学生が無い");
  const hideStudent = async () => assert.equal(await save({ [id]: { name: "学生", hidden: true } }), saved);
  assert.equal(await save({ general: { name: "大人" } }, hideStudent), failed);
  assert.deepEqual(shown(), ["一般", "（学生）"]);
  // 確かめてから書き込むまでの一瞬に割り込まれても、同じ
  app.hook.before = async (sql) => {
    if (!sql.startsWith('UPDATE "facility" SET "kinds"')) return;
    app.hook.before = () => {};
    assert.equal(await save({ new: { name: "女性" } }), saved);
  };
  assert.equal(await save({ new: { name: "シニア" } }), failed);
  assert.deepEqual(shown(), ["一般", "（学生）", "女性"]);
  assert.equal(await save({ new: { name: "シニア" } }), saved);
  assert.deepEqual(shown(), ["一般", "（学生）", "女性", "シニア"]);
});

test("種類の名前は必須で 10 文字まで、重ならない。すべての種類は隠せない", async (t) => {
  const { app, tab } = await withCourts(t);
  for (const [rows, errors] of [
    [{ general: { name: " " } }, { "kind-general-name": "種類の名前を入力してください。" }],
    [{ general: { name: "あ".repeat(11) } }, { "kind-general-name": "種類の名前は10文字以内で入力してください。" }],
    [
      { general: { name: "一般", note: "あ".repeat(61) } },
      { "kind-general-note": "注意書きは60文字以内で入力してください。" },
    ],
    [{ general: GENERAL, new: { name: "", note: "学生証" } }, { "kind-new-name": "種類の名前を入力してください。" }],
    [
      { general: GENERAL, new: { name: "一般" } },
      { "kind-new-name": "同じ名前の種類があります。別の名前にしてください。" },
    ],
    [{ general: { name: "一般", hidden: true } }, { "kind-general": "1 つは、隠さずに残してください。" }],
  ] as const) {
    const page = await saveKinds(tab, rows);
    assert.equal(page.status, 400);
    const shown = Object.entries(screen(page).errors).filter(([, message]) => message);
    assert.deepEqual(Object.fromEntries(shown), errors);
  }
  assert.deepEqual(kindsOf(app), [GENERAL]);
});

test("施設のページに、コートごとの料金表が出る。料金が同じコートは 1 つにまとめ、隠した種類は出さない", async (t) => {
  const { app, tab } = await withCourts(t);
  const set = (column: string, value: string) =>
    app.db.prepare(`UPDATE "facility" SET "${column}" = ? WHERE "tenantId" = ?`).run(value, "t1");
  set("slug", "umi");
  set("publishedAt", new Date().toISOString());
  const student = { id: "s", name: "学生", note: "受付で学生証をお見せください", hidden: false };
  set("kinds", JSON.stringify([GENERAL, student]));
  const tables = async () => {
    const page = await app.browser().get("/f/umi/guide");
    const [, section = ""] = page.text.split("<h2>料金</h2>");
    return (section.split("</section>")[0] ?? "")
      .replace(/<\/(thead|tbody|h3|p|dd)>/g, "\n")
      .replace(/<\/(th|td|dt)>/g, " ")
      .replace(/<br>/g, " ")
      .replace(/<[^>]*>/g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(1);
  };
  const waiting = "料金を準備しています。";
  const note = `学生 ${student.note}`;
  assert.deepEqual(await tables(), ["A・B", waiting, note]);
  await tab.post(`${TOP}/courts/a/rates`, {
    ...form("2345", h(10), h(17), "8000", "7000"),
    "price-s-visitor": "5000",
  });
  await tab.post(`${TOP}/courts/a/rates`, form("678", h(9), h(23), "14000", "12500"));
  const table = [
    "種類 ビジター メンバー",
    "火〜金 10:00〜17:00 一般 8,000円 7,000円 学生 5,000円 5,000円",
    "土・日・祝 9:00〜23:00 一般 14,000円 12,500円",
    "定休日：月",
  ];
  assert.deepEqual(await tables(), ["A", ...table, "B", waiting, note]);
  await tab.post(`${TOP}/courts/b/rates/copy`, { from: "a" });
  assert.deepEqual(await tables(), ["A・B", ...table, note]);
  set("kinds", JSON.stringify([GENERAL, { ...student, hidden: true }]));
  assert.deepEqual(await tables(), [
    "A・B",
    "種類 ビジター メンバー",
    "火〜金 10:00〜17:00 一般 8,000円 7,000円",
    "土・日・祝 9:00〜23:00 一般 14,000円 12,500円",
    "定休日：月",
  ]);
});
