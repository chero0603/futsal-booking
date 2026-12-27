// アプリの設定（app/app.config.ts・store.ts・eas.json）。Expo が読んだ結果と、Expo が作ったもの（npx expo prebuild）で確かめる。
// 暗号化しない通信の許可は、作ったものを人も見る（docs/app.md「ストア用のアプリを作る」）
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, globSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import eas from "../eas.json" with { type: "json" };
import { readStore } from "../store.ts";

const APP = fileURLToPath(new URL("..", import.meta.url));
/** 人が用意するものを、すべて置いたところ */
const READY = {
  STORE_APP_NAME: "みほん",
  STORE_APP_ID: "jp.example.mihon",
  STORE_COLOR: "#0b5d3b",
  EXPO_PUBLIC_SERVER_URL: "https://booking.example.com",
};
const STORE = { ...eas.build.production.env, ...READY };

/** side 四方を 1 色で塗った PNG。color に透過の度合いが無ければ、透過を入れられない形にする */
function paint(color: number[], side = 1024) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0);
  head.writeUInt32BE(side, 4);
  head.set([8, color.length === 4 ? 6 : 2], 8);
  const row = Buffer.concat([Buffer.of(0), Buffer.alloc(side * color.length, Buffer.from(color))]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: side }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
/** 人が用意する画像の代わり */
const IMAGES = { icon: paint([11, 93, 59]), logo: paint([200, 0, 0, 255]) };

/** アプリの設定の写しに、images だけを置いたもの。手元で作った ios/ や、置いた画像に左右されないようにする */
function copyApp(t: TestContext, images: { icon?: Buffer; logo?: Buffer }) {
  const root = mkdtempSync(join(tmpdir(), "futsal-app-"));
  t.after(() => rmSync(root, { recursive: true }));
  for (const name of ["app.config.ts", "store.ts", "check-store.ts", "package.json", "src", "assets"])
    cpSync(join(APP, name), join(root, name), { recursive: true });
  symlinkSync(join(APP, "node_modules"), join(root, "node_modules"));
  for (const name of ["icon", "logo"] as const) {
    const path = join(root, `assets/${name}.png`);
    const image = images[name];
    if (image) writeFileSync(path, image);
    else rmSync(path, { force: true });
  }
  return root;
}
/** 写しの中で、Node で動かす */
const run = (root: string, args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, args, {
    cwd: root,
    encoding: "utf8",
    env: { PATH: process.env["PATH"], CI: "1", EXPO_NO_DOTENV: "1", EXPO_NO_TELEMETRY: "1", ...env },
  });
const CLI = "node_modules/expo/bin/cli";
/** Expo が、環境変数 env で読んだ設定。Info.plist と AndroidManifest.xml に書く中身も入る */
function expoConfig(root: string, env: Record<string, string>) {
  const { status, stdout, stderr } = run(root, [CLI, "config", "--type", "introspect", "--json"], env);
  const config: unknown = status === 0 ? JSON.parse(stdout) : null;
  /** 設定の中の値（例: ios.infoPlist） */
  const at = (path: string) =>
    path
      .split(".")
      .reduce<unknown>((value, key) => (typeof value === "object" && value ? Reflect.get(value, key) : null), config);
  /** iPhone が、許可を求めるときに出す文の名前 */
  const reasons = () =>
    Object.keys(at("ios.infoPlist") ?? {})
      .filter((key) => key.endsWith("UsageDescription"))
      .sort();
  return { status, stderr, at, reasons };
}
/** Expo が、環境変数 env で、写しの中に作ったもの（ios/ と android/）を読む */
function prebuild(root: string, env: Record<string, string>) {
  const { status, stderr } = run(root, [CLI, "prebuild", "--no-install"], env);
  assert.equal(status, 0, stderr);
  return (path: string) => readFileSync(join(root, path));
}
/**
 * 部品が Maven から取るもののうち、許可を持ち込むもの。node_modules に無いので、中の AndroidManifest.xml から書き写した。
 * 版が変わったら、https://dl.google.com/android/maven2/ か https://repo1.maven.org/maven2/ の .aar（中身は zip）で確かめ直す
 */
