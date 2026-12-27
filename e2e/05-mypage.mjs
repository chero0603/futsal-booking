// e2e の項目: マイページのお客様情報の並びと取り消し、公開プロフィール（本物の Cloudflare Images での変換、切り抜き、JavaScript なし）。scripts/e2e.mjs が順に読む（準備と共通の部品は harness.mjs・helpers.mjs）
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { openPage, skipArea } from "./browser.mjs";
import { A, Client, EMAIL, UA, step } from "./helpers.mjs";
import { B, resetThrottle, userId } from "./harness.mjs";
import {
  openEditor,
  ANIMATED_GIF,
  BLUE,
  GREEN,
  RED,
  closeImages,
  fetchIcon,
  near,
  pixels,
  stripes,
  withExif,
} from "./images.mjs";

await A.signUpByEmail(EMAIL, "たろう");

async function checkCustomerButtons(page) {
  const box = async (selector) => {
    const rect = await page.locator(selector).first().boundingBox();
    assert.ok(rect, selector);
    return rect;
  };
  const profile = await box("#public-profile summary .btn-small");
  const login = await box(".rows li .btn-small");
  const title = await box("#customer h2");
  const edit = await box("#customer .btn-small");
  const email = await box("#customer dt .btn-small");
  for (const button of [edit, email]) {
    assert.equal(button.width, profile.width);
    assert.equal(button.x + button.width, profile.x + profile.width);
    assert.equal(button.x + button.width, login.x + login.width);
  }
  assert.ok(edit.x >= title.x + title.width);
  assert.ok(Math.abs(edit.y + edit.height / 2 - title.y - title.height / 2) < 1);
}

await step("スマホのマイページでお客様情報の編集をキャンセルし、メール変更へ進む", async () => {
  const browser = await chromium.launch();
  try {
    const page = await openPage(browser, { viewport: { width: 375, height: 812 } }, A);
    await page.goto(B + "/mypage");
    for (const width of [1280, 375]) {
      await page.setViewportSize({ width, height: 812 });
      await checkCustomerButtons(page);
    }
    const section = page.locator("#customer");
    await section.getByText("編集").click();
    const current = await page.inputValue("#familyName");
    await page.fill("#familyName", "取消");
    await section.getByText("キャンセル").click();
    await section.getByText("編集").click();
    assert.equal(await page.inputValue("#familyName"), current);
    await section.getByText("キャンセル").click();
    await section.getByText("変更").click();
    assert.equal(new URL(page.url()).pathname, "/email/change");
  } finally {
    await browser.close();
  }
});

/** ログイン中の本人のアイコンの URL のパス（未設定なら null） */
const iconPathOf = async (client) => {
  const url = JSON.parse((await client.get("/api/me")).text).iconUrl;
  return url && new URL(url).pathname;
};
const CENTER = [256, 256];

await step(
  "JavaScript なしでアイコンを登録すると、中央を正方形に切り抜いた 512×512 の WebP にし、撮影場所などの情報（EXIF）は残さない。変えると前の URL は 404、削除すると既定のアイコン",
  async () => {
    // 画面を開いた会員の番号は、画面のフォームが一緒に送る
    const member = userId(EMAIL);
    const upload = (icon) => A.upload("/mypage/public-profile", { member, username: "猫", icon });
    try {
      assert.equal(await iconPathOf(A), null);
      assert.match((await A.get("/mypage")).text, /class="icon icon-default"/);
      // 横長の画像の中央（緑）だけが残る
      const wide = await stripes(300, 100, ["#ff0000", "#00ff00", "#0000ff"]);
      const saved = await upload({ bytes: wide, name: "wide.png", type: "image/png" });
      assert.equal(saved.location, "/mypage?done=public-profile#public-profile");
      const first = await iconPathOf(A);
      assert.match(first ?? "", /^\/icons\/[A-Za-z0-9_-]{43}\.webp$/);
      assert.ok(!first.includes(userId(EMAIL)), "URL に会員の ID を入れない");
      assert.ok((await A.get("/mypage")).text.includes(`<img class="icon" src="${first}"`));
      const served = await fetchIcon(first);
      assert.deepEqual([served.status, served.type, served.nosniff], [200, "image/webp", "nosniff"]);
      const wideOut = await pixels(served.bytes, [[5, 256], CENTER, [506, 256]]);
      assert.deepEqual([wideOut.width, wideOut.height], [512, 512]);
      assert.ok(
        wideOut.colors.every((c) => near(c, GREEN)),
        JSON.stringify(wideOut.colors),
      );

      // 拡張子が .gif でも、中身が JPEG なら受け付ける。EXIF の中身は残さない
      const SECRET = "GPS 35.681236 139.767125";
      const photo = withExif(await stripes(64, 64, ["#0000ff"], "image/jpeg"), SECRET);
      assert.ok(Buffer.from(photo).includes(SECRET));
      await upload({ bytes: photo, name: "photo.gif", type: "image/gif" });
      const second = await iconPathOf(A);
      assert.notEqual(second, first);
      assert.equal((await fetchIcon(first)).status, 404, "前の画像は消える");
      const photoOut = (await fetchIcon(second)).bytes;
      assert.ok(!Buffer.from(photoOut).includes(SECRET) && !Buffer.from(photoOut).includes("Exif"));
      assert.ok(near((await pixels(photoOut, [CENTER])).colors[0], BLUE));

      // 動く GIF は最初の 1 コマ（赤）にする
      await upload({ bytes: ANIMATED_GIF, name: "anim.gif", type: "image/gif" });
      const third = await iconPathOf(A);
      assert.ok(near((await pixels((await fetchIcon(third)).bytes, [CENTER])).colors[0], RED));

      // 先頭だけが PNG の壊れた画像は、別の画像を選ぶよう案内する
      const broken = new Uint8Array([...wide.subarray(0, 40), ...new Uint8Array(200)]);
      const unreadable = await upload({ bytes: broken, name: "broken.png", type: "image/png" });
      assert.equal(unreadable.status, 400);
      assert.match(unreadable.text, /id="icon-error">画像を読み込めませんでした。/);
      assert.equal(await iconPathOf(A), third);

      assert.equal(
        (await A.post("/mypage/public-profile", { member, username: "猫", removeIcon: "1" })).location,
        "/mypage?done=public-profile#public-profile",
      );
      assert.equal(await iconPathOf(A), null);
      assert.equal((await fetchIcon(third)).status, 404);
      assert.match((await A.get("/mypage")).text, /class="icon icon-default"/);
    } finally {
      await closeImages();
    }
  },
);

