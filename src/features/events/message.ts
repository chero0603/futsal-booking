// 施設が、イベントに申し込んだ人に、まとめて連絡する（docs/booking-staff.md「イベント」）。書く・確かめる・送るの順に進む。書いた文は、送信待ちの
// メールのほかには残さない
import { Hono } from "hono";
import { z } from "zod";
import { eventMessageMail } from "../../domain/booking-mail.ts";
import { clock } from "../../domain/court-rate.ts";
import { countsText } from "../../domain/entry.ts";
import {
  audienceOf,
  isOpenTomorrow,
  MAX_BODY,
  MAX_DAILY,
  MAX_SUBJECT,
  messageSeenOf,
  sentText,
  sinceOf,
} from "../../domain/event-message.ts";
import { canChange } from "../../domain/event-status.ts";
import { dateOf, minutesOf } from "../../domain/jst.ts";
import { periodParts } from "../../domain/schedule.ts";
import { isManager } from "../../domain/tenant.ts";
import { formatJst } from "../../domain/ua.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import type { Event } from "../../http/events.ts";
import type { FieldError } from "../../http/fields.ts";
import { checkValues, line, paragraph, sentValues } from "../../http/forms.ts";
import { eventLink, onStaffEvent } from "../../http/ledger.ts";
import { render } from "../../http/render.ts";
import { type OpenedFacility, tenantFrame } from "../../http/staff.ts";
import { whenText } from "../../http/views/whole.ts";
import { checkBody, sentBody, writeBody } from "./message-views.ts";
import { phoneLink } from "./views.ts";

export const eventMessage = new Hono<AppEnv>();
const MESSAGE = "/staff/t/:id/events/:eventId/message";
/** 申し込んだ人に連絡する画面 */
export const messagePath = (o: OpenedFacility, { id }: Pick<Event, "id">) => `${eventLink(o, id)}/message`;

/** メールにリンクは入れない（domain/mail.ts の framed）。黙って消すと、役に立たない文が届くので、書いた人に直してもらう */
const NO_LINK = "リンク（URL）は入れられません。行き方などは、言葉で書いてください。";
const hasNoLink = (v: string) => !v.includes("://");
const FORM = z.object({
  subject: line("件名", MAX_SUBJECT).refine(hasNoLink, NO_LINK),
  body: paragraph("本文", MAX_BODY).pipe(z.string().min(1, "本文を入力してください。").refine(hasNoLink, NO_LINK)),
});

/**
 * いま届く人の数と、届かない人と、今日の回数。申し込んでいる人の印（entrants）を先に読むので、この間に申し込みが変わると、見せた人より印の方が
 * 古くなり、送るときに見せ直しになる
 */
async function readNow(c: C, o: OpenedFacility, event: Event, now: Date) {
  const { entries, eventMessages } = c.var.store;
  const mark = await eventMessages.mark(o.tenant.id, event.id, sinceOf(now));
  const audience = audienceOf(await entries.ofEvent(o.tenant.id, event.id));
  return { ...(mark ?? { entrants: "", total: 0, today: 0, last: null }), ...audience };
}
type Now = Awaited<ReturnType<typeof readNow>>;

/** 今日送った回数の文。まだ送っていなければ空 */
const todayText = ({ today, last }: Pick<Now, "today" | "last">) =>
  today && last ? `今日は ${today} 回送りました（最後は ${clock(Math.floor(minutesOf(dateOf(last), last)))}）。` : "";