const MAVEN = {
  "androidx.core:core:1.17.0": ["jp.example.mihon.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"],
  "com.android.installreferrer:installreferrer:2.2": [
    "com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE",
  ],
  // この部品が取り込む部品の分も入れてある
  "com.google.firebase:firebase-messaging:25.0.1": [
    "android.permission.ACCESS_NETWORK_STATE",
    "android.permission.INTERNET",
    "android.permission.POST_NOTIFICATIONS",
    "android.permission.WAKE_LOCK",
    "com.google.android.c2dm.permission.RECEIVE",
  ],
  "me.leolin:ShortcutBadger:1.1.22": [
    "android.permission.READ_APP_BADGE",
    "com.anddoes.launcher.permission.UPDATE_COUNT",
    "com.android.launcher.permission.INSTALL_SHORTCUT",
    "com.android.launcher.permission.READ_SETTINGS",
    "com.android.launcher.permission.UNINSTALL_SHORTCUT",
    "com.android.launcher.permission.WRITE_SETTINGS",
    "com.htc.launcher.permission.READ_SETTINGS",
    "com.htc.launcher.permission.UPDATE_SHORTCUT",
    "com.huawei.android.launcher.permission.CHANGE_BADGE",
    "com.huawei.android.launcher.permission.READ_SETTINGS",
    "com.huawei.android.launcher.permission.WRITE_SETTINGS",
    "com.majeur.launcher.permission.UPDATE_BADGE",
    "com.oppo.launcher.permission.READ_SETTINGS",
    "com.oppo.launcher.permission.WRITE_SETTINGS",
    "com.sec.android.provider.badge.permission.READ",
    "com.sec.android.provider.badge.permission.WRITE",
    "com.sonyericsson.home.permission.BROADCAST_BADGE",
    "com.sonymobile.home.permission.PROVIDER_INSERT_BADGE",
    "me.everything.badger.permission.BADGE_COUNT_READ",
    "me.everything.badger.permission.BADGE_COUNT_WRITE",
  ],
};
/** 部品の android/ の中のファイルを、すべてつなげて読む */
const readParts = (path: string) =>
  globSync(`node_modules/{*,@*/*}/android/${path}`, { cwd: APP })
    .map((part) => readFileSync(join(APP, part), "utf8"))
    .join("\n");
/** 作った Android のアプリに入る許可。部品が持ち込むものも入る */
function permissionsOf(read: (path: string) => Buffer) {
  const tagsOf = (manifest: string) => manifest.match(/<uses-permission\b[^>]*>/g) ?? [];
  const nameOf = (tag: string) => /android:name="([^"]+)"/.exec(tag)?.[1] ?? tag;
  const own = tagsOf(read("android/app/src/main/AndroidManifest.xml").toString());
  const parts = tagsOf(readParts("src/main/AndroidManifest.xml"));
  const removed = new Set(own.filter((tag) => tag.includes('tools:node="remove"')).map(nameOf));
  const all = [...[...own, ...parts].map(nameOf), ...Object.values(MAVEN).flat()];
  const left = new Set(all.filter((name) => !removed.has(name)));
  return Array.from(left, (name) => name.replace("android.permission.", "")).sort();
}

test("開発用のアプリの名前・ID・つなぎ先の許可は、今までどおり。iPhone の通知は、無料の Apple ID で入れられるように切ってある", (t) => {
  const root = copyApp(t, {});
  const { at, reasons } = expoConfig(root, {});
  assert.deepEqual(["name", "ios.bundleIdentifier", "android.package"].map(at), [
    "フットサル予約",
    "com.example.futsalbooking.poc",
    "com.example.futsalbooking.poc",
  ]);
  assert.deepEqual(at("ios.entitlements"), {});
  assert.equal(at("extra.iosPush"), false);
  // パソコンを Wi-Fi の中でさがし、暗号化しない http でつなぐ。通信の設定は、書かなければ Expo が決める（ここでは true と出て、作ったものでは
  // NSAllowsLocalNetworking になる）ので、ストア用の設定（false）が混ざっていないことを見る
  assert.deepEqual(at("ios.infoPlist.NSBonjourServices"), ["_expo._tcp"]);
  assert.equal(at("ios.infoPlist.NSAppTransportSecurity.NSAllowsArbitraryLoads"), true);
  // カレンダーの文は、予定を足す画面を開くだけなので、要らない（app.config.ts）
  assert.deepEqual(reasons(), [
    "NSCameraUsageDescription",
    "NSLocalNetworkUsageDescription",
    "NSLocationWhenInUseUsageDescription",
  ]);
  // 用意した画像が無くても作れて、開発用の画面を重ねる許可が残る
  assert.ok(permissionsOf(prebuild(root, {})).includes("SYSTEM_ALERT_WINDOW"));
});

