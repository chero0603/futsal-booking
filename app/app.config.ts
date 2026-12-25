import type { ExpoConfig } from "expo/config";

// 名前と ID は仮のもの（ストアに出すときに決める）
const config: ExpoConfig = {
  name: "フットサル予約",
  slug: "futsal-booking",
  version: "1.0.0",
  scheme: "futsalbooking",
  orientation: "portrait",
  ios: {
    bundleIdentifier: "com.example.futsalbooking.poc",
    infoPlist: {
      // 共有の画面や、予定を足す画面など、iPhone が出す画面の言葉
      CFBundleDevelopmentRegion: "ja",
      NSLocalNetworkUsageDescription: "開発用のパソコンにつなぐために使います。",
      NSLocationWhenInUseUsageDescription: "現在地の近くの施設をさがすために使います。",
    },
  },
  android: {
    package: "com.example.futsalbooking.poc",
    // ログインの Cookie を、スマホのバックアップに入れない
    allowBackup: false,
    // 現在地から施設をさがす画面で使う
    permissions: ["ACCESS_COARSE_LOCATION", "ACCESS_FINE_LOCATION"],
    // 予定を足す画面を開くだけなら、要らない（書かないと、expo-calendar が足す）
    blockedPermissions: ["android.permission.READ_CALENDAR", "android.permission.WRITE_CALENDAR"],
  },
  plugins: [
    // 画面の一覧（開発用）を、アプリに入れない
    ["expo-router", { sitemap: false }],
    ["expo-calendar", { calendarPermission: "予約の日時を、カレンダーに足します。", remindersPermission: false }],
    [
      "expo-camera",
      {
        cameraPermission: "店頭の QR を読んで受付をするときと、アイコンにする写真を撮るときに使います。",
        microphonePermission: false,
        recordAudioAndroid: false,
      },
    ],
  ],
  // Expo のプロジェクトの ID（docs/app.md）。Expo のビルドのサーバーは、同じ名前の環境変数を自分で入れる
  extra: { eas: { projectId: process.env.EAS_BUILD_PROJECT_ID } },
};

export default config;
