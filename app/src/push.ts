// 予約のお知らせを、このスマホの通知で受け取れるようにする
import {
  AndroidImportance,
  getExpoPushTokenAsync,
  requestPermissionsAsync,
  setNotificationChannelAsync,
} from "expo-notifications";
import { Alert, Linking } from "react-native";

/** スマホの許可を求めて、このスマホの番号（通知の送り先）を取る。取れなければ、どうすればよいかを出して、null を返す */
export async function askPushToken(): Promise<string | null> {
  try {
    // Android では、チャンネル（スマホの設定に出る、通知の種類）を作ってから許可を求める
    await setNotificationChannelAsync("default", { name: "予約のお知らせ", importance: AndroidImportance.HIGH });
    // 許可してあれば、何も聞かずに granted になる
    const { granted } = await requestPermissionsAsync();
    if (granted) return (await getExpoPushTokenAsync()).data;
    Alert.alert(
      "通知が許可されていません",
      "スマホの設定で、このアプリの通知を許可してから、もう一度押してください。",
      [
        { text: "閉じる", style: "cancel" },
        { text: "設定を開く", onPress: () => void Linking.openSettings() },
      ],
    );
  } catch {
    // 通信できないか、Firebase の設定が入っていない（docs/app.md）
    Alert.alert("通知を受け取れるようにできませんでした", "電波の届く所で、少し待ってから、もう一度押してください。");
  }
  return null;
}
