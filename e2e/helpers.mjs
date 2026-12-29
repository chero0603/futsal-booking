// e2e の共通の部品（メールの読み取り、仮の SMTP サーバー、HTTP の部品、ブラウザのエラー、step、項目で使い回す端末とアドレス）
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createServer } from "node:net";
import assert from "node:assert/strict";
import { B, db, log, resetThrottle } from "./harness.mjs";

// ---------- メール（ログ）----------

/** ログに出たメール 1 通（MAIL_TRANSPORT=console） */
const MAIL_BLOCK =
  /\[mail\] to=(\S+)\n\[mail\] subject=([^\n]*)\n([\s\S]*?)(?=\n\[mail\]|\n\[push\]|\n\[wrangler|\n\S*\[\d|$)/g;
export function mails(since = 0) {
  const out = [];
  for (const m of log.slice(since).matchAll(MAIL_BLOCK)) out.push({ to: m[1], subject: m[2], body: m[3] });
  return out;
}
/** メール（確認コードなどを出す送信方法の行）を除いたログ */
export const logWithoutMails = (since) => log.slice(since).replace(MAIL_BLOCK, "");
export async function waitMail(pred, since, timeout = 8000) {
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(200)) {
    const found = mails(since).find(pred);
    if (found) return found;
  }
  throw new Error("メールがログに出ませんでした");
}
/** 1 分ごとの処理（Workers の cron）を、決まった時刻が time（Date）の回として動かし、終わるまで待つ。その間に、ログに出たメールを返す */
export async function cronAt(time, cron = "* * * * *") {
  const mark = log.length;
  const query = new URLSearchParams({ cron, time: String(time.getTime()) });
  const res = await fetch(`${B}/cdn-cgi/local/scheduled?${query}`);
  assert.equal(res.status, 200, await res.text());
  // メールは、処理が終わった後に、少し遅れてログに出ることがある
  await sleep(500);
  return mails(mark);
}
export const codeOf = (mail) => mail.subject.match(/\d{6}/)[0];

// ---------- メール（仮の SMTP サーバー）----------

/** RFC 2047 の B 方式（UTF-8）の語を読み戻す。折り返しでつながった語のあいだの空白は除く */
const decodeWords = (value) =>
  value
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/gi, (_, b64) => Buffer.from(b64, "base64").toString("utf8"));

/** DATA で受けたメールから、件名・差出人の名前・本文（base64）を読み戻す */
function parseSmtpMail(raw) {
  const blank = raw.indexOf("\r\n\r\n");
  const headers = raw.slice(0, blank).replace(/\r\n[ \t]/g, " ");
  const header = (name) => headers.match(new RegExp(`^${name}: (.*)$`, "mi"))?.[1] ?? "";
  return {
    subject: decodeWords(header("Subject")),
    fromName: decodeWords(header("From")).replace(/\s*<[^>]*>$/, ""),
    body: Buffer.from(raw.slice(blank + 4).replace(/\r\n/g, ""), "base64").toString("utf8"),
  };
}

/**
 * MAIL_TRANSPORT=smtp を確かめる仮の SMTP サーバー。127.0.0.1 の空いているポートで受け、暗号化しない（本番の送り先には
 * 暗号化してしか送らないが、送り先がこの PC なら暗号化しない。src/config.ts の smtpSettings）。AUTH PLAIN でユーザー
 * e2e と password だけを通し、受けたメールを inbox に入れる
 */
