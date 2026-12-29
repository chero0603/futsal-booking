// 公開の案内（scripts/build-guide.mjs）の、原稿の書き方（docs/public-guide.md）と、出すページ、空欄が残った原稿の止め方
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { buildGuide } from "../scripts/build-guide.mjs";

const AUTH = "https://member.service.jp";
const GUIDE = "https://help.service.jp";
const CONTENT = {
  approved: true,
  name: "みほんコート予約",
  terms: "規約の文です。",
  privacy: "方針の文です。",
  faq: "質問の文です。",
  support: "連絡の文です。",
  status: { updated: "2026年12月20日 9:00（日本時間）", impact: "ありません。", next: "ありません。" },
};

/** 一時のディレクトリで原稿を組み立てる部品 */
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "build-guide-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "input.json");
  const output = join(dir, "dist");
  const write = (content: object) => writeFileSync(file, JSON.stringify({ ...CONTENT, ...content }));
  return {
    file,
    output,
    write,
    /** 原稿を公開用に組み立てて、出したファイルを読む */
    page: async (content: object, name = "terms") => {
      write(content);
      await buildGuide(file, output, false, AUTH, GUIDE);
      return readFileSync(join(output, `${name}.html`), "utf8");
    },
  };
}

const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&amp;": "&" };
/** HTML の、画面に出る文字 */
const shown = (html: string) =>
  html.replace(/<[^>]*>/g, "").replace(/&(?:lt|gt|quot|#39|amp);/g, (entity) => ENTITIES[entity] ?? entity);
/** 空白と改行を除いた文字 */
const letters = (text: string) => text.replace(/\s/g, "");
const TOC = /<nav aria-labelledby="toc">.*?<\/nav>/s;
const LEAD = "<h1>利用規約</h1>";
/** 本文（ページの題名の後。目次を除く） */
function body(page: string) {
  const main = /<main>(.*)<\/main>/s.exec(page)?.[1] ?? "";
  assert.ok(main.startsWith(LEAD), main);
  return main.slice(LEAD.length).replace(TOC, "");
}
/** 本文の、見出し・項目・段落の並び（「h2 1. 運営者」の形） */
const outline = (page: string) =>
  [...body(page).matchAll(/<(h\d|li|p)\b[^>]*>(.*?)<\/\1>/gs)].map(([, tag, inner = ""]) => `${tag} ${shown(inner)}`);
/** 本文の一覧の、種類と項目の数（「ul 2」の形） */
const lists = (page: string) =>
  [...body(page).matchAll(/<([uo]l) role="list">(.*?)<\/\1>/gs)].map(
    ([, tag, inner = ""]) => `${tag} ${inner.split("<li>").length - 1}`,
  );
/** 本文のリンクの、行き先と文字 */
const links = (page: string) =>
  [...body(page).matchAll(/<a href="([^"]*)">(.*?)<\/a>/g)].map(([, href = "", text = ""]) => [
    shown(href),
    shown(text),
  ]);

// 番号の見出し・番号の無い小見出し・「・」の行・段落・行の終わりの URL がある、方針の形
const POLICY = `みほんコート予約は、予約を受け付けるサービスです。

このページでは、集める情報を説明します。

はじめに知ってほしいこと
・情報を売りません。
・支払いは、施設で受けます。


1. 運営者と連絡先

・運営者：みほん株式会社
・連絡先：info@service.jp


2. 集める情報

ご自分で入れるもの
・お名前
・電話番号
画像は、小さくしてから保存します。
住所は聞きません。

使ううちに残るもの

・予約の記録


3. 退会

・手順は、次のページにあります。
https://member.service.jp/help/delete-account
・登録していない方は、お問い合わせください。


4. 頼み方

次のことを書いてください。

1. メールアドレス。2つ以上あれば、すべて
2. お名前
10. 予約した施設の名前

足りないときは、お聞きします。


5. 変えるとき

次のどちらかのときに、変えることがあります。


施行日：2027年1月10日`;

