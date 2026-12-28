// 施設のスタッフの画面の入口。ログイン・所属・役割を確かめ、施設ごとの枠（左上の施設名とメニュー）を作る。
// どの画面と操作も、ここを通ってから進む
import type { Context } from "hono";
import { isFresh } from "../domain/session.ts";
import { isInsider, membershipState, type TenantRole } from "../domain/tenant.ts";
import type { AppEnv, C } from "./context.ts";
import { type Frame, menuOf, STAFF_ACCOUNT } from "./frame.ts";
import { isOpenedByOther, reopen } from "./opened-by.ts";
import { render } from "./render.ts";
import { messageBody } from "./views/pages.ts";

/** ログイン中のスタッフ。読むと、画面のフォームに、その人の印が付く（src/http/opened-by.ts の readerMark） */
export async function staffSession(c: C) {
  const current = await c.var.staffAuth.api.getSession({ headers: c.req.raw.headers });
  c.set("insider", current?.user.id);
  return current;
}
type StaffSession = NonNullable<Awaited<ReturnType<typeof staffSession>>>;

/** ログインのあとに戻る先として受け付けるパス（オープンリダイレクト防止） */
export const staffReturnPath = (path: string | undefined) =>
  path && /^\/staff(\/[a-z0-9-]+)*$/.test(path) ? path : "/staff";

/**
 * ログインしたスタッフだけを通す。fresh なら、ログインから 10 分以内であることも求める。own は、自分のアカウントを変える送信。画面を開いた人が
 * ログイン中の人と違えば、いまの人のアカウントの画面を見せ直す（10 分の決まりより先に比べ、前の人の操作のために、本人の確認を求めない）
 */
export async function requireStaff(
  c: Context<AppEnv>,
  { fresh = false, next = "/staff", own = false } = {},
): Promise<StaffSession | Response> {
  const current = await staffSession(c);
  if (own && current && (await isOpenedByOther(c, current.user.id))) return reopen(c, STAFF_ACCOUNT.href);
  if (!current || (fresh && !isFresh(current.session.createdAt))) return c.redirect(`/staff/login?next=${next}`);
  return current;
}

/** 開いている施設（設定とコートも）と、ログイン中のスタッフの役割。fresh は、ログインから 10 分以内か */
export type OpenedFacility = {
  userId: string;
  role: TenantRole;
  fresh: boolean;
  tenant: { id: string; name: string };
  facility: NonNullable<Awaited<ReturnType<C["var"]["store"]["facilities"]["find"]>>>;
};

/** 使えない画面を開いた人に、使えるのはだれか（外部スタッフには、何が使えるか）と、頼む人を知らせる文 */
const refusedText = (role: TenantRole) =>
  isInsider(role)
    ? "代表者と管理者だけが使えます。必要なときは、代表者に役割の変更を頼んでください。"
    : "外部スタッフが使えるのは、「今日」・台帳・イベントを見る画面だけです。必要なときは、代表者か管理者に頼んでください。";

/**
 * ログイン中のスタッフとして、施設を開く。所属していないか停止中の施設なら 404 の画面を、
 * 使い続けるかの確認がまだの人と、allowed に当たらない役割なら 403 の画面を返す。allowed を渡さなければ、外部スタッフは通さない
 * （外部スタッフに見せる画面だけが、はっきり許す。http/ledger.ts の viewed）。
 * fresh なら、ログインから 10 分以内であることも求める。own は、自分のアカウントか所属を変える送信（requireStaff と同じ）。
 * next は、ログインの後に戻る画面（施設の画面からのパス）
 */
export async function openFacility(
  c: C,
  {
    allowed = isInsider,
    fresh = false,
    own = false,
    next = "",
  }: { allowed?: (role: TenantRole) => boolean; fresh?: boolean; own?: boolean; next?: string } = {},
): Promise<OpenedFacility | Response> {
  const id = c.req.param("id") ?? "";
  const s = await requireStaff(c, { fresh, own, next: `/staff/t/${id}${next}` });
  if (s instanceof Response) return s;
  const found = await c.var.store.memberships.membership(s.user.id, id);
  const state = found && membershipState(found, new Date());
  if (!found || state === "disabled") {
    const body = messageBody({
      heading: "この施設の画面は使えません",
      text: "所属していないか、施設の利用が停止されています。施設の代表者にお問い合わせください。",
      href: "/staff",
      link: "施設の画面のトップに戻る",
    });
    return render(c, "この施設の画面は使えません", body, { status: 404 });
  }
  if (state === "paused") {
    const heading = "この施設の画面は、いま使えません";
    const body = messageBody({
      heading,
      text: `${found.name}で、使い続けるかの確認が済んでいません。代表者か管理者に、設定の「スタッフ」で「続ける」を押してもらってください。`,
      href: STAFF_ACCOUNT.href,
      link: "アカウントに戻る",
    });
    return render(c, heading, body, { status: 403 });
  }
  const opened = { role: found.role, tenant: { id: found.id, name: found.name } };
  if (!allowed(found.role)) {
    const body = messageBody({
      heading: "この画面は使えません",
      text: refusedText(found.role),
      href: `/staff/t/${id}`,
      link: "施設の画面に戻る",
    });
    return render(c, "この画面は使えません", body, { status: 403, frame: tenantFrame(c, opened) });
  }
  const facility = await c.var.store.facilities.find(found.id);
  return facility ? { ...opened, userId: s.user.id, fresh: isFresh(s.session.createdAt), facility } : c.notFound();
}

/** メニューの「その他」から開く画面（施設の画面からのパス） */
const OTHERS = ["/more", "/stats", "/settings", "/log", "/help"];

/**
 * 施設の画面の枠: 左上に施設名、メニューにその役割で使える画面。スマホの幅に入るように 5 つまでにし、増えた画面は「その他」
 * （features/more）に足す。path は、メニューのどれを開いていることにするか
 */
export function tenantFrame(c: C, { role, tenant }: Pick<OpenedFacility, "role" | "tenant">, path = c.req.path): Frame {
  const top = `/staff/t/${tenant.id}`;
  const more = `${top}/more`;
  const isOther = OTHERS.some((other) => `${path}/`.startsWith(`${top}${other}/`));
  const links = [
    { href: top, label: "今日" },
    { href: `${top}/schedule`, label: "台帳" },
    { href: `${top}/events`, label: "イベント" },
    ...(isInsider(role) ? [{ href: `${top}/customers`, label: "お客さん" }] : []),
    { href: more, label: "その他" },
  ];
  return { home: { name: tenant.name, href: top }, menu: menuOf(c, links, isOther ? more : path) };
}
