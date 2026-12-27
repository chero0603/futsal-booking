// パスキー（WebAuthn）の登録とログイン。/assets/passkey.js として配信する
{
  const supported = typeof globalThis.PublicKeyCredential === "function" && !!navigator.credentials;
  // サービス管理者・施設のスタッフの画面は、会員と別の API を使う（data-api）
  const base = document.querySelector("[data-passkey][data-api]")?.dataset.api ?? "/api/auth";
  // 登録の画面は、画面を開いた人の番号を一緒に送る（src/infra/auth-common.ts の refuseSwitched が、ログイン中の人と比べる）
  const member = document.querySelector("[data-passkey][data-member]")?.dataset.member;
  const opener = member ? { "x-opened-by": member } : {};

  /** Better Auth の API を呼ぶ。body があれば送る。失敗したら、状態コード（status）とエラーのコード（code）を付けて投げる */
  async function api(path, body) {
    const res = await fetch(base + path, {
      headers: { ...opener, ...(body && { "content-type": "application/json" }) },
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(), { status: res.status, code: data?.code });
    return data;
  }

  // API とは base64url の文字で、ブラウザの認証器とはバイト列でやり取りする
  const toBuffer = (text) =>
    Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0)).buffer;
  const toText = (buffer) =>
    btoa(String.fromCharCode(...new Uint8Array(buffer)))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
  const withBuffers = (credentials = []) => credentials.map((c) => ({ ...c, id: toBuffer(c.id) }));

  /**
   * 認証器の返事を、送る形にする。response は、登録とログインで違う項目。標準の toJSON には任せない（パスワード管理の
   * 拡張機能が作った返事では、「Illegal invocation」で失敗するものがあるため）
   */
  const toJson = (cred, response) => ({
    id: cred.id,
    rawId: toText(cred.rawId),
    type: cred.type,
    authenticatorAttachment: cred.authenticatorAttachment ?? undefined,
    clientExtensionResults: cred.getClientExtensionResults(),
    response: { clientDataJSON: toText(cred.response.clientDataJSON), ...response },
  });

  async function register(name) {
    const opts = await api("/passkey/generate-register-options?name=" + encodeURIComponent(name));
    const cred = await navigator.credentials.create({
      publicKey: {
        ...opts,
        challenge: toBuffer(opts.challenge),
        user: { ...opts.user, id: toBuffer(opts.user.id) },
        excludeCredentials: withBuffers(opts.excludeCredentials),
      },
    });
    const response = toJson(cred, {
      attestationObject: toText(cred.response.attestationObject),
      transports: cred.response.getTransports?.(),
    });
    await api("/passkey/verify-registration", { response, name });
  }

  async function authenticate() {
    const opts = await api("/passkey/generate-authenticate-options");
    const cred = await navigator.credentials.get({
      publicKey: {
        ...opts,
        challenge: toBuffer(opts.challenge),
        allowCredentials: withBuffers(opts.allowCredentials),
      },
    });
    const { authenticatorData, signature, userHandle } = cred.response;
    const response = toJson(cred, {
      authenticatorData: toText(authenticatorData),
      signature: toText(signature),
      userHandle: userHandle ? toText(userHandle) : undefined,
    });
    await api("/passkey/verify-authentication", { response });
  }

  function message({ name, status, code }, mode, failed) {
    if (name === "NotAllowedError") return "キャンセルされました。もう一度お試しください。";
    if (name === "InvalidStateError") return "この端末には、すでにパスキーが保存されています。";
    if (status === 429) return "操作が多すぎます。しばらく待ってからお試しください。";
    // サービス管理者の画面は、ログイン方法が会員と違うので、画面が案内を渡す（data-failed）
    if (failed) return failed;
    if (code === "SESSION_NOT_FRESH")
      return "時間がたったため、もう一度本人確認が必要です。マイページからやり直してください。";
    if (mode === "register") return "保存できませんでした。もう一度お試しください。";
    return "このパスキーではログインできませんでした。ほかの方法でログインしてください。";
  }

  for (const box of document.querySelectorAll("[data-passkey]")) {
    const { passkey: mode, name, next, failed } = box.dataset;
    const button = box.querySelector("button");
    const status = box.querySelector(".passkey-status");
    if (!supported) {
      const note = box.querySelector(".passkey-unsupported");
      if (note) note.hidden = false;
      continue;
    }
    box.hidden = false;
    button.hidden = false;
    const run = async () => {
      button.disabled = true;
      status.hidden = true;
      try {
        if (mode === "register") await register(name);
        else await authenticate();
        location.assign(next);
      } catch (err) {
        // 利用を停止した会員は、ほかのログイン方法と同じ案内（ログイン画面）へ
        if (err.code === "BANNED_USER") return location.assign("/login?error=BANNED_USER");
        // 画面を開いた後に、別の人がログインしていたら、その人の画面を見せ直す（URL の switched は、src/http/opened-by.ts の isRefused が読む）
        if (err.code === "MEMBER_SWITCHED") return location.assign(location.pathname + "?switched=1");
        status.textContent = message(err, mode, failed);
        status.hidden = false;
        button.disabled = false;
      }
    };
    // 失敗は run の中で画面に出すので、ここでは待たない
    button.addEventListener("click", () => void run());
  }
}
