// 画面の組み立てのファイル（src/http/views/ と各機能の views.ts）は、HTML の組み立てだけにする。見た目は e2e と審査で見るので、
// セッション・認証・保存などの処理が入ると、確かめの弱い所に紛れる（#204）
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { dirname, posix } from "node:path";
import { test } from "node:test";
import { signedIn, type Tab } from "./flows.ts";
import { book, opened, plain } from "./ledger.ts";
import { choose, hold, open } from "./search.ts";

const views = globSync(["src/http/views/**/*.ts", "src/features/**/views.ts"]).map((f) => f.replaceAll("\\", "/"));

/** 読んでよいもの。HTML を作る道具と、ほかの画面の部品と、入力欄の定義だけ */
const allowed = (from: string, spec: string) =>
  spec === "hono/html" ||
  spec === "hono/utils/html" ||
  (spec.startsWith(".") && [...views, "src/http/fields.ts"].includes(posix.join(dirname(from), spec)));

/** text が import と export … from で読むもののうち、読んでよいもの以外 */
const others = (from: string, text: string) =>
  [...text.matchAll(/^\s*(?:import|export)\b[^;]*?\bfrom\s+"([^"]+)"/gms)]
    .map((m) => m[1] ?? "")
    .filter((spec) => !allowed(from, spec));

test("画面の組み立てのファイルは、HTML を作る道具・ほかの画面の部品・入力欄の定義だけを読む", () => {
  assert.ok(views.includes("src/features/login/views.ts") && views.includes("src/http/views/layout.ts"));
  for (const file of views) assert.deepEqual(others(file, readFileSync(file, "utf8")), [], file);
  const text = `import {\n  getSession,\n} from "../../http/session.ts";\nexport { login } from "./routes.ts";\n`;
  assert.deepEqual(others("src/features/login/views.ts", text), ["../../http/session.ts", "./routes.ts"]);
});

test("画面は、文の中の日付・時刻の範囲・金額・人数を、途中で折らないように囲んで出す。入れた名前のエスケープと、読むときの文は変わらない", async (t) => {
  const { tab } = await opened(t);
  const path = await book(tab, { name: "<b>3人</b>" });
  const shown = await tab.marked(path);
  for (const whole of ["12月25日（金）", "19:00〜21:00", "16,000円", "50%"])
    assert.ok(shown.includes(`<w-one>${whole}</w-one>`), whole);
  assert.ok(shown.includes("<h2><w-run>&lt;b&gt;<w-one>3人</w-one>&lt;/b&gt; 様</w-run></h2>"));
  const { text } = await tab.get(path);
  assert.ok(text.includes("<h2>&lt;b&gt;3人&lt;/b&gt; 様</h2>"));
  assert.doesNotMatch(text, /w-one|w-run/);
});

/** 共通のメニュー。いまの画面のものには * が付く */
const menu = async (tab: Tab, path: string) =>
  [
    ...((await tab.get(path)).text.split('<nav class="menu"')[1]?.split("</nav>")[0] ?? "").matchAll(
      /<a href="([^"]*)"([^>]*)>(<svg class="sign" [^>]*aria-hidden="true">.*?<\/svg>)?(.*?)<\/a>/gs,
    ),
  ].map(([, href, current, icon, label]) =>
    [icon ? "" : "(アイコンなし)", current === ' aria-current="page"' ? "*" : "", plain(label ?? ""), " ", href].join(
      "",
    ),
  );

test("お客さんのメニューは、参加する・コート・予約・マイページ（ログイン前はログイン）の 4 つで、どれにもアイコンが付く。いまの画面に印が付く", async (t) => {
  const { app, tab } = await signedIn(t);
  open(app, "umi", "うみ", "13108");
  const id = await hold(app, "umi", "個サル");
  const guest = app.browser();
  for (const who of [guest, tab]) await choose(who, { area: "13108" });
  const items = ["参加する /", "コート /court", "予約 /reservations"];
  const marked = (all: string[], current?: string) => all.map((item) => (item === current ? `*${item}` : item));
  for (const [who, last] of [
    [guest, "ログイン /login"],
    [tab, "マイページ /mypage"],
  ] as const)
    for (const [path, current] of [
      ["/", items[0]],
      ["/?type=school", items[0]],
      ["/days", items[0]],
      ["/place", items[0]],
      ["/f/umi/events", items[0]],
      [`/f/umi/events/${id}`, items[0]],
      ["/court", items[1]],
      ["/place?from=court", items[1]],
      ["/f/umi", items[1]],
      ["/f/umi/guide", items[1]],
      ["/help/recovery", undefined],
      ["/help/delete-account", undefined],
    ] as const)
      assert.deepEqual(await menu(who, path), marked([...items, last], current), path);
  assert.deepEqual(await menu(guest, "/login"), marked([...items, "ログイン /login"], "ログイン /login"));
  assert.deepEqual(await menu(tab, "/mypage"), marked([...items, "マイページ /mypage"], "マイページ /mypage"));
  assert.deepEqual(await menu(tab, "/reservations"), marked([...items, "マイページ /mypage"], items[2]));
});
