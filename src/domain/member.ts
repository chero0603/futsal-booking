// 会員の情報と、使えるログイン方法の規則
import { z } from "zod";
import type { AppConfig } from "../config.ts";

/** 会員（Better Auth の user のうち、ここで使う項目） */
export type Member = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  createdAt: Date;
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

/** ログイン方法（Better Auth の listUserAccounts の 1 行） */
export type LinkedAccount = { id: string; providerId: string; accountId: string };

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

/**
 * ほかのログイン方法（顔・指紋、LINE、Google）の登録を勧めるか。ログイン方法がメールアドレスだけの会員にだけ勧める
 * （メールアドレスが使えなくなったときに、ほかの方法で入って変えられるように）
 */
export const recommendsOtherLogins = (config: AppConfig, user: Member, accounts: LinkedAccount[], passkeys: number) =>
  canUseEmailLogin(config, user) &&
  passkeys === 0 &&
  // 止めている LINE・Google のログイン方法は、使えないので数えない
  !accounts.some((a) => {
    const p = providerSchema.safeParse(a.providerId);
    return p.success && config.providers[p.data];
  });

/** メールアドレスのほかに使えるログイン方法の名前（顔・指紋はいつも使える。LINE・Google は設定済みのときだけ） */
export const otherLoginLabels = (config: AppConfig) => [
  "顔・指紋",
  ...(config.providers.line ? ["LINE"] : []),
  ...(config.providers.google ? ["Google"] : []),
];

/** ほかのログイン方法の名前を、文に入れる形にする（2 つ以上なら「〜のどれか」） */
export const otherLoginsPhrase = (config: AppConfig) => {
  const labels = otherLoginLabels(config);
  return labels.length > 1 ? `${labels.join("、")} のどれか` : (labels[0] ?? "");
};

/** その会員がほかのログイン方法を残せるか（最後のログイン方法は外せない） */
export function canRemove(config: AppConfig, user: Member, accounts: LinkedAccount[], providerId: string) {
  const enabled = (id: string) => {
    const p = providerSchema.safeParse(id);
    return p.success && config.providers[p.data];
  };
  const others = accounts.filter((a) => a.providerId !== providerId && enabled(a.providerId)).length;
  return others + (canUseEmailLogin(config, user) ? 1 : 0) >= 1;
}

/** 利用を停止した会員が、本人を確かめた後にログインしようとした（Better Auth の admin プラグインのコード。docs/rules.md「会員の利用停止」） */
export const SUSPENDED = "BANNED_USER";
