// 2 人に分かれたお客さんを見比べて、1 人にまとめる（docs/booking-staff.md「お客さんの画面」。決まりは src/domain/customer-merge.ts）。
// 電話番号かメールアドレスが同じ 2 人だけを受け付け、名前と連絡先は、URL・題名・ログに出さない
import { Hono } from "hono";
import {
  askedFields,
  type Choice,
  isTwin,
  mayBeTwoMembers,
  mergedBy,
  mergeEffects,
  type MergeField,
  type Pair,
  sharedEvents,
  type Twin,
  type Use,
} from "../../domain/customer-merge.ts";
import { longDate, periodParts } from "../../domain/schedule.ts";
import { visitSummary } from "../../domain/visit.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { sentValues } from "../../http/forms.ts";
import { eventLink, opened } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { whenText } from "../../http/views/whole.ts";
import { baseOf } from "./list.ts";
import { blockedBody, membersBody, mergeBody, PEOPLE } from "./merge-views.ts";

export const customerMerge = new Hono<AppEnv>();

const MERGE = "/staff/t/:id/customers/:customerId/merge/:otherId";

const STALE = "見ている間に、お客さんの情報が変わりました。いまの内容を出したので、もう一度選んでください。";
const UNPICKED = "残すほうを選んで、もう一度押してください。";

/**
 * URL の 2 人を引いて、run に進む。片方しかいないか（もうまとめてある・退会した・ほかの施設の人）、電話番号もアドレスも違えば、いるほうの
 * 人の画面へ移り、わけを出す（routes.ts の DONE_NOTICES）。どちらもいなければ 404
 */
async function withPair(c: C, o: OpenedFacility, run: (pair: Pair) => Response | Promise<Response>) {
  const [id, otherId] = [c.req.param("customerId") ?? "", c.req.param("otherId") ?? ""];
  const [first, second] = await c.var.store.customers.pair(o.tenant.id, id, otherId);
  if (!first) return c.notFound();
  const own = `${baseOf(o)}/${first.id}`;
  if (!second) return c.redirect(`${own}?done=alone`);
  return isTwin([first, second]) ? run([first, second]) : c.redirect(`${own}?done=differ`);
}

const untilText = (memberUntil: string | null) => (memberUntil === null ? "なし" : longDate(memberUntil));

/** 見比べる 1 人の、いまの中身。会員登録があるかと、来店の回数・取り消したものを除いた件数も */
function personOf(o: OpenedFacility, twin: Twin, i: number, uses: Use[]) {
  const own = uses.filter(({ customerId }) => customerId === twin.id);
  const rows: [string, string][] = [
    ["電話番号", twin.phone || "なし"],
    ["メールアドレス", twin.email ?? "なし"],
    ["メンバーの期限", untilText(twin.memberUntil)],
    ["メモ", twin.note],
    ["注意", twin.caution],
  ];
  return {
    who: PEOPLE[i] ?? "",
    name: twin.name,
    href: `${baseOf(o)}/${twin.id}`,
    summary: [
      ...(twin.owner === null ? [] : ["会員登録あり"]),
      ...visitSummary(own),
      `予約と申し込み ${own.filter(({ status }) => status !== "canceled").length} 件`,
    ],
    rows: rows.filter(([, value]) => value),
  };
}

const LABELS: Record<MergeField, string> = {
  name: "名前",
  phone: "電話番号",
  email: "メールアドレス",
  memberUntil: "メンバーの期限",
  note: "メモ",
};
const EMAIL_HINT =
  "残すアドレスの人は、2 人分の予約を見て、取り消せます。残さないアドレスの人は、見られなくなり、共有したリンクも使えなくなります。";

/** 残すほうを選ぶ欄と、選べるもの */
const fieldsOf = (pair: Pair) =>
  askedFields(pair).map(({ field, picked, choices }) => {
    const choiceOf = (value: Choice) => {
      if (value === "both") return { value, text: "両方を残す", who: "" };
      const i = value === "1" ? 0 : 1;
      const used = field === "email" && pair[i].emailUsed ? "・ネットの予約で使ったアドレス" : "";
      const text = field === "memberUntil" ? untilText(pair[i].memberUntil) : (pair[i][field] ?? "");
      return { value, text, who: `${PEOPLE[i]}${used}` };
    };
    const hint = field === "email" ? EMAIL_HINT : undefined;
    return { id: field, label: LABELS[field], hint, picked, choices: choices.map(choiceOf) };
  });

