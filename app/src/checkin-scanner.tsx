// 店頭の QR を読む画面（docs/booking-staff.md「店頭の QR での受付」）。タブの上の全面に重ね、開いている間だけカメラを動かす
import { CameraView, useCameraPermissions } from "expo-camera";
import { useEffect, useRef, useState } from "react";
import { AppState, Linking, Modal, StyleSheet, View } from "react-native";
import { isCheckinQr } from "./checkin-qr.ts";
import { Button, Screen } from "./screen.tsx";

type Props = {
  server: string;
  /** 受付の QR を読んだ。url は、受付の画面 */
  onRead: (url: string) => void;
  onClose: () => void;
};

export function CheckinScanner({ server, onRead, onClose }: Props) {
  const [permission, request, reread] = useCameraPermissions({ get: false });
  const isDenied = permission?.granted === false;
  const [isOther, setIsOther] = useState(false);
  /** 最後に読んだもの。写っている間は、同じものが何度も届く */
  const last = useRef("");

  // スマホの設定で許可して、戻ってきたとき
  useEffect(() => {
    if (!isDenied) return;
    const change = AppState.addEventListener("change", (state) => {
      if (state === "active") void reread();
    });
    return () => change.remove();
  }, [isDenied, reread]);

  const read = (text: string) => {
    if (text === last.current) return;
    last.current = text;
    if (isCheckinQr(text, server)) onRead(text);
    else setIsOther(true);
  };

  return (
    // 許可は、この画面が出てから求める（先に求めると、許可の画面の後ろで、この画面が下まで広がらない）
    <Modal animationType="slide" onShow={() => void request()} onRequestClose={onClose}>
      {isDenied ? (
        <Screen
          isModal
          title="カメラを使えません"
          text={`${permission.canAskAgain ? "「許可する」を押すか、" : ""}スマホの設定で、カメラを許可してください。標準のカメラでも、店頭の QR を読めます。`}
        >
          {permission.canAskAgain ? (
            <Button label="許可する" onPress={() => void request()} />
          ) : (
            <Button label="設定を開く" onPress={() => void Linking.openSettings()} />
          )}
          <Button label="閉じる" isPlain onPress={onClose} />
        </Screen>
      ) : (
        <Screen
          isModal
          title={isOther ? "受付の QR ではありません" : "店頭の QR で受付"}
          text="店頭に貼ってある、受付の QR を写してください。"
        >
          <View style={styles.camera}>
            {permission && (
              <CameraView
                style={StyleSheet.absoluteFill}
                barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                // raw は、書いてあるままの文字（Android だけ。data は、表示用に整えたもの）
                onBarcodeScanned={({ data, raw }) => read(raw ?? data)}
              />
            )}
          </View>
          <Button label="閉じる" isPlain onPress={onClose} />
        </Screen>
      )}
    </Modal>
  );
}

const styles = StyleSheet.create({ camera: { flex: 1, minHeight: 240, backgroundColor: "#111" } });
