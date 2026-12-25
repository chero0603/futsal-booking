// カレンダーに入れる予定（src/domain/calendar-file.ts。docs/booking.md「カレンダーと共有」）。カレンダーのファイルは RFC 5545 のとおりに
// 書く。画面は test/share-screens.test.ts で確かめる
import assert from "node:assert/strict";
import { z } from "zod";
import {
  type CalendarEvent,
  calendarFile,
  courtEvent,
  entryEvent,
  googleCalendarUrl,
  phoneEvent,
} from "../src/domain/calendar-file.ts";
import { at, FRIDAY, h, TODAY } from "./courts.ts";
import { decision as test } from "./decision.ts";
import { shaped } from "./helpers.ts";

const NOW = at(TODAY, h(14, 30));
const EVENT: CalendarEvent = {
  id: "b1",
  title: "フットサル うみ・Aコート",
  place: "うみ 港町1-2-3",
  note: "コート：Aコート",
  startAt: at(FRIDAY, h(19)),
  endAt: at(FRIDAY, h(21)),
};
const file = (over: Partial<CalendarEvent> = {}) => shaped(z.string(), calendarFile({ ...EVENT, ...over }, NOW));
/** 折った行をつないだ、値（RFC 5545 の 3.1。改行と、続きの行のはじめの空白を除く） */
const valueOf = (text: string, name: string) =>
  text
    .replaceAll("\r\n ", "")
    .split("\r\n")
    .find((line) => line.startsWith(`${name}:`))
    ?.slice(name.length + 1);

test("コートの予約は、施設とコートを題名に、施設と住所を場所に、コートと行き方を説明にする。ほかのことは入れない", () => {
  const booking = {
    id: "b1",
    facility: "うみ",
    court: "Aコート",
    address: "港町1-2-3",
    access: "港町駅から歩いて6分",
    startAt: EVENT.startAt,
    endAt: EVENT.endAt,
    name: "山田 太郎",
    teamName: "みなとFC",
    code: "12345678",
    price: 16000,
  };
  assert.deepEqual(courtEvent(booking), {
    id: "b1",
    title: "フットサル うみ・Aコート",
    place: "うみ 港町1-2-3",
    note: "コート：Aコート\n行き方：港町駅から歩いて6分",
    startAt: EVENT.startAt,
    endAt: EVENT.endAt,
  });
  const { place, note } = courtEvent({ ...booking, address: "", access: "" });
  assert.deepEqual([place, note], ["うみ", "コート：Aコート"], "住所と行き方を決めていない施設");
});

test("イベントの申し込みは、施設とイベントを題名に、イベントと、使うすべてのコートと、行き方を説明にする。人数も入れない", () => {
  const entry = {
    id: "n1",
    facility: "うみ",
    event: "エンジョイ個サル",
    courts: ["Aコート", "Bコート"],
    address: "港町1-2-3",
    access: "港町駅から歩いて6分",
    startAt: EVENT.startAt,
    endAt: EVENT.endAt,
    what: "エンジョイ個サル（2人）",
    people: 2,
    name: "山田 太郎",
    code: "12345678",
    price: 3000,
  };
  assert.deepEqual(entryEvent(entry), {
    id: "n1",
    title: "フットサル うみ・エンジョイ個サル",
    place: "うみ 港町1-2-3",
    note: "イベント：エンジョイ個サル\nコート：Aコート・Bコート\n行き方：港町駅から歩いて6分",
    startAt: EVENT.startAt,
    endAt: EVENT.endAt,
  });
  const { note } = entryEvent({ ...entry, courts: ["Bコート"], access: "" });
  assert.equal(note, "イベント：エンジョイ個サル\nコート：Bコート", "行き方を決めていない施設");
});

test("カレンダーのファイルは、行の終わりを CRLF にし、時刻を世界時で書く", () => {
  assert.equal(
    file(),
    [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "PRODID:-//futsal-booking//JA",
      "BEGIN:VEVENT",
      "UID:b1",
      "DTSTAMP:20261223T053000Z",
      "DTSTART:20261225T100000Z",
      "DTEND:20261225T120000Z",
      "SUMMARY:フットサル うみ・Aコート",
      "LOCATION:うみ 港町1-2-3",
      "DESCRIPTION:コート：Aコート",
      "END:VEVENT",
      "END:VCALENDAR",
      "",
    ].join("\r\n"),
  );
});

test("区切りに使う文字（\\ , ;）と改行は、値の中では、文字として書く", () => {
  const text = file({ title: "A\\B, C; D", place: "1,2,3", note: "上\n中\n下" });
  assert.equal(valueOf(text, "SUMMARY"), "A\\\\B\\, C\\; D");
  assert.equal(valueOf(text, "LOCATION"), "1\\,2\\,3");
  assert.equal(valueOf(text, "DESCRIPTION"), "上\\n中\\n下");
});

test("1 行は 75 バイトまで。長い行は折り、続きは空白 1 つで始める。文字の途中では切らない", () => {
  const bytes = (line: string) => new TextEncoder().encode(line).length;
  /** SUMMARY の行（折ったもの） */
  const lines = (title: string) => {
    const all = file({ title }).split("\r\n");
    return all.slice(
      all.findIndex((line) => line.startsWith("SUMMARY:")),
      all.findIndex((line) => line.startsWith("LOCATION:")),
    );
  };
  // 「SUMMARY:」が 8 バイト。ちょうど 75 バイトなら折らない
  assert.deepEqual(lines("a".repeat(67)), [`SUMMARY:${"a".repeat(67)}`]);
  assert.deepEqual(lines("a".repeat(68)), [`SUMMARY:${"a".repeat(67)}`, " a"]);
  assert.deepEqual(lines("a".repeat(67 + 74 + 1)), [`SUMMARY:${"a".repeat(67)}`, ` ${"a".repeat(74)}`, " a"]);
  // 日本語は 1 文字 3 バイト、絵文字は 4 バイト
  for (const char of ["海", "⚽", "🥅"]) {
    const title = char.repeat(60);
    const folded = lines(title);
    assert.ok(folded.length > 1);
    for (const line of folded) assert.ok(bytes(line) <= 75, line);
    for (const line of folded.slice(0, -1)) assert.ok(bytes(line) + bytes(char) > 75, "詰められるだけ詰める");
    assert.equal(valueOf(file({ title }), "SUMMARY"), title);
  }
});

test("アプリがスマホのカレンダーに入れるのは、題名・日時・場所・説明だけ。予約の番号も渡さない", () => {
  assert.deepEqual(phoneEvent(EVENT), {
    title: "フットサル うみ・Aコート",
    place: "うみ 港町1-2-3",
    note: "コート：Aコート",
    startAt: at(FRIDAY, h(19)),
    endAt: at(FRIDAY, h(21)),
  });
});

test("Google カレンダーのリンクには、題名・日時・場所・説明だけが入る。予約の番号も入れない", () => {
  const link = googleCalendarUrl({ ...EVENT, note: "コート：Aコート\n行き方：駅 & 港" });
  assert.match(link, /^https:\/\/calendar\.google\.com\/calendar\/render\?/);
  const url = new URL(link);
  assert.deepEqual(
    [...url.searchParams],
    [
      ["action", "TEMPLATE"],
      ["text", "フットサル うみ・Aコート"],
      ["dates", "20261225T100000Z/20261225T120000Z"],
      ["location", "うみ 港町1-2-3"],
      ["details", "コート：Aコート\n行き方：駅 & 港"],
    ],
  );
});
