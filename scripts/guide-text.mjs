// 案内の原稿の文（プレーンテキスト）を、見出し・目次・箇条書き・段落・リンクの HTML にする。
// 書き方の決まりは docs/public-guide.md。取り違えても文が読めるように、番号と「・」も含めて、原稿の文字は消さずにそのまま出す
import { html } from "hono/html";

const step = /^\d+\. +\S/;
// 2 つ目の選択肢は、https でないアドレスを丸ごと読み飛ばすため（中にある https や @ から後ろだけをリンクにしない）。
// メールアドレスは、前か後ろに続きの文字があれば、途中までの別の宛先にならないように、リンクにしない
const address =
  /(?<web>https:\/\/[\w.~:/?#[\]@!$&'()*+,;=%-]+)|[a-z][a-z0-9+.-]*:\/\/[\w.~:/?#[\]@!$&'()*+,;=%-]+|(?<![\w.+%&'-])(?<mail>\w[\w.+-]*@(?:[a-z0-9-]+\.)+[a-z]{2,})(?!\.?[\w-])/gi;

/** URL の後ろに続けて書いた文の記号を除く。「)」と「]」は、URL の中で開いていれば残す */
function trimUrl(value) {
  const count = (mark) => value.split(mark).length;
  const extra =
    /[.,:;!?'([]$/.test(value) ||
    (value.endsWith(")") && count(")") > count("(")) ||
    (value.endsWith("]") && count("]") > count("["));
  return extra ? trimUrl(value.slice(0, -1)) : value;
}

/** 文の中の https の URL とメールアドレスを、リンクにする */
export function linkify(text) {
  const parts = [];
  let end = 0;
  for (const { index, groups } of text.matchAll(address)) {
    const label = groups.web ? trimUrl(groups.web) : groups.mail;
    const href = groups.web ? label : `mailto:${label}`;
    if (!label || !URL.canParse(href)) continue;
    parts.push(text.slice(end, index), html`<a href="${href}">${label}</a>`);
    end = index + label.length;
  }
  return [...parts, text.slice(end)];
}

/** 空でない行と、その上の空行の数。先頭の行は、上が十分に空いているものとして扱う */
function readLines(text) {
  const lines = [];
  let gap = 2;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim()) lines.push({ line, gap });
    gap = line.trim() ? 0 : gap + 1;
  }
  return lines;
}

/** 見出しの種類。見出しでない行は undefined */
function headingKind(lines, index) {
  const { line, gap } = lines[index];
  const next = lines[index + 1];
  if (!next || gap === 0 || /^・|。\s*$/.test(line) || linkify(line).length > 1) return undefined;
  if (step.test(line)) return next.gap > 0 ? "numbered" : undefined;
  if (/[。：:]|、\s*$/.test(line)) return undefined;
  // すぐ下が番号の見出しなら、空行の数によらず、その番号の見出しをまとめる見出しにする
  return gap > 1 || headingKind(lines, index + 1) === "numbered" ? "plain" : "small";
}

/** 行を、見出し（level と、目次に入れるか）・項目の一覧・段落にまとめる */
function readBlocks(text) {
  const lines = readLines(text);
  const blocks = [];
  // いまいる見出しの段（1 はページの題名）と、番号の見出しを出す段
  let section = 1;
  let numbered = 2;
  for (const [index, { line, gap }] of lines.entries()) {
    const kind = headingKind(lines, index);
    const last = blocks.at(-1);
    if (kind) {
      if (kind === "plain") numbered = headingKind(lines, index + 1) === "numbered" ? 3 : 2;
      const level = { plain: 2, numbered, small: section + 1 }[kind];
      if (kind !== "small") section = level;
      blocks.push({ line, level, listed: kind !== "small" || level === 2 });
      continue;
    }
    const list = line.startsWith("・") ? "ul" : step.test(line) && "ol";
    if (list && last?.list === list) last.items.push(line);
    else if (list) blocks.push({ list, items: [line] });
    // 項目のすぐ下に URL だけを書いた行は、その項目の続き
    else if (gap === 0 && last?.list && line.startsWith("https://")) last.items.push(`${last.items.pop()}\n${line}`);
    else if (gap === 0 && last?.text) last.text += `\n${line}`;
    else blocks.push({ text: line });
  }
  return blocks;
}

function renderBlock({ line, level, id, list, items, text }) {
  if (level) return html`<h${level} id="${id}">${line}</h${level}>\n`;
  // list-style を消した一覧は、role が無いと Safari の読み上げで一覧と伝わらない
  if (list) return html`<${list} role="list">${items.map((item) => html`<li>${linkify(item)}</li>`)}</${list}>\n`;
  return html`<p>${linkify(text)}</p>\n`;
}

/** 原稿の 1 ページ分の文を、本文の HTML にする */
export function renderText(text) {
  const blocks = readBlocks(text).map((block, index) => ({ ...block, id: `s${index + 1}` }));
  const listed = blocks.filter((block) => block.listed);
  const start = listed.length > 4 ? blocks.indexOf(listed[0]) : 0;
  const toc = html`<nav aria-labelledby="toc"><p id="toc">このページの内容</p><ul>${listed.map(
    ({ id, line, level }) => html`<li${level > 2 ? html` class="sub"` : ""}><a href="#${id}">${line}</a></li>`,
  )}</ul></nav>\n`;
  return [blocks.slice(0, start).map(renderBlock), listed.length > 4 ? toc : "", blocks.slice(start).map(renderBlock)];
}