const CALL = "急ぐときは、イベントの画面の名簿にある電話番号へ、かけてください。";
/** 送れないわけと、送れるようにする画面（無いか、使えない役割なら null）。送れるなら null */
function refusal(o: OpenedFacility, event: Event, { mailed, unmailed, today }: Now) {
  const only = (line: string) => ({ lines: [line], settings: null });
  if (!mailed)
    return only(
      unmailed.length ? "メールが届く人は、いません。電話で知らせてください。" : "申し込んでいる人が、いません。",
    );
  if (!o.facility.phone) {
    const why = `施設の電話番号が、まだ登録されていないので、送れません。お客さんの問い合わせ先として、メールに入れるためです。${CALL}`;
    return isManager(o.role)
      ? { lines: [why], settings: `/staff/t/${o.tenant.id}/settings` }
      : { lines: [why, "代表者か管理者に、登録を頼んでください。"], settings: null };
  }
  if (today < MAX_DAILY) return null;
  const tomorrow = isOpenTomorrow(event, new Date()) ? "明日また送れます。" : "";
  return only(`今日は、もう ${MAX_DAILY} 回送りました。${tomorrow}${CALL}`);
}

const frame = (c: C, o: OpenedFacility) => ({ frame: tenantFrame(c, o) });
/** 電話で知らせる人。2 件を持つ人は、人数を並べる */
const callsOf = (o: OpenedFacility, event: Event, { unmailed }: Pick<Now, "unmailed">) =>
  unmailed.map(({ name, phone, counts }) => ({
    name,
    phone: phoneLink(phone),
    people: counts.map((each) => countsText(event, o.facility.kinds, each)).join("、"),
  }));

/** 書く画面。values は、書いてあった文 */
function writePage(
  c: C,
  o: OpenedFacility,
  event: Event,
  v: Now,
  {
    values = {},
    errors = [],
    status = 200,
  }: { values?: Record<string, string>; errors?: FieldError[]; status?: 200 | 400 } = {},
) {
  const refused = refusal(o, event, v);
  const lines = [
    `申し込んだ ${v.mailed}人に、メールで送ります。いっしょに来る人と、キャンセル待ちの人と、この後で申し込む人には、届きません。`,
    "施設・イベント・日時・電話番号は、自動で入ります。",
    v.today ? `${todayText(v)}あと ${MAX_DAILY - v.today} 回送れます。` : `1 日に ${MAX_DAILY} 回まで送れます。`,
  ];
  const body = writeBody({
    event: event.name,
    when: whenText(periodParts(event)),
    lines: refused?.lines ?? lines,
    settings: refused?.settings ?? null,
    form: refused ? null : { action: messagePath(o, event), values, errors },
    calls: callsOf(o, event, v),
    back: eventLink(o, event.id),
  });
  return render(c, "申し込んだ人に連絡する", body, { ...frame(c, o), status });
}

const CHANGED =
  "見ている間に、申し込みかイベントの内容が変わったか、ほかの人が連絡を送りました。確かめて、もう一度押してください。";
/** 送る前に確かめる画面。isChanged は、見せたものから変わったので、出し直すか */
async function checkPage(
  c: C,
  o: OpenedFacility,
  event: Event,
  v: Now,
  {
    written,
    mail,
    isChanged,
  }: {
    written: { subject: string; body: string };
    mail: { subject: string; text: string };
    isChanged: boolean;
  },
) {
  const isSpaced = !mail.subject.includes(written.subject) || !mail.text.includes(written.body);
  // 日付が変わる前にほかの人が送ったときは、今日の回数に出ない
  const before = isChanged && v.last ? `最後に送ったのは、${formatJst(v.last)} です。` : "";
  const today = todayText(v) || before;
  const body = checkBody({
    notice: isChanged ? CHANGED : null,
    lines: [
      `まだ送っていません。${v.mailed}人に届きます。送った後は、取り消せません。`,
      ...(v.unmailed.length
        ? [`メールアドレスの無い ${v.unmailed.length}人には、届きません。送った後の画面に、電話番号の一覧を出します。`]
        : []),
      ...(today ? [today] : []),
      ...(isSpaced ? ["リンクにならないように、「.」の後ろに空白を入れた所があります。"] : []),
    ],
    mail,
    action: messagePath(o, event),
    written,
    key: crypto.randomUUID(),
    seen: await messageSeenOf({ ...v, version: event.version }, mail),
    button: `${v.mailed}人に送る`,
    back: eventLink(o, event.id),
  });
  return render(c, "申し込んだ人に連絡する", body, { ...frame(c, o), status: isChanged ? 400 : 200 });
}