test("ストア用のアプリには、用意した名前・ID・アイコンと、iPhone の通知が入る。開発用のパソコンにつなぐための許可と、使わない許可の文は入らない", (t) => {
  const { at, reasons } = expoConfig(copyApp(t, IMAGES), STORE);
  assert.deepEqual(["name", "ios.bundleIdentifier", "android.package", "icon"].map(at), [
    "みほん",
    "jp.example.mihon",
    "jp.example.mihon",
    "./assets/icon.png",
  ]);
  assert.deepEqual(Object.keys(at("ios.entitlements") ?? {}), ["aps-environment"]);
  assert.equal(at("extra.iosPush"), true);
  assert.deepEqual(reasons(), ["NSCameraUsageDescription", "NSLocationWhenInUseUsageDescription"]);
  assert.equal(at("ios.infoPlist.NSBonjourServices"), undefined);
  assert.deepEqual(at("ios.infoPlist.NSAppTransportSecurity"), { NSAllowsArbitraryLoads: false });
  // 使う暗号は https だけ（輸出の規制の質問への答え）
  assert.equal(at("ios.infoPlist.ITSAppUsesNonExemptEncryption"), false);
  assert.doesNotMatch(JSON.stringify(at("_internal.modResults.android.manifest")), /usesCleartextTraffic/);
  // App Store Connect に自動で作られるアプリの主言語
  assert.equal(eas.submit.production.ios.language, "ja");
});

test("ストア用の Android には、アプリが使う許可だけが入る（増えたら、使うものかを確かめて足すか、blockedPermissions で止める）", (t) => {
  assert.deepEqual(permissionsOf(prebuild(copyApp(t, IMAGES), STORE)), [
    // 近くの施設をさがす
    "ACCESS_COARSE_LOCATION",
    "ACCESS_FINE_LOCATION",
    // サーバーとの通信と、通知の受け取り（つながっているかを見る）
    "ACCESS_NETWORK_STATE",
    // 店頭の QR を読む、アイコンにする写真を撮る
    "CAMERA",
    "INTERNET",
    // 通知を受け取る。スマホの電源を入れ直した後や、画面が消えている間も届き、震える
    "POST_NOTIFICATIONS",
    "RECEIVE_BOOT_COMPLETED",
    "VIBRATE",
    "WAKE_LOCK",
    "com.google.android.c2dm.permission.RECEIVE",
    // Android の部品が、アプリの中だけの知らせを、ほかのアプリから守る（このアプリだけの許可）
    "jp.example.mihon.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION",
  ]);
});

test("Maven から取る部品の許可を書き写した一覧（MAVEN）は、今の部品の版のもの", () => {
  const gradle = readParts("build.gradle");
  assert.deepEqual(
    Object.keys(MAVEN).filter((part) => !["'", '"', "@"].some((end) => gradle.includes(part + end))),
    [],
  );
});

