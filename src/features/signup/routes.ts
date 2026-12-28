// 新規登録。メールのコード・LINE・Google で本人を確かめたあと、ここで必須の情報を入力してもらい、そろって確かめられた時点で
// 会員とログイン状態をまとめて作る（docs/rules.md「会員は、必須の情報がそろって確かめられた時点で作る」）。途中でやめても会員は残らない。
//   /signup        ユーザーネームと、任意のアイコン。確かめたメールアドレスが無ければ（LINE・Google）メールアドレスも入力する
//   /signup/verify 入力したメールアドレスに届いたコードを入力する（メールアドレスを入力したときだけ）
// どの画面も、開いた人の印を送り、送ったときの登録の途中の人と違えば、何も変えずに見せ直す（src/http/opened-by.ts）
// 登録の途中の情報と Cookie は src/http/signup.ts、会員を作るのは src/infra/signup-completion.ts
import { bodyLimit } from "hono/body-limit";
import { profileLimit, publicForm, uploadIcon } from "../../http/public-profile.ts";
import { Hono } from "hono";
import { z } from "zod";
import { sha256 } from "../../domain/hash.ts";
import { ICON_TOO_BIG } from "../../domain/icon.ts";
import { accountRegisteredMail } from "../../domain/mail.ts";
import {
  editSignUp,
  enterSignUp,
  isReusable,
  resendSignUp,
  SIGNUP_ACCOUNT_TAKEN,
  SIGNUP_EMAIL_TAKEN,
  SIGNUP_REQUIRED,
  type SignUpData,
  type SignUpEdit,
  type SignUpEntered,
  readySignUp,
  signUpMarkExpiresAt,
} from "../../domain/signup.ts";
import { formatJst } from "../../domain/ua.ts";
import {
  apiError,
  CODE_REFUSED,
  redirectWithCookies,
  refuseNoticeCode,
  sessionToken,
  signInWithCode,
} from "../../http/auth-response.ts";
import type { AppEnv, C } from "../../http/context.ts";
import { emailForm, otpForm, readForm, sentValues } from "../../http/forms.ts";
import { sendLater } from "../../http/member.ts";
import { isOtherSignUp, openerOf, reopen, signUpMark, switchedSignUpNotice } from "../../http/opened-by.ts";
import { codePage, NOT_SENT } from "../../http/pages.ts";
import { render } from "../../http/render.ts";
import { sendLoginCode, sendSignUpTakenNotice } from "../../http/send-code.ts";
import { getSession, withNext } from "../../http/session.ts";
import { cancelSignUp, readSignUp, saveSignUp } from "../../http/signup.ts";
import { checkFields, errorOn, type FieldError, FIELDS, signInOtp } from "../../http/fields.ts";
import { type CodeState, messageBody } from "../../http/views/pages.ts";
import { resendNotice, sendError, type SendResult } from "../../usecases/send-code.ts";
import { cancelButton, signUpBody } from "./views.ts";

export const signup = new Hono<AppEnv>();

type Active = { data: SignUpData; tokenHash: string; expiresAt: Date };
/** 登録の完了の応答（src/infra/signup-completion.ts） */
const completed = z.object({ userId: z.string() });

/** 入力の画面。使う人が替わったときは、いつもここから見せ直す */
const SIGNUP = "/signup";
/** 先に受け付けた登録があるので断る。ログイン中でも、ログイン画面の URL が案内を出す（src/features/login） */
const BUSY = "/login?error=signup_busy";

/**
 * 登録の途中の情報。無ければログイン画面（期限が過ぎていれば案内つき）へ、ログイン中ならマイページへ回す。登録を完了する処理が
 * 先に受け付けていれば（済んだ後も）、送ったものは受け付けられないと伝える
 */
async function activeSignUp(c: C): Promise<Active | Response> {
  const s = await readSignUp(c);
  const refused = s.kind === "busy" || s.kind === "done";
  if (refused && c.req.method === "POST") return c.redirect(BUSY);
  if (await getSession(c)) return c.redirect("/mypage");
  if (s.kind === "active") return s;
  if (refused) return c.redirect(BUSY);
  return c.redirect(s.kind === "expired" ? "/login?error=signup_expired" : "/login");
}

/**
 * 送信のときの、登録の途中の情報（activeSignUp）。画面を開いた人（mark は、画面が送った印）が違えば、何も変えずに、いまの人の画面を見せ直す。
 * 前の人の画面から送ると、前の人のアドレスと後の人の LINE のように、2 人の混ざった会員ができるため
 */
