// 単体テストから、実物のアプリ（src/app.ts の handle と、Workers の入口の src/index.ts）を動かす。差し替えるのは外部だけ: D1 はメモリ上の SQLite
// （test/d1.ts）、メールは送信方法 console（ターミナルに出す行を受け取る）。Workers だけにあるもの（cloudflare:sockets と、
// *.client.js を文字列、*.png をそのままの中身で取り込む wrangler の rules）は、Node の読み込みのフックで補う
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import type { TestContext } from "node:test";
import { format } from "node:util";
import { z } from "zod";
import type { AppConfig, Bindings, Secrets } from "../src/config.ts";
import { sha256 } from "../src/domain/hash.ts";
import { seal } from "../src/domain/seal.ts";
import { signUpDataSchema } from "../src/domain/signup.ts";
import { createLogger } from "../src/infra/log.ts";
import { memoryD1, rowsOf } from "./d1.ts";
import { type FakeImages, fakeImages, memoryR2 } from "./icons.ts";
import { appConfig } from "./helpers.ts";

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "cloudflare:sockets"
      ? {
          url: "data:text/javascript,export const connect = () => { throw new Error('ソケットは開かない'); };",
          shortCircuit: true,
        }
      : next(specifier, context),
  load: (url, context, next) => {
    const read = (encoding: "utf8" | "base64") => JSON.stringify(readFileSync(new URL(url), encoding));
    const source = url.endsWith(".client.js")
      ? read("utf8")
      : url.endsWith(".png") && `Uint8Array.fromBase64(${read("base64")}).buffer`;
    return source ? { format: "module", source: `export default ${source};`, shortCircuit: true } : next(url, context);
  },
});
const { handle } = await import("../src/app.ts");
export const { default: worker } = await import("../src/index.ts");

/** startApp の BASE_URL */
export const ORIGIN = "http://localhost:8787";

/**
 * text に出ている personal（連絡先と確認コード、スマホの番号）。アドレスの形（taro%40example.jp）にしたものも探す。確認コードは、
 * JSON の改行などのすぐ後のものと、重ねてアドレスの形にしたものも探す（digitsIn）
 */
function shownIn(text: string, personal: string[]) {
  const all = text.replace(/(?:%[\da-f]{2})+/gi, (code) => decodeURIComponent(code)).toLowerCase();
  const digits = digitsIn(text);
  // コードは、乱数の一部と取り違えないように、語の境目で探す
  const hasCode = (code: string) => digits.has(code) || new RegExp(`\\b${code}\\b`).test(all);
  return personal.filter((v) => (/^\d{6}$/.test(v) ? hasCode(v) : all.includes(v)));
}

/**
 * ヘッダーの名前と値を 1 行ずつ並べたもの。Cookie の期限の秒数（Max-Age=604800 など、アプリが決めた数字）だけを除く。確認コードの
 * 乱数が同じ並びになると、漏れたと取り違えるため（#194）。Cookie の名前・値と、ほかの属性は残す（値に「;」は入らない）
 */
const linesOf = (headers: Headers) =>
  [...headers].flatMap(([name, value]) => [
    name,
    name === "set-cookie" ? value.replace(/; Max-Age=\d+(?=;|$)/i, "") : value,
  ]);

/**
 * どの応答でも守ること（docs/security.md「登録・認証の守り」）: 画面・JSON・カレンダーと CSV のファイルは、ブラウザに残さない。Cookie は、画面の
 * JavaScript から読めず、ほかのサイトからの送信に付かない。https なら Secure を付ける。転送先とほかのヘッダーに、personal（連絡先と
 * 確認コード、スマホの番号）を出さない
 */
export function assertSafe({ headers }: Response, secure: boolean, personal: string[]) {
  if (/text\/(html|calendar|csv)|application\/json/.test(headers.get("content-type") ?? ""))
    assert.match(headers.get("cache-control") ?? "", /no-store/);
  const attributes = [/; HttpOnly/i, /; SameSite=(Lax|Strict)/i, ...(secure ? [/; Secure/i] : [])];
  for (const cookie of headers.getSetCookie()) for (const attribute of attributes) assert.match(cookie, attribute);
  assert.deepEqual(shownIn(linesOf(headers).join("\n"), personal), [], "応答のヘッダーに出ている");
}

/**
 * source に出ている、6 桁以上の数字。JSON の改行など（\n604800）と、アドレスの形（%2F604800。重ねて変えた %252F604800 も）は、
 * 空白にして探す（名前などの自由な文に「100%ab」のような並びが入ると、元の文字に戻せないため）
 */
