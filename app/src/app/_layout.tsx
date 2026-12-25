import { Tabs } from "expo-router/js-tabs";
import { Appearance, type ColorValue, Image, type ImageSourcePropType, StatusBar } from "react-native";

// 画面は明るい色だけで作ってあるので、スマホがダークモードでも合わせる
Appearance.setColorScheme("light");

const tab = (title: string, icon: ImageSourcePropType) => ({
  title,
  tabBarIcon: ({ color, size }: { color: ColorValue; size: number }) => (
    <Image source={icon} style={{ width: size, height: size }} tintColor={color} />
  ),
});

export default function Layout() {
  return (
    <>
      <StatusBar barStyle="dark-content" />
      <Tabs screenOptions={{ headerShown: false, tabBarActiveTintColor: "#111", tabBarInactiveTintColor: "#767676" }}>
        <Tabs.Screen name="index" options={tab("さがす", require("../../assets/search.png"))} />
        <Tabs.Screen name="reservations" options={tab("予約", require("../../assets/reservations.png"))} />
        <Tabs.Screen name="mypage" options={tab("マイページ", require("../../assets/mypage.png"))} />
      </Tabs>
    </>
  );
}
