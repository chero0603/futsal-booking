import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ConfigContext, ExpoConfig } from "expo/config";
import { type ConfigPlugin, withDangerousMod, withInfoPlist, withMainActivity } from "expo/config-plugins";
import { DRAFT, type Identity, readStore } from "./store.ts";

const CREATE = "    super.onCreate(null)\n";
const FORGET = `    if (savedInstanceState != null || intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) {
      intent.replaceExtras(null as Bundle?)
    }
`;
/**
 * Android は、アプリを裏で止めても、起動したときの情報（押した通知）を残し、開き直したときに、もう一度渡す。前に押した通知の画面から
 * 始まらないように、開き直したときは消す
 */
const forgetPressed: ConfigPlugin = (app) =>
  withMainActivity(app, (mod) => {
    const { contents } = mod.modResults;
    if (contents.includes(FORGET)) return mod;
    if (!contents.includes(CREATE))
      throw new Error("MainActivity.kt の形が変わったので、forgetPressed を直してください");
    mod.modResults.contents = contents
      .replace("import android.os.Build\n", "import android.content.Intent\nimport android.os.Build\n")
      .replace(CREATE, FORGET + CREATE);
    return mod;
  });

/** 開発用のパソコンをさがすための設定を消す。文を書かないだけでは、expo-dev-client が英語の文を入れる */
const noLocalNetwork: ConfigPlugin = (app) =>
  withInfoPlist(app, (mod) => {
    delete mod.modResults.NSLocalNetworkUsageDescription;
    delete mod.modResults.NSBonjourServices;
    return mod;
  });

const FRONT = '<foreground android:drawable="@mipmap/ic_launcher_foreground"/>';
/**
 * Android は、アイコンの前景（108dp 四方）の外側を、スマホごとの形（丸など）に切る。どのスマホでも残るのは、直径 66dp の円の中だけなので、
 * 絵を、四隅までこの円に入る大きさ（46dp 四方）に縮める
 */
const fitLogo: ConfigPlugin = (app) =>
  withDangerousMod(app, [
    "android",
    async (mod) => {
      for (const name of ["ic_launcher.xml", "ic_launcher_round.xml"]) {
        const path = join(mod.modRequest.platformProjectRoot, "app/src/main/res/mipmap-anydpi-v26", name);
        const xml = await readFile(path, "utf8");
        if (!xml.includes(FRONT)) throw new Error(`${name} の形が変わったので、fitLogo を直してください`);
        const inset = '<inset android:drawable="@mipmap/ic_launcher_foreground" android:inset="28.5%"/>';
        await writeFile(path, xml.replace(FRONT, `<foreground>${inset}</foreground>`));
      }
      return mod;
    },
  ]);

/** ホーム画面のアイコンに数字を付けるための、スマホの会社ごとの許可。通知の部品（ShortcutBadger）が持ち込むが、数字は付けない */
const BADGE = [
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
];

/** iPhone が、位置情報の許可を求めるときに出す文 */
const LOCATION = "現在地の近くの施設をさがすために使います。";

