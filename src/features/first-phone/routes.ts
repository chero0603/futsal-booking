// 名簿から移ってきた、電話番号の無い人に、本人の番号を入れてもらう画面（docs/rules.md「会員登録の流れ」）。ここへ移す所は
// src/http/first-phone.ts。入れた番号は、施設の自分の行にだけ入り、マイページの番号は変えない
import { Hono } from "hono";
import { z } from "zod";
import { maskEmail } from "../../domain/email.ts";
import { visitorActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { type Facility, onFacility, type Visitor, visitorOf } from "../../http/facility.ts";
import type { Filled } from "../../http/views/fields.ts";
import { firstPhonePath, isOwnPage } from "../../http/first-phone.ts";
import { checkForm, customerPhone } from "../../http/forms.ts";
import { isOtherVisitor, markOf, moveOn, reopen, switchedVisitorNotice } from "../../http/opened-by.ts";
import { render } from "../../http/render.ts";
import { nextOf, RESERVATIONS, withNext } from "../../http/session.ts";
import { firstPhoneBody } from "./views.ts";

export const firstPhone = new Hono<AppEnv>();

const PATH = "/f/:slug/phone";
const MYPAGE = "/mypage";
/** 済んだ後に進む画面。マイページは、会員だけ */
function nextFor(c: C, { userId }: Visitor) {
  const own = c.req.query("next") ?? "";
  const isOwn = isOwnPage(own) && (userId !== null || !own.startsWith(MYPAGE));
  return nextOf(c) ?? (isOwn ? own : userId === null ? RESERVATIONS : MYPAGE);
}
/** 本人を確かめる画面。予約の一覧の中の画面には、確かめた後に戻れないので、一覧に戻る */
const loginFor = (c: C) =>
  withNext("/login", nextOf(c) ?? (c.req.query("next")?.startsWith(RESERVATIONS) ? RESERVATIONS : null));

/** 開いた施設の、番号の無い自分の行（row）と、済んだ後に進む画面 */
type Opened = {
  facility: Facility;
  who: Visitor;
  row: NonNullable<Awaited<ReturnType<C["var"]["store"]["firstPhones"]["find"]>>>;
  next: string;
};
/** 番号を聞く人にだけ、run の画面を出す。もう番号がある（スタッフが先に入れたときも）か、名簿にいなければ、行き先へ進む */
const onAsked = (run: (c: C, o: Opened) => Promise<Response>) =>
  onFacility(async (c, facility) => {
    const who = await visitorOf(c);
    if (!who) return c.redirect(loginFor(c));
    const next = nextFor(c, who);
    if (c.req.method === "POST" && (await isOtherVisitor(c, who))) return reopen(c, firstPhonePath(facility, next));
    const row = await c.var.store.firstPhones.find(facility.tenantId, who);
    return row ? run(c, { facility, who, row, next }) : moveOn(c, next);
  });

async function page(c: C, { facility, who, row, next }: Opened, filled: Filled) {
  const body = firstPhoneBody({
    ...filled,
    facility: { name: facility.name, path: facility.path },
    email: who.email && maskEmail(who.email),
    guest: who.userId === null ? { change: loginFor(c) } : null,
    mark: await markOf(c, who),
    switched: await switchedVisitorNotice(c, who),
    action: firstPhonePath(facility, next),
    skip: row.skipped ? null : withNext(`${facility.path}/phone/skip`, next),
  });
  return render(c, "電話番号の登録", body, { form: true, status: filled.errors.length ? 400 : 200 });
}

firstPhone.get(
  PATH,
  onAsked(async (c, o) => {
    const phone = o.who.phone ?? (await c.var.store.ownBookings.contact(o.who))?.phone ?? "";
    return page(c, o, { values: { phone }, errors: [] });
  }),
);

const phoneForm = z.object({ phone: customerPhone });
firstPhone.post(
  PATH,
  onAsked(async (c, o) => {
    const { who, row, next } = o;
    const v = await checkForm(c, phoneForm);
    if (!v.ok) return page(c, o, { values: v.sent, errors: v.errors });
    await c.var.store.firstPhones.add(row.id, who, v.data.phone, visitorActor(c, who.userId));
    return c.redirect(next);
  }),
);

firstPhone.post(
  `${PATH}/skip`,
  onAsked(async (c, { who, row, next }) => {
    await c.var.store.firstPhones.skip(row.id, who);
    return c.redirect(next);
  }),
);
