import type { ConfigContext, ExpoConfig } from "expo/config";
import { type ConfigPlugin, withInfoPlist, withMainActivity } from "expo/config-plugins";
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

const configOf = ({ name, id, icon }: Identity, isStore: boolean): ExpoConfig => ({
  name,
  slug: "futsal-booking",
  version: "1.0.0",
  scheme: "futsalbooking",
  orientation: "portrait",
  icon,
  ios: {
    bundleIdentifier: id,
    // 使う暗号は、iPhone に入っている https だけ（申請のたびに聞かれる、輸出の規制の質問への答え）
    config: { usesNonExemptEncryption: false },
    infoPlist: {
      // 共有の画面や、予定を足す画面など、iPhone が出す画面の言葉
      CFBundleDevelopmentRegion: "ja",
      NSLocationWhenInUseUsageDescription: "現在地の近くの施設をさがすために使います。",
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
    // 現在地から施設をさがす画面で使う
    permissions: ["ACCESS_COARSE_LOCATION", "ACCESS_FINE_LOCATION"],
    // 予定を足す画面を開くだけなら、要らない（書かないと、expo-calendar が足す）
    blockedPermissions: ["android.permission.READ_CALENDAR", "android.permission.WRITE_CALENDAR"],
    // 通知を受け取るための、Firebase の設定（docs/app.md）。無くても、通知のほかは動く
    googleServicesFile: process.env.GOOGLE_SERVICES_JSON,
  },
  plugins: [
    // 画面の一覧（開発用）を、アプリに入れない
    ["expo-router", { sitemap: false }],
    // 予定を足す画面を開くだけなので、許可は求めない。それでも、部品が許可を求める API を含むので、文が無いと、ストアに上げるときに
    // 断られうる（https://developer.apple.com/documentation/uikit/requesting-access-to-protected-resources）
    ["expo-calendar", { calendarPermission: "予約の日時を、カレンダーに足します。", remindersPermission: false }],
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
  return isStore ? noLocalNetwork(config) : config;
};
