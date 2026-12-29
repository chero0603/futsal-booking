// 画面の流れのテスト（src/features/）の補助。会員を置く・ログインする・LINE と Google の応答を差し替える・画面の中身を読み取る
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { TestContext } from "node:test";
import { type App, startApp } from "./app.ts";
import { rowsOf } from "./d1.ts";
import { T0 } from "./helpers.ts";

export const MINUTE = 60_000;
export const TARO = "taro@example.jp";
export type Tab = ReturnType<App["browser"]>;
export type Provider = "line" | "google";
type Res = Awaited<ReturnType<Tab["get"]>>;

/** 会員を置く。既定は、任意の項目も登録した会員 u1 */
export function addMember({ db }: App, over: Record<string, string | number | null> = {}) {
  const row = {
    id: "u1",
    name: "山田 太郎",
    email: TARO,
    emailVerified: 1,
    createdAt: new Date(T0).toISOString(),
    updatedAt: new Date(T0).toISOString(),
    username: "たろう",
    familyName: "山田",
    givenName: "太郎",
    familyNameKana: "ヤマダ",
    givenNameKana: "タロウ",
    phoneNumber: "09011112222",
    ...over,
  };
  const names = Object.keys(row);
  db.prepare(
    `INSERT INTO "user" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).run(...Object.values(row));
}

export const addOther = (app: App, over: Record<string, string | number | null> = {}) => {
  addMember(app, { id: "u2", email: "jiro@example.jp", phoneNumber: "09033334444", ...over });
};

/** 会員 userId に LINE・Google を連携する */
export const addAccount = ({ db }: App, provider: string, userId = "u1") =>
  db
    .prepare(
      'INSERT INTO "account" ("id", "accountId", "providerId", "userId", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      `a-${provider}`,
      `${provider}-1`,
      provider,
      userId,
      ...Array.from({ length: 2 }, () => new Date(T0).toISOString()),
    );

/** 会員 userId のパスキーを置く */
export const addPasskey = ({ db }: App, id: string, over: Record<string, string | number | null> = {}) => {
  const row = {
    id,
    name: "iPhone",
    publicKey: "k",
    userId: "u1",
    credentialID: `c-${id}`,
    counter: 0,
    deviceType: "multiDevice",
    backedUp: 1,
    createdAt: new Date(T0).toISOString(),
    ...over,
  };
  const names = Object.keys(row);
  db.prepare(
    `INSERT INTO "passkey" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
  ).run(...Object.values(row));
};

export const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
/** iPhone の Safari のブラウザ */
export function iphone(app: App) {
  const tab = app.browser();
  tab.headers.set("user-agent", IPHONE);
  return tab;
}

/** 届いた最後のメールの確認コード */
export const lastCode = (app: App) =>
  /コード (\d+)/.exec(app.mails().at(-1)?.subject ?? "")?.[1] ?? assert.fail("コードが届かない");
/** 再送の間隔の途中なので、新しいコードを送らずに、コードを入れる画面へ進んだときの知らせ（会員登録・ログイン・メールアドレスの変更） */
export const NOT_SENT =
  "info: 前のコードで進めないときは、再送ボタンが押せるようになってから、コードを再送してください。";
/** アドレスを入れただけの人が見る画面（ログインと会員登録）の、コードが通らなかったときの文。理由を分けない */
export const CODE_REFUSED =
  "コードが違うか、使えなくなっています。入れ直しても進めないときは、コードを再送してください。使えるのは5分以内で、3回間違えると使えなくなります。";
/** コードを置く表（src/infra/db/codes.ts の TABLES） */
const CODE_TABLES = ["verification", "staffVerification", "adminVerification"];
/**
 * 違うコード。いま表にあるどのコードとも重ならない。届いたメールだけを見て決めると、作っても届けないコード（会員のアドレスでの登録・使えない
 * アドレスでのログイン）と、100 万分の 1 で重なる（#268）
 */
export function wrongCode(app: App) {
  const placed = CODE_TABLES.flatMap((table) =>
    rows(app, table, "value").map(([value]) => String(value).split(":")[0]),
  );
  const isPlaced = (otp: string) => placed.includes(createHash("sha256").update(otp).digest("base64url"));
  return ["000000", "111111", "222222", "333333", "444444"].find((otp) => !isPlaced(otp)) ?? assert.fail("選べない");
}
let repeats = 0;
/**
 * from 通めより後に届いたコードと、entered（前に届いたコードか、入れた違うコード）に、同じものがあるか。100 万分の 1 で起き、どのコードで通った
 * のかを見分けられないので、その回をはじめからやり直す。いつも同じコードなら、やり直し続けずに落とす
 */
