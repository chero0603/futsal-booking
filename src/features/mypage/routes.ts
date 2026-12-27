// マイページ。お住まいの地域は area.ts
import { areaOf } from "../../domain/area.ts";
import { sha256 } from "../../domain/hash.ts";
import { dateOf } from "../../domain/jst.ts";
import { longDate } from "../../domain/schedule.ts";
import { normalized, phoneTakenError, sentValues } from "../../http/forms.ts";
import { checkFields, FIELDS, errorOn, pageError, type FieldError } from "../../http/fields.ts";
import { bodyLimit } from "hono/body-limit";
import { ICON_DELETE_UNAVAILABLE, ICON_TOO_BIG, ICON_UNAVAILABLE } from "../../domain/icon.ts";
import { publicForm, profileLimit, uploadIcon } from "../../http/public-profile.ts";
import type { C, Session } from "../../http/context.ts";
import type { MypageView } from "./views.ts";
import { Hono } from "hono";
import { z } from "zod";
import type { AppConfig } from "../../config.ts";
import {
  canRemove,
  fullName,
  type LinkedAccount,
  mailEnabled,
  type Member,
  otherLoginsPhrase,
  phoneOf,
  recommendsOtherLogins,
} from "../../domain/member.ts";
import { deviceLabel, formatJst } from "../../domain/ua.ts";
import { loginError } from "../../http/auth-response.ts";
import { recordOwnAction } from "../../http/actor.ts";
import type { AppEnv } from "../../http/context.ts";
import { inApp } from "../../http/in-app.ts";
import { isOtherMember, reopen, switchedNotice } from "../../http/opened-by.ts";
import { currentDeviceHash, notifyMemberChange, takenCheckLimit } from "../../http/member.ts";
import { pushOf } from "../../http/push.ts";
import { render } from "../../http/render.ts";
import { getSession, requireFresh, toLogin } from "../../http/session.ts";
import { homeArea } from "./area.ts";
import { LINE_LEFT } from "../../http/views/line-permission.ts";
import { type MethodRow, mypageBody } from "./views.ts";

export const mypage = new Hono<AppEnv>();
mypage.route("/", homeArea);

// クエリのコードで引くので、Object.prototype の名前（constructor など）が当たらないよう Map にする
const NOTICES = new Map(
  Object.entries({
    "public-profile": "公開プロフィールを更新しました。",
    linked: "ログイン方法を追加しました。",
    unlinked: "ログイン方法を解除しました。",
    "unlinked-line": `ログイン方法を解除しました。${LINE_LEFT}`,
    passkey: "顔・指紋でログインできるようにしました。",
    "passkey-deleted": "パスキーを削除しました。",
    email: "メールアドレスを登録しました。",
    customer: "お客様情報を更新しました。",
    "home-area": "お住まいの地域を登録しました。",
    "registered-icon-failed": "会員登録が完了しました。アイコンを保存できなかったため、もう一度選んでください。",
    registered:
      "会員登録が完了しました。「顔・指紋でログインできるようにする」を押すと、次回から簡単にログインできます。",
    revoked: "ほかの端末をログアウトしました。",
  }),
);
/** 操作を終えた後の知らせ。アプリの中には、会員登録の後に勧める「顔・指紋でログインできるようにする」のボタンが無い */
function noticeOf(c: C) {
  const done = c.req.query("done") ?? "";
  return done === "registered" && inApp(c) ? "会員登録が完了しました。" : (NOTICES.get(done) ?? null);
}

/** ログイン方法の一覧（登録済みか、押せる操作） */
function methodRows(config: AppConfig, user: Member, accounts: LinkedAccount[]): MethodRow[] {
  const enabled = config.providers;
  const methods: MethodRow[] = [];
  for (const [id, name] of [
    ["line", "LINE"],
    ["google", "Google"],
  ] as const) {
    const linked = accounts.some((a) => a.providerId === id);
    if (!enabled[id] && !linked) continue;
    methods.push(
      linked
        ? {
            name,
            status: "登録済み",
            action: canRemove(config, user, accounts, id)
              ? { href: `/unlink/${id}`, label: "解除", danger: true }
              : undefined,
          }
        : { name, status: "未登録", action: enabled[id] ? { href: `/link/${id}`, label: "登録する" } : undefined },
    );
  }
  return methods;
}

const customerEdit = "/mypage?edit=customer#customer";
const freshCustomer = (c: C) => requireFresh(c, customerEdit, "お客様情報の変更");
/** お客様情報の項目（どれも任意） */
const customerForm = z.object({
  familyName: normalized(FIELDS.familyName.rule),
  givenName: normalized(FIELDS.givenName.rule),
  familyNameKana: normalized(FIELDS.familyNameKana.rule),
  givenNameKana: normalized(FIELDS.givenNameKana.rule),
  phone: normalized(FIELDS.phone.rule),
});
const CUSTOMER = customerForm.keyof().options;

