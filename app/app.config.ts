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
      NSCameraUsageDescription: "アイコンにする写真を撮るために使います。",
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
  },
  // 画面の一覧（開発用）を、アプリに入れない
  plugins: [["expo-router", { sitemap: false }]],
  // Expo のプロジェクトの ID（docs/app.md）。Expo のビルドのサーバーは、同じ名前の環境変数を自分で入れる
  extra: { eas: { projectId: process.env.EAS_BUILD_PROJECT_ID } },
};

export default config;
