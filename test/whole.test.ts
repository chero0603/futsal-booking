// 文の中の、途中で折らないもの（src/http/views/whole.ts の keepWhole）。画面を出すときに通ることは test/views.test.ts、画面で折れないことは
// e2e の fits（e2e/facility.mjs）が確かめる
import assert from "node:assert/strict";
import { test } from "node:test";
import { html, raw } from "hono/html";
import { keepWhole } from "../src/http/views/whole.ts";

const kept = (body: string) => String(keepWhole(raw(body)));
/** 囲んだもの */
const wholes = (body: string) => [...kept(body).matchAll(/<w-one>(.*?)<\/w-one>/g)].map(([, text]) => text);
/** 囲む印を外したもの。元の画面に戻る */
const unmarked = (body: string) => kept(body).replace(/<\/?w-(one|run)>/g, "");

test("日付（曜日も）・時刻とその範囲・電話番号・数と単位を、まとめて囲む", () => {
  for (const [text, ...expected] of [
    ["2026年11月23日（月・祝） 19:00〜21:00", "2026年", "11月23日（月・祝）", "19:00〜21:00"],
    ["12月20日（日）〜1月2日（土）の分", "12月20日（日）", "1月2日（土）"],
    ["23:00〜翌1:00、翌2:30〜", "23:00〜翌1:00", "翌2:30〜"],
    ["お問い合わせは 03-0000-0000 か 0120-000-000 へ", "03-0000-0000", "0120-000-000"],
    ["料金は 1,234,000円（一般 1,500円）", "1,234,000円", "1,500円"],
    ["参加 12 / 15人・残り 3人・待ち 2 組", "12 / 15人", "3人", "2 組"],
    ["前の週より -3 件、+12.5 時間、7〜10 日", "-3 件", "+12.5 時間", "7〜10 日"],
    ["あと 2 回、5分以内に、2 か月で 50%", "2 回", "5分以内", "2 か月", "50%"],
  ] as const)
    assert.deepEqual(wholes(`<p>${text}</p>`), expected, text);
});

test("文は、まるごと 1 つに囲み、中身を変えない。囲むものの無い文は、そのまま返す", () => {
  assert.equal(
    kept("<p>あと 3人で開催<br>受付中</p>"),
    "<p><w-run>あと <w-one>3人</w-one>で開催</w-run><br>受付中</p>",
  );
  // 数にしては長すぎる並びも、途中からは囲まない
  for (const text of ["受付中", "東京都1-2-3", "Aコート", "10-20-30", "1114 2236", "09000000001", "1234567890123円"])
    assert.equal(kept(`<p>${text}</p>`), `<p>${text}</p>`);
});

test("タグの中、欄・スクリプト・見た目・図の中、URL の番号は変えない", () => {
  for (const body of [
    '<a href="/x?date=12月25日" aria-label="12月25日（金） 19:00〜21:00、3人">空き</a>',
    "<textarea>\n3人\n19:00〜21:00</textarea>",
    '<select><option value="1">1人</option><option>2人</option></select>',
    '<script type="application/json">{"a":"3人"}</script>',
    "<style>.a::after{content:'3人'}</style>",
    '<svg viewBox="0 0 24 24"><title>3人</title><path d="M3 3"/></svg>',
    "<p>https://example.com/i/5f429049-4dc1-42d0-0181-8021-7041</p>",
    "<p>https://example.com/i/0181-8021-7041-830aa</p>",
  ])
    assert.equal(kept(body), body);
  // 欄の後の文は、囲む
  assert.deepEqual(wholes("<textarea>1人</textarea><p>2人</p><textarea>3人</textarea>4人"), ["2人", "4人"]);
});

test("済んだエスケープを崩さず、足すのは決まった印だけ", async () => {
  const hostile = `"<b>3人</b><script>12月25日</script>&lt;w-one&gt;'`;
  const body = String(await html`<p title="${hostile}">${hostile}</p><textarea>${hostile}</textarea>`);
  assert.equal(unmarked(body), body);
  assert.deepEqual(wholes(body), ["3人", "12月25日"]);
  assert.deepEqual(
    [...new Set([...kept(body).matchAll(/<[^>]*>/g)].map(([tag]) => tag.replace(/ title="[^"]*"/, "")))].toSorted(),
    ["</p>", "</textarea>", "</w-one>", "</w-run>", "<p>", "<textarea>", "<w-one>", "<w-run>"],
  );
});

test("長い文でも、すぐ終わる（文字数の 2 乗の時間にならない）", () => {
  const long = 200_000;
  for (const part of ["1", "1,", "1.", "1:", "1:1", "1月", "1〜", "0-", "0-0-", "翌", "+", "1 / ", "<br>", "1人"]) {
    const body = part.repeat(Math.ceil(long / part.length));
    const start = performance.now();
    assert.equal(unmarked(body), body);
    const took = performance.now() - start;
    assert.ok(took < 2000, `「${part}」のくり返しに ${Math.round(took)} ミリ秒`);
  }
});