export function hasSameCode(app: App, from: number, ...entered: string[]) {
  const arrived = app
    .mails()
    .slice(from)
    .flatMap(({ subject }) => /コード (\d+)/.exec(subject)?.[1] ?? []);
  const isSame = new Set([...entered, ...arrived]).size < entered.length + arrived.length;
  if (isSame) assert.ok(++repeats < 1000, "同じコードばかりが届く");
  return isSame;
}
/**
 * 画面（html）の、確認コードの欄に入れたコードを伏せる。違うコードは、置いてあるコードによって変わるので、2 つの画面を見比べるときに使う。
 * ほかの所は伏せない（片方の画面だけに 6 桁が出れば、会員かどうかが分かる）
 */
export const hideCode = (html: string) =>
  html.replaceAll(/(?<=<input id="otp" [^>]* value=")\d+(?=")/g, "入れたコード");

/** メールのコードでログインする（会員がいなければ、新規登録の画面へ進む）。戻り先があれば、next に「?next=…」を渡す */
export async function signIn(app: App, tab: Tab, email = TARO, next = "") {
  await tab.post(`/login/email${next}`, { email });
  return tab.post(`/login/email/verify${next}`, { otp: lastCode(app) });
}

/** 使う人が替わったので、いまの人に見せ直す画面のパス（src/http/opened-by.ts）。ほかの理由で移るだけなら null */
export const reopens = ({ status, location, headers }: Res) =>
  status === 302 && headers.getSetCookie().some((cookie) => cookie.startsWith("switched=")) ? location : null;
/** 欄の値を、ブラウザが読むとおりに戻す（html の逆） */
const unescaped = (value: string) =>
  value
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
/** 画面（html）のフォームが、見えている欄のほかに送る値（見せた内容と、開いた人の印） */
export const sentBy = (html: string) =>
  Object.fromEntries(
    [...html.matchAll(/<input type="hidden" name="([^"]*)" value="([^"]*)">/g)].map(([, name = "", value = ""]) => [
      name,
      unescaped(value),
    ]),
  );
/** 画面（html）の、開いた人の印を伏せる。印は開くたびに変わるので、2 つの画面を見比べるときに使う */
export const hideMarks = (html: string) => html.replaceAll(/(?<= name="member" value=")[^"]+/g, "＊");
/**
 * 画面かファイルから、乱数とハッシュ（ID・共有の合い言葉・暗号にした印・スクリプトと CSS の版）を除いたもの。どれも 32 文字以上で、
 * 数字が入る。電話番号の下 4 桁や金額のような短い並びが出ていないことを確かめるときに、たまたま同じ並びが入っていても、漏れたと取り違えない
 * ように使う（#251）
 */
export const withoutRandom = (text: string) => text.replaceAll(/(?=[\w-]*\d)[\w-]{32,}/g, "＊");
/** 退会の画面を開いて、見せた内容のまま、退会を押す */
export const pressLeave = async (tab: Tab) =>
  tab.post("/account/delete", sentBy((await tab.get("/account/delete")).text));

/** D1 の全部の表（認証の API を呼んだ回数を除く）・R2 の画像・送ったメール */
const everything = (app: App) => ({
  tables: app.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name <> 'rateLimit' ORDER BY name")
    .all()
    .map(({ name }) => [name, app.db.prepare(`SELECT * FROM "${String(name)}"`).all()]),
  icons: [...app.icons],
  mails: app.mails(),
});
/** send が、何も変えず、メールも送らないことを確かめる */
export async function keeps<T>(app: App, send: () => Promise<T>) {
  await app.settle();
  const before = everything(app);
  const result = await send();
  await app.settle();
  assert.deepEqual(everything(app), before);
  return result;
}

/** 時計を T0 で止めて、アプリを動かす */
export function startAt(t: TestContext, over?: Parameters<typeof startApp>[1]) {
  t.mock.timers.enable({ apis: ["Date"], now: T0 });
  return startApp(t, over);
}