function customerValues(user: Member) {
  return {
    familyName: user.familyName ?? "",
    givenName: user.givenName ?? "",
    familyNameKana: user.familyNameKana ?? "",
    givenNameKana: user.givenNameKana ?? "",
    phone: phoneOf(user) ?? "",
  };
}
// 別の画面からの変更を、古い入力で上書きしない。本人確認にはセッションを使う。
const revisionOf = (user: Member) => sha256(JSON.stringify([user.id, customerValues(user)]));

mypage.post("/mypage/customer", async (c) => {
  const s = await freshCustomer(c);
  if (s instanceof Response) return s;
  const sent = await sentValues(c);
  const revision = await revisionOf(s.user);
  if (sent["revision"] !== revision) {
    return showPage(c, s, undefined, 400, {
      revision,
      values: customerValues(s.user),
      errors: pageError("登録情報が変わりました。最新の内容を確認して、もう一度入力してください。"),
    });
  }
  const errors = checkFields(
    CUSTOMER.map((id) => FIELDS[id]),
    sent,
  );
  const values = customerForm.parse(sent);
  const invalid = (errors: FieldError[]) => showPage(c, s, undefined, 400, { revision, values, errors });
  if (errors.length) return invalid(errors);
  const previous = customerValues(s.user);
  const phoneChanged = previous.phone !== values.phone;
  const changed = CUSTOMER.some((id) => values[id] !== previous[id]);
  if (phoneChanged && values.phone) {
    const limited = await takenCheckLimit(c);
    if (limited) return invalid(errorOn("phone", limited));
  }
  if (!(await c.var.store.users.saveCustomer(s.user.id, previous, values, new Date()))) {
    return invalid(
      changed && (await c.var.store.users.phoneTaken(values.phone, s.user.id))
        ? phoneTakenError(c.env.config)
        : errorOn("phone", "登録情報が変わりました。マイページを開き直してください。"),
    );
  }
  // 電話番号の変更は操作の記録に残す（お名前の変更は残さない）
  if (phoneChanged) await recordOwnAction(c, "account.change_phone", s.user.id);
  if (changed) notifyMemberChange(c, s.user, "お客様情報");
  return c.redirect("/mypage?done=customer#customer");
});

mypage.get("/mypage", async (c) => {
  if (c.req.query("edit") === "customer") {
    const s = await freshCustomer(c);
    if (s instanceof Response) return s;
    const { user } = s;
    return showPage(c, s, undefined, 200, {
      revision: await revisionOf(user),
      values: customerValues(user),
      errors: [],
    });
  }
  const s = await getSession(c);
  if (!s) return toLogin(c);
  return showPage(c, s);
});
async function showPage(
  c: C,
  s: Session,
  edit?: MypageView["edit"],
  status?: 200 | 400 | 429 | 503,
  customer?: MypageView["customer"],
) {
  const { user, session } = s;
  const { familyName, givenName, familyNameKana, givenNameKana, phone } = customerValues(user);
  const accounts = await c.var.store.accounts.list(user.id);
  const passkeys = await c.var.store.passkeys.list(user.id);
  const sessions = await c.var.store.sessions.listActive(user.id, new Date());
  const history = await c.var.store.auditLog.history(user.id);
  const newDevices = await c.var.store.devices.recentNew(
    user.id,
    new Date(Date.now() - 7 * 864e5),
    (await currentDeviceHash(c)) ?? "",
  );

  const methods = methodRows(c.env.config, user, accounts);
  const app = inApp(c);
  const { termsUrl, privacyUrl, supportUrl } = c.env.config;

  return render(
    c,
    "マイページ",
    mypageBody({
      member: user.id,
      username: user.username,
      edit,
      customer,
      mailEnabled: mailEnabled(c.env.config),
      iconKey: user.iconKey ?? null,
      name: fullName(familyName, givenName),
      kana: fullName(familyNameKana, givenNameKana),
      email: user.email,
      phone,
      homeArea: areaOf(user.homeArea ?? "")?.label ?? "",
      createdAt: longDate(dateOf(new Date(user.createdAt))),
      push: await pushOf(c),
      app,
      methods,
      passkeys: passkeys.map((p) => ({
        id: p.id,
        name: p.name || "パスキー",
        createdAt: p.createdAt ? longDate(dateOf(new Date(p.createdAt))) : "",
        singleDevice: !p.backedUp,
      })),
      recommendOthers:
        !app && recommendsOtherLogins(c.env.config, user, accounts, passkeys.length)
          ? otherLoginsPhrase(c.env.config)
          : null,
      sessions: sessions.map((r) => ({
        label: deviceLabel(r.userAgent),
        lastUsed: formatJst(new Date(r.updatedAt)),
        current: r.id === session.id,
      })),
      newDevices: newDevices.map((d) => ({ label: d.label, when: formatJst(new Date(d.notifiedAt)) })),
      // 運営（管理者）の操作は「運営」とだけ出し、管理者と理由は出さない
      history: history.map((h) => ({
        action: h.action,
        when: formatJst(new Date(h.createdAt)),
        device: h.actorType === "member" ? (h.device ?? deviceLabel(null)) : "運営",
      })),
      termsUrl,
      privacyUrl,
      supportUrl,
      notice: edit || customer ? null : noticeOf(c),
      error: c.req.query("error") ? loginError(c.req.query("error")) : await switchedNotice(c),
    }),
    { form: true, icon: true, status },
  );
}