await step(
  "JavaScript があれば、丸い枠の中で位置と大きさを指・マウス・キーボードで決め、仕上がりの見本のとおりに登録できる（Playwright・スマートフォンの幅）",
  async () => {
    const browser = await chromium.launch();
    try {
      const image = await stripes(400, 200, ["#ff0000", "#0000ff"]);

      const page = await openEditor(browser, image, iconPathOf, A);
      const cropper = page.locator("[data-cropper]");
      assert.equal(await cropper.isVisible(), false, "画像を選ぶまでは出さない");

      // 選ぶ前に断る形式は、枠を出さずに理由を出す
      await page.setInputFiles("#icon", { name: "a.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") });
      await page.locator("#icon-error").waitFor({ state: "visible" });
      assert.match(await page.locator("#icon-error").innerText(), /SVG などほかの形式は使えません/);
      assert.equal(await cropper.isVisible(), false);
      // 誤りは色に頼らず、ほかの欄と同じ太い枠でも分かるようにする
      const border = () => page.locator(".photo").evaluate((el) => getComputedStyle(el).borderTopWidth);
      assert.equal(await border(), "4px");

      // 左が赤・右が青の横長の画像。はじめは中央（境目）が枠の中心に来る
      await page.setInputFiles("#icon", { name: "stripes.png", mimeType: "image/png", buffer: Buffer.from(image) });
      await cropper.waitFor({ state: "visible" });
      assert.equal(await page.locator("#icon-error").isVisible(), false);
      assert.equal(await border(), "0px");
      const preview = (x) =>
        page
          .locator("canvas.crop-preview")
          .evaluate((c, x) => Array.from(c.getContext("2d").getImageData(x, 48, 1, 1).data.subarray(0, 3)), x);
      assert.ok(near(await preview(20), RED) && near(await preview(76), BLUE), "はじめは中央");

      // 指で右へなぞると、左の赤が枠いっぱいに入る（はみ出した分は戻す）
      const area = page.locator("canvas.crop-area");
      await area.scrollIntoViewIfNeeded();
      const box = await area.boundingBox();
      const middle = box.y + box.height / 2;
      const cdp = await page.context().newCDPSession(page);
      const touch = (type, x) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: middle }] });
      await touch("touchStart", box.x + 2);
      for (const k of [0.25, 0.5, 0.75, 1]) await touch("touchMove", box.x + 2 + (box.width - 4) * k);
      await touch("touchEnd");
      assert.ok(near(await preview(20), RED) && near(await preview(76), RED), "指で左の端まで動く");

      // 矢印キーで右へ（Shift で大きく 2 回 = 枠の 1/4）動かすと、右の 1/4 に青が入る
      await area.focus();
      await page.keyboard.press("Shift+ArrowRight");
      await page.keyboard.press("Shift+ArrowRight");
      assert.ok(near(await preview(20), RED) && near(await preview(90), BLUE), "キーで動く");

      // マウスで左へ 1/4 動かすと中央に戻り、右へ 1/4 動かすと元の位置に戻る
      const mouseDrag = async (dx) => {
        await page.mouse.move(box.x + box.width / 2, middle);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + dx, middle, { steps: 4 });
        await page.mouse.up();
      };
      await mouseDrag(-box.width / 4);
      assert.ok(near(await preview(20), RED) && near(await preview(76), BLUE), "マウスで動く");
      await mouseDrag(box.width / 4);
      assert.ok(near(await preview(20), RED) && near(await preview(90), BLUE), "マウスで戻る");

      // ＋で拡大すると、枠の中心（赤）の周りだけが見え、−で戻る
      for (let i = 0; i < 10; i++) await page.keyboard.press("+");
      assert.equal(await page.locator("#icon-zoom").inputValue(), "2");
      assert.ok(near(await preview(90), RED), "拡大");
      for (let i = 0; i < 10; i++) await page.keyboard.press("-");
      assert.equal(await page.locator("#icon-zoom").inputValue(), "1");
      assert.ok(near(await preview(20), RED) && near(await preview(90), BLUE), "縮小で元に戻る");

      // つまみ（1〜4 倍）を指でもマウスでも動かせる。1.75 倍を超えると、見本の右端も赤になる
      const zoom = page.locator("#icon-zoom");
      await zoom.scrollIntoViewIfNeeded();
      const track = await zoom.boundingBox();
      const onTrack = (k) => track.x + track.width * k;
      const zoomY = track.y + track.height / 2;
      const zoomTouch = (type, x) =>
        cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: zoomY }] });
      const zoomed = async (how, min, max, rightEnd) => {
        const value = Number(await zoom.inputValue());
        assert.ok(value > min && value < max, `${how}: ${value}`);
        assert.ok(near(await preview(20), RED) && near(await preview(90), rightEnd), `${how}: 見本`);
      };
      await zoomTouch("touchStart", onTrack(0.05));
      for (const k of [0.2, 0.35, 0.45]) await zoomTouch("touchMove", onTrack(k));
      await zoomTouch("touchEnd");
      await zoomed("指で拡大", 2, 3, RED);
      await page.mouse.click(onTrack(0.1), zoomY);
      await zoomed("マウスで縮小", 1, 1.6, BLUE);
      await page.mouse.click(onTrack(0.45), zoomY);
      await zoomed("マウスで拡大", 2, 3, RED);

      await page.click("button:has-text('保存')");
      await page.waitForURL(`${B}/mypage?done=public-profile#public-profile`);
      // 見本のとおり、拡大した赤だけになる。サーバーだけの切り抜き（中央・等倍）なら、x=300・480 は青になる
      const out = await pixels((await fetchIcon(await iconPathOf(A))).bytes, [
        [100, 256],
        [300, 256],
        [480, 256],
      ]);
      assert.ok(
        out.colors.every((c) => near(c, RED)),
        JSON.stringify(out.colors),
      );
      assert.ok(await page.locator(`summary img.icon[src="${await iconPathOf(A)}"]`).isVisible());
    } finally {
      await browser.close();
      await closeImages();
    }
  },
);