async function sentSignUp(c: C, mark?: string): Promise<Active | Response> {
  const s = await activeSignUp(c);
  if (s instanceof Response) return s;
  return (await isOtherSignUp(c, s.data, mark ?? (await sentValues(c))["member"])) ? reopen(c, SIGNUP) : s;
}

/** ログイン画面の URL。登録の後に戻る画面が決まっていれば、引き継ぐ */
const loginPath = (data: SignUpData, query: Record<string, string>) => withNext("/login", data.next, query);

/** 登録を始めた方法（お知らせのメールと、使う人が替わったときの知らせに書く） */
const providerLabel = (data: SignUpData) => (data.account?.providerId === "google" ? "Google" : "LINE");

const iconVersion = async (data: SignUpData) => (data.draftIcon ? sha256(data.draftIcon) : undefined);

async function signUpPage(
  c: C,
  data: SignUpData,
  email: string,
  errors: FieldError[] = [],
  status: 400 | 429 | 503 = 400,
) {
  return render(
    c,
    "会員情報の登録",
    signUpBody({
      member: await signUpMark(c, data),
      switched: await switchedSignUpNotice(c, data, providerLabel(data)),
      username: data.username ?? "",
      iconVersion: await iconVersion(data),
      iconFrom: data.socialIcon ? providerLabel(data) : null,
      verifiedEmail: data.email ?? null,
      email,
      errors,
    }),
    {
      status: errors.length ? status : 200,
      icon: true,
      form: true,
    },
  );
}

/** 初めにメールアドレスの欄へ入れる値。コードの画面から「入力した内容を直す」で戻ったときは前の入力、それ以外は Google の下書き */
const initialEmail = (data: SignUpData) => data.entered?.email ?? data.draftEmail ?? "";

/**
 * 登録の処理が進んでいる間に、この端末が離れた（始め直し・会員のログイン・ログアウト・退会）か。unknown は、D1 の障害などで、確かめられなかった。
 * ログインの Cookie を渡すのは、離れていない（stayed）と確かめられたときだけ
 */
type Leaving = "stayed" | "left" | "unknown";
const NOT_SIGNED_IN: Record<Exclude<Leaving, "stayed">, string> = {
  left: "登録の処理が進んでいる間に、この端末で、ログアウトや、別のログインなどの操作があったため、ログインはしていません。",
  unknown: "登録の後の処理で問題が起きたため、ログインはしていません。",
};
/**
 * 会員はできたが、この端末が離れたか、離れたか分からないとき。いまのログインを置き換えず、登録した人に、ログインしてもらう。いまログイン
 * している人の画面へ移らないよう、転送せずに、ここで知らせる。リンクは、ログイン中の人がいれば、その人がログアウトできるマイページを開き（結果の
 * 付いたログイン画面なので。src/features/login/routes.ts の signedInPath）、いなければ、登録した人が、もともと行くはずだった画面へ進める
 */
const notSignedInPage = (c: C, why: keyof typeof NOT_SIGNED_IN, data: SignUpData) =>
  render(
    c,
    "会員登録",
    messageBody({
      heading: "会員登録は完了しました",
      text: `${NOT_SIGNED_IN[why]}会員の画面を使うときは、確かめたメールアドレスで、ログインしてください。この端末でほかの人がログインしているときは、先に、マイページでログアウトしてください。`,
      href: loginPath(data, { error: "signup_registered" }),
      link: "ログイン画面へ",
    }),
  );

/**
 * 会員を作る前に、途中の情報を受け取る。「登録をやめる」や期限切れ、ほかの画面からの完了が先なら受け取れない（先に受け付けた方だけを有効にする）。
 * いまの内容で登録できなければ（readySignUp）、受け取らずに、入力の画面で続けてもらう
 */
async function receive(c: C, sent: Active, email: string) {
  const { taken, data } = await c.var.store.signUps.claim(sent.tokenHash, signUpMarkExpiresAt(new Date()), (current) =>
    readySignUp(sent.data, current, email),
  );
  if (taken === "done") return { ...sent, data };
  return c.redirect({ busy: BUSY, gone: "/login?error=signup_expired", unready: SIGNUP }[taken]);
}