/**
 * 見せたもののままなら送る。変わっていれば、送らずに見せ直す。canWrite は、書けなかった後に、いまの内容を見せ直すだけのときに false
 */
async function send(
  c: C,
  o: OpenedFacility,
  event: Event,
  sent: Record<string, string>,
  canWrite = true,
): Promise<Response> {
  const { key: id = "", seen } = sent;
  const { events, eventMessages } = c.var.store;
  const sentLink = `${messagePath(o, event)}?sent=${id}`;
  // 同じ送信が 2 回届いたか、ブラウザの「戻る」で開いた画面から、もう一度押した
  if (await eventMessages.find(o.tenant.id, event.id, id)) return c.redirect(sentLink);
  const now = new Date();
  if (!canChange(event, now)) return c.redirect(`${eventLink(o, event.id)}?done=message-stopped`);
  const v = await readNow(c, o, event, now);
  const form = checkValues(FORM, sent);
  if (!form.ok) return writePage(c, o, event, v, { values: sent, errors: form.errors, status: 400 });
  if (refusal(o, event, v)) return writePage(c, o, event, v, { status: 400 });

  const place = { facility: o.tenant.name, phone: o.facility.phone, event: event.name };
  const mail = eventMessageMail(c.env.config, place, event, form.data);
  const isPressed = z.uuid().safeParse(id).success && Boolean(seen);
  const isAsSeen = canWrite && seen === (await messageSeenOf({ ...v, version: event.version }, mail));
  if (!isPressed || !isAsSeen) return checkPage(c, o, event, v, { written: form.data, mail, isChanged: isPressed });

  const log = { actor: staffActor(c, o), detail: sentText(v.mailed, v.unmailed.length) };
  const message = { id, people: v.mailed, notice: mail, entrants: v.entrants, total: v.total, since: sinceOf(now) };
  if (await eventMessages.send(o.tenant.id, event, message, log, now)) {
    c.var.sendQueuedMails();
    return c.redirect(sentLink);
  }
  // 読んでから書き込むまでに、申し込みかイベントが変わったか、ほかの人か、同じ送信が、先に送った
  const latest = await events.find(o.tenant.id, event.id);
  return latest ? send(c, o, latest, sent, false) : c.notFound();
}

eventMessage.get(
  MESSAGE,
  onStaffEvent(async (c, o, event) => {
    const { entries, eventMessages } = c.var.store;
    const id = c.req.query("sent");
    const sent = id ? await eventMessages.find(o.tenant.id, event.id, id) : null;
    // 送った直後に、終わったか中止したイベントでも、送ったことを知らせる
    if (sent) {
      const lines = [
        `${sent.people}人に、メールで送りました（${formatJst(sent.sentAt)}）。`,
        "全員に届くまで、100人なら 7分ほどかかります。",
      ];
      const audience = audienceOf(await entries.ofEvent(o.tenant.id, event.id));
      const body = sentBody({ lines, calls: callsOf(o, event, audience), back: eventLink(o, event.id) });
      return render(c, "連絡を送りました", body, frame(c, o));
    }
    const now = new Date();
    if (!canChange(event, now)) return c.redirect(eventLink(o, event.id));
    return writePage(c, o, event, await readNow(c, o, event, now));
  }),
);

eventMessage.post(
  MESSAGE,
  onStaffEvent(async (c, o, event) => {
    const sent = await sentValues(c);
    const now = new Date();
    // 番号より先に見る。送った後に「戻る」で開いた、確かめる画面から押しても、送った画面へ進ませない
    if (sent["do"] === "back" && canChange(event, now))
      return writePage(c, o, event, await readNow(c, o, event, now), { values: sent });
    return send(c, o, event, sent);
  }),
);
