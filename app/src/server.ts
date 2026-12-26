// つなぎ先のサーバー（docs/app.md「つなぎ先」）

/** 設定が無いときのつなぎ先。Android は、USB でつないだ PC のサーバーに、このアドレスで届く（adb reverse） */
const DEFAULT = "http://localhost:8787";

/** 設定（EXPO_PUBLIC_SERVER_URL）を読む。暗号化しない http は、開発用のアプリ（isDev）だけで使える */
export function readServer(value: string | undefined, isDev: boolean): string {
  const text = value || DEFAULT;
  const { origin, protocol, href } = URL.canParse(text) ? new URL(text) : { origin: "", protocol: "", href: "" };
  const isAllowed = protocol === "https:" || (isDev && protocol === "http:");
  if (!isAllowed || href !== `${origin}/`)
    throw new Error(
      `EXPO_PUBLIC_SERVER_URL を、つなぎ先のアドレスだけ（例: https://example.com）にしてください。http は、開発用のアプリだけで使えます。`,
    );
  return origin;
}

/**
 * User-Agent の最後に付ける名前。サーバーは、これで、アプリの中か（src/domain/ua.ts）と、どのタブか（src/features/login/routes.ts の
 * afterLogout）を見分ける。home は、そのタブのはじめの画面のパス
 */
export const appName = (version: string | undefined, home: string) => `FutsalApp/${version} (${home})`;

/** 返事を待つ長さ。電波があっても返事の来ない所で、待ち続けないように */
const WAIT_MS = 5000;

/** サーバーに、いま届くか。返事の中身は見ない（誤りの返事でも、届いている）。スマホに残してある返事は使わない */
export function isReachable(server: string) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), WAIT_MS);
  return fetch(`${server}/assets/app.js`, { method: "HEAD", cache: "no-store", signal: abort.signal })
    .then(
      () => true,
      () => false,
    )
    .finally(() => clearTimeout(timer));
}
