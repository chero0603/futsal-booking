// 予約を入れる欄（new.ts）の、お客さんの所を決める（docs/booking-staff.md「台帳」）。電話番号・メールアドレスと、複製なら、もとの予約から
// お客さんを引いて、名前・チーム名・アドレスを入れ、別の人に変えたら、前の人のものを消す
import { bareName, isSameText, memberText } from "../../domain/customer.ts";
import type { C } from "../../http/context.ts";
import type { OpenedFacility } from "../../http/staff.ts";
import type { Values } from "./entry.ts";
import { customerForm, readPhone } from "./forms.ts";
import { pickedCustomer } from "./page.ts";

/** 複製するときの、もとの予約。複製でなければ null */
type Origin = Awaited<ReturnType<C["var"]["store"]["bookings"]["find"]>>;
/** もとの人。複製なら、もとの予約の人、お客さんを選んで開いた欄なら、その人 */
type Own = { name: string; phone: string; email: string | null };
const isSameName = (name: string | undefined, own: Own) => bareName(name ?? "") === bareName(own.name);
/**
 * もとの人に電話番号が無く、名前がもとのままか。欄に入れた番号は、その人のものとする（はじめて番号を聞いたところ）。情報を消した人の予約は、
 * 名前も無く、だれのものか分からないので、当てはまらない
 */
const isFirstPhone = (name: string | undefined, own: Own) => !own.phone && own.name !== "" && isSameName(name, own);

/**
 * 番号を変えたときに消す欄。前の番号で入った名前とチーム名、その人に聞いたアドレスは、別の人のもの。名前だけ先に直していても、チーム名は
 * 残さない。番号の無いもとの人（own）に、番号を入れるか、入れ直しただけなら、もとの予約から入れたもの（copiedTeam）は残す
 */
function withoutStale({ name, matched, teamName, filledTeam, copiedTeam }: Values, own: Origin): Values {
  const isOwn = own !== null && isFirstPhone(name, own);
  if (isOwn && teamName === copiedTeam) return {};
  if (!isOwn && matched && matched === name) return { name: "", email: "", teamName: "" };
  return filledTeam && filledTeam === teamName ? { teamName: "" } : {};
}

/**
 * 番号の無い人の予約の複製で、名前を別の人に直したときに、もとの人のチーム名を消す。番号からは、もとの人のものと分からないので、番号が
 * 空のときも、読めないときも、ここを通す。copiedTeam は、開いたときに、もとの予約から入れたチーム名（もとの人に番号があるか、情報を
 * 消してあれば空）。もとの予約のいまのチーム名とは比べない（開いた後に、ほかの人が変えていることがある）。消すのは 1 回だけで、入れ直した
 * ものは残す
 */
function withoutOwn(sent: Values, own: Origin): Values {
  const { name, teamName, copiedTeam } = sent;
  if (!own || !copiedTeam || isSameName(name, own)) return sent;
  return { ...sent, copiedTeam: "", ...(teamName === copiedTeam ? { teamName: "", filledTeam: "" } : {}) };
}

/**
 * 電話番号から、お客さんの名前を引く。matched は、その番号の人の名前、filledTeam は、そこから入れたチーム名。前に引いた番号
 * （known）のままなら、手で直した値を残す。スタッフが先に入れた名前とチーム名は、変えない（1 つの番号を家族などで使っていると、
 * 別の人の予約になる）
 */
async function named(c: C, o: OpenedFacility, sent: Values, own: Origin): Promise<Values> {
  const phone = readPhone(sent["phone"]);
  if (!phone) return { ...sent, known: "" };
  if (phone === sent["known"]) return { ...sent, phone };
  const found = await c.var.store.customers.latest(o.tenant.id, phone);
  const values: Values = {
    ...sent,
    ...withoutStale(sent, own),
    phone,
    known: phone,
    matched: found?.name ?? "",
    filledTeam: "",
  };
  if (!found || (values["name"] && values["name"] !== found.name)) return values;
  const { name, teamName } = found;
  return { ...values, name, teamName: values["teamName"] || teamName, filledTeam: teamName };
}

