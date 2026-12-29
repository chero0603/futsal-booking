// スマホの番号（通知の送り先）を取る順番と、取れないときに出す知らせ、番号を Expo に送り直すか。スマホの機能を呼ぶのは push.ts
import { within } from "./within.ts";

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
  try {
    if (await allow()) return await within(WAIT_MS, take());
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
  }
}

/**
 * 番号を Expo に送り直すかを、サーバーの設定に合わせる。番号を取ると、expo-notifications は、アプリを開くたびに、番号が変わったか、前に送ってから
 * 7 日たっていれば、Expo に送り直し、受け取るのをやめても止まらない。set は、それを切り替える。told は、画面が出たときの知らせ（isOn は、
 * 受け取る設定か。分からなければ null。startedAt は、その画面を求めた時刻）、taken は、番号を取ったとき（送り直しが始まる）
 */
export function keepResending(set: (isOn: boolean) => Promise<void>) {
  /** 画面で分かった設定 */
  let wanted: { isOn: boolean | null; at: number } = { isOn: null, at: 0 };
  /** スマホの、いまの状態。アプリを開いたときは、前に使ったときのままで、分からない */
  let actual: boolean | null = null;
  let last = Promise.resolve();
  /** 順に 1 つずつ合わせる。合っていれば、切り替えない（切り替えると、送り直している途中のものが止まる） */
  const fit = () => {
    last = last.then(async () => {
      const { isOn } = wanted;
      if (isOn === null || isOn === actual) return;
      try {
        await set(isOn);
        actual = isOn;
      } catch {
        // 次に出た画面で、やり直す
      }
    });
    return last;
  };
  return {
    /** 受け取る設定になったと画面で分かるまでは、止めておく。番号を画面に渡せないことも、設定が済まないこともあるため */
    taken: () => {
      last = last.then(() => {
        actual = true;
      });
      return fit();
    },
    told: (isOn: boolean | null, startedAt: number) => {
      // 前に求めた画面が、後から届いた。スマホの時計が戻ると、どちらが先か比べられないので、後から届いた方にする
      const isOld = startedAt < wanted.at && wanted.at <= Date.now();
      if (isOn !== null && !isOld) wanted = { isOn, at: startedAt };
      return fit();
    },
  };
}