const iconError = (c: C, s: Session, message: string, status: 400 | 429 | 503, username = s.user.username) =>
  showPage(c, s, { username, errors: [{ field: "icon", message }] }, status);
/** 画面を開いた会員の番号。views.ts の editor が、フォームのはじめの欄（openedBy）に入れる */
const OPENER = /^--[^\r\n]+\r\nContent-Disposition: form-data; name="member"\r\n\r\n([^\r\n]*)\r\n/i;
/**
 * 大きすぎて受け取らない送信の、画面を開いた会員の番号。はじめの 1KB ほどだけを読む。写しから読むのは、送られたものを途中まで読んでやめると、
 * 送り終わる前に接続が切れて、画面が出ないことがあるため。送る長さが分からず、もう途中まで読んだもの（ブラウザは送らない）は、null
 */
async function openerOf(request: Request) {
  if (request.body?.locked) return null;
  const reader = request.clone().body?.pipeThrough(new TextDecoderStream()).getReader();
  let head = "";
  while (reader && head.length < 1024) {
    const { done, value } = await reader.read();
    if (done) break;
    head += value;
  }
  await reader?.cancel();
  return head.match(OPENER)?.[1] ?? "";
}
mypage.post(
  "/mypage/public-profile",
  bodyLimit({
    maxSize: profileLimit,
    onError: async (c) => {
      const s = await getSession(c);
      if (!s) return toLogin(c);
      const opener = await openerOf(c.req.raw);
      if (opener !== null && opener !== s.user.id) return reopen(c, "/mypage");
      return iconError(c, s, ICON_TOO_BIG, 400);
    },
  }),
  async (c) => {
    const s = await getSession(c);
    if (!s) return toLogin(c);
    // 画像を保存する前に確かめる
    if (await isOtherMember(c)) return reopen(c, "/mypage");
    const form = publicForm.safeParse(await c.req.parseBody());
    if (!form.success) return iconError(c, s, "入力を確認してください。", 400);
    const { username, icon, removeIcon } = form.data;
    const errors = checkFields([FIELDS.username], { username });
    if (errors.length) return showPage(c, s, { username, errors }, 400);
    if (icon || removeIcon) return updateIcon(c, s, icon, username);
    if (username !== s.user.username) {
      await c.var.store.users.saveUsername(s.user.id, username);
      notifyMemberChange(c, s.user, "公開プロフィール");
    }
    return c.redirect("/mypage?done=public-profile#public-profile");
  },
);

mypage.post("/sessions/revoke-others", async (c) => {
  if (!(await getSession(c))) return toLogin(c);
  if (await isOtherMember(c)) return reopen(c, "/mypage");
  const auth = c.get("auth");
  const revoked = await auth.whileSignedIn(() => auth.api.revokeOtherSessions({ headers: c.req.raw.headers }));
  return revoked ? c.redirect("/mypage?done=revoked") : toLogin(c);
});

async function updateIcon(c: C, s: Session, icon: File | undefined, username: string) {
  const userId = s.user.id;
  const { users } = c.var.store;
  const saved = icon ? await uploadIcon(c, icon, "icon:" + userId, false) : null;
  if (saved && "message" in saved) return iconError(c, s, saved.message, saved.status, username);
  const key = saved?.key ?? null;
  const swapped = await users.swapIcon(userId, key, username).catch(() => undefined);
  if (!swapped) {
    if (key) await c.var.icons.remove(key);
    return swapped === null ? toLogin(c) : iconError(c, s, ICON_UNAVAILABLE, 503, username);
  }
  if (swapped.previous) {
    const removed = await c.var.icons.remove(swapped.previous);
    if (!removed && !key) {
      await users.undoRemoval(userId, swapped.previous, swapped.previousName, username);
      return iconError(c, s, ICON_DELETE_UNAVAILABLE, 503, username);
    }
  }
  if (key !== s.user.iconKey || username !== s.user.username) notifyMemberChange(c, s.user, "公開プロフィール");
  return c.redirect("/mypage?done=public-profile#public-profile");
}