/** 会員 u1 がログインしたところ */
export async function signedIn(
  t: TestContext,
  member: Record<string, string | number | null> = {},
  over?: Parameters<typeof startApp>[1],
) {
  const app = startAt(t, over);
  addMember(app, member);
  const tab = app.browser();
  const id = `s-${app.mails().length}`;
  const token = "token-value-0123456789abcdef";
  const at = new Date(T0).toISOString();
  app.db
    .prepare(
      'INSERT INTO "session" ("id", "expiresAt", "token", "createdAt", "updatedAt", "userId") VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(id, new Date(T0 + 60 * 24 * 60 * MINUTE).toISOString(), token, at, at, "u1");
  tab.cookies.set("better-auth.session_token", await signed(app, token));
  return { app, tab };
}

/** マイページの「編集」で、お客様情報を保存する（省いた欄は addMember の会員のまま） */
export async function saveCustomer(tab: Tab, values: Record<string, string>) {
  const revision = screen(await tab.get("/mypage?edit=customer")).values["revision"] ?? "";
  const member = {
    familyName: "山田",
    givenName: "太郎",
    familyNameKana: "ヤマダ",
    givenNameKana: "タロウ",
    phone: "09011112222",
  };
  return tab.post("/mypage/customer", { revision, ...member, ...values });
}

export const OWNER = "owner@example.jp";

/** 施設を足す */
export const addTenant = ({ db }: App, id: string, name: string) =>
  db
    .prepare('INSERT INTO "tenant" ("id", "name", "slug", "createdAt") VALUES (?, ?, ?, ?)')
    .run(id, name, id, new Date().toISOString());

/** スタッフ id を足し、施設に所属させる */
export function addStaff({ db }: App, id: string, email: string, tenantId: string, role: string) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO "staffUser" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)',
  ).run(id, "", email, now, now);
  db.prepare(
    'INSERT INTO "tenantMember" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)',
  ).run(`${id}-${tenantId}`, tenantId, id, role, now);
}

/** スタッフとして、メールのコードでログインしたブラウザ */
export async function staffTab(app: App, email: string) {
  const tab = app.browser();
  // 少し前に同じアドレスで頼んでいれば、送り直さずに、続け方を知らせる画面へ進む
  assert.match((await tab.post("/staff/login", { email })).location ?? "", /^\/staff\/login\/code(\?sent=recent)?$/);
  await app.settle();
  assert.equal((await tab.post("/staff/login/verify", { otp: lastCode(app) })).location, "/staff");
  return tab;
}

/** 施設 t1「うみ」のスタッフ s1 が、ログインしたところ */
export async function signedInStaff(t: TestContext, role = "owner") {
  const app = startApp(t);
  addTenant(app, "t1", "うみ");
  addStaff(app, "s1", OWNER, "t1", role);
  return { app, tab: await staffTab(app, OWNER) };
}

/** スタッフ id の名前を決める */
export const named = ({ db }: App, id: string, name: string) =>
  db.prepare('UPDATE "staffUser" SET "name" = ? WHERE "id" = ?').run(name, id);

/** スタッフのアカウントの画面を開いて、その画面から action へ送る */
export const sendOwn = async (tab: Tab, action: string, values: Record<string, string> = {}) =>
  tab.post(action, { ...sentBy((await tab.get("/staff/account")).text), ...values });

/** スタッフ s1 が、担当者として招待する */
export const inviteStaff = ({ db }: App, id: string, tenantId: string, email: string) =>
  db
    .prepare(
      `INSERT INTO "tenantInvitation" ("id", "organizationId", "email", "role", "status", "expiresAt", "createdAt", "inviterId")
       VALUES (?, ?, ?, 'member', 'pending', '2999-01-01T00:00:00.000Z', ?, 's1')`,
    )
    .run(id, tenantId, email, new Date().toISOString());

export const ADMIN = "boss@example.jp";

/** パスキーの登録を待っている（招待された）サービス管理者を置く */
export function addAdmin({ db }: App, id = "boss", email = ADMIN) {
  const now = new Date().toISOString();
  const later = new Date(Date.now() + 60 * MINUTE).toISOString();
  db.prepare(
    'INSERT INTO "adminUser" ("id", "name", "email", "emailVerified", "joinedBefore", "inviteExpiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, 0, ?, ?, ?)',
  ).run(id, email, email, later, now, now);
}

/** 管理者 id のパスキーを置く */
export const addAdminPasskey = ({ db }: App, id = "boss") =>
  db
    .prepare(
      'INSERT INTO "adminPasskey" ("id", "publicKey", "userId", "credentialID", "counter", "deviceType", "backedUp") VALUES (?, ?, ?, ?, 0, ?, 1)',
    )
    .run(`passkey-${id}`, "k", id, `credential-${id}`, "multiDevice");

