// メールの文面（送信は src/infra/mail.ts）
import type { AppConfig } from "../config.ts";
import { ADMIN_INVITE_DAYS } from "./admin.ts";
import { addDays, dateOf } from "./jst.ts";
import type { PushMessage } from "./push.ts";
import { dayText, longDate } from "./schedule.ts";
import { FIGURES, figureLines, spanText, type Summary } from "./stats.ts";
import { TENANT_INVITE_DAYS, TENANT_ROLES, type TenantRole } from "./tenant.ts";
import { otherLoginsPhrase } from "./member.ts";

/** push は、宛先の会員のスマホに、通知でも知らせる内容（付けるのは、予約のメールの一部だけ。booking-mail.ts） */
export type Mail = { to: string; subject: string; text: string; push?: PushMessage };
export type MemberChange = "お客様情報" | "公開プロフィール" | "メールアドレス" | "ログイン方法" | "パスキー";

/** 件名の頭にサービス名を、本文の終わりに決まった文を付ける */
export const framed = ({ appName }: AppConfig, subject: string, text: string) => ({
  subject: `【${appName}】${subject}`,
  text: `${text}\n\n――\n${appName}\n${appName}からのメールにリンクは入っていません。リンク付きのメールは開かずに削除してください。`,
});
/**
 * 施設やお客さんが書いた名前などを、メールに入れるときの形。メールにリンクは入れない（framed が本文の終わりに付ける文にも、そう書いている）
 * ので、開けない形にする。URL は除き、「example.jp」や「Mr.」のような点の後ろには空白を入れる（名前は、読めるまま残す）
 */
export const unlinked = (text: string) =>
  text.replace(/[!-~]*:\/\/[!-~]*/g, "（リンクは省略）").replace(/\.(?=\p{L})/gu, ". ");
const compose = (config: AppConfig, to: string, subject: string, text: string): Mail => ({
  to,
  ...framed(config, subject, text),
});

/** 操作の知らせ。next は、その後の案内（決めなければ、本人の操作だったときのもの）、doubt は、心当たりがないときの案内 */
const operationMail = (
  config: AppConfig,
  to: string,
  subject: string,
  {
    lead,
    when,
    detail = "",
    next = "ご自身の操作であれば、対応は不要です。",
    doubt,
  }: { lead: string; when: string; detail?: string; next?: string; doubt: string },
) =>
  compose(
    config,
    to,
    subject,
    `${lead}\n\n日時：${when}（日本時間）\n${detail}\n${next}\n心当たりがない場合は、${doubt}`,
  );

export const otpMail = (config: AppConfig, to: string, otp: string, type: string) =>
  type === "change-email"
    ? compose(
        config,
        to,
        `確認コード ${otp}`,
        `メールアドレスの登録・変更の確認コードは ${otp} です。\n5分以内に画面に入力してください。\n心当たりがない場合は、このメールを削除してください。`,
      )
    : compose(
        config,
        to,
        `認証コード ${otp}`,
        `認証コードは ${otp} です。\n5分以内に画面に入力してください。\nこのコードを他人に教えないでください。運営から電話やメッセージでコードを尋ねることはありません。\n心当たりがない場合は、このメールを削除してください。`,
      );

export const newDeviceMail = (config: AppConfig, to: string, when: string, label: string, region: string | null) =>
  operationMail(config, to, "新しい端末またはブラウザからログインがありました", {
    lead: `次の端末またはブラウザから、${config.appName}へのログインがありました。`,
    when,
    detail: `端末：${label}\n${region ? `地域：${region}付近（おおよその位置です）\n` : ""}`,
    next: "ご自身のログインであれば、対応は不要です。",
    doubt: `ブックマークか検索から${config.appName}を開き、マイページの「ほかの端末をログアウト」を押してください。あわせて、LINE・Googleのパスワードも変更してください。`,
  });

/**
 * 新規登録で入力したメールアドレスが、ほかの会員のものだったときのお知らせ（確認コードの代わりに送る）。
 * 画面では会員かどうかを知らせないので、そのアドレスの持ち主にだけ、ログインしてから追加する方法を伝える。アプリのマイページでは
 * 追加できない（docs/rules.md「アプリでのログイン」）ので、ブラウザで開いてもらう
 */
export const signUpTakenMail = (config: AppConfig, to: string, provider: "LINE" | "Google") =>
  compose(
    config,
    to,
    "会員登録についてのお知らせ",
    `${config.appName}の会員登録で、このメールアドレスが入力されました。\n\n` +
      `このメールアドレスは会員登録済みです。ブラウザ（Safari や Chrome など）で${config.appName}を開き、メールアドレスでログインしてから、マイページで ${provider} を追加してください。\n` +
      `お心当たりが無い場合は、このメールは破棄してください。`,
  );

