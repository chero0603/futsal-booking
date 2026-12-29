// 取り込みの e2e の部品（施設「とりこみ」とスタッフとコートを足す、名簿を作る、取り込みの画面を進める）。29-import.mjs・29-import-stop.mjs・
// 29-import-courts.mjs（途中で止まったとき）・29-import-uses.mjs（予約と休業）・29-import-parts.mjs（分けた分の読み方と、受け取る量）・29-import-setup.mjs（公開するまでの一覧）が使う
import { addFacility, heading, openAs, openCourts, press, WIDE } from "./facility.mjs";
import { B, db, q } from "./harness.mjs";

export const ADMIN = "torikomi-admin@example.com";
addFacility("torikomi", "とりこみフットサル", [{ email: ADMIN, role: "admin" }]);
/** コート A・B と、つなげて貸す「全面」 */
openCourts("torikomi", ["A", "B"]);
db.prepare(
  `INSERT INTO "court" ("id", "tenantId", "name", "position", "parts") VALUES ('torikomi-AB', 'torikomi', '全面', 9, ?)`,
).run(JSON.stringify(["torikomi-A", "torikomi-B"]));
db.exec(`INSERT INTO "courtRate" ("id", "tenantId", "courtId", "days", "start", "end", "prices")
  SELECT 'torikomi-AB', "tenantId", 'torikomi-AB', "days", "start", "end", "prices" FROM "courtRate" WHERE "id" = 'torikomi-A'`);
export const TOP = `${B}/staff/t/torikomi`;
export const PATH = `${TOP}/import/customers`;
export const [START, COLUMNS, CONFIRM, DONE] = [
  "お客さんの名簿を取り込む",
  "どの列に、何が入っていますか",
  "この内容で取り込みますか",
  "取り込みました",
];

export const HEADINGS = "お名前\t電話番号\tメール\t備考\n";
/** 表の n 行目の人。電話番号は、先頭の 0 が消えている。備考の 1 つおきに、改行と引用符が入っている */
export const rowOf = (n, name = `名簿 ${n}`) =>
  `${name}\t90${String(n).padStart(8, "0")}\t\t${n % 2 ? '"1 行目\n""2"" 行目"' : ""}\n`;
/** 連絡先の無い人（直しが要る） */
export const LOST = "連絡先 なし\t\t\t\n";
/** 2 行目からの count 人の表。over は、n 行目を差し替えるもの */
export const tableOf = (count, over = {}) =>
  HEADINGS + Array.from({ length: count }, (_, i) => over[i + 2] ?? rowOf(i + 2)).join("");
export const saved = () =>
  q(`SELECT "name", "phone", "email" FROM "customer" WHERE "tenantId" = 'torikomi' ORDER BY "createdAt", rowid`);
/** 入った人の名前 */
export const names = () => saved().map(({ name }) => name);
/** 取り込んだ回の数。ほかの施設の回（ほかのファイルで足したもの）は数えない */
export const runCount = () => q(`SELECT 1 FROM "importRun" WHERE "tenantId" = 'torikomi'`).length;
/** 取り込んだものを消す（枠・予約・イベント・お客さん・回の順。前のものが、後のものを指している） */
export const clear = () => {
  for (const table of ["courtUse", "booking", "event", "customer", "importRun"])
    db.exec(`DELETE FROM "${table}" WHERE "tenantId" = 'torikomi'`);
};

/** 管理者で開いた画面と、その進め方。path は、取り込みの画面。前のファイルで入れたものと、管理者のログインは、消しておく */
export async function openImport(browser, path = PATH) {
  clear();
  db.prepare('DELETE FROM "staffSession" WHERE "userId" = ?').run(ADMIN);
  const { client, page } = await openAs(browser, ADMIN, WIDE);
  /** 取り込みの画面から送ったもの */
  const sent = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url() === path) sent.push(new URLSearchParams(request.postData()));
  });
  async function paste(text) {
    await page.goto(path);
    await page.fill("#text", text);
    await press(page, "次へ");
    await heading(page, COLUMNS);
  }
  return {
    client,
    page,
    /** 前に見てから送ったもの（do） */
    doing: () => sent.splice(0).map((body) => body.get("do")),
    /** 画面の人数 */
    sums: () =>
      page
        .locator("[data-sum]:visible")
        .evaluateAll((all) => Object.fromEntries(all.map((el) => [el.dataset.sum, Number(el.textContent)]))),
    /** 表を貼り付けて、列を合わせる画面まで進む */
    paste,
    /** 知らない見出しの表で、1 行目を見出しにして、名前と電話番号の列を選ぶ */
    choose: async () => {
      for (const [id, value] of Object.entries({ skip: "1", name: "0", phone: "1" }))
        await page.selectOption(`#${id}`, value);
    },
    /** 画面の誤りの一覧 */
    errors: () => page.locator("[data-error-summary] li").allInnerTexts(),
    /** 確認の画面まで進む */
    confirm: async (text) => {
      await paste(text);
      await press(page, "次へ");
      await heading(page, CONFIRM);
    },
    run: async () => {
      await page.check("#agreed");
      await press(page, "取り込む");
    },
    /** この取り込みを取り消す link を押し、開いた新しいタブで取り消す。text は、そのタブの文 */
    cancelInTab: async (link) => {
      const [tab] = await Promise.all([page.waitForEvent("popup"), link.click()]);
      await tab.waitForLoadState();
      const text = await tab.locator("main").innerText();
      await press(tab, "この取り込みを取り消す");
      await heading(tab, "この回は、取り消しました");
      await tab.close();
      return text;
    },
    /** 離れてよいかを、ブラウザが確かめた回数を数え始める。離れない */
    asking: () => {
      const asked = [];
      const onDialog = (dialog) => {
        asked.push(dialog.type());
        void dialog.dismiss();
      };
      page.on("dialog", onDialog);
      return {
        /** 離れようとする */
        leave: () => page.goto(path).catch(() => {}),
        stop: () => {
          page.off("dialog", onDialog);
          return asked;
        },
      };
    },
  };
}