await step(
  "PCでJavaScriptを使わずメール登録・公開プロフィール編集・解除ができる。会員が替わった後に大きすぎる画像を送ると、替わったことを知らせる",
  async () => {
    resetThrottle();
    const client = new Client(UA.windows);
    await client.startSignUp("public.profile@example.com");
    const browser = await chromium.launch();
    try {
      const options = { javaScriptEnabled: false, userAgent: UA.windows, viewport: { width: 1280, height: 900 } };
      const page = await openPage(browser, options, client);
      await page.goto(B + "/signup");
      await page.fill("#username", "花");
      const photo = { name: "flower.gif", mimeType: "image/gif", buffer: Buffer.from(ANIMATED_GIF) };
      await page.setInputFiles("#icon", photo);
      await page.click("form[action='/signup'] button[type=submit]");
      await skipArea(page);
      const profile = page.locator("#public-profile");
      assert.equal(await profile.locator("summary strong").textContent(), "花");
      assert.ok(await profile.locator("summary img").isVisible());
      await profile.locator("summary").press("Enter");
      await page.fill("#username", "春");
      await page.setInputFiles("#icon", photo);
      await page.check("[name=removeIcon]");
      await profile.locator("button[type=submit]").click();
      await page.waitForURL(B + "/mypage?done=public-profile#public-profile");
      assert.equal(await profile.locator("summary strong").textContent(), "春");
      assert.ok(await profile.locator("summary .icon-default").isVisible());

      // 画面を開いたまま、同じブラウザで別の会員がログインした後に、10MB を超える画像を送った
      const huge = { name: "huge.png", mimeType: "image/png", buffer: Buffer.alloc(11 * 1024 * 1024) };
      const send = async () => {
        await profile.locator("summary").press("Enter");
        await page.setInputFiles("#icon", huge);
        await profile.locator("button[type=submit]").click();
      };
      const other = new Client(UA.windows);
      await other.signUpByEmail("after.profile@example.com", "あき");
      await page.context().addCookies([...other.cookies].map(([name, value]) => ({ name, value, url: B })));
      await send();
      const notice = page.getByText("ログインしている方が替わったようなので");
      await notice.waitFor();
      assert.deepEqual([page.url(), await profile.locator("summary strong").textContent()], [`${B}/mypage`, "あき"]);
      await page.reload();
      assert.equal(await notice.count(), 0);
      // いまの会員の画面から送ったら、画像が大きすぎると知らせる
      await send();
      await page.getByText("画像が大きすぎます。10MB 以下の画像を選んでください。").first().waitFor();
      assert.equal(await notice.count(), 0);
    } finally {
      await browser.close();
    }
  },
);
