// アプリの設定（app/app.config.ts・store.ts・eas.json）。Expo が読んだ結果で確かめる。暗号化しない通信の許可は、Expo のひな形からも入るので、
// 作ったもの（npx expo prebuild）でも確かめる（docs/app.md「ストア用のアプリを作る」）
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import eas from "../eas.json" with { type: "json" };
import { readStore } from "../store.ts";

const APP = fileURLToPath(new URL("..", import.meta.url));
/** 人が用意するものを、すべて置いたところ */
const READY = {
  STORE_APP_NAME: "みほん",
  STORE_APP_ID: "jp.example.mihon",
  EXPO_PUBLIC_SERVER_URL: "https://booking.example.com",
};

/** アプリの設定の写し。手元で作った ios/ や、置いた画像に左右されないようにする */
function copyApp(t: TestContext, { hasIcon }: { hasIcon: boolean }) {
  const root = mkdtempSync(join(tmpdir(), "futsal-app-"));
  t.after(() => rmSync(root, { recursive: true }));
  for (const name of ["app.config.ts", "store.ts", "check-store.ts", "package.json", "src", "assets"])
    cpSync(join(APP, name), join(root, name), { recursive: true });
  symlinkSync(join(APP, "node_modules"), join(root, "node_modules"));
  const icon = join(root, "assets/icon.png");
  if (hasIcon) cpSync(join(root, "assets/notification.png"), icon);
  else rmSync(icon, { force: true });
  return root;
}
/** 写しの中で、Node で動かす */
const run = (root: string, args: string[], env: Record<string, string> = {}) =>
  spawnSync(process.execPath, args, {
    cwd: root,
    encoding: "utf8",
    env: { PATH: process.env["PATH"], EXPO_NO_DOTENV: "1", EXPO_NO_TELEMETRY: "1", ...env },
  });
/** Expo が、環境変数 env で読んだ設定。Info.plist と AndroidManifest.xml に書く中身も入る */
function expoConfig(root: string, env: Record<string, string>) {
  const cli = join(root, "node_modules/expo/bin/cli");
  const { status, stdout, stderr } = run(root, [cli, "config", "--type", "introspect", "--json"], env);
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

/** 部品が API を含むので、許可を求めなくても要る文（app.config.ts） */
const CALENDARS = ["NSCalendarsFullAccessUsageDescription", "NSCalendarsUsageDescription"];

test("開発用のアプリの名前・ID・つなぎ先の許可は、今までどおり。iPhone の通知は、無料の Apple ID で入れられるように切ってある", (t) => {
  const { at, reasons } = expoConfig(copyApp(t, { hasIcon: false }), {});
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
  assert.deepEqual(reasons(), [
    ...CALENDARS,
    "NSCameraUsageDescription",
    "NSLocalNetworkUsageDescription",
    "NSLocationWhenInUseUsageDescription",
  ]);
});

test("ストア用のアプリには、用意した名前・ID・アイコンと、iPhone の通知が入る。開発用のパソコンにつなぐための許可と、使わない許可の文は入らない", (t) => {
  const { at, reasons } = expoConfig(copyApp(t, { hasIcon: true }), { ...eas.build.production.env, ...READY });
  assert.deepEqual(["name", "ios.bundleIdentifier", "android.package", "icon"].map(at), [
    "みほん",
    "jp.example.mihon",
    "jp.example.mihon",
    "./assets/icon.png",
  ]);
  assert.deepEqual(Object.keys(at("ios.entitlements") ?? {}), ["aps-environment"]);
  assert.equal(at("extra.iosPush"), true);
  assert.deepEqual(reasons(), [...CALENDARS, "NSCameraUsageDescription", "NSLocationWhenInUseUsageDescription"]);
  assert.equal(at("ios.infoPlist.NSBonjourServices"), undefined);
  assert.deepEqual(at("ios.infoPlist.NSAppTransportSecurity"), { NSAllowsArbitraryLoads: false });
  // 使う暗号は https だけ（輸出の規制の質問への答え）
  assert.equal(at("ios.infoPlist.ITSAppUsesNonExemptEncryption"), false);
  assert.doesNotMatch(JSON.stringify(at("_internal.modResults.android.manifest")), /usesCleartextTraffic/);
});

test("ストア用は、用意したものが足りないと、作る前（npm run store）にも、作る途中でも止まり、用意するものがすべて出る", (t) => {
  const { APP_VARIANT } = eas.build.production.env;
  const root = copyApp(t, { hasIcon: false });
  // 人が app/eas.json に値を入れた後も、何も入っていないところを試せるようにする
  writeFileSync(join(root, "eas.json"), JSON.stringify({ build: { production: { env: { APP_VARIANT } } } }));
  for (const { status, stderr } of [run(root, ["check-store.ts"]), expoConfig(root, { APP_VARIANT })]) {
    assert.equal(status, 1);
    for (const name of [...Object.keys(READY), "app/assets/icon.png"]) assert.ok(stderr.includes(name), name);
  }
});

test("ストア用は、名前・ID・アイコン・つなぎ先のどれかが無いか、仮の値か、https でなければ、それだけを知らせて止まる", (t) => {
  const ready = copyApp(t, { hasIcon: true });
  assert.equal(readStore({ ...READY, STORE_APP_NAME: " みほん " }, ready).name, "みほん");
  const all = [...Object.keys(READY), "app/assets/icon.png"];
  /** 用意するものとして出たもの */
  const lacksOf = (env: Record<string, string>, root = ready) => {
    try {
      readStore({ ...READY, ...env }, root);
      return [];
    } catch (error) {
      return all.filter((name) => String(error).includes(name));
    }
  };
  assert.deepEqual(lacksOf({}, copyApp(t, { hasIcon: false })), ["app/assets/icon.png"]);
  for (const [name, values] of [
    ["STORE_APP_NAME", ["", " ", "フットサル予約", "フットサル予約 "]],
    // - は Android で、_ は iPhone で使えない
    [
      "STORE_APP_ID",
      ["", "com.example.futsalbooking.poc", "com.example", "jp.co.my-futsal", "jp.co.my_futsal", "futsal"],
    ],
    ["EXPO_PUBLIC_SERVER_URL", ["", "http://booking.example.com", "http://localhost:8787", "booking.example.com"]],
  ] as const)
    for (const value of values) assert.deepEqual(lacksOf({ [name]: value }), [name], value);
});
