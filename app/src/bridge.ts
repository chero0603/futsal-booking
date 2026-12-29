// 画面（src/client/app.client.js・opened.client.js）からアプリへの知らせと頼み、頼みへの返事
import { isInside } from "./links.ts";

/** スマホのカレンダーに入れる予定 */
export type CalendarEvent = { title: string; place: string; note: string; startAt: Date; endAt: Date };

/**
 * opened: 画面が開いた（address は、そのアドレス、url は、開き直すときのアドレス。isLoggingIn と who は、app/src/stale.ts の Shown）。
 * who: 画面のスクリプトが動いた（読み終わる前。app/src/stale.ts の told。push は、このスマホで通知を受け取る設定か。分からなければ null）。editing: 欄に打っているか（TELL_EDITING）。どの startedAt も、その
 * 画面をサーバーに求めた時刻で、送った後に転送されたら、転送先を求めた時刻（opened と editing は、どちらが先に届くか分からない）。sent: 予約・
 * 取り消し・ログインなどのフォームを送った（isLeaving は、本人でなくなるもの）。share: スマホの共有の画面を開く。calendar: スマホの
 * カレンダーに入れる。scan: 店頭の QR を読む。push: 通知を受け取れるようにする（返事は pushReply）。locate: 現在地を調べる（askLocation。
 * 返事は locationReply）
 */
export type Message =
  | { type: "opened"; address: string; url: string; isLoggingIn: boolean; startedAt: number; who: string[] | null }
  | { type: "who"; who: string[]; isAnswer: boolean; startedAt: number; push: boolean | null }
  | { type: "editing"; isEditing: boolean; startedAt: number }
  | { type: "sent"; isLeaving: boolean }
  | { type: "scan" | "push" | "locate" }
  | { type: "share"; text: string }
  | { type: "calendar"; event: CalendarEvent };

/** 読む前の値。中身は、まだ分からない */
type Raw = Partial<
  Record<
    | "type"
    | "url"
    | "isEditing"
    | "startedAt"
    | "who"
    | "isAnswer"
    | "push"
    | "isLeaving"
    | "text"
    | keyof CalendarEvent,
    unknown
  >
>;

/** つなぎ先の画面からの、決まった形のものだけを読む。from は、送ってきた画面のアドレス（Android では、オリジンだけ） */
export function readMessage(data: string, from: string, server: string): Message | null {
  if (!isInside(from, server)) return null;
  const raw = parse(data);
  // デプロイの前から開いていた画面からは、isLeaving・startedAt・who の無い、前の形で届くことがある
  switch (raw.type) {
    case "sent":
      return { type: raw.type, isLeaving: raw.isLeaving === true };
    case "scan":
    case "push":
    case "locate":
      return { type: raw.type };
    case "opened":
      if (!isText(raw.url) || !isInside(raw.url, server)) return null;
      return {
        type: raw.type,
        address: raw.url,
        url: addressToReopen(raw.url),
        isLoggingIn: /^\/login(?:\/|$)/.test(new URL(raw.url).pathname),
        startedAt: Number(raw.startedAt) || 0,
        who: isText(raw.who) ? marksOf(raw.who) : null,
      };
    case "who": {
      const { type, who, startedAt } = raw;
      if (!isText(who) || typeof startedAt !== "number") return null;
      const push = typeof raw.push === "boolean" ? raw.push : null;
      return { type, who: marksOf(who), isAnswer: raw.isAnswer === true, startedAt, push };
    }
    case "editing": {
      const { type, isEditing, startedAt } = raw;
      return typeof isEditing === "boolean" && typeof startedAt === "number" ? { type, isEditing, startedAt } : null;
    }
    case "share":
      return isText(raw.text) ? { type: raw.type, text: raw.text } : null;
    case "calendar": {
      const event = readEvent(raw);
      return event && { type: raw.type, event };
    }
    default:
      return null;
  }
}

/**
 * 開き直すときのアドレス。前の操作の知らせ（?done=）を、もう一度出さないように外す。会員登録の直後の地域の画面だけは、done で、次に
 * 進む画面が決まるので、残す
 */