/** 管理者 id を置き、メールのコードで入ったあと、パスキーでログインしたことにしたブラウザ */
export async function adminTab(app: App, id = "boss", email = ADMIN) {
  addAdmin(app, id, email);
  const tab = app.browser();
  assert.equal((await tab.post("/admin/login", { email })).location, "/admin/login/code");
  await app.settle();
  assert.equal((await tab.post("/admin/login/verify", { otp: lastCode(app) })).location, "/admin/passkey");
  addAdminPasskey(app, id);
  app.db.prepare('UPDATE "adminSession" SET "passkeyId" = ? WHERE "userId" = ?').run(`passkey-${id}`, id);
  return tab;
}

/** 管理者 boss が、ログインしたところ */
export async function signedInAdmin(t: TestContext) {
  const app = startApp(t);
  return { app, tab: await adminTab(app) };
}

const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));

/** Better Auth のセッションの Cookie の値（HMAC-SHA256 の署名つき） */
async function signed(app: App, token: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(app.bindings.secrets.authSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(token));
  return encodeURIComponent(`${token}.${base64(new Uint8Array(mac))}`);
}

const base64url = (v: object) =>
  base64(new TextEncoder().encode(JSON.stringify(v)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
export const idToken = (profile: object) => `${base64url({ alg: "none" })}.${base64url(profile)}.x`;

/** コードをトークンに替える所（url）ごとに、LINE・Google が ID トークンに入れる、発行者・宛先（test/app.ts の設定）・期限 */
export function claimsFrom(input: RequestInfo | URL) {
  const url = input instanceof Request ? input.url : String(input);
  const exp = Math.floor(Date.now() / 1000) + 3600;
  if (url === "https://api.line.me/oauth2/v2.1/token") return { iss: "https://access.line.me", aud: "line-id", exp };
  if (url === "https://oauth2.googleapis.com/token")
    return { iss: "https://accounts.google.com", aud: "google-id", exp };
  return assert.fail(`トークンに替える所ではない: ${url}`);
}

/** LINE・Google が、この人だと返すようにする */
export const answerAs = (t: TestContext, profile: object) =>
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) =>
    Response.json({
      access_token: "access-token",
      refresh_token: "refresh-token",
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token_expires_in: 7200,
      id_token: idToken({ ...claimsFrom(input), ...profile }),
    }),
  );

/** LINE・Google の画面へ送られたあと、同意して戻る */
export async function comeBack(tab: Tab, provider: Provider, location: string | null) {
  const state = new URL(location ?? assert.fail("LINE・Google の画面へ送られない")).searchParams.get("state");
  return tab.get(`/api/auth/callback/${provider}?code=code&state=${state}`);
}

/** LINE・Google の画面でやめたときに返る値（LINE は大文字。LINE Developers「ウェブアプリにLINEログインを組み込む」） */
export const QUIT = { line: "ACCESS_DENIED", google: "access_denied" } as const;
/** LINE・Google の画面へ送られたあと、済まずに、error を持って戻る */
export async function failAt(tab: Tab, provider: Provider, location: string | null, error: string) {
  const state = new URL(location ?? assert.fail("LINE・Google の画面へ送られない")).searchParams.get("state");
  return tab.get(`/api/auth/callback/${provider}?error=${error}&state=${state}`);
}

/** ログイン画面のボタンから、LINE・Google でログインする */
export const signInWith = async (tab: Tab, provider: Provider) =>
  comeBack(tab, provider, (await tab.post(`/login/${provider}`)).location);

export const rows = (app: App, table: string, ...columns: string[]) => rowsOf(app, table, ...columns);
/** 残っている、会員の確認コードと登録の途中の情報（代わりに書く行を除く。src/infra/db/codes.ts の SPARE） */
export const pendingRows = (app: App, ...columns: string[]) =>
  rows(app, "verification", "id", ...columns).flatMap(([id, ...row]) => (id === "spare-code" ? [] : [row]));

/** 施設の記録になる操作だけの、操作の記録（スタッフのログインなど、どの施設のものでもない記録は除く） */
export const operations = (app: App, ...columns: string[]) =>
  rows(app, "auditLog", "tenantId", ...columns).flatMap(([tenantId, ...row]) => (tenantId === null ? [] : [row]));

const text = (html: string) =>
  html
    .replace(/<[^>]*>/g, "")
    .replaceAll("&amp;", "&")
    .replaceAll("&#39;", "'")
    .replaceAll("&quot;", '"')
    .trim();
/** チェックを入れる欄 id に、チェックが付いているか */
export const isChecked = (html: string, id: string) =>
  / checked>/.test(
    new RegExp(`<input type="checkbox" id="${id}"[^>]*>`).exec(html)?.[0] ?? assert.fail(`${id} が無い`),
  );
