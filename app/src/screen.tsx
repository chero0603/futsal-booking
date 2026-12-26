// アプリだけで出す画面（通信できないとき、店頭の QR を読むとき）の、文とボタン。ほかの画面は、つなぎ先のものを映す
import type { ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** title は今の状態、text は次にすること */
export function Screen({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  const { top, bottom } = useSafeAreaInsets();
  return (
    // スマホの文字を大きくしていて、画面に入りきらないときは、スクロールしてボタンを押せる
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[styles.content, { paddingTop: top + GAP, paddingBottom: bottom + GAP }]}
      alwaysBounceVertical={false}
    >
      <Text style={styles.title} accessibilityLiveRegion="polite">
        {title}
      </Text>
      <Text style={styles.text}>{text}</Text>
      {children}
    </ScrollView>
  );
}

/** isPlain は、目立たせないボタン */
export const Button = (v: { label: string; isPlain?: boolean; onPress: () => void }) => (
  <Pressable style={[styles.button, v.isPlain && styles.plain]} role="button" onPress={v.onPress}>
    <Text style={[styles.label, v.isPlain && styles.plainLabel]}>{v.label}</Text>
  </Pressable>
);

const GAP = 24;
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "#f4f4f4" },
  content: { flexGrow: 1, justifyContent: "center", gap: 16, paddingHorizontal: GAP },
  title: { fontSize: 24, fontWeight: "700", color: "#111" },
  text: { fontSize: 16, lineHeight: 27, color: "#111" },
  button: {
    minHeight: 48,
    justifyContent: "center",
    alignItems: "center",
    borderWidth: 2,
    borderColor: "#111",
    backgroundColor: "#111",
  },
  plain: { backgroundColor: "#fff" },
  label: { fontSize: 16, fontWeight: "700", color: "#fff" },
  plainLabel: { color: "#111" },
});
