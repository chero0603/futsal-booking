// 複数の機能で使う画面を返す（HTML は src/http/views/pages.ts）
import type { ActorType } from "../domain/audit.ts";
import { maskEmail } from "../domain/email.ts";
import type { C } from "./context.ts";
import { render } from "./render.ts";
import { emailWait } from "./send-code.ts";
import { codeBody, type CodeState, type CodeView } from "./views/pages.ts";
import type { SendResult } from "../usecases/send-code.ts";

/**
 * 新しいコードを送らずに、コードを入れる画面へ進んだときの案内（続け方）。前のコードが使えるかは、会員のアドレスかで違うことがあるので、調べずに、
 * どちらでも合う文にする（再送の案内の resendNotice と同じ）
 */
export const NOT_SENT = "前のコードで進めないときは、再送ボタンが押せるようになってから、コードを再送してください。";

/** アドレスを入れた後に進む、コードを入れる画面のパス。間隔の途中で送らなかったときは、開いた画面（codePage）で続け方を知らせる印を付ける */
export const codePath = (path: string, { kind }: SendResult) =>
  kind === "recent" ? `${path}${path.includes("?") ? "&" : "?"}sent=recent` : path;

/** email に送った確認コードを入れる画面。title は、見出しと違うときだけ。role は、だれのコードか。state は、画面を開いただけなら省く */
export const codePage = async (
  c: C,
  email: string,
  { title, role = "member", ...view }: CodeView & { title?: string; role?: ActorType },
  state: CodeState = c.req.query("sent") === "recent" ? { notice: NOT_SENT } : {},
) =>
  render(
    c,
    title ?? view.heading,
    codeBody({ ...view, ...state, destination: maskEmail(email), resendWait: await emailWait(c, email, role) }),
    { status: state.errors?.length ? 400 : 200, resend: true, form: true },
  );
