// 複数の機能で使う画面を返す（HTML は src/http/views/pages.ts）
import type { ActorType } from "../domain/audit.ts";
import { maskEmail } from "../domain/email.ts";
import type { C } from "./context.ts";
import { render } from "./render.ts";
import { emailWait } from "./send-code.ts";
import { codeBody, type CodeState, type CodeView } from "./views/pages.ts";

/** email に送った確認コードを入れる画面。title は、見出しと違うときだけ。role は、だれのコードか */
export const codePage = async (
  c: C,
  email: string,
  { title, role = "member", ...view }: CodeView & { title?: string; role?: ActorType },
  state: CodeState = {},
) =>
  render(
    c,
    title ?? view.heading,
    codeBody({ ...view, ...state, destination: maskEmail(email), resendWait: await emailWait(c, email, role) }),
    { status: state.errors?.length ? 400 : 200, resend: true, form: true },
  );