function digitsIn(source: string) {
  const digits = new Set<string>();
  let text = source.replace(/\\(?:[bfnrt]|u[\da-f]{4})/gi, " ");
  for (let before = ""; text !== before; text = text.replaceAll("%25", "%")) {
    for (const [run] of text.replace(/%[\da-f]{2}/gi, " ").matchAll(/\b\d{6,}\b/g)) digits.add(run);
    before = text;
  }
  return digits;
}

/**
 * 応答の本文 body に、確認コード codes を出さない。断った画面が、打ったコードを欄に戻すのは正しい動きなので、その要求で送ったもの
 * （sent。アドレスと、フォームか JSON の中身）は除く。数字だけでないもの（審査用のコード、Expo のアクセストークン）は、そのまま探す
 */
function assertNoCode(body: string, codes: string[], sent: string) {
  const digits = digitsIn(body);
  const isShown = (code: string) => (/^\d+$/.test(code) ? digits.has(code) : body.includes(code));
  const leaked = codes.filter((code) => isShown(code) && !sent.includes(code));
  assert.deepEqual(leaked, [], "応答の本文に、その要求で送っていない確認コードか、秘密の値が出ている");
}

/** 送信方法 console が出すメール */
const MAIL = /^\[mail\] to=(.*)\n\[mail\] subject=(.*)\n([\s\S]*)$/;

/** 動いているアプリごとの、ターミナルに出したもの（1 回ごと） */
const terminals = new Set<string[]>();
const { log } = console;
/**
 * ターミナルに出すものを、terminals に控える。console を 1 回だけ包むので、テストが console.error などを差し替えても、差し替えたものを
 * 呼んでから控える。アプリが動いている間は、メールの出る log を、画面には出さない
 */
globalThis.console = new Proxy(console, {
  get: (target, name): unknown => {
    const method = (["log", "info", "warn", "error", "debug"] as const).find((known) => known === name);
    if (!method) return Reflect.get(target, name);
    const print = target[method];
    return (...args: unknown[]) => {
      if (print !== log || !terminals.size) print(...args);
      for (const printed of terminals) printed.push(format(...args));
    };
  },
});

/** 応答の後に続く処理を later に控える、実行環境 */
const contextOf = (later: Promise<unknown>[]) =>
  z.custom<ExecutionContext>().parse({
    waitUntil: (p: Promise<unknown>) => later.push(p),
    passThroughOnException: () => {},
  });
/** 控えた処理が終わるまで待つ。その中から、さらに続けたもの（送信待ちに入れた後の送信）も待つ */
async function finished(later: Promise<unknown>[]) {
  while (later.length) await Promise.all(later.splice(0));
}

export type App = ReturnType<typeof startApp>;

/**
 * アプリを動かす。会員・セッションなどは db で、置いたアイコンは icons で直接見る。設定と秘密、画像の変換の振る舞いは、
 * 変えたい項目だけ渡す。テストの終わりに、ログ（メールのほかの行）に連絡先と確認コード、スマホの番号、Expo のアクセストークンが出ていないことを確かめる
 */
