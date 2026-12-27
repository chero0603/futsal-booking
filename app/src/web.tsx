// つなぎ先の画面を映すタブ。画面と予約の決まりはサーバーだけが持ち、ここには、スマホ側の動きだけを置く
import Constants from "expo-constants";
import { useIsFocused, useLocalSearchParams, useNavigation } from "expo-router";
import type { BottomTabNavigationProp } from "expo-router/js-tabs";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  AppState,
  BackHandler,
  KeyboardAvoidingView,
  Linking,
  Platform,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { addressToRefresh, answerPush, hasLeft, type Message, pushReply, readMessage, TELL_EDITING } from "./bridge.ts";
import { CheckinScanner } from "./checkin-scanner.tsx";
import { addToCalendar, share } from "./device.ts";
import { isInside, shouldGoBack } from "./links.ts";
import { askPushToken } from "./push.ts";
import { Button, Screen } from "./screen.tsx";
import { appName, isReachable, readServer } from "./server.ts";
import { appeared, changed, keepFresh, type Sending, type Tab, watchChanges, went } from "./stale.ts";

const SERVER = readServer(process.env.EXPO_PUBLIC_SERVER_URL, __DEV__);

/** ブラウザか、地図・電話・メールなどのアプリで開く */
const openOutside = (url: string) =>
  Linking.openURL(url).catch(() => Alert.alert("開けませんでした", "このスマホに、開けるアプリがありません。"));

/** path は、タブのはじめの画面。通知を押して開いたときは、page の画面から始める（app/_layout.tsx・app/+native-intent.ts） */
export function Web({ path }: { path: string }) {
  const { page = path, at } = useLocalSearchParams<{ page?: string; at?: string }>();
  /** 入力の誤りは、直して済むまで続く。通知を押して画面を作り直しても、忘れない */
  const sending = useRef<Sending>(null);
  return <Pages key={at} home={path} first={SERVER + page} sending={sending} />;
}