function addressToReopen(url: string) {
  const page = new URL(url);
  if (page.pathname !== "/mypage/area") page.searchParams.delete("done");
  return page.href;
}

/**
 * ほかのタブで予約やログインなどを終えた後に、読み直すアドレス。ログイン画面は、その次に進む画面（サーバーの src/features/login と
 * 同じ）にする。ほかのタブで本人を確かめていれば、そのまま使え、まだなら、サーバーがログイン画面へ戻す
 */
export function addressToRefresh(url: string, server: string) {
  const next = server + (new URL(url).searchParams.get("next") ?? "/mypage");
  return isLogin(url) && isInside(next, server) ? next : url;
}

const isLogin = (url: string) => new URL(url).pathname === "/login";

/** 頼みに答え終わるまで、同じ頼みが届いても、重ねて始めない（ボタンを続けて押したとき） */
function oneAtATime(answer: () => Promise<void>) {
  let isAnswering = false;
  return async () => {
    if (isAnswering) return;
    isAnswering = true;
    await answer().finally(() => {
      isAnswering = false;
    });
  };
}

/**
 * page は、いま出ている画面で、startedAt は、それをサーバーに求めた時刻。sentAt は、終わったとまだ分からないものを、送った時刻（無ければ 0）。
 * isWaiting は、送ったものの返事を待っているか。ask は、このスマホの番号を取る（取れなければ null）。reply は、番号を画面に渡す。moved は、
 * まだだと知らせる
 */
type Push = {
  page: () => string;
  startedAt: () => number;
  sentAt: () => number;
  isWaiting: () => boolean;
  ask: () => Promise<string | null>;
  reply: (token: string) => void;
  moved: () => void;
};

/**
 * 通知を受け取る頼み（press）に答える。番号を待つ間にほかの画面へ移っていたら、渡さずに、まだだと知らせる。ほかのフォームの返事を待って
 * いるときも、渡すと、その返事の画面が開かなくなるので、同じにする。渡したら、次の画面が開く（opened）まで、答え終わらない。その間にもう一度
 * 押されたものに答えると、設定が済んだ後の画面で、まだだと知らせてしまうため。開く途中の画面に渡したときは、その画面が開いた知らせが
 * 先に届くので、番号を送る前なら、求めた時刻で、次の画面と見分ける（送った後は、「戻る」で同じ画面が出たときも、答え終わる）
 */
export function answerPush({ page, startedAt, sentAt, isWaiting, ask, reply, moved }: Push) {
  let arrive = (_startedAt: number) => {};
  const press = oneAtATime(async () => {
    const asked = page();
    const token = await ask();
    if (!token) return;
    if (page() !== asked || isWaiting()) return moved();
    const given = [startedAt(), sentAt()];
    reply(token);
    await new Promise<void>((resolve) => {
      arrive = (next) => {
        if (next !== given[0] || sentAt() !== given[1]) resolve();
      };
    });
  });
  return { press, opened: (next: number) => arrive(next) };
}

/**
 * 欄に打っているかを知らせる文（画面の中で動かす）。画面が開いたときと、打つたびに送る。送るフォームの無いもの（スケジュール表に出す
 * コートの組）は数えない。「戻る」で戻ると、前の画面がそのまま出るか（iPhone）、打った内容がブラウザの手で欄に戻る（Android）ことがあり、
 * どちらも打ったとは知らされないので、欄がはじめの値と違うかも見る。Android では、画面が開き終わった後に動くこともある。
 * アプリが、どの画面にも入れる。WebView の onLoadStart は、画面の中の # のリンクでも起きる（Android）ので、使わない
 */
