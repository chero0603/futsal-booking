// e2e の項目のファイルの選び方（scripts/e2e-files.ts。scripts/e2e.mjs が使う）: 全部・分けた 1 つ（CI）・名指し（手元と、
// kit/run-regression.mjs）。どう分けても、流さない項目が出ず、ログに会員の情報が出ないことの確かめがどこでも最後に入ること。どの 2 つの
// ファイルが同じ組になっても、足す施設の ID が重ならないこと
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { selectFiles } from "../scripts/e2e-files.ts";

const all = readdirSync(new URL("../e2e/", import.meta.url));
const items = all.filter((name) => /^\d/.test(name));
const LEAKS = "09-leaks.mjs";

test("何も指定しなければ、番号の付いた項目のファイルを 1 回ずつ全部流す", () => {
  const files = selectFiles(all, [], undefined);
  assert.ok(items.length > 30);
  assert.deepEqual([...files].sort(), [...items].sort());
});

test("分けて流すと、情報もれの確かめはどの組にも入り、ほかの項目は、どれか 1 つの組にだけ入る", () => {
  for (const total of [1, 2, 3, 4, 7]) {
    const shards = Array.from({ length: total }, (_, i) => selectFiles(all, [], `${i + 1}/${total}`));
    for (const files of shards) assert.equal(files.filter((name) => name === LEAKS).length, 1, `${total} 組`);
    const rest = shards.flat().filter((name) => name !== LEAKS);
    assert.deepEqual(rest.sort(), items.filter((name) => name !== LEAKS).sort(), `${total} 組`);
  }
});

test("情報もれの確かめは、画面を動かす項目が全部済んだ後に流す。後に来るのは、サーバーを起動し直す項目だけ", () => {
  for (const shard of [undefined, "1/4", "2/4", "3/4", "4/4"]) {
    const files = selectFiles(all, [], shard);
    const after = files.slice(files.indexOf(LEAKS) + 1);
    assert.deepEqual(after, shard === undefined || shard === "4/4" ? ["09-mail.mjs", "11-guide.mjs"] : [], shard);
  }
});

/** 23-ledger-copy.mjs は、ほかの 4 つが入れた予約の続きを確かめる（e2e/ の各ファイルの先頭のコメント） */
const LEDGER = ["", "-refresh", "-weekly", "-drag", "-copy"].map((part) => `23-ledger${part}.mjs`);

test("続きのファイルは、どう分けても同じ組で、前のファイルから順に流す", () => {
  for (const shard of [undefined, "4", "7"]) {
    const runs = shard
      ? Array.from({ length: Number(shard) }, (_, i) => selectFiles(all, [], `${i + 1}/${shard}`))
      : [selectFiles(all, [], undefined)];
    for (const sequence of [LEDGER, ["22-search.mjs", "22-home-area.mjs"]]) {
      const found = runs
        .map((files) => files.filter((name) => sequence.includes(name)))
        .filter((names) => names.length);
      assert.deepEqual(found, [sequence], shard);
    }
  }
});

test("続きのファイルを名指しすると、その前のファイルも流す。後のファイルは流さない", () => {
  assert.deepEqual(selectFiles(all, ["23-ledger-weekly.mjs"], undefined), LEDGER.slice(0, 3));
  assert.deepEqual(selectFiles(all, ["23-ledger.mjs"], undefined), LEDGER.slice(0, 1));
});

test("4 つに分けたとき、どの組も、流すファイルの数がほぼ同じ", () => {
  const counts = [1, 2, 3, 4].map(
    (i) => selectFiles(all, [], `${i}/4`).filter((name) => !/^(09|11)-/.test(name)).length,
  );
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, counts.join("・"));
});

test("ファイルを名指しすると、それだけを、決まった順に流す（パスでも、ファイル名でもよい）", () => {
  assert.deepEqual(selectFiles(all, ["e2e/24-booking.mjs", "05-mypage.mjs"], undefined), [
    "05-mypage.mjs",
    "24-booking.mjs",
  ]);
  assert.deepEqual(selectFiles(all, ["11-guide.mjs", "24-booking.mjs"], undefined), ["24-booking.mjs", "11-guide.mjs"]);
});

test("情報もれの確かめを名指しすると、全部を流す（それまでに流した項目のログを見るので、それだけでは確かめられない）", () => {
  assert.deepEqual(selectFiles(all, ["e2e/09-leaks.mjs"], undefined), selectFiles(all, [], undefined));
});

test("分けて流しても、組の中の順は、全部を流すときと同じ", () => {
  const order = selectFiles(all, [], undefined);
  for (const total of [2, 3, 4, 7]) {
    for (let i = 1; i <= total; i++) {
      const files = selectFiles(all, [], `${i}/${total}`);
      assert.deepEqual(
        files,
        order.filter((name) => files.includes(name)),
        `${i}/${total}`,
      );
    }
  }
});