const configOf = ({ name, id, look }: Identity, isStore: boolean): ExpoConfig => ({
  name,
  slug: "futsal-booking",
  version: "1.0.0",
  scheme: "futsalbooking",
  orientation: "portrait",
  icon: look?.icon,
  ios: {
    bundleIdentifier: id,
    // 使う暗号は、iPhone に入っている https だけ（申請のたびに聞かれる、輸出の規制の質問への答え）
    config: { usesNonExemptEncryption: false },
    infoPlist: {
      // 共有の画面や、予定を足す画面など、iPhone が出す画面の言葉
      CFBundleDevelopmentRegion: "ja",
      NSLocationWhenInUseUsageDescription: LOCATION,
      // 開発用のパソコンには、暗号化しない http で、同じ Wi-Fi の中でつなぐ
      ...(isStore
        ? { NSAppTransportSecurity: { NSAllowsArbitraryLoads: false } }
        : { NSLocalNetworkUsageDescription: "開発用のパソコンにつなぐために使います。" }),
    },
  },
  android: {
    package: id,
    // ログインの Cookie を、スマホのバックアップに入れない
    allowBackup: false,
    // 現在地から施設をさがす画面で使う。おおよその位置（約 1km に丸めて使う）で足りる
    permissions: ["ACCESS_COARSE_LOCATION"],
    // 使わないのに、部品や Expo のひな形が足すもの
    blockedPermissions: [
      // expo-location が足す、正確な位置
      "android.permission.ACCESS_FINE_LOCATION",
      // 予定を足す画面を開くだけなら、要らない
      "android.permission.READ_CALENDAR",
      "android.permission.WRITE_CALENDAR",
      // 画像を選ぶ画面と、撮った写真を置くアプリの中の場所には、要らない
      "android.permission.READ_EXTERNAL_STORAGE",
      "android.permission.WRITE_EXTERNAL_STORAGE",
      ...BADGE,
      // どの広告やリンクから入れたかを調べる
      "com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE",
      // 開発用の画面を、アプリの上に重ねる
      ...(isStore ? ["android.permission.SYSTEM_ALERT_WINDOW"] : []),
    ],
    adaptiveIcon: look && { foregroundImage: look.logo, backgroundColor: look.color },
    // 通知を受け取るための、Firebase の設定（docs/app.md）。無くても、通知のほかは動く
    googleServicesFile: process.env.GOOGLE_SERVICES_JSON,
  },
  plugins: [
    // 開発用のパソコンからアプリを開く URL の形（exp+futsal-booking）は、ストア用に入れない
    ["expo-dev-client", { addGeneratedScheme: !isStore }],
    // 画面の一覧（開発用）を、アプリに入れない
    ["expo-router", { sitemap: false }],
    // 起動画面。開発用は、白いだけにする。Android 12 からは直径 192dp の円に切られるので、絵の四隅まで入る大きさにする
    ["expo-splash-screen", look ? { image: look.logo, imageWidth: 135, backgroundColor: look.color } : {}],
    // 予定を足す画面を開くだけなら、許可は要らないので、文を入れない（書かないと、英語の文が入る）。Apple に文を求められたら足す（docs/app.md）
    ["expo-calendar", { calendarPermission: false, remindersPermission: false }],
    // Android だけで使う（src/location.ts。iPhone には入れない。package.json の autolinking）。書かないと、使わない許可の英語の文が、iPhone に入る
    [
      "expo-location",
      {
        locationAlwaysAndWhenInUsePermission: false,
        locationAlwaysPermission: false,
        locationWhenInUsePermission: LOCATION,
        locationFullAccuracyPermission: false,
        motionUsagePermission: false,
      },
    ],
    [
      "expo-camera",
      {
        cameraPermission: "店頭の QR を読んで受付をするときと、アイコンにする写真を撮るときに使います。",
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
    [
      "expo-notifications",
      {
        icon: "./assets/notification.png",
        color: "#111111",
        defaultChannel: "default",
        // iPhone の通知は、Apple の開発者登録が要る。無料の Apple ID では、付けると、アプリを入れられない
        enableRemoteNotifications: isStore,
      },
    ],
  ],
  // Expo のプロジェクトの ID（docs/app.md）。Expo のビルドのサーバーは、同じ名前の環境変数を自分で入れる
  // iosPush は、iPhone で通知を受け取れるか（src/push.ts）
  extra: { iosPush: isStore, eas: { projectId: process.env.EAS_BUILD_PROJECT_ID } },
});

// APP_VARIANT は、eas.json の production が入れる。無ければ開発用
export default ({ projectRoot }: ConfigContext) => {
  const isStore = process.env.APP_VARIANT === "production";
  const config = forgetPressed(configOf(isStore ? readStore(process.env, projectRoot) : DRAFT, isStore));
  return isStore ? fitLogo(noLocalNetwork(config)) : config;
};