export const TELL_EDITING = `{
  const startedAt = performance.timing.requestStart;
  let isEditing = false;
  const isFilled = ({ options, value, defaultValue, checked, defaultChecked }) => {
    const first = options && ([...options].find((option) => option.defaultSelected) ?? options[0]);
    return value !== (first?.value ?? defaultValue) || checked !== defaultChecked;
  };
  const tell = () => {
    isEditing ||= [...document.querySelectorAll("form :is(input, select, textarea)")].some(isFilled);
    ReactNativeWebView.postMessage(JSON.stringify({ type: "editing", isEditing, startedAt }));
  };
  tell();
  addEventListener("pageshow", tell);
  addEventListener("input", ({ target }) => {
    if (!target.form) return;
    isEditing = true;
    tell();
  });
} true;`;

/**
 * 画面に、このスマホの番号を渡す文（画面の中で動かす）。画面が開く途中なら、受け取るスクリプト（src/client/app.client.js）が動き、画面が
 * 開いたとアプリに知らせた（pageshow）後に渡す。先に渡すと、番号を送った後に、送る前の画面の知らせが届き、送った結果が出たように見える。
 * 待つ間に開いた、受け取れない画面では、何もしない
 */
export const pushReply = (token: string) => `{
  const send = () => globalThis.sendPushToken?.(${JSON.stringify(token)});
  const isOpening = ["loading", "interactive"].includes(document.readyState);
  if (isOpening) addEventListener("pageshow", () => setTimeout(send), { once: true });
  else send();
} true;`;

/** 緯度と経度 */
export type Place = { latitude: number; longitude: number };

/**
 * 画面が現在地を聞いたら、ブラウザの代わりに、アプリに調べてもらう文（Android の画面の中で動かす）。Android の WebView は、「正確な位置情報」の
 * 許可が無いと、現在地を調べないため。画面のスクリプト（src/client/location.client.js）は、ブラウザに聞くのと同じ形で受け取るので、アプリの
 * 中かを見分けない。頼むのは、つなぎ先の画面で、人が「いまいる場所」（送るボタン）を押したときだけ。施設の設定のボタンでは、約 1km の
 * 粗さでは役に立たないので、断る。# のリンクで、同じ画面にもう一度入れても、待っている頼みを忘れない
 */
export const askLocation = (
  server: string,
) => `if (location.origin === ${JSON.stringify(server)} && !globalThis.giveLocation) {
  let waiting = null;
  const refuse = (failed, code) => failed({ code, PERMISSION_DENIED: 1 });
  navigator.geolocation.getCurrentPosition = (done, failed) => {
    const { event } = globalThis;
    const isPressed = event?.type === "click" && event.isTrusted;
    if (!isPressed || !event.target.closest("[data-locate][data-send] button")) return refuse(failed, 1);
    waiting = { done, failed };
    ReactNativeWebView.postMessage(JSON.stringify({ type: "locate" }));
  };
  globalThis.giveLocation = (answer) => {
    const asked = waiting;
    waiting = null;
    if (!asked) return;
    if (typeof answer === "object") asked.done({ coords: answer });
    else refuse(asked.failed, answer === "denied" ? 1 : 2);
  };
} true;`;

/** 画面に、調べた現在地か、分からないわけを渡す文（画面の中で動かす）。待つ間に、ほかのサイトの画面に移っていたら、渡さない */
export const locationReply = (server: string, answer: Place | "denied" | "unknown") =>
  `if (location.origin === ${JSON.stringify(server)}) globalThis.giveLocation?.(${JSON.stringify(answer)}); true;`;

/** 使っている人の印。空白で区切ってある */
const marksOf = (who: string) => who.split(" ").filter(Boolean);

const isText = (value: unknown) => typeof value === "string";

function readEvent({ title, place, note, startAt, endAt }: Raw): CalendarEvent | null {
  if (!isText(title) || !isText(place) || !isText(note) || !isText(startAt) || !isText(endAt)) return null;
  const event = { title, place, note, startAt: new Date(startAt), endAt: new Date(endAt) };
  // 日時として読めなければ、比べた結果は false になる
  return event.startAt < event.endAt ? event : null;
}

function parse(data: string): Raw {
  try {
    const value: unknown = JSON.parse(data);
    return typeof value === "object" && value ? value : {};
  } catch {
    return {};
  }
}