/** 会員・ログイン方法・ログイン状態を作る。ほかの会員と重なったときは、作らずに知らせる */
async function complete(c: C, sent: Active, email: string) {
  const s = await receive(c, sent, email);
  if (s instanceof Response) return s;
  const { signUps } = c.var.store;
  /**
   * 受け取った印を済んだ印にし、処理の間に、この端末が離れていたかを返す。離れていれば、作ったログイン（session）は消える。会員はもうできている
   * ので、書き換えられなくても登録は完了とし（印は処理中のまま残る）、渡さないログインを消す（消せなくても、だれにも渡らない）
   */
  const finish = async (session: string | null): Promise<Leaving> => {
    try {
      return (await signUps.finish(s.tokenHash, session)) ? "left" : "stayed";
    } catch {
      c.var.emit({ event: "signup.finish_failed" });
      if (session) await c.var.store.sessions.removeByToken(session).catch(() => {});
      return "unknown";
    }
  };
  /** 会員 userId ができた後の仕上げ: 選んだ画像を付け、登録の完了を、確認済みメールアドレスに知らせる。画像を付けられなければ true */
  const settle = async (userId: string | null) => {
    const iconFailed = await finishIcon(c, s, userId);
    sendLater(c, accountRegisteredMail(c.env.config, email, formatJst(new Date())));
    return iconFailed;
  };
  /**
   * 思いがけない失敗。会員ができていない（調べて確かめられた）ときだけ、送り直せるよう途中の情報を戻す。この端末が離れていれば戻さず、一時画像も
   * 消す。会員ができた後の失敗（ログイン状態を作れなかったなど）なら、登録は済んでいるので、仕上げてから、ログインしてもらう
   */
  const failed = async (error: unknown) => {
    const userId = await c.var.store.users.idOf(email);
    if (!userId) {
      const isBack = await signUps.release(s.tokenHash, s.data, new Date(), s.expiresAt);
      if (!isBack && s.data.draftIcon) await c.var.icons.remove(s.data.draftIcon, true);
      throw error;
    }
    c.var.emit({ event: "signup.complete_failed" });
    await settle(userId);
    const leaving = await finish(null);
    if (leaving !== "stayed") return notSignedInPage(c, leaving, s.data);
    return c.redirect(loginPath(s.data, { error: "signup_registered" }));
  };
  let res: Response;
  try {
    res = await c.get("auth").api.completeSignUp({
      body: { email, username: s.data.username, ...(s.data.account ? { account: s.data.account } : {}) },
      headers: c.req.raw.headers,
      asResponse: true,
    });
  } catch (error) {
    return failed(error);
  }
  if (!res.ok) {
    const { code } = await apiError(res);
    // ほかの端末などで、先に同じメールアドレス・同じ LINE・Google のアカウントの登録が済んだ。この登録の途中の情報は使えない
    if (code === SIGNUP_EMAIL_TAKEN || code === SIGNUP_ACCOUNT_TAKEN) {
      await signUps.discard(s.tokenHash);
      if (s.data.draftIcon) await c.var.icons.remove(s.data.draftIcon, true);
      const error = code === SIGNUP_EMAIL_TAKEN ? "signup_registered" : "signup_account_registered";
      return c.redirect(loginPath(s.data, { error }));
    }
    return failed(new Error(`新規登録を完了できませんでした（${res.status}）`));
  }
  // 会員はもうできているので、応答から会員の番号を読めなくても、完了の画面へ進む
  const made = completed.safeParse(
    await res
      .clone()
      .json()
      .catch(() => null),
  );
  const iconFailed = await settle(made.data?.userId ?? null);
  // 離れたかは、ログインの Cookie を渡す直前に確かめる
  const leaving = await finish(await sessionToken(res));
  if (leaving !== "stayed") return notSignedInPage(c, leaving, s.data);
  // 登録を終えたときに 1 回だけ、お住まいの地域を選ぶ画面をはさむ。もともと行くはずだった画面へは、そこから進む
  // （src/features/mypage/area.ts）
  const done = iconFailed ? "registered-icon-failed" : "registered";
  return redirectWithCookies(c, withNext("/mypage/area", s.data.next, { done }), res.headers);
}

/**
 * 入力したメールアドレスにコードを送る。ほかの会員のアドレスなら、コードの代わりにお知らせを送る（画面の応答は同じ）。
 * notified は、お知らせを送ったか（確かめの画面で、どちらのコードを確かめるかに使う）
 */
async function sendCode(c: C, s: Active, email: string, to: "entered" | "known") {
  const sendingAt = new Date();
  const notified = await c.var.store.users.emailTaken(email);
  const result: SendResult = notified
    ? await sendSignUpTakenNotice(c, email, providerLabel(s.data), to)
    : await sendLoginCode(c, email, to);
  if (result.kind === "sent") await c.var.store.codeChecks.clear(s.tokenHash, email, sendingAt);
  return { result, notified };
}