export function startApp(
  t: TestContext,
  over: { config?: Partial<AppConfig>; secrets?: Partial<Secrets>; images?: Partial<FakeImages> } = {},
) {
  const { db, hook, binding } = memoryD1();
  const r2 = memoryR2();
  const images = fakeImages(over.images);
  const printed: string[] = [];
  terminals.add(printed);
  const points: AnalyticsEngineDataPoint[] = [];
  const metricFaults = { write: false };
  const bindings: Bindings = {
    DB: binding,
    ICONS: r2.binding,
    IMAGES: images.binding,
    METRICS: z.custom<AnalyticsEngineDataset>().parse({
      writeDataPoint: (point: AnalyticsEngineDataPoint) => {
        if (metricFaults.write) throw new Error("計測の障害");
        points.push(point);
      },
    }),
    config: appConfig({
      baseUrl: ORIGIN,
      secure: false,
      mail: { transport: "console" },
      push: "console",
      ...over.config,
    }),
    secrets: {
      authSecret: randomBytes(32).toString("base64"),
      line: { clientId: "line-id", clientSecret: "line-secret" },
      google: { clientId: "google-id", clientSecret: "google-secret" },
      ses: undefined,
      smtp: undefined,
      turnstileSecretKey: undefined,
      expoAccessToken: undefined,
      review: undefined,
      ...over.secrets,
    },
  };
  const mails = () =>
    printed.flatMap((text) => {
      const m = MAIL.exec(text);
      return m ? [{ to: m[1] ?? "", subject: m[2] ?? "", text: m[3] ?? "" }] : [];
    });
  const known = new Set<string>();
  /** 審査用のコードと、Expo のアクセストークン。途中で替えるか消しても、前のものが残る */
  const hidden = new Set<string>();
  /**
   * 会員と施設のお客さんの連絡先、メールの宛先と確認コード、通知を受け取るスマホの番号、ストアの審査用のアドレスとコード、Expo の
   * アクセストークン。変える前と消す前の値も残るように足していく
   */
  const personal = () => {
    const { review, expoAccessToken } = bindings.secrets;
    for (const value of [review?.code, expoAccessToken]) if (value) hidden.add(value);
    const now = [
      ...rowsOf({ db }, "user", "email", "phoneNumber").flat(),
      ...rowsOf({ db }, "customer", "email", "phone").flat(),
      ...rowsOf({ db }, "pushDevice", "token").flat(),
      ...mails().flatMap(({ to, subject }) => [to, /\d{6}/.exec(subject)?.[0]]),
      review?.email,
      ...hidden,
    ];
    for (const value of now) if (value) known.add(String(value).toLowerCase());
    return [...known];
  };
  t.after(async () => {
    // 残すと、続きが出すメールとログが、次のテストのアプリに入る
    await settle();
    terminals.delete(printed);
    const lines = printed.filter((text) => !MAIL.test(text)).join("\n");
    assert.deepEqual(shownIn(lines, personal()), [], "ログに出ている");
  });
  /** 会員登録の途中の人の印（src/http/opened-by.ts の signUpMark と同じもの）。登録の途中でなければ null。問い合わせとして数えない */
  const signUpMark = async (cookies: Map<string, string>) => {
    const token = cookies.get("signup") ?? cookies.get("__Host-signup") ?? "";
    const row = db.prepare('SELECT "value" FROM "verification" WHERE "identifier" = ?');
    const value = String(row.get(`signup:${await sha256(token)}`)?.["value"] ?? null);
    const { data } = signUpDataSchema.safeParse(
      value.startsWith("{") && value.endsWith("}") ? JSON.parse(value) : null,
    );
    const who = data?.email ?? (data?.account && `${data.account.providerId}:${data.account.accountId}`);
    return who ? seal(bindings.secrets.authSecret, "opened_by", who) : null;
  };
  /** 終わりを待っていない、応答の後に続く処理（settle が待つ） */
  const background: Promise<unknown>[] = [];
  const context = contextOf(background);
  const settle = () => finished(background);
  let isAnswerOnly = false;
  return {
    db,
    hook,
    /** R2 に置いたもの（キー → 中身） */
    icons: r2.objects,
    /** R2 の障害（delete を true にすると、画像の削除が失敗する） */
    iconFaults: r2.faults,
    /** 画像の変換を頼んだ内容 */
    conversions: images.calls,
    /** Analytics Engine に書いた点（古いものが前） */
    points,
    /** Analytics Engine の障害（write を true にすると、書き込みが例外になる） */
    metricFaults,
    bindings,
    context,
    /** ターミナルに出した行（メールとログ。新しいものが後ろ） */
    printed,
    /** 送ったメール（新しいものが後ろ） */
    mails,
    /** context に渡した処理と、answerOnly の要求の、応答の後に続く処理が終わるまで待つ（ふつうの要求は、終わってから返る） */
    settle,
    /**
     * run の中の要求は、応答だけを待って返す。後に続く処理は settle で待つ（応答の前からでも待てる。画面を閉じられても続くものが分かる）。後の
     * 処理が終わらない間（外の送り先が返事をしないときなど）のことを確かめるときだけに使う
     */
    answerOnly: async <T>(run: () => Promise<T>) => {
      isAnswerOnly = true;
      try {
        return await run();
      } finally {
        isAnswerOnly = false;
      }
    },
    /**
     * ブラウザ。origin は開いたアドレス（既定は BASE_URL）。どの応答も、assertSafe と assertNoCode で確かめる。応答の後に続く処理（通知メールの
     * 送信など）も終わってから返すので、テストは、送ったメールや書いた行を、そのまま数えてよい
     */
    browser: (origin = new URL(bindings.config.baseUrl).origin) =>
      browser(
        origin,
        async (req, sent) => {
          personal();
          // 続く処理は、要求ごとに分けて待つ。まとめると、途中に割り込んだ要求が、割り込まれた要求の終わりを待ち合って、止まる
          const later = isAnswerOnly ? background : [];
          const res = await handle(req, bindings, contextOf(later), createLogger("http"));
          if (later !== background) await finished(later);
          const body = await res.text();
          const known = personal();
          assertSafe(res, bindings.config.secure, known);
          const codes = known.filter((value) => /^\d{6}$/.test(value));
          assertNoCode(body.replaceAll(WHOLE_MARK, ""), [...codes, ...hidden], sent);
          return { res, body };
        },
        signUpMark,
      ),
  };
}