/** 画面に出した 2 人の内容。見ている間に変わっていないかを、まとめるときに確かめる。会員は、番号でなく、会員かどうかだけを画面に渡す */
const seenOf = (pair: Pair) =>
  JSON.stringify(
    pair.map(({ name, phone, email, memberUntil, note, caution, owner }) => {
      const isMember = owner !== null;
      return [name, phone, email, memberUntil, note, caution, isMember];
    }),
  );

/** 別の会員のものかもしれない 2 人のうち、スタッフがアドレスを入れただけの人。先に、そのアドレスを消してもらう */
const typedOf = (o: OpenedFacility, pair: Pair) =>
  pair.flatMap(({ id, email, owner }, i) =>
    owner === null && email !== null ? [{ who: PEOPLE[i] ?? "", email, href: `${baseOf(o)}/${id}/edit` }] : [],
  );

/** 2 人とも申し込んでいるイベントと、名簿のその申し込みへのリンク */
const eventsOf = (o: OpenedFacility, pair: Pair, shared: ReturnType<typeof sharedEvents>) =>
  shared.map(({ event, eventId, startAt, endAt, entries }) => ({
    name: event,
    when: whenText(periodParts({ startAt, endAt })),
    links: entries.map((entry, i) => ({
      href: `${eventLink(o, eventId)}#e-${entry}`,
      label: `${PEOPLE[i]}（${pair[i]?.name} 様）の申し込みを見る`,
    })),
  }));

/**
 * 2 人を見比べる画面。まとめられない 2 人なら、わけと、先にすること（アドレスを消すことと、申し込みを取り消すことがあれば、両方）。
 * 送られたとき（POST）に出すのは、まとめなかったときだけなので、400
 */
async function mergePage(c: C, o: OpenedFacility, pair: Pair, notice: string | null = null) {
  const [a, b] = pair;
  const back = `${baseOf(o)}/${a.id}`;
  const show = (body: ReturnType<typeof mergeBody>, wide = false) =>
    render(c, "お客さんをまとめる", body, {
      frame: tenantFrame(c, o),
      wide,
      status: c.req.method === "POST" ? 400 : 200,
    });
  const isRefused = mayBeTwoMembers(pair);
  const typed = isRefused ? typedOf(o, pair) : [];
  if (isRefused && !typed.length) return show(membersBody(back));
  const uses = await c.var.store.customers.usesOf(o.tenant.id, pair);
  const shared = sharedEvents(pair, uses);
  if (typed.length || shared.length) {
    const isMissed = shared.some((one) => one.isMissed);
    return show(blockedBody({ typed, events: eventsOf(o, pair, shared), isMissed, back }));
  }
  return show(
    mergeBody({
      notice,
      people: pair.map((twin, i) => personOf(o, twin, i, uses)),
      action: `${back}/merge/${b.id}`,
      seen: seenOf(pair),
      fields: fieldsOf(pair),
      effects: mergeEffects(pair),
      back,
    }),
    true,
  );
}

customerMerge.get(
  MERGE,
  opened((c, o) => withPair(c, o, (pair) => mergePage(c, o, pair))),
);

customerMerge.post(
  MERGE,
  opened((c, o) =>
    withPair(c, o, async (pair) => {
      const sent = await sentValues(c);
      if (sent["seen"] !== seenOf(pair)) return mergePage(c, o, pair, STALE);
      const merged = mergedBy(pair, sent);
      if (!merged) return mergePage(c, o, pair, UNPICKED);
      if (await c.var.store.customers.merge(o.tenant.id, merged, staffActor(c, o)))
        return c.redirect(`${baseOf(o)}/${merged.kept.id}?done=merged`);
      // 別の会員のものかもしれない 2 人か、同じイベントに申し込んでいるか、確かめた後に、ほかで変わった
      return withPair(c, o, (latest) => mergePage(c, o, latest, STALE));
    }),
  ),
);