/**
 * email に送ったコードを確かめている途中で障害が起き、使えるか分からなくなっているか。コードが残っているかは調べない（会員のアドレスでは、
 * 残り方が違うことがあり、画面の違いから会員だと分かるため）
 */
const isCodeUnsure = (c: C, { tokenHash }: Active, email: string) => c.var.store.codeChecks.isOpen(tokenHash, email);

signup.get("/signup", async (c) => {
  const s = await activeSignUp(c);
  if (s instanceof Response) return s;
  return signUpPage(c, s.data, initialEmail(s.data));
});

signup.get("/signup/icon", async (c) => {
  const s = await activeSignUp(c);
  if (s instanceof Response || !s.data.draftIcon) return c.notFound();
  const body = await c.var.icons.draft(s.data.draftIcon);
  return body
    ? c.body(body, 200, { "Content-Type": "image/webp", "Cache-Control": "private, no-store" })
    : c.notFound();
});
signup.post(
  "/signup",
  bodyLimit({
    maxSize: profileLimit,
    onError: async (c) => {
      const mark = await openerOf(c.req.raw);
      const s = await (mark === null ? activeSignUp(c) : sentSignUp(c, mark));
      return s instanceof Response ? s : signUpPage(c, s.data, initialEmail(s.data), errorOn("icon", ICON_TOO_BIG));
    },
  }),
  async (c) => {
    const s = await sentSignUp(c);
    if (s instanceof Response) return s;
    const raw = await c.req.parseBody();
    const { email } = emailForm.parse(raw);
    const profile = publicForm.safeParse(raw);
    if (!profile.success) return signUpPage(c, s.data, email, errorOn("icon", "入力を確認してください。"));
    const { username, icon, removeIcon } = profile.data;
    const nameErrors = checkFields([FIELDS.username], { username });
    // 入力の誤りは、まとめて1回で知らせる。メールアドレスがほかの会員のものかは、画面では知らせない（会員かどうかを
    // 分からないようにするため。お知らせのメールを送る）
    const errors = [...(s.data.email ? [] : checkFields([FIELDS.email], { email })), ...nameErrors];
    const failure = await changeDraft(c, s, {
      username: nameErrors.length ? null : username,
      email: errors.length || s.data.email ? null : email,
      icon,
      removeIcon,
      shownIcon: raw["iconVersion"],
    });
    if (failure) errors.push(...errorOn("icon", failure.message));
    if (errors.length) return signUpPage(c, { ...s.data, username }, email, errors, failure?.status);
    if (s.data.email) return complete(c, s, s.data.email);

    const entered = await enterEmail(c, s, email);
    if (typeof entered === "string") return signUpPage(c, s.data, email, errorOn("email", entered));
    await saveSignUp(c, s.tokenHash, (current) => enterSignUp(current, s.data.revision, entered));
    return c.redirect("/signup/verify");
  },
);

/**
 * メールアドレス email をコードで確かめ始める（LINE・Google）。入力を直して送り直したとき、送り先が同じで、前のコードがまだ使えるなら
 * 送り直さない。送り直さなかったときと、間隔の途中で送れなかったときは、そのことを reused に残し、コードの画面で続け方を知らせる。
 * 送れなければ、画面に出す文を返す
 */
async function enterEmail(c: C, s: Active, email: string): Promise<SignUpEntered | string> {
  const before = s.data.entered?.email === email ? s.data.entered : null;
  if (before && isReusable(before) && !(await isCodeUnsure(c, s, email))) return { ...before, reused: true };
  const { result, notified } = await sendCode(c, s, email, "entered");
  const error = sendError(result);
  if (error) return error;
  const sent = { email, sentAt: Date.now() };
  return result.kind === "sent" ? { ...sent, notified } : { ...sent, ...before, notified, reused: true };
}

const CODE_VIEW = {
  heading: "確認コードの入力",
  action: "/signup/verify",
  resendAction: "/signup/resend",
  backHref: "/signup",
  backLabel: "入力した内容を直す",
};
type Entered = Active & { entered: SignUpEntered; username: string };

/**
 * コードを入力する画面。前のコードを使えるか分からなくなっていれば、送り直して続けられることを案内する。画面を開いたとき（state が無い）は、
 * 新しいコードを送らずに進んだときと、前のコードが使えないときも
 */
