// イベントのレベルと印（src/domain/event-signs.ts）。決まりは docs/booking-staff.md「イベント」。画面に出る所は test/event-*screens.test.ts
import assert from "node:assert/strict";
import { type EventSigns, signsOf } from "../src/domain/event-signs.ts";
import { decision as test } from "./decision.ts";

test("レベルと印は、レベル・印の決まった順に並べる。決めていないレベルと、付けていない印は出さない", () => {
  const none: EventSigns = { level: null, alone: false, ball: false, bib: false, shoes: false };
  const signs = (over: Partial<EventSigns>) => signsOf({ ...none, ...over });
  assert.deepEqual(signs({}), []);
  assert.deepEqual(signs({ level: "first" }), [{ id: "first", label: "はじめて歓迎" }]);
  assert.deepEqual(signs({ level: "middle" }), [{ id: "middle", label: "ふつう" }]);
  assert.deepEqual(signs({ level: "expert", shoes: true, bib: true, ball: true, alone: true }), [
    { id: "expert", label: "経験者向け" },
    { id: "alone", label: "1人でもOK" },
    { id: "ball", label: "ボールあり" },
    { id: "bib", label: "ビブスあり" },
    { id: "shoes", label: "くつを借りられる" },
  ]);
  assert.deepEqual(signs({ bib: true }), [{ id: "bib", label: "ビブスあり" }]);
});
