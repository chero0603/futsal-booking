// 見た目の決まり（Issue #20）: 色・角丸・文字の大きさ・余白は、CSS の先頭の変数だけで決める
import assert from "node:assert/strict";
import { test } from "node:test";
import { CSS } from "../src/http/views/css.ts";

const end = CSS.indexOf("}");
const variables = CSS.slice(0, end);
/** 変数の定義より下の、宣言（名前と値）の一覧 */
const declarations = [...CSS.slice(end + 1).matchAll(/([a-z-]+):([^;{}]+)(?=[;}])/g)].map(
  ([, name = "", value = ""]) => ({
    name,
    value: value.replace(/"[^"]*"/g, "").trim(),
  }),
);
/** 変数・0・割合・計算と、長さではない語のほか（値を直接書いた所）を取り出す */
const direct = (value: string, words: RegExp) =>
  value
    .replace(/var\(--[a-z0-9-]+\)/g, "")
    .replace(/calc\(|[)(,]/g, " ")
    .split(/\s+/)
    .filter((v) => v && !words.test(v));

test("先頭は変数の定義で、色はそこにだけ書く", () => {
  assert.ok(CSS.startsWith(":root{"));
  assert.match(variables, /--ink:#/);
  const names = "white|black|gr[ae]y|silver|red|blue|green|yellow|orange|purple|pink|brown|navy|teal|gold";
  for (const { name, value } of declarations) {
    assert.doesNotMatch(
      value,
      /#[0-9a-f]{3,8}\b|\b(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i,
      `${name}: ${value}`,
    );
    assert.doesNotMatch(value, new RegExp(`\\b(${names})\\b`, "i"), `${name}: ${value}`);
  }
});

/** 色の付いた変数を書けるのは、各社が色を決めているボタン（--social-…）だけ */
const SOCIAL = /--social-[a-z-]+:[^;]*/g;

test("いまの色は、LINE・Google のボタンのほかは、白・黒・灰色だけにする", () => {
  const colors = [...variables.replace(SOCIAL, "").matchAll(/#([0-9a-f]+)\b/gi)].map((m) => m[1] ?? "");
  assert.ok(colors.length >= 5);
  for (const color of colors) {
    const parts = color.match(color.length === 3 ? /./g : /../g);
    assert.equal(new Set(parts).size, 1, `#${color}`);
  }
});

test("LINE・Google のボタンの色の変数は、そのボタンの見た目だけで使う", () => {
  for (const [, selector = "", body = ""] of CSS.slice(end + 1).matchAll(/([^{}]+)\{([^{}]*)\}/g))
    if (body.includes("var(--social-"))
      assert.match(selector, /^\s*(\.social[a-z-]*(:[a-z-]+| |\.social[a-z-]*|img)*,?)+$/);
});

test("文字の大きさ・角丸・余白は、変数で書く", () => {
  const kinds: [RegExp, RegExp][] = [
    [/^font-size$/, /^inherit$/],
    [/radius$/, /^(0|50%|inherit)$/],
    [/^(margin|padding|gap|row-gap|column-gap)(-|$)/, /^(0|auto|\*-1)$/],
  ];
  for (const [property, allowed] of kinds) {
    const found = declarations.filter(({ name }) => property.test(name));
    assert.ok(found.length > 0, String(property));
    for (const { name, value } of found) assert.deepEqual(direct(value, allowed), [], `${name}: ${value}`);
  }
});

test("使う変数は、すべて定義してある", () => {
  const defined = new Set([...variables.matchAll(/(--[a-z0-9-]+):/g)].map((m) => m[1]));
  const used = new Set([...CSS.matchAll(/var\((--[a-z0-9-]+)\)/g)].map((m) => m[1]));
  assert.deepEqual(
    [...used].filter((name) => !defined.has(name)),
    [],
  );
  assert.deepEqual(
    [...defined].filter((name) => !used.has(name)),
    [],
    "使っていない変数は消す",
  );
});
