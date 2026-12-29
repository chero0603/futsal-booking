// サービス管理者の画面: 会員の検索と、お問い合わせを受けての連絡先の修正（メールアドレスの書き換え・電話番号の解除）、
// 利用の停止・再開。
// 連絡先は、どの画面でも伏せて出す（本人の確かめは、伺った連絡先で完全一致の検索をして行う）
import { Hono } from "hono";
import { z } from "zod";
import { maskEmail } from "../../domain/email.ts";
import { dateOf } from "../../domain/jst.ts";
import { supportChangedMail } from "../../domain/mail.ts";
import { fullName } from "../../domain/member.ts";
import { mobilePhone, normalizeField } from "../../domain/fields.ts";
import { maskPhone } from "../../domain/phone.ts";
import { suspendedLine } from "../../domain/retention.ts";
import { longDate } from "../../domain/schedule.ts";
import { formatJst } from "../../domain/ua.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { checkFields, checkSendableEmail, errorOn, type FieldError, FIELDS } from "../../http/fields.ts";
import { emailForm, field, normalized, readForm, sentValues } from "../../http/forms.ts";
import { linkLater } from "../../http/member.ts";
import { doneNotice, render } from "../../http/render.ts";
import { actorOf } from "../../http/actor.ts";
import { requireAdmin } from "./session.ts";
import { MAX_SEARCH, memberBody, membersBody, PHONE_REASON, SUSPEND_REASON } from "./views.ts";

export const members = new Hono<AppEnv>();

const MEMBERS = "/admin/members";
const DONE_NOTICES = new Map(
  Object.entries({
    email: "メールアドレスを書き換え、ログイン中の端末をすべてログアウトしました。前と新しいアドレスに知らせました。",
    phone: "電話番号を外し、確認済みのアドレスに知らせました。",
    suspend: "利用を停止し、ログイン中の端末をすべてログアウトしました。確認済みのアドレスに知らせました。",
    resume: "利用を再開し、確認済みのアドレスに知らせました。",
    failed: "操作できませんでした。今の状態を確かめて、もう一度お試しください。",
  }),
);
const TAKEN = "このメールアドレスは、ほかの会員が使っています。別のメールアドレスを入力してください。";
const searchForm = z.object({ q: field.transform((v) => v.trim().slice(0, MAX_SEARCH)) });
/** どの画面・操作も、10 分以内のパスキーでの確認を求める（会員の連絡先を扱うため） */
const guard = (c: C, next = MEMBERS) => requireAdmin(c, { fresh: true, next });

type Found = Awaited<ReturnType<C["var"]["store"]["members"]["search"]>>;
/** 一覧に出す会員（連絡先は伏せる） */
const rowsOf = (found: Found) =>
  found.map((m) => ({
    id: m.id,
    username: m.username,
    name: fullName(m.familyName, m.givenName),
    email: maskEmail(m.email),
    phone: m.phoneNumber && maskPhone(m.phoneNumber),
    suspended: m.suspended,
  }));

members.get(MEMBERS, async (c) => {
  const s = await guard(c);
  if (s instanceof Response) return s;
  const overdue = await c.var.store.members.suspendedUntil(suspendedLine(dateOf(new Date())));
  return render(c, "会員", membersBody({ members: null, overdue: rowsOf(overdue) }), { form: true });
});

// 探す値（連絡先）を URL・履歴・ログに残さないよう POST で受け、画面にも戻さない
members.post(MEMBERS, async (c) => {
  const s = await guard(c);
  if (s instanceof Response) return s;
  const { q } = await readForm(c, searchForm);
  const found = q ? await c.var.store.members.search(q, mobilePhone(q)) : [];
  return render(c, "会員", membersBody({ members: rowsOf(found), overdue: [] }), { form: true });
});

const memberPage = async (c: C, id: string, values: Record<string, string> = {}, errors: FieldError[] = []) => {
  const m = await c.var.store.members.find(id);
  if (!m) return c.text("会員が見つかりません。", 404);
  const body = memberBody({
    member: {
      id: m.id,
      username: m.username,
      name: fullName(m.familyName, m.givenName),
      email: maskEmail(m.email),
      emailVerified: m.emailVerified,
      phone: m.phoneNumber && maskPhone(m.phoneNumber),
      createdAt: formatJst(m.createdAt),
      suspended: m.suspended,
      suspension: m.suspension && {
        on: longDate(m.suspension.on),
        reason: m.suspension.reason,
        isOverdue: m.suspension.on <= suspendedLine(dateOf(new Date())),
      },
    },
    ...doneNotice(c, DONE_NOTICES),
    values,
    errors,
  });
  return render(c, m.username, body, { form: true, status: errors.length ? 400 : 200 });
};