test("無いファイルや、項目でないファイル、読めない組の番号は、流さずに誤りにする（0 件で合格にしない）", () => {
  for (const name of ["99-none.mjs", "helpers.mjs", ""])
    assert.throws(() => selectFiles(all, [name], undefined), /e2e の項目のファイルがありません/, name);
  for (const shard of ["", "0/4", "5/4", "1", "1/0", "a/b", "1/4/2", "1/100"])
    assert.throws(() => selectFiles(all, [], shard), /E2E_SHARD/, shard);
  assert.throws(() => selectFiles(all, ["05-mypage.mjs"], "1/4"), /E2E_SHARD/, "名指しと組は一緒に使わない");
});

test("文書に書いた e2e の項目の名前は、どれも、いまのファイルに当たる（ファイルを分けるか、名前を変えたときの、直し忘れを見つける）", () => {
  const root = new URL("../", import.meta.url);
  const docs = readdirSync(new URL("docs/", root)).map((name) => `docs/${name}`);
  const named = ["README.md", "AGENTS.md", ...docs].flatMap((page) =>
    [...readFileSync(new URL(page, root), "utf8").matchAll(/`([^`]+)`/g)]
      .flatMap(([, span = ""]) => span.split(/\s+/))
      .flatMap((word) => /^(?:e2e\/)?(\d{2}-[a-z][a-z0-9-]*)(?:\.mjs)?$/.exec(word)?.[1] ?? [])
      .map((name) => ({ page, file: `${name}.mjs` })),
  );
  assert.ok(named.length > 10, "名前を読めていない");
  assert.deepEqual(
    named.filter(({ file }) => !items.includes(file)),
    [],
  );
});

/** 囲みを開いたすぐ後からの文字 text を、閉じるまでの、いちばん外側の要素（「,」区切り）と、閉じた後の文字に分ける */
function closeList(text: string) {
  const items = [""];
  let depth = 0;
  let end = 0;
  for (const [token] of text.matchAll(/"[^"]*"|`[^`]*`|[^]/g)) {
    end += token.length;
    if (/^[[{(]$/.test(token)) depth++;
    if (/^[\]})]$/.test(token) && --depth < 0) break;
    if (token === "," && !depth) items.push("");
    else items.push(`${items.pop()}${token}`);
  }
  return { items: items.map((item) => item.trim()).filter(Boolean), rest: text.slice(end) };
}

const CALLS = /\baddFacility\b\(?|INSERT INTO "?tenant\b/gi;
/**
 * e2e のファイルの中身 code で、施設を足す呼び出し（calls。はじめの引数が ID）ごとに、その ID の出どころだけを読む。読めるのは、文字で
 * 渡すか、すぐ外の「配列かオブジェクトの中身を順に取り出す for」か「はじめの引数が ID の関数」の変数を渡す形。ほかの渡し方は、重なりを
 * 見落とさないように、誤りにする
 */
function facilityIds(code: string, calls = CALLS): string[] {
  return [...code.matchAll(calls)].flatMap(({ 0: call, index }) => {
    const line = `施設の ID を読めない書き方: ${code.slice(index).split("\n", 1).join()}`;
    const read = (items: string[], pattern: RegExp) => {
      assert.ok(items.length, line);
      return items.map((item) => pattern.exec(item)?.[1] ?? assert.fail(line));
    };
    const given = call.endsWith("(") ? closeList(code.slice(index + call.length)).items[0] : undefined;
    if (!given || !/^\w+$/.test(given)) return read([given ?? ""], /^"([\w-]+)"$/);
    const before = code.slice(0, index);
    const wrapper = new RegExp(`(?<!export |export async )function (\\w+)\\(${given}\\b[^)]*\\) \\{\\s*$`).exec(before);
    if (wrapper) {
      const ids = facilityIds(code, new RegExp(`(?<!function |[.\\w])${wrapper[1]}\\(`, "g"));
      return read(ids, /(.+)/);
    }
    const loop = before.slice(before.lastIndexOf("for (const ["));
    const [head = "", object] =
      new RegExp(`^for \\(const \\[${given}\\b[^\\]]*\\] of (?:Object\\.entries\\((\\w+)\\)|\\[)`).exec(loop) ?? [];
    const list = closeList(object ? (code.split(`const ${object} = {`)[1] ?? "") : loop.slice(head.length));
    assert.match(object ? loop.slice(head.length) : list.rest, /^\) \{\s*$/, line);
    return read(list.items, object ? /^"?([\w-]+)"?:/ : /^\[\s*"([\w-]+)"/);
  });
}

/** 中身を files（ファイルの名前と中身）で読み、2 つ以上のファイルで足す施設の ID と、そのファイルの名前。読めた ID の数も返す */
function sharedFacilities(files: [string, string][]) {
  const made = new Map<string, string[]>();
  for (const [name, text] of files) {
    // import の行と、行の全部がコメントの行は、呼び出しではない（別の名前で import するものは、呼び出しを見落とすので残す）
    const code = text.replaceAll(/^import (?![^;]*addFacility as )[^;]*;|^\s*(?:\/\/|\/?\*).*$/gm, "");
    for (const id of new Set(facilityIds(code))) made.set(id, [...(made.get(id) ?? []), name]);
  }
  return { count: made.size, shared: [...made].filter(([, names]) => names.length > 1) };
}

test("足す施設の ID は、どの 2 つのファイルでも重ならない（同じ組になると、1 つの D1 に同じ ID を入れて落ちるため）", () => {
  const { count, shared } = sharedFacilities(
    all
      .filter((name) => name.endsWith(".mjs") && name !== "facility.mjs")
      .map((name) => [name, readFileSync(new URL(`../e2e/${name}`, import.meta.url), "utf8")]),
  );
  assert.ok(count > 50, `読めた ID が少ない: ${count}`);
  assert.deepEqual(shared, []);
});

test("足す施設の ID の読み方: どの渡し方で重ねても見つけ、施設と関係の無い文字は数えない。読めない渡し方が 1 か所でもあれば、誤りにする", () => {
  const read = (...texts: string[]) => sharedFacilities(texts.map((text, i) => [`${i}.mjs`, text])).shared;
  const plain = 'addFacility("umi", "うみ");\n';
  const forms = {
    文字: 'addFacility(\n  "umi",\n  "うみ", [{ email: STAFF, role: "member" }],\n);\n',
    配列: 'for (const [id, name] of [\n  ["yama", "やま"],\n  [\n    "umi",\n    "うみ",\n  ],\n]) {\n  addFacility(id, name);\n}\n',
    オブジェクト:
      'const NAMES = {\n  yama: "やま",\n  "umi": "うみ",\n};\nfor (const [id, name] of Object.entries(NAMES)) {\n  addFacility(id, name);\n}\n',
    関数: 'function open(id, name, staff = []) {\n  addFacility(id, name, staff);\n}\nopen("yama", "やま");\nopen("umi", "うみ");\nawait page.open(url);\n',
  };
  for (const [form, text] of Object.entries(forms)) {
    assert.deepEqual(read(plain, text), [["umi", ["0.mjs", "1.mjs"]]], form);
    assert.deepEqual(read(text, text.replaceAll("umi", "kawa").replaceAll("yama", "mori")), [], form);
  }
  // 施設の ID と同じ形の文字が、2 つのファイルにあってもよい。同じファイルの中の 2 か所も、重なりに数えない
  const others =
    'const EVENT = {\n  title: "個サル",\n};\n// addFacility(id)\nfor (const [day, name] of [\n  ["umi", "うみ"],\n]) {\n  press(day, name);\n}\n';
  const facility = 'import { addFacility, openAs as open } from "./facility.mjs";\naddFacility("kawa", "かわ");\n';
  assert.deepEqual(read(others + forms.オブジェクト, others + facility + facility), []);

  for (const text of [
    "addFacility(ID, NAME);",
    'addFacility(`${name}-1`, "うみ");',
    'addFacility(isWide ? "umi" : "yama", "うみ");',
    'for (const [name, id] of [["うみ", "umi"]]) {\n  addFacility(id, name);\n}',
    'for (const [id] of [["umi"], [YAMA]]) {\n  addFacility(id, "うみ");\n}',
    'for (const [id] of [["umi"]].slice(1)) {\n  addFacility(id, "うみ");\n}',
    'const NAMES = {\n  umi: "うみ",\n  ...MORE,\n};\nfor (const [id, name] of Object.entries(NAMES)) {\n  addFacility(id, name);\n}',
    "for (const [id, name] of Object.entries(NAMES)) {\n  addFacility(id, name);\n}",
    'function open(id) {\n  addFacility(id, "うみ");\n}\nopen("umi");\nopen(YAMA);',
    'export function open(id) {\n  addFacility(id, "うみ");\n}\nopen("umi");',
    'function open(id) {\n  addFacility(id, "うみ");\n}',
    "FACILITIES.forEach(addFacility);",
    'import { addFacility as add } from "./facility.mjs";\nadd("umi", "うみ");',
    'db.prepare(\'INSERT INTO "tenant" ("id") VALUES (?)\').run("umi");',
  ])
    assert.throws(() => read(forms.文字 + text), /施設の ID を読めない書き方/, text);
});
