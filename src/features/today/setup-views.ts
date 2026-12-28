// 「今日」の画面の一番上に出す、公開するまでの一覧（HTML）
import { html } from "hono/html";
import type { SetupStep, StepState } from "../../domain/setup.ts";
import { type Html, postButton } from "../../http/views/layout.ts";

const STATES: Record<StepState, string> = { done: "済み", unused: "使わない", left: "残り" };

/**
 * 残りの作業。top は施設の画面のパスで、path は、そこからのパス。left は残りの数。next は次の作業（残りが公開だけなら null）。isMoving は、
 * 取り込みが 1 つでも残っているか
 */
export type SetupView = {
  top: string;
  left: number;
  next: { id: SetupStep; name: string; path: string; about: string; label: string; isOptional: boolean } | null;
  isMoving: boolean;
  steps: { id: SetupStep; name: string; path: string; state: StepState }[];
};

/** 作業 id を、「使わない」にする（name が unused）か、戻す（used）ボタン */
const choice = (
  top: string,
  name: "unused" | "used",
  id: SetupStep,
  button: { label: string; cls: string; of?: string },
) =>
  html`<form method="post" action="${top}/setup"><button type="submit" name="${name}" value="${id}" class="btn ${button.cls}"${
    button.of ? html` aria-label="${button.of}を、${button.label}"` : ""
  }>${button.label}</button></form>`;

/**
 * 次の作業。いつも同じ所（見出しのすぐ下）に出す。id に作業の名前を入れて、開いたまま取り直したとき（schedule.client.js）に、押そうとした
 * ボタンの中身だけが、別の作業に替わらないようにする
 */
const nextStep = ({ top, next }: SetupView) =>
  next
    ? html`<div id="next-${next.id}">
<h3>次はこれ：${next.name}</h3>
<p>${next.about}</p>
<a class="btn" href="${top}${next.path}">${next.label}</a>
${next.isOptional ? choice(top, "unused", next.id, { label: "使わない", cls: "btn-plain" }) : ""}
</div>`
    : html`<div id="next-publish">
<h3>次はこれ：公開</h3>
<p>お客さんが施設のページを開けるようになります。</p>
${postButton(`${top}/settings/publish`, "公開する")}
</div>`;

const row = (id: string, isNext: boolean, text: Html, action: Html | "" = "") =>
  html`<li id="s-${id}"${isNext ? html` aria-current="step"` : ""}><div>${text}</div>${action}</li>`;
const tag = (state: StepState) => html`<span class="tag">${STATES[state]}</span>`;

export const setupList = (v: SetupView): Html => html`<section class="tasks setup">
<h2>公開するまでの作業 <span class="keep">残り ${v.left} つ</span></h2>
${nextStep(v)}
${v.isMoving ? html`<p class="alert info">ほかのサービスから移るときは、<strong>前のサービスを解約する前に、名簿と予約を書き出してください。</strong>解約すると、書き出せなくなることがあります。</p>` : ""}
<ol class="rows">${v.steps.map(({ id, name, path, state }) =>
  row(
    id,
    id === v.next?.id,
    html`${name}${tag(state)}`,
    state === "unused"
      ? choice(v.top, "used", id, { label: "やっぱり使う", cls: "btn-small", of: name })
      : html`<a class="btn btn-small" href="${v.top}${path}" aria-label="${name}を開く">開く</a>`,
  ),
)}${row(
  "publish",
  !v.next,
  html`公開${tag("left")}${v.next ? html`<br><small>ほかの作業が済むと、上に「公開する」が出ます。</small>` : ""}`,
)}</ol>
</section>`;