/**
 * メールアドレスを変えたときの、前のアドレスへの通知（乗っ取りで変えられたときに気づけるようにする）。リンクは入れず、
 * お問い合わせ先が設定されているときだけ、お問い合わせを案内する（お問い合わせ先はログイン画面の案内のページに出す）
 */
export const emailChangedMail = (config: AppConfig, to: string, when: string, maskedNew: string) =>
  operationMail(config, to, "メールアドレスを変更しました", {
    lead: `${config.appName}の会員情報のメールアドレスを変更しました。このアドレスには、今後はお知らせが届きません。`,
    when,
    detail: `新しいメールアドレス：${maskedNew}\n`,
    doubt:
      `ブックマークか検索から${config.appName}を開き、ログイン画面の「メールアドレスが使えなくなった方」をご覧ください。` +
      (config.supportUrl
        ? "ほかのログイン方法が無い場合は、そのページからお問い合わせください。"
        : `${otherLoginsPhrase(config)}でログインできれば、マイページでメールアドレスを戻せます。`),
  });

/** 会員登録が完了したときの通知 */
export const accountRegisteredMail = (config: AppConfig, to: string, when: string) =>
  operationMail(config, to, "会員登録が完了しました", {
    lead: `${config.appName}の会員登録が完了しました。`,
    when,
    doubt: `ブックマークか検索から${config.appName}を開き、ログイン画面の案内に従ってお問い合わせください。`,
  });

/** 会員情報を変更したときの通知。値そのものはメールに含めない */
export const memberChangedMail = (config: AppConfig, to: string, when: string, change: MemberChange) =>
  operationMail(config, to, "会員情報を変更しました", {
    lead: `${config.appName}の会員情報の「${change}」を変更しました。`,
    when,
    doubt: `ブックマークか検索から${config.appName}を開いてログインし、「ほかの端末をログアウト」してください。`,
  });

/** 退会が完了したときの通知 */
export const accountDeletedMail = (config: AppConfig, to: string, when: string) =>
  operationMail(config, to, "退会が完了しました", {
    lead: `${config.appName}の退会が完了しました。`,
    when,
    doubt: config.supportUrl ? "お問い合わせ先へご連絡ください。" : "運営へお問い合わせください。",
  });

/** 自分で LINE の許可を外す所。画面の文（src/http/views/line-permission.ts の BY_YOURSELF）と同じ。画面は domain を読まないので、別に置く */
const BY_YOURSELF = "LINEアプリの「設定」→「アカウント」→「連動アプリ」から、ご自分で外せます。";
/**
 * 1 年使っていない会員への予告（docs/data-retention.md「1 年使っていない会員」）。eraseOn は、消す日。アドレスが別の人の手に渡っていることが
 * あるので、名前・予約・施設は書かない。宛先は、送信待ちに入れるときに決まる（src/infra/db/unused-members.ts）
 */
export const leaveNoticeMail = (config: AppConfig, eraseOn: string): Omit<Mail, "to"> => {
  const { appName } = config;
  return framed(
    config,
    "1年近く使われていないため、会員の情報を消します",
    `このメールアドレスで登録した、${appName}の会員の情報が、1年近く使われていません。\n` +
      `このまま使われなければ、${longDate(eraseOn)}に、会員の情報を消します。消した情報は、元に戻せません。\n\n` +
      `残すときは、${longDate(addDays(eraseOn, -1))}までに、ブックマークか検索から${appName}を開いて、ログインしてください。ログインすれば、このまま使えます。\n\n` +
      "消えるもの\n" +
      "・会員の情報（メールアドレス・ユーザーネーム・お名前・電話番号など）と、ログイン方法\n" +
      "・予約したことのある施設にある、お名前・連絡先・メンバーの期限\n" +
      "予約の記録は、だれのものか分からない形で残ります。\n\n" +
      `LINEでログインしたことのある方へ\n会員の情報を消した後も、LINEに出した許可は残ります。${BY_YOURSELF}\n\n` +
      "心当たりがない場合や、もう使わない場合は、何もしなくてかまいません。",
  );
};

/** 1 年使われなかった会員の情報を、自動で消した後の知らせ。名前などを書かないのは、予告と同じ */
export const unusedErasedMail = (config: AppConfig): Omit<Mail, "to"> =>
  framed(
    config,
    "会員の情報を消しました",
    `このメールアドレスで登録した、${config.appName}の会員の情報は、1年使われなかったため、消しました。\n\n` +
      "もう一度使うときは、新しく会員登録をしてください。前の情報と予約は、戻りません。",
  );

