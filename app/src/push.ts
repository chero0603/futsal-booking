// 予約のお知らせを、このスマホの通知で受け取れるようにする
import Constants from "expo-constants";
import {
  AndroidImportance,
  getExpoPushTokenAsync,
  requestPermissionsAsync,
  setAutoServerRegistrationEnabledAsync,
  setNotificationChannelAsync,
} from "expo-notifications";
import { Alert, Linking, Platform } from "react-native";
import { keepResending, takeToken } from "./push-token.ts";

/** どのタブで分かっても、同じスマホの設定 */
const resending = keepResending(setAutoServerRegistrationEnabledAsync);
/** 画面が出た。このスマホで受け取る設定でなければ、番号を Expo に送り直さない */
export const heardPush = resending.told;

/** スマホの許可を求めて、このスマホの番号（通知の送り先）を取る。取れなければ、どうすればよいかを出して、null を返す */
export async function askPushToken(): Promise<string | null> {
  const answer = await takeToken(
    { os: Platform.OS, iosPush: Constants.expoConfig?.extra?.iosPush },
    {
      allow: async () => {
        // Android では、チャンネル（スマホの設定に出る、通知の種類）を作ってから許可を求める
        await setNotificationChannelAsync("default", { name: "予約のお知らせ", importance: AndroidImportance.HIGH });
        // 許可してあれば、何も聞かずに granted になる
        return (await requestPermissionsAsync()).granted;
      },
      take: async () => {
        const { data } = await getExpoPushTokenAsync();
        void resending.taken();
        return data;
      },
    },
  );
  if (typeof answer === "string") return answer;
  Alert.alert(
    answer.title,
    answer.text,
    answer.canAllow
      ? [
          { text: "閉じる", style: "cancel" },
          { text: "設定を開く", onPress: () => void Linking.openSettings() },
        ]
      : undefined,
  );
  return null;
}