async function verifyPage(c: C, s: Entered, state?: CodeState) {
  const { email, reused } = s.entered;
  const isUnsure = (await isCodeUnsure(c, s, email)) || (!state && (reused || !isReusable(s.entered)));
  const notice = isUnsure ? NOT_SENT : state?.notice;
  const member = await signUpMark(c, s.data);
  const view = { ...CODE_VIEW, field: signInOtp(c.env.config), member, foot: cancelButton(member) };
  return codePage(c, email, view, { ...state, notice: notice ?? null });
}

/** 登録の途中の情報 s を、コードを入力する段階のものにする。まだなら入力の画面へ回す */
function enteredOf(c: C, s: Active | Response): Entered | Response {
  if (s instanceof Response) return s;
  const { entered, editing, username } = s.data;
  return entered && username && !editing ? { ...s, entered, username } : c.redirect(SIGNUP);
}

signup.get("/signup/verify", async (c) => {
  const s = enteredOf(c, await activeSignUp(c));
  if (s instanceof Response) return s;
  return verifyPage(c, s);
});

// 結果を出した画面（アドレスは送り先のまま）を開き直したとき。コードは送らない
signup.get("/signup/resend", (c) => c.redirect("/signup/verify"));

signup.post("/signup/resend", async (c) => {
  const s = enteredOf(c, await sentSignUp(c));
  if (s instanceof Response) return s;
  const { email } = s.entered;
  const { result, notified } = await sendCode(c, s, email, "known");
  if (result.kind === "sent") {
    const entered = { email, sentAt: Date.now(), notified };
    await saveSignUp(c, s.tokenHash, (current) => resendSignUp(current, entered));
  }
  return verifyPage(c, s, { errors: errorOn("otp", sendError(result)), notice: resendNotice(result) });
});

/**
 * 入力したメールアドレスのコードを確かめる。verified は本人のアドレスで会員がいない、registered は本人のアドレスだが
 * 確かめるあいだに同じアドレスの会員ができた（ほかの画面で登録が済んだなど）、refused は通らなかった
 */
type Verdict = "verified" | "registered" | "refused";

async function verifyCode(c: C, { email, notified }: SignUpEntered, otp: string): Promise<Verdict> {
  // お知らせを送った（ほかの会員のアドレス）ときは、会員を作らず・ログインもさせず、違うコードと同じに断る。会員本人のログインのコードには
  // 触れない（ここで間違えられただけで、使えなくしない）
  if (notified) {
    await refuseNoticeCode(c, email, otp);
    return "refused";
  }
  // 会員のいないアドレスなら、Better Auth はコードを確かめて消したあと、会員を作るところで止める（SIGNUP_REQUIRED）
  const {
    res,
    err: { code },
  } = await signInWithCode(c, email, otp);
  if (res.ok) {
    // 確かめるあいだに同じアドレスの会員ができ、そのログインになった。ここではログインさせず、できたログイン状態は消す
    const token = await sessionToken(res);
    if (token) await c.var.store.sessions.removeByToken(token);
    return "registered";
  }
  return code === SIGNUP_REQUIRED ? "verified" : "refused";
}

signup.post("/signup/verify", async (c) => {
  const s = enteredOf(c, await sentSignUp(c));
  if (s instanceof Response) return s;
  const { otp } = await readForm(c, otpForm);
  const invalid = checkFields([signInOtp(c.env.config)], { otp });
  if (invalid.length) return verifyPage(c, s, { errors: invalid, otp });
  // コードは、合うと消える。その後に障害が起きたときに、消えたコードの画面へ案内なしで進ませないよう、確かめる前に印を付け、違っただけなら
  // 外す（障害が起きた後では、続いていて書けないことがある）
  const { email } = s.entered;
  const { codeChecks } = c.var.store;
  const check = await codeChecks.begin(s.tokenHash, email, s.expiresAt);
  const verdict = await verifyCode(c, s.entered, otp);
  if (verdict === "refused") {
    await codeChecks.refuse(check, s.tokenHash, s.entered.sentAt);
    return verifyPage(c, s, { errors: errorOn("otp", CODE_REFUSED), otp });
  }
  if (verdict === "registered") {
    await cancelSignUp(c, s.tokenHash);
    return c.redirect(loginPath(s.data, { error: "signup_registered" }));
  }
  return complete(c, s, email);
});