const SUPPORT_CHANGES = {
  email: {
    subject: "運営がメールアドレスを変更しました",
    text: "会員情報のメールアドレスを、お問い合わせを受けて運営が変更しました。ログイン中の端末は、すべてログアウトしました。",
    next: "今後は、新しいメールアドレスでログインしてください。",
  },
  phone: {
    subject: "運営が電話番号の登録を外しました",
    text: "会員情報の電話番号の登録を、お問い合わせを受けて運営が外しました。",
    next: "お使いの携帯電話番号は、マイページの「お客様情報」で登録できます。",
  },
  // 停止の理由は、運営の画面だけに出し、メールには入れない（docs/rules.md「会員の利用停止」）
  suspend: {
    subject: "会員情報の利用を停止しました",
    text: "会員情報の利用を、運営が停止しました。ログイン中の端末は、すべてログアウトしました。",
    next: "停止中は、どの方法でもログインできません。ログインしようとすると、お問い合わせ先をご案内します。",
  },
  resume: {
    subject: "会員情報の利用を再開しました",
    text: "会員情報の利用を、運営が再開しました。",
    next: "これまでと同じ方法で、ログインしてご利用ください。",
  },
} as const;

/**
 * 運営が会員情報を直したときの通知。メールアドレスは前と新しいアドレスの両方に、電話番号の解除と利用の停止・再開は
 * 確認済みのアドレスに送る
 */
export const supportChangedMail = (
  config: AppConfig,
  to: string,
  when: string,
  change: keyof typeof SUPPORT_CHANGES,
) => {
  const { subject, text, next } = SUPPORT_CHANGES[change];
  return operationMail(config, to, subject, {
    lead: `${config.appName}の${text}`,
    when,
    next,
    doubt: `ブックマークか検索から${config.appName}を開き、ログイン画面の案内に従ってお問い合わせください。`,
  });
};

/** 施設のスタッフがパスキーを登録したときの通知。パスキーは「ほかの端末をログアウト」で消える */
export const staffPasskeyMail = (config: AppConfig, to: string, when: string, device: string) =>
  operationMail(config, to, "パスキーを登録しました", {
    lead: `このメールアドレスのアカウントに、${config.appName}の画面にログインできるパスキーを登録しました。`,
    when,
    detail: `端末：${device}\n`,
    doubt: "施設の画面にログインし、「ほかの端末をログアウト」を押してください。登録したパスキーも消えます。",
  });

/** サービス管理者への招待。リンクは入れず、管理画面のアドレスは招待した人から伝えてもらう */
export const adminInviteMail = (config: AppConfig, to: string) =>
  compose(
    config,
    to,
    "管理者への招待",
    `${config.appName}の管理者に招待されました。\n\n` +
      `${ADMIN_INVITE_DAYS}日以内に、招待した管理者から伝えられた管理画面のアドレスを開き、「はじめて使う方」にこのメールアドレスを入力してください。\n` +
      `心当たりがない場合は、このメールを削除してください。`,
  );

/**
 * 施設のスタッフ（代表者はサービス管理者から、ほかは施設の代表者・管理者から）への招待。
 * リンクは入れず、施設の画面のアドレスは招待した人から伝えてもらう
 */
export const tenantInviteMail = (config: AppConfig, to: string, tenantName: string, role: TenantRole) =>
  compose(
    config,
    to,
    `施設の${TENANT_ROLES[role]}への招待`,
    `${config.appName}で、「${unlinked(tenantName)}」の${TENANT_ROLES[role]}に招待されました。\n\n` +
      `${TENANT_INVITE_DAYS}日以内に、招待した方から伝えられた施設の画面のアドレスを開き、このメールアドレスに届く認証コードでログインして「参加する」を押してください。\n` +
      `心当たりがない場合は、このメールを削除してください。`,
  );

/**
 * 週のまとめ（docs/booking-staff.md「数字」）。宛先は、送信待ちに入れるときに決まる（src/infra/db/weekly-mails.ts）。転送されることがあるので、
 * 売上の見込みと、お客さん・チーム・イベントの名前は書かない。リンクは入れないので、画面の言葉で、開く順を書く
 */
export function weeklyMail(config: AppConfig, facility: string, summary: Summary, now: Date): Omit<Mail, "to"> {
  const name = unlinked(facility);
  const { spans, advice } = summary;
  const [span, before] = [spans.now, spans.before].map((days) => spanText(days, dateOf(now)));
  const figures = FIGURES.filter(({ id }) => id !== "sales").map((figure) => {
    const { value, note } = figureLines(figure, summary);
    return `・${figure.label}：${value}\n　${note}\n`;
  });
  return framed(
    config,
    `${name}の週のまとめ（${dayText(spans.now.first)}〜${dayText(spans.now.last)}）`,
    `${name}の、先週の数字です。\n\n期間：${span}\n前の期間：${before}\n\n${figures.join("")}\n` +
      `いちばん見てほしいこと\n${advice.text}\n` +
      `進めるときは、施設の画面にログインし、「その他」の「数字」を開いて、「${advice.label}」を押してください。\n\n` +
      "受け取りをやめるときは、施設の画面にログインし、「その他」の「数字」のいちばん下の「受け取るかを選ぶ」を開いて、「受け取りをやめる」を押してください。",
  );
}