function Pages({ home, first, sending }: { home: string; first: string; sending: RefObject<Sending | null> }) {
  const view = useRef<WebView<object>>(null);
  /** 開き直すときのアドレス（最後に開いた画面か、いま開こうとしている画面） */
  const page = useRef(first);
  /** 映しているもの。id を変えると、WebView を作り直して url を開く */
  const [shown, setShown] = useState({ id: 0, url: first });
  /** WebView を作り直した回数 */
  const remade = useRef(0);
  const tab = useRef<Tab>({
    startedAt: 0,
    changedAt: 0,
    leftAt: 0,
    isEditing: false,
    isWaiting: false,
    going: null,
    uses: 0,
  });
  const [isOffline, setIsOffline] = useState(false);
  const [canGoBack, setCanGoBack] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const isFocused = useIsFocused();
  const navigation = useNavigation<BottomTabNavigationProp<Record<string, undefined>>>();
  const { top } = useSafeAreaInsets();

  // 戻る履歴も、iPhone が残している前の画面の絵も、待っていた返事も、消える
  const reopen = (url = page.current) => {
    page.current = url;
    remade.current++;
    Object.assign(tab.current, { isWaiting: false, going: null });
    setCanGoBack(false);
    setShown(({ id }) => ({ id: id + 1, url }));
  };
  // Android は、読み直せば、「戻る」で戻る履歴が残る。iPhone で読み直すと、開けなかった画面ではなく、その前の画面が開く。
  // フォームを送れなかったときは、同じものを送り直さないよう、送る前の画面を開く
  const retry = () => (Platform.OS === "android" && !sending.current ? view.current?.reload() : reopen());

  // 選んでいるタブをもう一度押したら、はじめの画面に戻る
  useEffect(
    () =>
      navigation.addListener("tabPress", () => {
        if (navigation.isFocused()) reopen(SERVER + home);
      }),
    [navigation, home],
  );

  // 通知を押して、ほかのタブに移ったら、QR を読む画面を閉じる
  useEffect(() => {
    if (!isFocused) setIsScanning(false);
  }, [isFocused]);

  const fresh = useMemo(
    () =>
      keepFresh(tab.current, {
        isSeen: () => navigation.isFocused(),
        isSending: () => sending.current !== null,
        isReachable: () => isReachable(SERVER),
        reload: () => {
          // # の付いたアドレスのままでは、読み直されない
          const [url] = addressToRefresh(page.current, SERVER).split("#");
          view.current?.injectJavaScript(`location.replace(${JSON.stringify(url)}); true;`);
        },
        discard: () => {
          // 送った結果は、もう出ない
          sending.current = null;
          reopen(addressToRefresh(page.current, SERVER));
        },
      }),
    [sending, navigation],
  );
  useEffect(() => {
    if (isFocused) void fresh.opened();
  }, [isFocused, fresh]);
  useEffect(() => watchChanges(tab.current, () => void fresh.heard()), [fresh]);
  useEffect(() => {
    const listening = AppState.addEventListener("change", (state) => {
      if (state === "active") void fresh.returned();
    });
    return () => listening.remove();
  }, [fresh]);

  // Android の「戻る」。前の画面があるときだけ受け取り、無ければ「参加する」のタブに戻るか、アプリを閉じる（expo-router の動き）
  useEffect(() => {
    if (!isFocused || !canGoBack) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      went(tab.current, sending.current, page.current, null);
      view.current?.goBack();
      return true;
    });
    return () => back.remove();
  }, [isFocused, canGoBack, sending]);

  const [push] = useState(() =>
    answerPush({
      // WebView を作り直したら、同じ画面でも、渡す先はもう無い
      page: () => `${remade.current} ${page.current}`,
      isWaiting: () => tab.current.isWaiting,
      ask: askPushToken,
      reply: (token) => view.current?.injectJavaScript(pushReply(token)),
      moved: () =>
        Alert.alert("通知を受け取る設定は、まだです", "マイページの「このスマホの通知」で、もう一度押してください。"),
    }),
  );
  const opened = ({ address, url, startedAt }: Extract<Message, { type: "opened" }>) => {
    page.current = url;
    push.opened();
    void fresh.arrived(startedAt);
    if (!sending.current) return;
    const { at, from } = sending.current;
    const isLeaving = sending.current.isLeaving || hasLeft(from, url);
    sending.current = null;
    // 待つ間に「戻る」で、送る前に求めた画面がそのまま出たら（iPhone）、送った時刻にする
    changed(tab.current, { at: Math.max(at, startedAt), isLeaving });
    // このタブにも、前の人の画面へ戻る履歴を残さない。「退会しました」などの知らせは、もう一度出す
    if (isLeaving) reopen(address);
  };
  const receive = ({ nativeEvent }: WebViewMessageEvent) => {
    const message = readMessage(nativeEvent.data, nativeEvent.url, SERVER);
    if (message?.type === "opened") opened(message);
    if (message?.type === "editing") appeared(tab.current, sending.current, message.startedAt, message.isEditing);
    if (message?.type === "sent") {
      const [{ isLeaving }, { startedAt }] = [message, tab.current];
      sending.current = { at: Date.now(), isLeaving, from: page.current, startedAt, hasFailed: false };
      tab.current.isWaiting = true;
    }
    if (message?.type === "share") void share(message.text);
    if (message?.type === "calendar") void addToCalendar(message.event);
    if (message?.type === "scan") setIsScanning(true);
    if (message?.type === "push") void push.press();
  };
  const openCheckin = (url: string) => {
    setIsScanning(false);
    // 通信できなかったら、「もう一度読み込む」で受付の画面を開く
    page.current = url;
    // 「戻る」で予約の一覧に戻れるように、履歴を残して移る
    view.current?.injectJavaScript(`location.assign(${JSON.stringify(url)}); true;`);
  };

  return (
    // キーボードの分だけ縮める（iPhone の WebView は、自分でよける）
    <KeyboardAvoidingView
      style={[styles.fill, { paddingTop: top }]}
      behavior="padding"
      enabled={Platform.OS === "android"}
    >
      <WebView<object>
        key={shown.id}
        ref={view}
        source={{ uri: shown.url }}
        applicationNameForUserAgent={appName(Constants.expoConfig?.version, home)}
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={({ url, isTopFrame, navigationType }) => {
          // iPhone で、フォームを送った結果の画面へ戻ろうとしたとき。開くと、同じものをもう一度送ってしまう
          if (navigationType === "formresubmit") return false;
          // 画面の中の枠（Turnstile の確認）は、iPhone だけがここに届く
          if (isTopFrame === false) return true;
          if (isInside(url, SERVER)) {
            went(tab.current, sending.current, page.current, url);
            return true;
          }
          // 断る返事を先に届ける。Android の WebView は、0.25 秒待って返事が無ければ、自分で開いてしまう
          setTimeout(() => void openOutside(url), 0);
          return false;
        }}
        onNavigationStateChange={(state) => setCanGoBack(state.canGoBack)}
        injectedJavaScriptBeforeContentLoaded={TELL_EDITING}
        onMessage={receive}
        onLoad={() => setIsOffline(false)}
        onLoadEnd={() => {
          // 送った結果が出た。入力の誤りの画面で直す内容が、それまでにほかのタブで終わったもののために、消えないようにする
          if (tab.current.isWaiting) Object.assign(tab.current, { isWaiting: false, changedAt: 0, going: null });
        }}
        onError={(event) => {
          tab.current.going = null;
          if (shouldGoBack(event.nativeEvent, SERVER)) {
            event.preventDefault();
            view.current?.goBack();
            return;
          }
          setIsOffline(true);
          // 読み直しが終わる前に、店頭の QR を読む画面を開いていた
          setIsScanning(false);
        }}
        // 通信できない画面の後ろに残るもの（Android では、英語の誤りの画面）は、読み上げない
        importantForAccessibility={isOffline ? "no-hide-descendants" : "auto"}
        accessibilityElementsHidden={isOffline}
        renderError={() => (
          <View style={StyleSheet.absoluteFill}>
            <Screen isSeen={isFocused} title="通信できません" text="電波の届く所で、もう一度読み込んでください。">
              <Button label="もう一度読み込む" onPress={retry} />
            </Screen>
          </View>
        )}
        // スマホがメモリを空けるために、裏の画面を止めたとき
        onRenderProcessGone={() => reopen()}
        onContentProcessDidTerminate={() => reopen()}
        startInLoadingState
        renderLoading={() => <ActivityIndicator style={styles.loading} color="#111" />}
        setSupportMultipleWindows={false}
        geolocationEnabled
        allowsBackForwardNavigationGestures
        allowsLinkPreview={false}
        overScrollMode="never"
        setBuiltInZoomControls={false}
        // この版の WebView は、指定しないと、iPhone で指を離した所で止まる
        decelerationRate={0.998}
      />
      {isScanning && <CheckinScanner server={SERVER} onRead={openCheckin} onClose={() => setIsScanning(false)} />}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, backgroundColor: "#f4f4f4" },
  loading: { ...StyleSheet.absoluteFill, backgroundColor: "#f4f4f4" },
});