members.get(`${MEMBERS}/:id`, async (c) => {
  const id = c.req.param("id");
  const s = await guard(c, `${MEMBERS}/${id}`);
  return s instanceof Response ? s : memberPage(c, id);
});

// 誤りを出した画面（アドレスは送り先のまま）を開き直したとき
for (const operation of ["email", "phone/remove", "suspend", "resume"])
  members.get(`${MEMBERS}/:id/${operation}`, async (c) => {
    const page = `${MEMBERS}/${c.req.param("id")}`;
    const s = await guard(c, page);
    return s instanceof Response ? s : c.redirect(page);
  });

members.post(`${MEMBERS}/:id/email`, async (c) => {
  const id = c.req.param("id");
  const s = await guard(c, `${MEMBERS}/${id}`);
  if (s instanceof Response) return s;
  const { email, reason } = await readForm(c, emailForm.extend({ reason: normalized(FIELDS.reason.rule) }));
  const invalid = [...checkSendableEmail(email), ...checkFields([FIELDS.reason], { reason })];
  if (invalid.length) return memberPage(c, id, { email, reason }, invalid);
  if (await c.var.store.users.emailTaken(email, id))
    return memberPage(c, id, { email, reason }, errorOn("email", TAKEN));
  // 前のアドレスは、確認済みのものだけに知らせる（未確認のアドレスには送らない）。
  // 通知は書き換えと同じトランザクションで送信待ちに入れる（知らせの届かない書き換えを残さない）
  const previous = await c.var.store.users.notificationEmail(id);
  const when = formatJst(new Date());
  const mails = [...new Set([previous, email])].flatMap((to) =>
    to ? [supportChangedMail(c.env.config, to, when, "email")] : [],
  );
  await c.var.store.openedTurns.link(id, previous);
  if (!(await c.var.store.members.changeEmail(id, email, actorOf(c, "admin", s.user.id), reason, mails)))
    return c.redirect(`${MEMBERS}/${id}?done=failed`);
  c.var.sendQueuedMails();
  linkLater(c, id, email);
  return c.redirect(`${MEMBERS}/${id}?done=email`);
});

/**
 * 理由を書いて行う操作。phone は電話番号を外す、suspend・resume は利用の停止・再開（docs/rules.md「会員の利用停止」）。
 * 理由は操作の記録に残し（停止の理由は、停止している間、会員の画面にも出す）、会員への通知には入れない
 */
const withReason = (operation: "phone" | "suspend" | "resume") => async (c: C) => {
  const id = c.req.param("id") ?? "";
  const s = await guard(c, `${MEMBERS}/${id}`);
  if (s instanceof Response) return s;
  const spec = operation === "phone" ? PHONE_REASON : SUSPEND_REASON;
  const reason = normalizeField(spec.rule, (await sentValues(c))[spec.id]);
  const values = { [spec.id]: reason };
  const invalid = checkFields([spec], values);
  if (invalid.length) return memberPage(c, id, values, invalid);
  const to = await c.var.store.users.notificationEmail(id);
  const mail = to ? supportChangedMail(c.env.config, to, formatJst(new Date()), operation) : null;
  const actor = actorOf(c, "admin", s.user.id);
  const store = c.var.store.members;
  const isDone =
    operation === "phone"
      ? await store.removePhone(id, actor, reason, mail)
      : await store.setSuspended(id, operation === "suspend", actor, reason, mail);
  if (!isDone) return c.redirect(`${MEMBERS}/${id}?done=failed`);
  c.var.sendQueuedMails();
  return c.redirect(`${MEMBERS}/${id}?done=${operation}`);
};
members.post(`${MEMBERS}/:id/phone/remove`, withReason("phone"));
members.post(`${MEMBERS}/:id/suspend`, withReason("suspend"));
members.post(`${MEMBERS}/:id/resume`, withReason("resume"));
