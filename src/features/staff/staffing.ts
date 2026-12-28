// 施設の設定の「スタッフ」: 代表者と管理者が、スタッフの招待・招待の取り消し・役割の変更・解除と、所属を続ける確認を行う。
// 誰が何をできるかは src/domain/tenant.ts で決め、Better Auth（organization プラグイン）も同じ規則で確かめ直す
import { Hono } from "hono";
import { z } from "zod";
import {
  canChangeStaff,
  canManageStaff,
  daysLeft,
  daysLeftText,
  invitableRoles,
  invitationState,
  isExpiring,
  isManager,
  TENANT_ROLE_IDS,
  TENANT_ROLES,
  type TenantRole,
} from "../../domain/tenant.ts";
import { dateOf, daysBetween } from "../../domain/jst.ts";
import { tenantInviteMail } from "../../domain/mail.ts";
import { dayText } from "../../domain/schedule.ts";
import { staffActor } from "../../http/actor.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { checkSendableEmail, errorOn, type FieldError } from "../../http/fields.ts";
import { emailForm, readForm } from "../../http/forms.ts";
import { finish, managed, type OpenedSettings, SETTINGS, settingsPage } from "../../http/settings.ts";
import { staffingContent, staffMemberContent } from "./views.ts";

export const staffing = new Hono<AppEnv>();

const TAB = "/staff";
const ALREADY_INVITED =
  "この人はすでに招待中です。招待し直すときは、先に招待を取り消してから、もう一度招待してください。";
/** 送られた役割。知らない値なら、できることのいちばん少ない役割にする */
const roleForm = z.object({ role: z.enum(TENANT_ROLE_IDS).catch("external") });
/** 選べる役割。うっかり強い役割を選ばないように、権限の低い順に並べる */
const choices = (roles: readonly TenantRole[]) => roles.map((id) => ({ value: id, label: TENANT_ROLES[id] })).reverse();

/** 開いている施設の、スタッフと招待を読んで、run に進む */
type Opened = OpenedSettings & Pick<NonNullable<Found>, "members" | "invitations">;
type Found = Awaited<ReturnType<C["var"]["store"]["tenants"]["find"]>>;
const withStaff = (run: (c: C, o: Opened) => Response | Promise<Response>) => async (c: C, o: OpenedSettings) => {
  const found = await c.var.store.tenants.find(o.tenant.id);
  return found ? run(c, { ...o, members: found.members, invitations: found.invitations }) : c.notFound();
};
/** スタッフを変える操作。ログインから 10 分以内の人だけが進める */
const changing = (run: (c: C, o: Opened) => Response | Promise<Response>) =>
  managed(withStaff(run), { fresh: true, next: `/settings${TAB}` });

type Member = Opened["members"][number];
/** この人の役割を to に変えられるか（to が null なら、解除できるか） */
const canChange = (o: Opened, m: Member, to: TenantRole | null) =>
  canChangeStaff(o.role, m.role, to, o.members.filter(({ role }) => role === "owner").length);

/** 最後にログインした日。7 日たつとどの端末のログインも切れるので、それより前の日付は出さない */
const loginText = (at: Date | null, now: Date) => (at && daysBetween(at, now) <= 7 ? dayText(dateOf(at)) : "7日より前");

/** 一覧の 1 人の行。ログインから 10 分を過ぎていたら、変えるためのボタンは出さない */
function rowOf(o: Opened, m: Member, now: Date) {
  const days = daysLeft(m, now);
  const path = `${o.base}${TAB}/members/${m.id}`;
  return {
    id: m.id,
    name: m.name,
    email: m.email,
    role: TENANT_ROLES[m.role],
    login: loginText(m.lastLoginAt, now),
    left: daysLeftText(days),
    isExpiring: isExpiring(days),
    renew: o.fresh && days !== null ? `${path}/renew` : null,
    edit: o.fresh && canChange(o, m, null) ? path : null,
  };
}

/** sent は、招待の欄に入れておくもの。誤りで出し直すときは、送られた役割も残す（担当者に戻ると、気付かずに招待してしまうため） */
function staffPage(
  c: C,
  o: Opened,
  errors: FieldError[] = [],
  sent: { email: string; role: TenantRole } = { email: "", role: "member" },
) {
  const now = new Date();
  // ログインから 10 分を過ぎていたら、一覧だけを出し、変える操作の代わりに、本人の確認へのリンクを出す
  const content = staffingContent({
    base: `${o.base}${TAB}`,
    members: o.members.map((m) => rowOf(o, m, now)),
    invitations: o.invitations
      .filter((i) => invitationState(i) === "pending")
      .map((i) => ({ ...i, role: TENANT_ROLES[i.role], cancellable: o.fresh && canManageStaff(o.role, i.role) })),
    invitable: o.fresh ? choices(invitableRoles(o.role)) : [],
    loginUrl: `${c.env.config.baseUrl}/staff/login`,
    errors,
    sent,
  });
  return settingsPage(c, o, TAB, content, errors);
}

const done = (c: C, o: Opened, code: string) => finish(c, o, TAB, code);

staffing.get(`${SETTINGS}${TAB}`, managed(withStaff((c, o) => staffPage(c, o))));
// 誤りを出した画面（アドレスは送り先のまま）を開き直したとき
staffing.get(
  `${SETTINGS}${TAB}/invite`,
  managed((c, o) => c.redirect(o.base + TAB)),
);