export async function startSmtpServer(password) {
  const inbox = [];
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    const reply = (text) => socket.write(`${text}\r\n`);
    let buffer = "";
    let data = null;
    let envelope = {};
    const onCommand = (line) => {
      const verb = line.split(" ", 1)[0].toUpperCase();
      const address = line.match(/<([^>]*)>/)?.[1];
      switch (verb) {
        case "EHLO":
          return reply("250-e2e.localhost\r\n250 AUTH PLAIN");
        case "AUTH": {
          const ok = line === `AUTH PLAIN ${Buffer.from(`\0e2e\0${password}`).toString("base64")}`;
          return reply(ok ? "235 2.7.0 Authentication successful" : "535 5.7.8 Authentication failed");
        }
        case "MAIL":
          envelope = { from: address };
          return reply("250 2.1.0 Ok");
        case "RCPT":
          envelope.to = address;
          return reply("250 2.1.5 Ok");
        case "DATA":
          data = [];
          return reply("354 End data with <CR><LF>.<CR><LF>");
        case "QUIT":
          reply("221 2.0.0 Bye");
          return socket.end();
        default:
          return reply("502 5.5.2 Error: command not recognized");
      }
    };
    reply("220 e2e.localhost ESMTP");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      for (let i = buffer.indexOf("\r\n"); i >= 0; i = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (!data) onCommand(line);
        else if (line !== ".") data.push(line);
        else {
          inbox.push({ ...envelope, ...parseSmtpMail(data.join("\r\n")) });
          data = null;
          reply("250 2.0.0 Ok: queued");
        }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: server.address().port,
    inbox,
    /** pred に合うメールが届くまで待つ */
    async wait(pred, timeout = 8000) {
      for (const end = Date.now() + timeout; Date.now() < end; await sleep(200)) {
        const found = inbox.find(pred);
        if (found) return found;
      }
      throw new Error("メールが仮の SMTP サーバーに届きませんでした");
    },
    /** 待ち受けをやめ、つながっている接続も切る（このあとの接続は断られる） */
    close() {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

// ---------- Cookie を保持する簡単なクライアント ----------

export const UA = {
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  windows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
  /** このサービスのアプリ（Android） */
  app: "Mozilla/5.0 (Linux; Android 16; Pixel 9 Build/BP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36 FutsalApp/1.0.0",
};

export class Client {
  cookies = new Map();
  constructor(ua) {
    this.ua = ua;
  }
  store(res) {
    for (const c of res.headers.getSetCookie()) {
      const [pair, ...attrs] = c.split(";");
      const i = pair.indexOf("=");
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (!v || attrs.some((a) => /^\s*max-age=0\s*$/i.test(a))) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
  }
  async req(method, path, { form, json, multipart } = {}) {
    const headers = { "user-agent": this.ua, cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") };
    let body;
    if (method !== "GET") headers.origin = B;
    if (form) {
      headers["content-type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(form).toString();
    }
    if (json) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(json);
    }
    if (multipart) body = multipart; // content-type（境界の文字列つき）は fetch が付ける
    const res = await fetch(B + path, { method, headers, body, redirect: "manual" });
    this.store(res);
    const loc = res.headers.get("location");
    const location = loc && (loc.startsWith(B) ? loc.slice(B.length) : loc);
    // 折らないものを囲む印（src/http/views/whole.ts）を外す。残すと、出ていてはいけない文を探しても、印で途切れて見つからない
    const text = (await res.text()).replaceAll(/<\/?w-(?:one|run)>/g, "");
    return { status: res.status, location, headers: res.headers, text };
  }
  get(path) {
    return this.req("GET", path);
  }
  post(path, form = {}) {
    return this.req("POST", path, { form });
  }
  /** 画面（page。ふつうは、送り先 path と同じ）を開き、そこに入れてある値（見せた内容と、開いた人の印）に form を足して送る */
  async submit(path, form = {}, page = path) {
    const { text } = await this.get(page);
    const shown = [...text.matchAll(/<input type="hidden" name="([^"]*)" value="([^"]*)">/g)];
    return this.post(path, { ...Object.fromEntries(shown.map(([, name, value]) => [name, value])), ...form });
  }
  json(path, json) {
    return this.req("POST", path, { json });
  }
  /** ファイルを送る（JavaScript の無いブラウザーと同じ multipart/form-data。files は { 欄の名前: { bytes, name, type } }） */
  upload(path, files) {
    const multipart = new FormData();
    for (const [field, f] of Object.entries(files))
      multipart.set(field, typeof f === "string" ? f : new File([f.bytes], f.name, { type: f.type }));
    return this.req("POST", path, { multipart });
  }
  /** メールのコードで本人を確かめて、新規登録の画面（/signup）まで進む（会員はまだ作られない） */
  async startSignUp(email) {
    resetThrottle();
    const mark = log.length;
    const sent = await this.post("/login/email", { email });
    assert.equal(sent.location, "/login/email/code", sent.text);
    const mail = await waitMail((m) => m.to === email && /認証コード/.test(m.subject), mark);
    const done = await this.post("/login/email/verify", { otp: codeOf(mail) });
    assert.equal(done.location, "/signup", done.text);
  }
  /** 新規登録の画面で、ユーザーネームを入力して会員を作る */
  async signUp(username) {
    const done = await this.submit("/signup", { username });
    assert.equal(done.location, "/mypage/area?done=registered", done.text);
  }
  /** メールアドレスで新規登録する */
  async signUpByEmail(email, username) {
    await this.startSignUp(email);
    await this.signUp(username);
  }
  /** すでにいる会員として、メールのコードでログインする */
  async loginByEmail(email) {
    resetThrottle();
    const mark = log.length;
    const sent = await this.post("/login/email", { email });
    assert.equal(sent.location, "/login/email/code", sent.text);
    const mail = await waitMail((m) => m.to === email && /認証コード/.test(m.subject), mark);
    const done = await this.post("/login/email/verify", { otp: codeOf(mail) });
    assert.equal(done.location, "/mypage", done.text);
  }
}

/**
 * LINE・Google から戻ったときと同じ登録の途中の情報を D1 に置き、それを指す Cookie を client に持たせる
 * （src/infra/social-signup.ts と同じ形。識別子は Better Auth が確かめたトークンから取ったものという想定）
 */
export function plantSignUp(client, data) {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  db.prepare(
    'INSERT INTO "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    randomUUID(),
    `signup:${createHash("sha256").update(token).digest("hex")}`,
    JSON.stringify(data),
    new Date(now + 3600_000).toISOString(),
    new Date(now).toISOString(),
    new Date(now).toISOString(),
  );
  client.cookies.set("signup", token);
}

// ---------- ブラウザのエラー ----------

/** watch で見ている画面に出た、ブラウザのエラー（CSP 違反を含む） */
const problems = [];
/** page に出るエラーを集める。step が、項目の終わりに毎回、無いことを確かめる */
export function watch(page) {
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(String(e)));
  return page;
}
/** 集めたエラーのうち、allowed（項目の中で、わざと起こしたもの）に当たらないもの。集めたものは空にする */
export const unexpected = (allowed) => problems.splice(0).filter((problem) => !allowed.test(problem));

// ---------- 確認の実行 ----------

export let passed = 0;
export async function step(name, fn) {
  try {
    await fn();
    // 入力の誤りなどで断られた操作（400）も、ブラウザはエラーとして数える
    assert.deepEqual(unexpected(/status of 400/), [], "ブラウザのエラー（CSP 違反を含む）が無い");
    passed++;
    console.log(`✔ ${name}`);
  } catch (e) {
    console.error(`✘ ${name}\n`, e);
    console.error("---- wrangler dev のログ（末尾）----\n" + log.slice(-4000));
    process.exit(1);
  }
}

export const EMAIL = "taro@example.com";
export const OTHER = "jiro@example.com";
export const A = new Client(UA.iphone); // 端末A（iPhone）
