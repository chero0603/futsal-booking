// 会員の情報と、使えるログイン方法の規則
import { z } from "zod";
import type { AppConfig } from "../config.ts";

/** 会員（Better Auth の user のうち、ここで使う項目） */
export type Member = {
  id: string;
  email: string;
  emailVerified: boolean;
  /** ハイフンなしの 11 桁（src/domain/fields.ts の mobilePhone）。確認コードでは確かめない連絡先。お名前とともに、登録は任意 */
  phoneNumber?: string | null | undefined;
  familyName?: string | null | undefined;
  givenName?: string | null | undefined;
  /** お名前の読み（全角カタカナ。src/domain/kana.ts） */
  familyNameKana?: string | null | undefined;
  givenNameKana?: string | null | undefined;
};

/** LINE・Google（ルートの :provider{line|google}） */
export const providerSchema = z.enum(["line", "google"]);
type Provider = z.infer<typeof providerSchema>;

/** LINE・Google のログイン方法。Google は、自動のつなぎ込みで、2 つ以上あることがある */
export type LinkedAccount = { providerId: string };

/** Gmail のアドレスか。いまの持ち主を Google が保証できるので、同じアドレスの Google を自動でつなぐ（docs/rules.md「既存会員への Google の自動連携」） */
export const isGmail = (email: string) => email.toLowerCase().endsWith("@gmail.com");

/** メールのコードでのログインを、この環境で使えるか（送信方法が設定済みか） */
export const mailEnabled = (config: AppConfig) => config.mail.transport !== "off";

/** 登録している電話番号。無ければ null */
export const phoneOf = (user: Member) => user.phoneNumber || null;

/** 姓と名（セイとメイ）をつなげた形。片方だけの会員もいて、どちらも無ければ空 */
export const fullName = (family: string | null | undefined, given: string | null | undefined) =>
  [family, given].filter(Boolean).join(" ");

/** メールのコードでログインできる状態か（送信が設定済みで、確認済みのアドレスがある）。通知のメールを送れるかの判定も同じ */
export const canUseEmailLogin = (config: AppConfig, user: Pick<Member, "emailVerified">) =>
  mailEnabled(config) && user.emailVerified;

/** LINE・Google のログイン方法を、この環境で使えるか（設定していないか、止めているものは使えない） */
const canUse = (config: AppConfig, { providerId }: LinkedAccount) => {
  const p = providerSchema.safeParse(providerId);
  return p.success && config.providers[p.data];
};

/**
 * ほかのログイン方法（顔・指紋、LINE、Google）の登録を勧めるか。ログイン方法がメールアドレスだけの会員にだけ勧める
 * （メールアドレスが使えなくなったときに、ほかの方法で入って変えられるように）
 */
export const recommendsOtherLogins = (config: AppConfig, user: Member, accounts: LinkedAccount[], passkeys: number) =>
  canUseEmailLogin(config, user) && passkeys === 0 && !accounts.some((a) => canUse(config, a));

/**
 * メールアドレスのほかに使えるログイン方法の名前を、文に入れる形にする（2 つ以上なら「〜のどれか」）。顔・指紋はいつも、
 * LINE・Google は設定済みのときだけ使える
 */
export const otherLoginsPhrase = ({ providers }: AppConfig) => {
  const labels = ["顔・指紋", ...(providers.line ? ["LINE"] : []), ...(providers.google ? ["Google"] : [])];
  return labels.join("、") + (labels.length > 1 ? " のどれか" : "");
};

/**
 * 提供元 provider を外すときに、どれか 1 つは登録が残っていなければならない提供元（最後のログイン方法は外せない）。メールのコードでログイン
 * できる会員なら、残っていなくてよいので null。止めている提供元とパスキーは、残る方法に数えない
 */
export const othersToKeep = (config: AppConfig, user: Member, provider: Provider) =>
  canUseEmailLogin(config, user)
    ? null
    : providerSchema.options.filter((other) => other !== provider && config.providers[other]);

/** その会員がほかのログイン方法を残せるか。外すときは、重なったほかの解除にも負けないように、消す文でも確かめる（src/infra/db/credentials.ts） */
export const canRemove = (config: AppConfig, user: Member, accounts: LinkedAccount[], provider: Provider) => {
  const others = othersToKeep(config, user, provider);
  return others === null || others.some((other) => accounts.some(({ providerId }) => providerId === other));
};

/** 利用を停止した会員が、本人を確かめた後にログインしようとした（Better Auth の admin プラグインのコード。docs/rules.md「会員の利用停止」） */
export const SUSPENDED = "BANNED_USER";