/** 組の並びを、名前から文字を引く表にする */
export const table = (pairs: [string, string][]): Record<string, string | undefined> => Object.fromEntries(pairs);
const all = (html: string, pattern: RegExp) => [...html.matchAll(pattern)];

/**
 * 画面（html）の、label のボタンを押す操作。値には、見えている内容も入っているので、後から押せば、古い画面から押したことになる。
 * 同じ文のボタンがいくつもあるときは、送り先が target で始まるものにする
 */
export function button(tab: Tab, html: string, label: string, target = "") {
  for (const [, action = "", body = ""] of all(html, /<form method="post" action="([^"]*)"[^>]*>(.*?)<\/form>/gs)) {
    const buttons = all(body, /<button type="submit"(?: name="(\w+)" value="([^"]*)")?[^>]*>(.*?)<\/button>/g);
    const found = buttons.find((m) => text(m[3] ?? "") === label && action.startsWith(target));
    if (!found) continue;
    const [, name, value = ""] = found;
    return () => tab.post(text(action), { ...sentBy(body), ...(name ? { [name]: text(value) } : {}) });
  }
  return assert.fail(`「${label}」が無い`);
}
/** page の画面を開いて、label のボタンを押す（button） */
export const press = async (tab: Tab, page: string, label: string, target?: string) =>
  button(tab, (await tab.get(page)).text, label, target)();

/** ブラウザ標準の検査が働く欄。日付の欄は除く（書きかけの日付は、ブラウザが止めないと、空のまま送られる） */
const CHECKED_BY_BROWSER = /<input [^>]*(?:type="(?:email|url|number)"| (?:required|pattern|min|max|minlength)\b)/;

/**
 * 画面の中身。題名・見出し・知らせ・欄の値と誤り・押せる操作（フォームの送り先とボタン、ボタンの形のリンク）。どの画面でも、欄の誤りは、
 * 上の一覧（欄へのリンク）と欄のそばの両方に同じ文で出て、ブラウザ標準の検査は使わない（docs/rules.md）
 */
export function screen(res: Res) {
  const html = res.text;
  const errors = table(all(html, /id="([\w-]+)-error">(.*?)<\/p>/g).map((m) => [m[1] ?? "", text(m[2] ?? "")]));
  const [summary = ""] = /data-error-summary>.*?<\/ul>/s.exec(html) ?? [];
  const listed = table(all(summary, /<a href="#([\w-]+)">(.*?)<\/a>/g).map((m) => [m[1] ?? "", text(m[2] ?? "")]));
  assert.deepEqual(listed, errors, "上の一覧と、欄のそばの誤り");
  for (const [form = ""] of all(html, /<form(?![^>]* novalidate)[^>]*>.*?<\/form>/gs))
    assert.doesNotMatch(form, CHECKED_BY_BROWSER, "ブラウザ標準の検査は使わない");
  return {
    status: res.status,
    title: text(/<title>(.*)｜テスト会員<\/title>/.exec(html)?.[1] ?? ""),
    heading: text(/<h1>(.*?)<\/h1>/.exec(html)?.[1] ?? ""),
    notices: all(html, /<p class="alert (error|info)" role="[a-z]+">(.*?)<\/p>/g).map(
      (m) => `${m[1]}: ${text(m[2] ?? "")}`,
    ),
    /** 欄に結び付かない誤り */
    pageErrors: all(html, /<li>(?!<a)([^<]+)(.*?)<\/li>/g)
      .filter((m) => html.indexOf("data-error-summary") >= 0 && m.index < html.indexOf("<form"))
      .map((m) => text(m[0])),
    errors,
    values: table(
      all(html, /<input id="([\w-]+)"(?! type="range")[^>]* value="([^"]*)"/g).map((m) => [
        m[1] ?? "",
        text(m[2] ?? ""),
      ]),
    ),
    actions: all(
      html,
      /<form method="post" action="([^"]*)"[\s\S]*?<button(?![^>]*type="button")[^>]*>(.*?)<\/button>/g,
    ).map((m) => `${m[1]} ${text(m[2] ?? "")}`),
    links: all(html, /<a class="btn[^"]*" href="([^"]*)"[^>]*>(.*?)<\/a>/g).map((m) => `${m[1]} ${text(m[2] ?? "")}`),
    /** 再送できるまでの秒数 */
    wait: Number(/data-wait="(\d+)"/.exec(html)?.[1] ?? 0),
  };
}