test("ストア用の起動画面と Android のアイコンは、用意した絵と色になる。Expo のひな形の画像は残らず、絵の端は、丸く切られない", (t) => {
  const root = copyApp(t, IMAGES);
  const read = prebuild(root, STORE);
  const text = (path: string) => read(path).toString();
  const res = "android/app/src/main/res";
  const splash = "ios/app/Images.xcassets/SplashScreenLogo.imageset";

  // 絵を変えると、すべての画像が変わる（ひな形のままなら、変わらない）
  const other = prebuild(copyApp(t, { ...IMAGES, logo: paint([0, 0, 200, 255]) }), STORE);
  const drawn = globSync(
    [`${res}/drawable*/splashscreen_logo*`, `${res}/mipmap-*/ic_launcher_foreground.webp`, `${splash}/*.png`],
    { cwd: root },
  );
  assert.equal(drawn.length, 5 + 5 + 3);
  for (const path of drawn) assert.notDeepEqual(read(path), other(path), path);

  // 起動画面: 画像と色を、ひな形の見本の代わりに使う
  const colors = text(`${res}/values/colors.xml`);
  assert.match(colors, /<color name="splashscreen_background">#0b5d3b</);
  const [style = ""] =
    /<style name="Theme.App.SplashScreen"[^]*?<\/style>/.exec(text(`${res}/values/styles.xml`)) ?? [];
  assert.match(style, /"windowSplashScreenBackground">@color\/splashscreen_background</);
  assert.match(style, /"windowSplashScreenAnimatedIcon">@drawable\/splashscreen_logo</);
  assert.match(text("ios/app/SplashScreen.storyboard"), /<imageView [^>]*image="SplashScreenLogo"/);
  const colorset = text("ios/app/Images.xcassets/SplashScreenBackground.colorset/Contents.json");
  const partOf = (name: string) => Math.round(Number(new RegExp(`"${name}": "([\\d.]+)"`).exec(colorset)?.[1]) * 255);
  assert.deepEqual(["red", "green", "blue"].map(partOf), [11, 93, 59]);
  // Android 12 からは、直径 192dp の円に切られる（iPhone と Android で、同じ大きさにしている）
  assert.ok(read(`${splash}/image.png`).readUInt32BE(16) * Math.SQRT2 <= 192);

  // Android のアイコン: 前景の 108dp のうち、どのスマホでも残るのは、直径 66dp の円の中だけ。絵の四隅まで入れる
  // （https://developer.android.com/develop/ui/views/launch/icon_design_adaptive）
  assert.match(colors, /<color name="iconBackground">#0b5d3b</);
  for (const name of ["ic_launcher.xml", "ic_launcher_round.xml"]) {
    const xml = text(`${res}/mipmap-anydpi-v26/${name}`);
    assert.match(xml, /<background android:drawable="@color\/iconBackground"\/>/);
    const inset =
      /<foreground>\s*<inset android:drawable="@mipmap\/ic_launcher_foreground" android:inset="(.+)%"\/>/.exec(xml);
    const side = 108 * (1 - (2 * Number(inset?.[1])) / 100);
    assert.ok(side * Math.SQRT2 <= 66 && side > 45, `${name}: ${side}dp`);
  }
});

/** 用意するものの名前 */
const ALL = [...Object.keys(READY), "app/assets/icon.png", "app/assets/logo.png"];

test("ストア用は、用意したものが足りないと、作る前（npm run store）にも、作る途中でも止まり、用意するものがすべて出る", (t) => {
  const { APP_VARIANT } = eas.build.production.env;
  const root = copyApp(t, {});
  // 人が app/eas.json に値を入れた後も、何も入っていないところを試せるようにする
  writeFileSync(join(root, "eas.json"), JSON.stringify({ build: { production: { env: { APP_VARIANT } } } }));
  for (const { status, stderr } of [run(root, ["check-store.ts"]), expoConfig(root, { APP_VARIANT })]) {
    assert.equal(status, 1);
    for (const name of ALL) assert.ok(stderr.includes(name), name);
  }
});

test("ストア用は、名前・ID・色・画像・つなぎ先のどれかが無いか、仮の値か、使えない形なら、それだけを知らせて止まる", (t) => {
  const ready = copyApp(t, IMAGES);
  assert.equal(readStore({ ...READY, STORE_APP_NAME: " みほん " }, ready).name, "みほん");
  /** 用意するものとして出たもの */
  const lacksOf = (env: Record<string, string>, root = ready) => {
    try {
      readStore({ ...READY, ...env }, root);
      return [];
    } catch (error) {
      return ALL.filter((name) => String(error).includes(name));
    }
  };
  for (const [name, image] of [
    ["icon", undefined],
    ["icon", Buffer.from("PNG ではないもの")],
    ["icon", paint([11, 93, 59], 512)],
    ["logo", undefined],
    ["logo", paint([200, 0, 0, 255], 512)],
    // 背景まで塗った、透過の無い画像（icon.png の写しなど）
    ["logo", IMAGES.icon],
  ] as const)
    assert.deepEqual(lacksOf({}, copyApp(t, { ...IMAGES, [name]: image })), [`app/assets/${name}.png`]);
  for (const [name, values] of [
    ["STORE_APP_NAME", ["", " ", "フットサル予約", "フットサル予約 "]],
    // - は Android で、_ は iPhone で使えない
    [
      "STORE_APP_ID",
      ["", "com.example.futsalbooking.poc", "com.example", "jp.co.my-futsal", "jp.co.my_futsal", "futsal"],
    ],
    ["STORE_COLOR", ["", "green", "#fff", "0b5d3b", "#0b5d3b80"]],
    ["EXPO_PUBLIC_SERVER_URL", ["", "http://booking.example.com", "http://localhost:8787", "booking.example.com"]],
  ] as const)
    for (const value of values) assert.deepEqual(lacksOf({ [name]: value }), [name], value);
});