/**
 * もとの人（own）から入れたアドレス（filledEmail）。手で直していなければ、電話番号と名前がもとの人と同じときだけ、いまのアドレスを入れる
 * （別の人に残すと、予約がもとの人のものになり、知らせも届く）
 */
function ownEmail(sent: Values, values: Values, own: Own | null) {
  if (sent["email"] !== sent["filledEmail"]) return {};
  const { name, phone } = values;
  const isSame = own && isSameName(name, own) && (phone === own.phone || isFirstPhone(name, own));
  const email = (isSame && own.email) || "";
  return { email, filledEmail: email };
}

/**
 * 複製するなら、もとの予約（own）に合わせる。もとがチーム名を出さない予約なら、番号かチーム名がもとのままの間は、出さない（どちらも
 * 変えたら、別の人の予約）。もとが後から変わっても、開いたときに出さなかった名前（fromTeam）は、出さないまま。複製でなく、お客さんを
 * 選んで開いた欄なら、その人のアドレスを入れる
 */
async function copied(c: C, o: OpenedFacility, sent: Values, values: Values, own: Origin): Promise<Values> {
  if (!own) {
    const email = c.req.query("customer") ? ownEmail(sent, values, await pickedCustomer(c, o)) : {};
    return { ...values, ...email, hideTeam: "" };
  }
  const { teamName = "", fromTeam } = values;
  const isSamePhone = values["phone"] === own.phone || isFirstPhone(values["name"], own);
  const hidden = [...(own.showName ? [] : [own.teamName]), ...(fromTeam ? [fromTeam] : [])];
  return {
    ...values,
    ...ownEmail(sent, values, own),
    hideTeam: hidden.some((name) => isSamePhone || isSameText(name, teamName)) ? "1" : "",
  };
}

/**
 * 欄のお客さんを引く。member と registered は、欄ではなく、その人のメンバーの期限と、登録してあるアドレス。mailed は、入れたアドレスで
 * 登録されている人の名前。hideTeam は、その人の前の予約が、お客さんの表にチーム名を出さないものなら "1"
 */
async function identified(c: C, o: OpenedFacility, values: Values) {
  const { hideTeam = "" } = values;
  const { data: customer } = customerForm.safeParse(values);
  if (!customer) return { hideTeam, member: "", registered: "", mailed: "" };
  const { customers } = c.var.store;
  const [known, isHidden] = await Promise.all([
    customers.match(o.tenant.id, customer),
    customers.hidesTeam(o.tenant.id, customer),
  ]);
  const { name = "", email = null, memberUntil = null } = known ?? {};
  const mailed = email && email === customer.email ? name : "";
  return { hideTeam: hideTeam || (isHidden ? "1" : ""), member: memberUntil ?? "", registered: email ?? "", mailed };
}

/** 送られた値（sent）に、お客さんを引いた結果を入れる。いつも引き直すので、欄をどの順に直しても、同じになる */
export async function withCustomer(c: C, o: OpenedFacility, sent: Values): Promise<Values> {
  // もとの予約は、欄を開いた後に変わっていることがある
  const own = sent["from"] ? await c.var.store.bookings.find(o.tenant.id, sent["from"]) : null;
  const values = await copied(c, o, sent, await named(c, o, withoutOwn(sent, own), own), own);
  return { ...values, ...(await identified(c, o, values)) };
}

/**
 * 電話番号とメールアドレスから引いた結果。メンバーなら、date の料金のことも。スタッフが入れた名前が、同じアドレスの人（mailed。予約は、
 * その人のものになり、その人の名前と番号も変わる）か、同じ番号の人（matched）と違えば、そのことを知らせる
 */
export function foundText({ known, matched, name = "", member, mailed }: Values, date: string) {
  if (!known) return "";
  const isOther = mailed && mailed !== matched && !isSameText(mailed, name);
  const other = isOther ? `同じメールアドレスで、${mailed} 様が登録されています。` : "";
  if (member || other) return other + (member ? memberText(member, date) : "");
  // 番号からは見つからなくても、アドレスで見つかることがある（電話番号の無い人に、番号を入れたときなど）
  if (!matched) return mailed ? "登録済みのお客さんです。" : "はじめてのお客さんです。";
  return matched === name ? "登録済みのお客さんです。" : `同じ番号で、${matched} 様が登録されています。`;
}