test("番号の見出し・小見出し・「・」の行・番号の一覧を、見出しと箇条書きにし、ほかの行は文のまま出す", async (t) => {
  const { page } = setup(t);
  const html = await page({ terms: POLICY });
  assert.equal(await page({ terms: POLICY.replaceAll("\n", "\r\n") }), html, "改行の種類によらない");
  assert.deepEqual(lists(html), ["ul 2", "ul 2", "ul 2", "ul 1", "ul 2", "ol 3"]);
  assert.deepEqual(outline(html), [
    "p みほんコート予約は、予約を受け付けるサービスです。",
    "p このページでは、集める情報を説明します。",
    "h2 はじめに知ってほしいこと",
    "li ・情報を売りません。",
    "li ・支払いは、施設で受けます。",
    "h2 1. 運営者と連絡先",
    "li ・運営者：みほん株式会社",
    "li ・連絡先：info@service.jp",
    "h2 2. 集める情報",
    "h3 ご自分で入れるもの",
    "li ・お名前",
    "li ・電話番号",
    "p 画像は、小さくしてから保存します。\n住所は聞きません。",
    "h3 使ううちに残るもの",
    "li ・予約の記録",
    "h2 3. 退会",
    "li ・手順は、次のページにあります。\nhttps://member.service.jp/help/delete-account",
    "li ・登録していない方は、お問い合わせください。",
    "h2 4. 頼み方",
    "p 次のことを書いてください。",
    "li 1. メールアドレス。2つ以上あれば、すべて",
    "li 2. お名前",
    "li 10. 予約した施設の名前",
    "p 足りないときは、お聞きします。",
    "h2 5. 変えるとき",
    "p 次のどちらかのときに、変えることがあります。",
    "p 施行日：2027年1月10日",
  ]);
});

test("よくある質問は、番号の無い見出しを分け方、その下の番号の見出しを質問として、1 段下げて出す", async (t) => {
  const { page } = setup(t);
  const wide = `コードが届かないとき


1. メールが届きません

・迷惑メールを見てください。


2. 進めません。どうすればよいですか

次の順に試してください。


退会


3. 退会したいです

消えるもの

・会員情報


そのほか

施設に聞いてください。`;
  const expected = [
    "h2 コードが届かないとき",
    "h3 1. メールが届きません",
    "li ・迷惑メールを見てください。",
    "h3 2. 進めません。どうすればよいですか",
    "p 次の順に試してください。",
    "h2 退会",
    "h3 3. 退会したいです",
    "h4 消えるもの",
    "li ・会員情報",
    "h2 そのほか",
    "p 施設に聞いてください。",
  ];
  assert.deepEqual(outline(await page({ terms: wide })), expected);
  // 空行を 1 行しか空けていなくても、質問の分け方は見出しになる（番号の無い見出しだけは、小見出しに下がる）
  const narrow = outline(await page({ terms: wide.replace(/\n{3}/g, "\n\n") }));
  assert.deepEqual(narrow, expected.with(9, "h4 そのほか"));
});

test("番号の行は、上と下が空いていて「。」で終わらないときだけ見出しになり、ほかは一覧になる", async (t) => {
  const { page } = setup(t);
  for (const [text, expected] of [
    ["前の文です。\n\n1. 見出し\n\n後の文です。", ["p 前の文です。", "h2 1. 見出し", "p 後の文です。"]],
    // 手書きの目次
    ["この中身\n1. 運営者\n2. 使い道\n\n文です。", ["h2 この中身", "li 1. 運営者", "li 2. 使い道", "p 文です。"]],
    ["1. 予約する。\n\n2. 来る。\n\n以上です。", ["li 1. 予約する。", "li 2. 来る。", "p 以上です。"]],
    // 下が空いていない
    ["1. 予約する\n・コートを選ぶ\n2. 来る", ["li 1. 予約する", "li ・コートを選ぶ", "li 2. 来る"]],
    // 後に何も無い
    ["文です。\n\n1. 予約する", ["p 文です。", "li 1. 予約する"]],
    ["1.5時間まで使えます。\n２．全角の番号です。", ["p 1.5時間まで使えます。\n２．全角の番号です。"]],
  ] as const) {
    assert.deepEqual(outline(await page({ terms: text })), expected, text);
  }
  assert.deepEqual(lists(await page({ terms: "1. 予約する\n・コートを選ぶ\n2. 来る" })), ["ol 1", "ul 1", "ol 1"]);
});

test("番号の無い短い行は、上が空いていて、文や「：」の行、URL、最後の行でないときだけ見出しになる", async (t) => {
  const { page } = setup(t);
  for (const [text, expected] of [
    ["受付時間\n平日 10:00から18:00", ["h2 受付時間", "p 平日 10:00から18:00"]],
    ["文です。\n短い行\n文です。", ["p 文です。\n短い行\n文です。"]],
    ["文です。（電話でも\n受けます）\n\n文です。", ["p 文です。（電話でも\n受けます）", "p 文です。"]],
    ["この規約は、\n決まりです。", ["p この規約は、\n決まりです。"]],
    ["電話：03-0000-0000\n住所: 東京都\n\n文です。", ["p 電話：03-0000-0000\n住所: 東京都", "p 文です。"]],
    ["平日 10:00から\n\n文です。", ["p 平日 10:00から", "p 文です。"]],
    ["窓口 info@service.jp\n\n文です。", ["p 窓口 info@service.jp", "p 文です。"]],
    ["https://service.jp/a\n\n文です。", ["p https://service.jp/a", "p 文です。"]],
    ["文です。\n\n以上", ["p 文です。", "p 以上"]],
  ] as const) {
    assert.deepEqual(outline(await page({ terms: text })), expected, text);
  }
});