/** 画面のどのフォームにも付く、使う人の印（src/http/views/layout.ts の markForms） */
const FORM_MARK = / name="(for-[\w-]{43})"><input type="hidden" name="\1" disabled>/g;
/** 文の中の日付・時刻・数と単位などを囲む印（src/http/views/whole.ts の keepWhole）。ほかの所で書いた「<」は、エスケープされるので、これにはならない */
const WHOLE_MARK = /<\/?w-(?:one|run)>/g;

/**
 * Cookie を持つブラウザ（タブは同じ Cookie を使う）。headers に足したヘッダーと、Cloudflare の位置情報 cf を、要求のたびに付ける。
 * 会員登録の途中の画面の送信には、いまの人が開いた画面から押したことにして、その人の印（signUpMark）を付ける。前の人の画面から押すときは、
 * その画面の印を member に入れる（test/signup-switched.test.ts。画面に印が入っていることも、そこで確かめる）
 */
function browser(
  origin: string,
  send: (req: Request, sent: string) => Promise<{ res: Response; body: string }>,
  signUpMark: (cookies: Map<string, string>) => Promise<string | null>,
) {
  const cookies = new Map<string, string>();
  const headers = new Map<string, string>();
  const from: { cf: unknown } = { cf: undefined };
  const request = async (method: "GET" | "POST", path: string, body?: URLSearchParams | string | FormData) => {
    const req = new Request(origin + path, {
      method,
      headers: {
        cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        origin,
        "cf-connecting-ip": "192.0.2.1",
        ...(typeof body === "string" ? { "content-type": "application/json" } : {}),
        ...Object.fromEntries(headers),
      },
      ...(body === undefined ? {} : { body }),
    });
    Object.defineProperty(req, "cf", { value: from.cf });
    const sent = typeof body === "string" ? [body] : [...(body?.values() ?? [])].filter((v) => typeof v === "string");
    const { res, body: html } = await send(req, [path, ...sent].join("\n"));
    for (const line of res.headers.getSetCookie()) {
      const [pair = "", ...attrs] = line.split(";");
      const at = pair.indexOf("=");
      if (attrs.some((a) => /^\s*max-age=0$/i.test(a))) cookies.delete(pair.slice(0, at));
      else cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    // ブラウザが移るのは転送（3xx）のときだけ。ほかの応答に Location が付いていても、画面はそのまま出る
    const moved = res.status >= 300 && res.status < 400;
    const location = moved ? (res.headers.get("location")?.replace(origin, "") ?? null) : null;
    return { status: res.status, location, headers: res.headers, html };
  };
  /**
   * 画面は、フォームの印と、折らないものの印を外して読む（フォームの印は、人ごと・秘密ごとに違うので、画面をまるごと比べられなくなる。折らないものの
   * 印が文の途中に残ると、出ていてはいけない文を探しても、見つからなくなる）
   */
  const read = async (...args: Parameters<typeof request>) => {
    const { html, ...res } = await request(...args);
    return { ...res, text: html.replaceAll(FORM_MARK, ">").replaceAll(WHOLE_MARK, "") };
  };
  const marked = async <T extends string | Blob>(path: string, form: Record<string, T>) => {
    const mark = /^\/signup(\/|$)/.test(path) && !("member" in form) ? await signUpMark(cookies) : null;
    return { ...(mark === null ? {} : { member: mark }), ...form };
  };
  return {
    cookies,
    headers,
    from,
    get: (path: string) => read("GET", path),
    /** 画面を、印の付いたまま読む（test/back-forms.test.ts・test/whole.test.ts） */
    marked: async (path: string) => (await request("GET", path)).html,
    post: async (path: string, form: Record<string, string> = {}) =>
      read("POST", path, new URLSearchParams(await marked(path, form))),
    /** 画面の JavaScript や外からの、JSON での呼び出し */
    json: (path: string, body: object) => read("POST", path, JSON.stringify(body)),
    /** ファイルを添えたフォームの送信（multipart/form-data） */
    upload: async (path: string, fields: Record<string, string | Blob>) => {
      const form = new FormData();
      for (const [name, value] of Object.entries(await marked(path, fields))) form.append(name, value);
      return read("POST", path, form);
    },
  };
}
