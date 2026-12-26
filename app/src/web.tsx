// つなぎ先の画面を映すタブ。画面と予約の決まりはサーバーだけが持ち、ここには、スマホ側の動きだけを置く
import Constants from "expo-constants";
import { useIsFocused, useLocalSearchParams, useNavigation } from "expo-router";
import type { BottomTabNavigationProp } from "expo-router/js-tabs";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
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
import { addressToRefresh, isLogin, oneAtATime, pushReply, readMessage, TELL_EDITING } from "./bridge.ts";
import { CheckinScanner } from "./checkin-scanner.tsx";
import { addToCalendar, share } from "./device.ts";
import { isInside, shouldGoBack } from "./links.ts";
import { askPushToken } from "./push.ts";
import { Button, Screen } from "./screen.tsx";
import { isReachable, readServer } from "./server.ts";
import { type Change, changed, isReadyToRefresh, resumed, type Tab, watchChanges } from "./stale.ts";

const SERVER = readServer(process.env.EXPO_PUBLIC_SERVER_URL, __DEV__);
/** サーバーは、User-Agent のこの名前で、アプリの中かを見分ける（src/domain/ua.ts） */
const APP_NAME = `FutsalApp/${Constants.expoConfig?.version}`;

/** ブラウザか、地図・電話・メールなどのアプリで開く */
const openOutside = (url: string) =>
  Linking.openURL(url).catch(() => Alert.alert("開けませんでした", "このスマホに、開けるアプリがありません。"));

/** path は、タブのはじめの画面。通知を押して開いたときは、page の画面から始める（app/_layout.tsx・app/+native-intent.ts） */
export function Web({ path }: { path: string }) {
  const { page = path, at } = useLocalSearchParams<{ page?: string; at?: string }>();
  /** 送って、まだ済んでいないもの（at は、送った時刻）。入力の誤りは、直して済むまで続く。通知を押して画面を作り直しても、忘れない */
  const sending = useRef<Change>(null);
  return <Pages key={at} home={SERVER + path} first={SERVER + page} sending={sending} />;
}

function Pages({ home, first, sending }: { home: string; first: string; sending: RefObject<Change | null> }) {
  const view = useRef<WebView<object>>(null);
  /** 開き直すときのアドレス（最後に開いた画面か、いま開こうとしている画面） */
  const page = useRef(first);
  /** 映しているもの。id を変えると、WebView を作り直して url を開く */
  const [shown, setShown] = useState({ id: 0, url: first });
  const tab = useRef<Tab>({ startedAt: 0, changedAt: 0, leftAt: 0, isEditing: false, isWaiting: false, uses: 0 });
  const [isOffline, setIsOffline] = useState(false);
  const [canGoBack, setCanGoBack] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const isFocused = useIsFocused();
  const navigation = useNavigation<BottomTabNavigationProp<Record<string, undefined>>>();
  const { top } = useSafeAreaInsets();

  const reopen = (url = page.current) => {
    page.current = url;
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
        if (navigation.isFocused()) reopen(home);
      }),
    [navigation, home],
  );

  // 通知を押して、ほかのタブに移ったら、QR を読む画面を閉じる
  useEffect(() => {
    if (!isFocused) setIsScanning(false);
  }, [isFocused]);

  const refresh = useCallback(
    async (isOpening: boolean) => {
      const isReady = await isReadyToRefresh(tab.current, isOpening, {
        isSending: () => sending.current !== null,
        isReachable: () => isReachable(SERVER),
      });
      if (!isReady || !navigation.isFocused()) return;
      // 届くまでに、もう一度開いても、読み直すのは 1 回
      Object.assign(tab.current, { changedAt: 0, leftAt: 0 });
      // 戻る履歴を残して読み直す。# の付いたアドレスのままでは、読み直されない
      const [url] = addressToRefresh(page.current, SERVER).split("#");
      view.current?.injectJavaScript(`location.replace(${JSON.stringify(url)}); true;`);
    },
    [sending, navigation],
  );
  useEffect(() => {
    if (isFocused) void refresh(true);
  }, [isFocused, refresh]);
  useEffect(
    () =>
      watchChanges(tab.current, () => {
        if (navigation.isFocused()) void refresh(false);
      }),
    [navigation, refresh],
  );
  // 見ていないタブは、次に開いたときに読み直す
  useEffect(() => {
    const listening = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      resumed(tab.current, Date.now());
      if (navigation.isFocused()) void refresh(false);
    });
    return () => listening.remove();
  }, [navigation, refresh]);

  // Android の「戻る」。前の画面があるときだけ受け取り、無ければ「参加する」のタブに戻るか、アプリを閉じる（expo-router の動き）
  useEffect(() => {
    if (!isFocused || !canGoBack) return;
    const back = BackHandler.addEventListener("hardwareBackPress", () => {
      tab.current.uses++;
      view.current?.goBack();
      return true;
    });
    return () => back.remove();
  }, [isFocused, canGoBack]);

  const opened = (url: string, startedAt: number) => {
    page.current = url;
    if (!sending.current) return;
    const { at, isLeaving } = sending.current;
    sending.current = null;
    // 待つ間に「戻る」で、送る前に求めた画面がそのまま出たら（iPhone）、送った時刻にする
    changed(tab.current, { at: Math.max(at, startedAt), isLeaving: isLeaving || isLogin(url) });
  };
  const [turnOnPush] = useState(() =>
    oneAtATime(async () => {
      const asked = page.current;
      const token = await askPushToken();
      if (!token) return;
      if (page.current === asked) view.current?.injectJavaScript(pushReply(token));
      // 番号が届くまでに、ほかの画面へ移った
      else
        Alert.alert("通知を受け取る設定は、まだです", "マイページの「このスマホの通知」で、もう一度押してください。");
    }),
  );
  const receive = ({ nativeEvent }: WebViewMessageEvent) => {
    const message = readMessage(nativeEvent.data, nativeEvent.url, SERVER);
    if (message?.type === "opened") opened(message.url, message.startedAt);
    if (message?.type === "editing") {
      const { startedAt, isEditing } = message;
      Object.assign(tab.current, { startedAt, isEditing });
      if (isEditing) tab.current.uses++;
    }
    if (message?.type === "sent") {
      sending.current = { at: Date.now(), isLeaving: message.isLeaving };
      tab.current.isWaiting = true;
    }
    if (message?.type === "share") void share(message.text);
    if (message?.type === "calendar") void addToCalendar(message.event);
    if (message?.type === "scan") setIsScanning(true);
    if (message?.type === "push") void turnOnPush();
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
        applicationNameForUserAgent={APP_NAME}
        originWhitelist={["*"]}
        onShouldStartLoadWithRequest={({ url, isTopFrame, navigationType }) => {
          // iPhone で、フォームを送った結果の画面へ戻ろうとしたとき。開くと、同じものをもう一度送ってしまう
          if (navigationType === "formresubmit") return false;
          // 画面の中の枠（Turnstile の確認）は、iPhone だけがここに届く
          if (isTopFrame === false) return true;
          if (isInside(url, SERVER)) {
            tab.current.uses++;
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
          if (tab.current.isWaiting) Object.assign(tab.current, { isWaiting: false, changedAt: 0 });
        }}
        onError={(event) => {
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
            <Screen title="通信できません" text="電波の届く所で、もう一度読み込んでください。">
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
