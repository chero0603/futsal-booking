import { clearLastNotificationResponse, useLastNotificationResponse } from "expo-notifications";
import { useRouter } from "expo-router";
import { Tabs } from "expo-router/js-tabs";
import { useEffect } from "react";
import { Appearance, type ColorValue, Image, type ImageSourcePropType, StatusBar } from "react-native";
import { linkOf } from "../links.ts";

// 画面は明るい色だけで作ってあるので、スマホがダークモードでも合わせる
Appearance.setColorScheme("light");

const tab = (title: string, icon: ImageSourcePropType) => ({
  title,
  tabBarIcon: ({ color, size }: { color: ColorValue; size: number }) => (
    <Image source={icon} style={{ width: size, height: size }} tintColor={color} />
  ),
});

export default function Layout() {
  const router = useRouter();
  const pressed = useLastNotificationResponse();

  // 動いている間に通知を押したら、その画面を開く。閉じていたときは、+native-intent.ts が、はじめからその画面にする
  useEffect(() => {
    if (!pressed) return;
    const link = linkOf(pressed.notification.request.content.data?.url);
    // 同じ画面の通知を続けて押しても開き直すよう、押した時刻も渡す（web.tsx）
    if (link) router.dismissTo({ pathname: link.tab, params: { page: link.page, at: Date.now() } });
    clearLastNotificationResponse();
  }, [pressed, router]);

  return (
    <>
      <StatusBar barStyle="dark-content" />
      {/* 裏のタブも画面につないでおく。外すと、Android では、裏で開き終わった画面の知らせ（web.tsx の receive）が、開き直すまで届かない。
          はじめに書いたタブ（参加する）は、Android の「戻る」で、ほかのタブから戻る先になる（expo-router の決まり） */}
      <Tabs
        detachInactiveScreens={false}
        screenOptions={{ headerShown: false, tabBarActiveTintColor: "#111", tabBarInactiveTintColor: "#767676" }}
      >
        <Tabs.Screen name="index" options={tab("参加する", require("../../assets/join.png"))} />
        <Tabs.Screen name="court" options={tab("コート", require("../../assets/court.png"))} />
        <Tabs.Screen name="reservations" options={tab("予約", require("../../assets/reservations.png"))} />
        <Tabs.Screen name="mypage" options={tab("マイページ", require("../../assets/mypage.png"))} />
      </Tabs>
    </>
  );
}