staffing.post(
  `${SETTINGS}${TAB}/invite`,
  changing(async (c, o) => {
    const { email, role } = await readForm(c, emailForm.extend(roleForm.shape));
    const invalid = checkSendableEmail(email);
    if (invalid.length) return staffPage(c, o, invalid, { email, role });
    if (!canManageStaff(o.role, role)) return done(c, o, "refused");
    // 招待し直しで前の招待を黙って取り消さない（扱えない役割の招待を消せてしまい、途中で失敗すると前の招待だけが消えるため）
    const invited = o.invitations.some(
      (i) => invitationState(i) === "pending" && i.email.toLowerCase() === email.toLowerCase(),
    );
    if (invited) return staffPage(c, o, errorOn("email", ALREADY_INVITED), { email, role });
    const res = await c.var.staffAuth.api.createInvitation({
      body: { email, role, organizationId: o.tenant.id },
      headers: c.req.raw.headers,
      asResponse: true,
    });
    const invitation = z.object({ id: z.string() }).safeParse(res.ok ? await res.json() : null);
    if (!invitation.success) return done(c, o, "refused");
    // 招待はもうできているので、記録より先にメールを送る（記録が失敗しても、メールの届かない招待を残さない）
    await c.var.queueMail(tenantInviteMail(c.env.config, email, o.tenant.name, role));
    await c.var.store.auditLog.record("staff.invite", staffActor(c, o), invitation.data.id);
    return done(c, o, "invited");
  }),
);

staffing.post(
  `${SETTINGS}${TAB}/invitations/:invitationId/cancel`,
  changing(async (c, o) => {
    const invitation = o.invitations.find((i) => i.id === c.req.param("invitationId"));
    if (!invitation || invitationState(invitation) !== "pending" || !canManageStaff(o.role, invitation.role))
      return done(c, o, "refused");
    const res = await c.var.staffAuth.api.cancelInvitation({
      body: { invitationId: invitation.id },
      headers: c.req.raw.headers,
      asResponse: true,
    });
    if (!res.ok) return done(c, o, "refused");
    await c.var.store.auditLog.record("staff.cancel_invite", staffActor(c, o), invitation.id);
    return done(c, o, "cancelled");
  }),
);

/** URL の memberId のスタッフ。ほかの施設の人と、いない人は undefined */
const targetOf = (c: C, o: Opened) => o.members.find((m) => m.id === c.req.param("memberId"));

staffing.get(
  `${SETTINGS}${TAB}/members/:memberId`,
  changing((c, o) => {
    const target = targetOf(c, o);
    if (!target || !canChange(o, target, null)) return done(c, o, "refused");
    const { id, name, email, role } = target;
    const content = staffMemberContent({
      base: `${o.base}${TAB}/members/${id}`,
      back: `${o.base}${TAB}`,
      name,
      email,
      role,
      roles: choices(TENANT_ROLE_IDS.filter((to) => to === role || canChange(o, target, to))),
    });
    return settingsPage(c, o, TAB, content, []);
  }),
);

staffing.post(
  `${SETTINGS}${TAB}/members/:memberId/renew`,
  changing(async (c, o) => {
    const target = targetOf(c, o);
    if (!target || daysLeft(target, new Date()) === null) return done(c, o, "refused");
    const renewed = await c.var.store.tenants.renew(o.tenant.id, target, staffActor(c, o));
    return done(c, o, renewed ? "renewed" : "refused");
  }),
);

/** 役割を変えたか解除した（to が null）後に開く画面。自分を担当者にするか解除した人は、設定を開けなくなるので、アカウントの画面 */
const changedPage = (c: C, o: Opened, target: Member, to: TenantRole | null) =>
  target.userId === o.userId && !(to && isManager(to))
    ? c.redirect(`/staff/account?done=${to ? "changed" : "left"}`)
    : done(c, o, to ? "changed" : "removed");

staffing.post(
  `${SETTINGS}${TAB}/members/:memberId/:operation{role|remove}`,
  changing(async (c, o) => {
    const target = targetOf(c, o);
    const to = c.req.param("operation") === "role" ? (await readForm(c, roleForm)).role : null;
    if (target && to === target.role) return c.redirect(`${o.base}${TAB}`);
    if (!target || !canChange(o, target, to)) return done(c, o, "refused");
    const { api } = c.var.staffAuth;
    const headers = c.req.raw.headers;
    const { tenants, auditLog } = c.var.store;
    // 期限のある役割にするときは、使える期間を数え直す。いま期限の無い人なら、役割より先に。後にすると、間で失敗したとき、前の日時の
    // まま期限がつき、すぐ使えなくなることがある。もう期限のある人なら、役割を変えた後に。先にすると、変えられなかったときに、
    // 止まっている人が、また使えるようになる
    const restartIf = async (when: boolean) => {
      if (when && to && !isManager(to)) await tenants.restart(o.tenant.id, target.id);
    };
    await restartIf(isManager(target.role));
    const res = to
      ? await api.updateMemberRole({
          body: { memberId: target.id, role: to, organizationId: o.tenant.id },
          headers,
          asResponse: true,
        })
      : await api.removeMember({
          body: { memberIdOrEmail: target.id, organizationId: o.tenant.id },
          headers,
          asResponse: true,
        });
    if (!res.ok) return done(c, o, "refused");
    await restartIf(!isManager(target.role));
    const action = to ? "staff.change_role" : "staff.remove";
    await auditLog.record(action, staffActor(c, o), target.userId);
    return changedPage(c, o, target, to);
  }),
);
