// スマホの番号（通知の送り先）を取る順番と、取れないときに出す知らせ。スマホの機能を呼ぶのは push.ts

/** canAllow は、スマホの設定で許可すれば取れるか */
type Notice = { title: string; text: string; canAllow: boolean };

/** 番号を待つ長さ。iPhone は、Apple につながらない所では、断る返事も来ないことがある */
const WAIT_MS = 15_000;

/**
 * iosPush は、iPhone の通知を入れて作ったアプリか（app.config.ts。入れるのは、ストア用だけ）。allow は、スマホの許可を求め、take は、
 * 番号を取る
 */
export async function takeToken(
  { os, iosPush }: { os: string; iosPush: unknown },
  { allow, take }: { allow: () => Promise<boolean>; take: () => Promise<string> },
): Promise<string | Notice> {
  if (os === "ios" && iosPush !== true)
    return {
      title: "このアプリでは、通知を受け取れません",
      text: "予約のお知らせは、メールで届きます。",
      canAllow: false,
    };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (await allow())
      return await Promise.race([
        take(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("番号が来ない")), WAIT_MS);
        }),
      ]);
    return {
      title: "通知が許可されていません",
      text: "スマホの設定で、このアプリの通知を許可してから、もう一度押してください。",
      canAllow: true,
    };
  } catch {
    // 通信できないか、Firebase か Apple の鍵の設定が入っていない（docs/app.md）。返事の来ない頼みは、expo-notifications が使い回すので、
    // 押し直しても、アプリを終了するまでは、頼み直さない
    return {
      title: "通知を受け取れるようにできませんでした",
      text: "電波の届く所で、もう一度押してください。できなければ、アプリを終了し、開き直してから押してください。予約のお知らせは、メールでも届きます。",
      canAllow: false,
    };
  } finally {
    clearTimeout(timer);
  }
}
