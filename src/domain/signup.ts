// 新規登録の途中（docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。
// メールのコード・LINE・Google で本人を確かめた時点では会員を作らず、確かめた情報を期限つきで持つ。会員を作るのは登録の完了の処理だけ
import { z } from "zod";
import type { AppConfig } from "../config.ts";
import { isEmail } from "./email.ts";
import { CODE_TRIES, lineUsername } from "./fields.ts";
import { iconSourceUrl } from "./icon.ts";

/** 登録の途中の情報を持つ時間（秒） */
const SIGNUP_TTL_SEC = 60 * 60;

/**
 * 登録の途中を指す Cookie を持つ時間（秒）。途中の情報より 1 日長くする。同じ長さにすると、期限が過ぎたときに
 * ブラウザが Cookie を捨て、期限が過ぎたことを知らせられない（Cookie はあるが情報が無い・期限切れ、で見分ける）
 */
export const SIGNUP_COOKIE_MAX_AGE_SEC = SIGNUP_TTL_SEC + 24 * 60 * 60;

/**
 * 登録を受け付けた印の期限。Cookie（登録の途中で置いた）より先に消えると、受け付けた登録を、やめた・期限切れと見分けられない
 */
export const signUpMarkExpiresAt = (now: Date) => new Date(now.getTime() + SIGNUP_COOKIE_MAX_AGE_SEC * 1000);

/** 会員の作成を止めたときの誤りの code。画面はこれを受けて、登録の途中に回す */
export const SIGNUP_REQUIRED = "SIGNUP_REQUIRED";

/** 登録の完了の処理が会員を作るときの method（Better Auth の createUser に渡す source） */
export const SIGNUP_METHOD = "signup";

/** 登録の完了の時点で、同じメールアドレスの会員がすでにいたときの誤りの code */
export const SIGNUP_EMAIL_TAKEN = "SIGNUP_EMAIL_TAKEN";
/** 登録の完了の時点で、同じ LINE・Google のアカウントの会員がすでにいたときの誤りの code */
export const SIGNUP_ACCOUNT_TAKEN = "SIGNUP_ACCOUNT_TAKEN";

/**
 * 会員を作ってよいか（Better Auth の user.validateUserInfo）。止めるなら誤り、通すなら undefined。
 * Better Auth が自分で会員を作る経路（メールのコード、LINE・Google のコールバックなど）は、すべて止めて登録の途中に回す。
 * すでにいる会員へのログイン方法の追加（link-account）とログイン（sign-in）は止めない
 */
export function signUpGate(source: { action: string; method: string }): { error: string } | undefined {
  return source.action === "create-user" && source.method !== SIGNUP_METHOD ? { error: SIGNUP_REQUIRED } : undefined;
}

/** 新規登録を始められる LINE・Google */
const signUpProvider = z.enum(["google", "line"]);

/** コードで確かめている途中のメールアドレス（LINE・Google で始めたとき） */
const enteredSchema = z.object({
  email: z.string(),
  /** コードを送った時刻（ミリ秒） */
  sentAt: z.number(),
  /** コードの代わりにお知らせを送ったか（送った時点で、ほかの会員のアドレスだった） */
  notified: z.boolean(),
  /** そのコードを、この登録の画面で間違えた回数。会員のアドレスかを画面の違いから知らせないため、コードそのものの残り方は見ない */
  wrong: z.number().optional(),
  /** 新しいコードを送らずに、前に送ったコードの画面へ進んだか */
  reused: z.literal(true).optional(),
});
export type SignUpEntered = z.infer<typeof enteredSchema>;

/** 登録の途中の情報（D1 に JSON で置く。src/infra/db/signups.ts） */
export const signUpDataSchema = z.object({
  /** 認証コードで確認したアドレス */
  email: z.string().optional(),
  /** まだ確認していないアドレスの下書き（Google のメールアドレス） */
  draftEmail: z.string().optional(),
  /** LINE・Google のアカウント。識別子は Better Auth が確かめたトークンから取ったもので、フォームや URL からは受け取らない */
  account: z.object({ providerId: signUpProvider, accountId: z.string().min(1) }).optional(),
  /** ユーザーネーム。入力してもらうまでは無い（LINE の名前は、初めから入れておく） */
  username: z.string().optional(),
  draftIcon: z
    .string()
    .regex(/^[A-Za-z0-9_-]{43}$/)
    .optional(),
  /** 一時画像が LINE・Google からの初期画像なら true */
  socialIcon: z.literal(true).optional(),
  /** メールアドレスのコードを送ったときの宛先 */
  entered: enteredSchema.optional(),
  /** 入力を修正中。送信履歴を残し、前の入力での登録は止める */
  editing: z.boolean().optional(),
  /** 最後に入力を直し始めた送信の番号。コードを送っている間に、別のタブで直されたかを見分ける */
  revision: z.string().optional(),
  /** 登録の後に戻る画面（予約や受付の途中で、LINE・Google から始めたとき。src/http/session.ts の nextOf で確かめたもの） */
  next: z.string().optional(),
});
export type SignUpData = z.infer<typeof signUpDataSchema>;