test("原稿の文字は、どの形の行でも、1 つ残らず同じ順でページに出る", async (t) => {
  const { page } = setup(t);
  const odd = `<b>太字</b> & "引用" 'x' &amp; &lt;\r\n\r\n・\r\n・・二重\r・ 空白\n\n\n\n\n1. \n\n2.\n3. a\n\n  4. 字下げ\n\n　・全角の字下げ
- ハイフン\n# 井げた\n第1条（適用）\n\n(1) かっこ\n\t\n①丸の番号\n\n**強調** [文字](https://service.jp/x) \`code\`\n\n\n\n見出しの後に見出し\n\n見出し\n\n終わり`;
  const spaced = [POLICY.replace(/\n+/g, "\n"), POLICY.replace(/\n/g, "\n\n\n")];
  for (const text of [odd, POLICY, `${odd}\n\n\n${POLICY}`, ...spaced]) {
    assert.equal(letters(shown(body(await page({ terms: text })))), letters(text));
  }
  // 障害情報の 3 つの欄は、書いたとおりの行で出す
  const status = { updated: "1. 今日\n\n・昼", impact: "・予約\n・受付 & 会計", next: "<i>明日</i>" };
  const fields = [...(await page({ status }, "status")).matchAll(/<dd>(.*?)<\/dd>/gs)];
  assert.deepEqual(
    fields.map(([, inner = ""]) => shown(inner)),
    Object.values(status),
  );
});

test("見出しが 4 つより多いページには、はじめの見出しの前に、押すと移れる目次が出る", async (t) => {
  const { page, output } = setup(t);
  const text = (count: number) =>
    `はじめの文です。\n\n${Array.from({ length: count }, (_, i) => `${i + 1}. 見出し${i + 1} & <b>\n\n小見出し\n・文です。`).join("\n\n\n")}`;
  assert.doesNotMatch(await page({ terms: text(4) }), /このページの内容/);
  const html = await page({ terms: text(5) });
  const toc = TOC.exec(html)?.[0] ?? "";
  const targets = [...toc.matchAll(/<a href="#([^"]+)">(.*?)<\/a>/g)].map(([, id = "", label = ""]) => [id, label]);
  assert.equal(targets.length, 5, "小見出しは入れない");
  assert.equal(new Set(targets.map(([id]) => id)).size, 5);
  for (const [i, [id, label]] of targets.entries()) {
    assert.equal(shown(label ?? ""), `${i + 1}. 見出し${i + 1} & <b>`);
    assert.ok(html.includes(`<h2 id="${id}">${label}</h2>`), id);
  }
  assert.match(html, /はじめの文です。<\/p>\s*<nav aria-labelledby="toc"><p id="toc">このページの内容<\/p>/);
  // はじめの見出しより前の小見出しは、見出しと同じに扱う。番号の見出しが無いページにも、目次が出る
  const first = TOC.exec(await page({ terms: `文です。\n\nはじめに\n・文です。\n\n\n${text(4)}` }))?.[0];
  assert.match(first ?? "", /<ul><li><a href="#s2">はじめに<\/a><\/li>/);
  const plain = TOC.exec(
    await page({ terms: "文です。\n\nあ\n文。\n\nい\n文。\n\nう\n文。\n\nえ\n文。\n\nお\n文。" }),
  )?.[0];
  assert.equal(letters(shown(plain ?? "")), "このページの内容あいうえお");
  // 分け方と質問は、どちらも目次に入れる
  const faq = TOC.exec(
    await page({ terms: "分け方\n\n1. あ\n\n文。\n\n2. い\n\n文。\n\n3. う\n\n文。\n\n4. え\n\n文。" }),
  )?.[0];
  assert.equal(letters(shown(faq ?? "")), "このページの内容分け方1.あ2.い3.う4.え");
  assert.equal((faq ?? "").split('<li class="sub">').length - 1, 4, "質問は、分け方より下げる");
  // スクリプトも、ページの中の見た目の指定も使わず、配信の決まり（CSP）は広げない
  assert.doesNotMatch(html, /<script|<style|\sstyle=|\son\w+=|javascript:/i);
  assert.match(
    readFileSync(join(output, "_headers"), "utf8"),
    /Content-Security-Policy: default-src 'none'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'\n/,
  );
});