// 登録をやめる。登録の途中の情報と一時画像を消し、ログイン画面に戻る（会員はまだ作られていない）。やめたと答えるのは、その登録から会員を
// 作らないと言い切れるとき（途中の情報を消せたか、取り消し・期限切れでもう無い）だけ。登録を完了する処理が先に受け付けて
// いれば（済んだ後も）断り、Cookie が無くてどの登録か分からなければ何も言わない
signup.post("/signup/cancel", async (c) => {
  const s = await readSignUp(c);
  if (s.kind === "none") return c.redirect("/login");
  if (s.kind === "active" && (await isOtherSignUp(c, s.data, (await sentValues(c))["member"])))
    return reopen(c, SIGNUP);
  const cancelled = s.kind === "active" ? await cancelSignUp(c, s.tokenHash) : s.kind === "expired";
  const next = s.kind === "active" ? s.data.next : null;
  return c.redirect(cancelled ? withNext("/login", next, { done: "signup_cancelled" }) : BUSY);
});

/** 登録画面の一時画像を公開して、できた会員のアイコンにする。できなかったら true（登録は終わっているので、あとで登録してもらう） */
async function finishIcon(c: C, s: Active, userId: string | null) {
  const draft = s.data.draftIcon;
  if (!draft) return false;
  let attached = false;
  try {
    const key = userId && (await c.var.icons.publish(draft));
    if (userId && key) {
      const kept = await c.var.store.users.addIcon(userId, key).catch(() => null);
      attached = kept !== null;
      if (kept !== key) await c.var.icons.remove(key);
    }
  } catch {
    c.var.emit({ event: "icon.publish_failed" });
  }
  await c.var.icons.remove(draft, true);
  return !attached;
}

const ICON_CHANGED = {
  message: "別の画面でアイコンが変更されました。画像を確認してもう一度送信してください。",
  status: 400 as const,
};
/** 入力の画面から送ったもの。username と email は、誤りがあって変えないなら null（email は、確かめ終えていて、入力しないときも） */
type Sent = {
  username: string | null;
  email: string | null;
  icon: File | undefined;
  removeIcon: string | undefined;
  shownIcon: unknown;
};

/** これから、前に確かめ始めたのとは別のアドレスにコードを送るか。別のタブで直している途中なら、そのタブのアドレスが分からないので、別とみなす */
const isMoving = ({ editing, entered }: SignUpData, email: string | null) =>
  email !== null && (editing === true || email !== entered?.email);

/**
 * 登録の途中のユーザーネームとアイコンを入れ替える。できなければ、画面に出す文を返す。入力を直している間は公開名と画像を一緒に保持し、前の確認画面
 * からの登録を止める。同じ宛先に4分以内なら再送しないよう、前回の入力と送信時刻は残す。アドレスだけを変えるときも、これからコードを送る間に、別の
 * タブで直されたと分かるように、直し始めたことを残す
 */
async function changeDraft(c: C, s: Active, { username, email, icon, removeIcon, shownIcon }: Sent) {
  // 選択・解除がなければ、その画面で確認した一時画像だけを引き継ぐ。
  const keepIcon = !icon && !removeIcon;
  if (keepIcon && shownIcon !== (await iconVersion(s.data))) return ICON_CHANGED;
  const renamed = username === s.data.username ? null : username;
  if (keepIcon && renamed === null && !isMoving(s.data, email)) return null;
  const saved = icon ? await uploadIcon(c, icon, "signup-icon:" + s.tokenHash, true) : null;
  if (saved && "message" in saved) return saved;
  const edit = { revision: crypto.randomUUID(), username: renamed, icon: keepIcon ? null : { key: saved?.key } };
  return (await saveDraft(c, s, edit)) ? null : ICON_CHANGED;
}

/** 直した途中の情報を残し、使わなくなった一時画像を消す。その前に、別のタブで画像が替わっていて、残さなかったときだけ false */
async function saveDraft(c: C, s: Active, edit: SignUpEdit) {
  const seen = s.data;
  const saved = await saveSignUp(c, s.tokenHash, (current) => editSignUp(seen, current, edit));
  const after = saved ? saved.after : editSignUp(seen, seen, edit);
  // 残さなかったときも、いまの中身にする（断った画面で、替わった画像を確かめられるように）
  s.data = after ?? saved?.before ?? seen;
  if (!after) return false;
  // 消すのは、書き換える直前に置いてあった画像（この送信が読んだ後に、別の送信が置いたものかもしれない）。画像を置いている間に、取り消されたか、
  // 登録を完了する処理が受け取っていれば、置いた画像を、だれも使わない
  const unused = saved ? saved.before.draftIcon : edit.icon?.key;
  if (unused && (!saved || unused !== after.draftIcon)) await c.var.icons.remove(unused, true);
  return true;
}