/**
 * LINE・Google から戻ったときの登録の途中の情報（data）。Google のメールは下書きにだけ使い、当サービスのコードで確かめる。
 * picture は、一時画像を作るための画像の URL（取り込める配信元のときだけ。D1 には置かない）。
 * 登録の途中にできない（LINE・Google 以外、識別子が空）なら null
 */
export function socialSignUpData(v: {
  providerId: string;
  accountId: string;
  email: string;
  profile: Record<string, unknown>;
}): { data: SignUpData; picture: string | null } | null {
  const providerId = signUpProvider.safeParse(v.providerId);
  if (!providerId.success || !v.accountId) return null;
  const email = v.email.normalize("NFKC").trim().toLowerCase();
  const draftEmail = providerId.data === "google" && isEmail(email) ? email : null;
  const username = providerId.data === "line" ? lineUsername(v.profile["name"]) : undefined;
  return {
    data: {
      account: { providerId: providerId.data, accountId: v.accountId },
      ...(username ? { username } : {}),
      ...(draftEmail ? { draftEmail } : {}),
    },
    picture: iconSourceUrl(providerId.data, v.profile["picture"]),
  };
}

/**
 * 入力を直して送り直したとき、送り先が同じで前のコードがまだ使えるなら、送り直さない時間（有効期限5分のうち4分まで）
 */
const CODE_REUSE_MS = 4 * 60_000;

/** 前に送ったコードを、送り直さずに使ってもらうか。この登録の画面で間違えすぎたコードは、もう使えない */
export const isReusable = ({ sentAt, wrong = 0 }: Pick<SignUpEntered, "sentAt" | "wrong">, now = Date.now()) =>
  now - sentAt <= CODE_REUSE_MS && wrong < CODE_TRIES;

/**
 * 入力の画面から送った、途中の情報の直し。username は、変えないなら null。icon は、画像を選んだか外したときだけ（key は、置いた一時画像。外したなら
 * undefined）
 */
export type SignUpEdit = { revision: string; username: string | null; icon: { key: string | undefined } | null };

/**
 * いまの中身 current に、直したもの edit だけを重ね、直し始めたことを残す。seen は、この送信が読んだもの。その後に、別のタブで画像が替わっていれば、
 * 見ていない画像で登録しないよう、重ねずに null を返す（この送信で画像を選んだか外したときを除く）
 */
export function editSignUp(seen: SignUpData, current: SignUpData, edit: SignUpEdit): SignUpData | null {
  const { revision, username, icon } = edit;
  if (!icon && current.draftIcon !== seen.draftIcon) return null;
  return {
    ...current,
    ...(username === null ? {} : { username }),
    ...(icon ? { draftIcon: icon.key, socialIcon: undefined } : {}),
    editing: true,
    revision,
  };
}

/**
 * revision の送信が、入力したアドレスにコードを送り終えた（entered）ので、コードの画面へ進める。送っている間に、別のタブで直し始めていれば、直した
 * 内容で続けてもらうので、送ったことだけを残す。直し終わっていれば、何も変えない
 */
export function enterSignUp(current: SignUpData, revision: string | undefined, entered: SignUpEntered): SignUpData {
  if (current.revision === revision) return { ...current, editing: undefined, entered };
  return current.editing ? { ...current, entered } : current;
}

/** コードを送り直した（entered）ことを残す。送っている間に、別のタブでアドレスを変え終わっていれば、何も変えない */
export const resendSignUp = (current: SignUpData, entered: SignUpEntered): SignUpData =>
  current.entered?.email === entered.email ? { ...current, entered } : current;

/** 登録に使える途中の情報 */
export type ReadySignUp = SignUpData & { username: string };

/**
 * 会員を作る前に読み直した途中の情報 current から、登録に使う内容を決める。sent は、この送信が読んで直したもの、email は、確かめたアドレス。
 * 確かめている間に、別のタブで直し終わっていれば、直した後の内容にする。null なら、登録せずに、入力の画面で続けてもらう（別のタブで直している
 * 途中か、アドレスが、確かめたものと違う）
 */
export function readySignUp(sent: SignUpData, current: SignUpData, email: string): ReadySignUp | null {
  const { username, editing, entered } = current;
  const isSent = username === sent.username && current.draftIcon === sent.draftIcon;
  if (!username || (editing && !isSent) || (current.email ?? entered?.email) !== email) return null;
  // この送信で直した分の印（editing）は、会員を作れずに戻すときに残さない
  return { ...current, username, editing: undefined };
}

/** 登録の途中の情報の期限 */
export const signUpExpiresAt = (now: Date) => new Date(now.getTime() + SIGNUP_TTL_SEC * 1000);

/** 登録の途中を指す Cookie の名前。HTTPS では __Host- を付ける */
export const signUpCookieName = (config: AppConfig) => (config.secure ? "__Host-signup" : "signup");