test("本文の https の URL とメールアドレスだけを、リンクにする", async (t) => {
  const { page } = setup(t);
  const url = "https://service.jp/a?x=1&y=2#z";
  for (const [text, expected] of [
    [`詳しくは${url}。`, [url]],
    [`（${url}）`, [url]],
    [`(${url})。`, [url]],
    [`${url}をご覧ください。`, [url]],
    [`${url}(英語)です。[${url}]です。`, [url, url]],
    [`URL:${url}, ${url}.`, [url, url]],
    ["「https://service.jp/」です。", ["https://service.jp/"]],
    ["https://service.jp/a_(b)です。", ["https://service.jp/a_(b)"]],
    ["連絡先はinfo+a.b@mail.service.co.jpです。", ["info+a.b@mail.service.co.jp"]],
    ["info@service.jp. (info@service.jp)", ["info@service.jp", "info@service.jp"]],
    // 続きの文字まで宛先かもしれないので、別の宛先になる途中までのリンクにはしない
    ["info@service.co.jp-1 info@service.co.jp_a info@service.co.jp2 info@mail.service.jp-x です。", []],
    ["info@service.co.jp.1 a&info@service.co.jp です。", []],
    ["http://service.jp/ です。", []],
    ["http://service.jp/?to=https://service.jp/&m=info@service.jp です。", []],
    ["javascript:alert(1) javascript://service.jp/%0aalert(1) data:text/html,x ftp://service.jp です。", []],
    ["//service.jp www.service.jp https:// https://。 https://. です。", []],
    ["@service.jp info@service info@です。a'b@service.jp です。", []],
  ] as const) {
    const html = await page({ terms: text });
    assert.deepEqual(
      links(html),
      expected.map((target) => [target.startsWith("https:") ? target : `mailto:${target}`, target]),
      text,
    );
    assert.equal(shown(body(html)).trim(), text);
  }
  // 障害情報の欄も同じ
  const status = await page({ status: { ...CONTENT.status, next: `${url}で知らせます。` } }, "status");
  assert.ok(
    status.includes('<dd><a href="https://service.jp/a?x=1&amp;y=2#z">https://service.jp/a?x=1&amp;y=2#z</a>で'),
  );
});

test("原稿に書いた HTML は、見出し・目次・項目・リンクのどこでも、文字として出る", async (t) => {
  const { page } = setup(t);
  const tag = `<img src=x onerror="alert('1')">`;
  const text = Array.from({ length: 5 }, (_, i) => `${i + 1}. ${tag}\n\n小${tag}\n・${tag}\n\n文${tag}。`).join(
    "\n\n\n",
  );
  const html = await page({ terms: `${text}\nhttps://service.jp/"onclick="x` });
  assert.doesNotMatch(html, /<img/);
  assert.equal(shown(html).split(tag).length - 1, 5 * 4 + 5, "本文と目次");
  assert.deepEqual(links(html), [["https://service.jp/", "https://service.jp/"]]);
});

test("空欄の印が残った原稿は、公開用の組み立てと --check が、残った項目を出して止まる", async (t) => {
  const { file, output, write } = setup(t);
  const check = () =>
    spawnSync(process.execPath, ["scripts/build-guide.mjs", "--check", file, AUTH, GUIDE], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      encoding: "utf8",
    });
  write({});
  assert.equal(check().status, 0);
  const { status } = CONTENT;
  const cases: Record<string, object> = {
    name: { name: "【サービスの名前】" },
    terms: { terms: "この規約は、【運営者の名前】が決めます。" },
    privacy: { privacy: "文です。\n\n・運営者：】" },
    faq: { faq: "【" },
    support: { support: "連絡先\n【連絡先" },
    "status.updated": { status: { ...status, updated: "【日時】" } },
    "status.impact": { status: { ...status, impact: "【影響】" } },
    "status.next": { status: { ...status, next: "【次】" } },
  };
  for (const [key, content] of Object.entries(cases)) {
    write(content);
    await assert.rejects(buildGuide(file, output, false, AUTH, GUIDE), (error: Error) => {
      assert.match(error.message, /空欄/);
      const found = Object.keys(cases).filter((name) => error.message.includes(`\n${name}（`));
      assert.deepEqual(found, [key]);
      return true;
    });
  }
  // 承認の前でも、残った項目をすべて出す。同じ印は 1 回だけ
  write({ approved: false, terms: "【名前】と【住所】と【名前】", support: "【連絡先】" });
  const { status: code, stderr, stdout } = check();
  assert.notEqual(code, 0);
  assert.match(stderr, /terms（利用規約）: 【名前】 【住所】\nsupport（お問い合わせ）: 【連絡先】\n/);
  assert.equal(stdout, "");
  assert.equal(existsSync(output), false);
  // 見本の組み立ては止めない
  await buildGuide(file, output, true);
  assert.match(readFileSync(join(output, "terms.html"), "utf8"), /【名前】と【住所】と【名前】/);
  assert.equal(readdirSync(output).length, 8);
});
